// Overdrive 引擎: 状态机 + 发射器 + 粒子池 + 渲染编排 + 悬停/浮层/主题/上下文治理
// 运行期约束: 渲染循环不 new 对象/数组字面量, 不 push/map/filter/slice, 不 Math.random, 不做字符串拼接
// OFF 时销毁 canvas/GL/rAF/监听器/Observer; IDLE 时停 rAF 且 0 绘制

import { FramePacer, measureRefreshBaseline } from './FramePacer.js';
import { QualityGovernor, QUALITY_PREFS, FRAME_MODES } from './QualityGovernor.js';
import { ParticlePool } from './ParticlePool.js';
import { RendererWebGL2 } from './RendererWebGL2.js';
import * as Haptics from './HapticsBridge.js';
import { createPalette, updatePalette, cssColorToRgbInto } from './materials/palettes.js';
import { readRect, clipRowRect, zoneElement } from './domProjection.js';

const S_OFF = 0;
const S_IDLE = 2;
const S_ACTIVE = 3;

const K_FIRE = 1;
const K_WATER = 2;
const K_CRYO = 3;
const K_PULSE = 4;
const K_CHARGE = 5;
const K_THEME = 6;

const MODE_DENSITY = { off: 0, light: 0.5, standard: 1, vivid: 1.28 };
const MODE_GAIN = { off: 0, light: 0.85, standard: 1, vivid: 1.18 };
const MODES = ['off', 'light', 'standard', 'vivid'];
const SPLASH_VARIANTS = ['cryo', 'water'];

function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function bool(v, d) { return typeof v === 'boolean' ? v : d; }

function makeEmitter() {
  return {
    active: false, kind: 0, variant: 0,
    x: 0, y: 0, w: 0, h: 0, cx: 0, cy: 0, radius: 60, aspect: 1,
    start: 0, end: 0, seed: 0, gain: 1,
    perim: 0, px0: 0, py0: 0, pw: 0, ph: 0,
    headerH: 0, rowH: 34, scanSpeed: 1.05,
    shatterAt: -1, shatterDone: true,
    tot: new Int32Array(4), cnt: new Int32Array(4), delay: new Float32Array(4), win: new Float32Array(4),
  };
}

function makeStructure() {
  return {
    active: false, mode: 0,
    x: 0, y: 0, w: 0, h: 0,
    birth: 0, life: 1, seed: 0, gain: 1, margin: 40,
    r1: 1, g1: 1, b1: 1, r2: 1, g2: 1, b2: 1,
    p1: 0, p2: 0, p3: 0, p4: 0, durScale: 1,
  };
}

function makeRing() {
  return {
    active: false, x: 0, y: 0, maxR: 60, aspect: 1, birth: 0, life: 0.4,
    thickness: 2, r: 1, g: 1, b: 1, alpha: 0.6, seed: 0,
  };
}

function makeCrown() {
  return {
    active: false, x: 0, y: 0, radius: 90, aspectY: 0.34, birth: 0, life: 1.5,
    r: 0.7, g: 0.9, b: 1, alpha: 0.9, seed: 0, spike: 1,
  };
}

export class OverdriveEngine {
  constructor() {
    this.destroyed = false;
    this.state = S_OFF;
    this.cfg = {
      mode: 'standard', style: 'overdrive', intensity: 60, followReducedMotion: true,
      quality: 'auto', frameMode: 'native', hoverEnabled: false, hapticsEnabled: false, splashVariant: 'cryo',
    };
    this.pool = new ParticlePool(20480);
    this.governor = new QualityGovernor();
    this.palette = createPalette();
    this.emitters = [];
    for (let i = 0; i < 8; i += 1) this.emitters.push(makeEmitter());
    this.rings = [];
    for (let i = 0; i < 8; i += 1) this.rings.push(makeRing());
    this.crowns = [];
    for (let i = 0; i < 4; i += 1) this.crowns.push(makeCrown());
    this.structures = [];
    for (let i = 0; i < 16; i += 1) this.structures.push(makeStructure());
    this.structRect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    this.structWrap = null;
    this._rowHeaderH = 34;
    this._rowHeight = 34;
    this._spx = 0; this._spy = 0; this._snx = 0; this._sny = 0;

    this.canvas = null;
    this.renderer = null;
    this.pacer = new FramePacer(this._tickBound = this._tick.bind(this));
    this.vw = 1280;
    this.vh = 800;
    this.dpr = 1;
    this.simTime = 0;
    this.frameCount = 0;
    this.frameSkips = 0;
    this.drawCalls = 0;
    this.spawnedTotal = 0;
    this.baseline = 16.667;
    this.baselineReady = false;
    this._baselineToken = 0;
    this.fade = 1;
    this.fadeTarget = 1;
    this.previewMode = false;
    this.previewStart = 0;
    this.overlayOpen = false;
    this.overlayNodes = [];
    this.overlayObserver = null;
    this.themeObserver = null;
    this.settingsModal = null;
    this.settingsCard = null;
    this.modalRect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    this.rowRect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    this.wrapRect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    this.clipRect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    this.elemRect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    this.hover = {
      target: null, wrap: null, thead: null, headerH: 0, lastMove: 0, seed: 0.37,
      hasTarget: false, alpha: 0, alphaTarget: 0, snapNext: false,
      x: 0, y: 0, w: 0, h: 0, vx: 0, vy: 0, vw: 0, vh: 0,
      tx: 0, ty: 0, tw: 0, th: 0,
    };
    this.frame = {
      vw: 1280, vh: 800, simTime: 0, volScale: 0.5, bloomLevels: 2, bloomStrength: 0.8,
      exposure: 1.05, fade: 1, hoverActive: false, hoverX: 0, hoverY: 0, hoverW: 0, hoverH: 0,
      hoverAlpha: 0, hoverSeed: 0.37, modalOn: 0, modalFeather: 28,
      modalX: 0, modalY: 0, modalW: 0, modalH: 0, palette: this.palette,
      errColor: this.palette.err,
    };

    // 绑定事件处理器(销毁时按同一引用移除)
    this._onVisibilityBound = this._onVisibility.bind(this);
    this._onResizeBound = this._onResize.bind(this);
    this._onPointerMoveBound = this._onPointerMove.bind(this);
    this._onScrollBound = this._onScroll.bind(this);
    this._onWindowBlurBound = this._onWindowBlur.bind(this);
    this._onOverlayMutationBound = this._onOverlayMutation.bind(this);
    this._onThemeMutationBound = this._onThemeMutation.bind(this);
    this._onContextLostBound = this._onContextLost.bind(this);
    this._onContextRestoredBound = this._onContextRestored.bind(this);
    this._listenersAttached = false;
    this._observersAttached = false;
  }

  // ---------- 生命周期 ----------

  configure(cfg) {
    if (!cfg) return;
    const c = this.cfg;
    const prevQuality = c.quality;
    const prevFrameMode = c.frameMode;
    const prevHaptics = c.hapticsEnabled;
    const prevHover = c.hoverEnabled;
    if (MODES.includes(cfg.mode)) c.mode = cfg.mode;
    if (typeof cfg.style === 'string') c.style = cfg.style;
    if (Number.isFinite(Number(cfg.intensity))) c.intensity = clamp(Number(cfg.intensity), 0, 100);
    c.followReducedMotion = bool(cfg.followReducedMotion, c.followReducedMotion);
    if (QUALITY_PREFS.includes(cfg.quality)) c.quality = cfg.quality;
    if (FRAME_MODES.includes(cfg.frameMode)) c.frameMode = cfg.frameMode;
    c.hoverEnabled = bool(cfg.hoverEnabled, c.hoverEnabled);
    c.hapticsEnabled = bool(cfg.hapticsEnabled, c.hapticsEnabled);
    if (SPLASH_VARIANTS.includes(cfg.splashVariant)) c.splashVariant = cfg.splashVariant;
    if (this.state === S_OFF) return;
    if (prevQuality !== c.quality) {
      this.governor.setPreference(c.quality);
      this._applyResize();
    }
    if (prevHaptics !== c.hapticsEnabled) Haptics.setHapticsEnabled(c.hapticsEnabled);
    if (prevHover && !c.hoverEnabled) this._fadeHover();
    if (prevFrameMode !== c.frameMode) {
      this.pacer.divisor = 1;
      this.pacer._lastRenderTs = -1;
    }
  }

  start() {
    if (this.destroyed) return false;
    if (this.state !== S_OFF && this.renderer) return true;
    if (this.cfg.mode === 'off') return false;
    if (this.cfg.followReducedMotion && typeof matchMedia === 'function') {
      try { if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false; } catch (e) { /* ignore */ }
    }
    if (typeof document === 'undefined' || !document.body) return false;
    const c = document.createElement('canvas');
    c.className = 'overdrive-canvas';
    c.setAttribute('aria-hidden', 'true');
    c.style.zIndex = '35';
    document.body.appendChild(c);
    this.canvas = c;
    this.pool.clear();
    this.pool.fullDirty = true;
    const renderer = RendererWebGL2.create(c, this.pool);
    if (!renderer) {
      if (c.parentNode) c.parentNode.removeChild(c);
      this.canvas = null;
      return false;
    }
    this.renderer = renderer;
    this.renderer.onLost = this._onContextLostBound;
    this.renderer.onRestored = this._onContextRestoredBound;
    this.governor.init(this.cfg.quality, renderer.rendererInfo);
    this._readViewport();
    renderer.resize(this.vw, this.vh, this.dpr, this.governor.budget.dprCap);
    this._refreshPalette();
    this._setupObservers();
    this._addDomListeners();
    Haptics.initHaptics();
    Haptics.setHapticsEnabled(this.cfg.hapticsEnabled);
    this.state = S_IDLE;
    this.simTime = 0;
    this.frameCount = 0;
    this.frameSkips = 0;
    this.drawCalls = 0;
    this.spawnedTotal = 0;
    this.fade = 1;
    this.fadeTarget = 1;
    this.previewMode = false;
    this.previewStart = 0;
    this.pacer.setBaseline(16.667);
    this.baseline = 16.667;
    this.baselineReady = false;
    this._measureBaseline();
    this._scanOverlays(true);
    return true;
  }

  _measureBaseline() {
    const token = ++this._baselineToken;
    measureRefreshBaseline().then((base) => {
      if (this.destroyed || this.state === S_OFF || token !== this._baselineToken) return;
      this.baseline = base;
      this.baselineReady = true;
      this.pacer.setBaseline(base);
    }).catch(() => {
      if (token === this._baselineToken) this.baselineReady = true;
    });
  }

  suspend() {
    this._baselineToken += 1;
    this.pacer.stop();
    this._removeDomListeners();
    this._disconnectObservers();
    Haptics.destroyHaptics();
    if (this.renderer) {
      this.renderer.onLost = null;
      this.renderer.onRestored = null;
      this.renderer.destroy();
      this.renderer = null;
    }
    if (this.canvas && this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
    this.canvas = null;
    this.pool.clear();
    this.pool.fullDirty = false;
    this._clearEmitterState();
    for (let i = 0; i < this.rings.length; i += 1) this.rings[i].active = false;
    for (let i = 0; i < this.crowns.length; i += 1) this.crowns[i].active = false;
    for (let i = 0; i < this.structures.length; i += 1) this.structures[i].active = false;
    this._clearHoverTarget();
    this.previewMode = false;
    this.overlayOpen = false;
    this.overlayNodes.length = 0;
    this.settingsModal = null;
    this.settingsCard = null;
    this.simTime = 0;
    this.fade = 1;
    this.fadeTarget = 1;
    this.state = S_OFF;
  }

  destroy() {
    if (this.destroyed) return;
    this.suspend();
    this.destroyed = true;
  }

  setQuality(q) {
    if (!QUALITY_PREFS.includes(q)) return false;
    this.cfg.quality = q;
    if (this.state === S_OFF) return true;
    this.governor.setPreference(q);
    this._applyResize();
    return true;
  }

  setEnabled(on) {
    if (on) return this.start();
    if (this.state !== S_OFF) this.suspend();
    return true;
  }

  // ---------- 视口 / 主题 / 监听 ----------

  _readViewport() {
    this.vw = Math.max(1, window.innerWidth || 1280);
    this.vh = Math.max(1, window.innerHeight || 800);
    this.dpr = window.devicePixelRatio || 1;
  }

  _applyResize() {
    if (!this.renderer) return;
    this._readViewport();
    const ok = this.renderer.resize(this.vw, this.vh, this.dpr, this.governor.budget.dprCap);
    if (!ok) return;
    if (this.state === S_ACTIVE && this.hover.hasTarget && !this.pacer.running && !this.renderer.lost) {
      this.pacer.start();
    }
  }

  _refreshPalette() {
    let theme = 'dark';
    let accent = '';
    try {
      const root = document.documentElement;
      theme = root.getAttribute('data-theme') || 'dark';
      const cs = getComputedStyle(root);
      accent = cs.getPropertyValue('--accent').trim();
    } catch (e) { /* ignore */ }
    updatePalette(this.palette, theme, accent, false);
    // updatePalette 已按主题重置默认 ok/err, 这里仅在 CSS 变量可解析时覆盖
    try {
      const cs = getComputedStyle(document.documentElement);
      if (cssColorToRgbInto(cs.getPropertyValue('--ok-text'), this.palette.ok)) { /* ok */ }
      if (cssColorToRgbInto(cs.getPropertyValue('--err-text'), this.palette.err)) { /* ok */ }
    } catch (e) { /* keep theme defaults */ }
    this.frame.errColor = this.palette.err;
  }

  _setupObservers() {
    this._disconnectObservers();
    this.settingsModal = document.getElementById('settingsModal');
    this.settingsCard = this.settingsModal ? this.settingsModal.querySelector('.modal') : null;
    const sel = '.modal-mask, .detail-drawer, .drawer-mask, #colManager, #cellCtxMenu, #wsCtxMenu';
    let found = [];
    try { found = document.querySelectorAll(sel); } catch (e) { found = []; }
    this.overlayNodes = [];
    for (let i = 0; i < found.length; i += 1) {
      if (found[i]) this.overlayNodes.push(found[i]);
    }
    if (this.settingsModal && !this.overlayNodes.includes(this.settingsModal)) this.overlayNodes.push(this.settingsModal);
    if (typeof MutationObserver === 'function') {
      this.overlayObserver = new MutationObserver(this._onOverlayMutationBound);
      for (let i = 0; i < this.overlayNodes.length; i += 1) {
        this.overlayObserver.observe(this.overlayNodes[i], { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
      }
      this.themeObserver = new MutationObserver(this._onThemeMutationBound);
      this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    }
    this._observersAttached = true;
  }

  _disconnectObservers() {
    if (this.overlayObserver) { this.overlayObserver.disconnect(); this.overlayObserver = null; }
    if (this.themeObserver) { this.themeObserver.disconnect(); this.themeObserver = null; }
    this._observersAttached = false;
  }

  _addDomListeners() {
    if (this._listenersAttached) return;
    document.addEventListener('visibilitychange', this._onVisibilityBound, false);
    window.addEventListener('resize', this._onResizeBound, { passive: true });
    window.addEventListener('blur', this._onWindowBlurBound, false);
    document.addEventListener('pointermove', this._onPointerMoveBound, { passive: true });
    document.addEventListener('scroll', this._onScrollBound, { capture: true, passive: true });
    window.addEventListener('wheel', this._onScrollBound, { passive: true });
    this._listenersAttached = true;
  }

  _removeDomListeners() {
    if (!this._listenersAttached) return;
    document.removeEventListener('visibilitychange', this._onVisibilityBound, false);
    window.removeEventListener('resize', this._onResizeBound);
    window.removeEventListener('blur', this._onWindowBlurBound, false);
    document.removeEventListener('pointermove', this._onPointerMoveBound);
    document.removeEventListener('scroll', this._onScrollBound, true);
    window.removeEventListener('wheel', this._onScrollBound);
    this._listenersAttached = false;
  }

  _onVisibility() {
    if (this.state === S_OFF) return;
    if (document.hidden) {
      this.pacer.stop();
      this._clearHoverTarget();
      return;
    }
    if (this.state === S_ACTIVE || this._hasEffectWork()) {
      if (!this.renderer || this.renderer.lost) return;
      this.state = S_ACTIVE;
      if (!this.pacer.running) this.pacer.start();
    }
  }

  _onResize() {
    if (this.state === S_OFF) return;
    this._applyResize();
  }

  _onWindowBlur() {
    if (this.state === S_OFF) return;
    this._fadeHover();
  }

  _onThemeMutation() {
    this._refreshPalette();
  }

  _onOverlayMutation() {
    if (this.state === S_OFF) return;
    this._scanOverlays(false);
  }

  _isSettingsOpen() {
    return !!(this.settingsModal && this.settingsModal.classList.contains('open'));
  }

  _scanOverlays(initial) {
    let any = false;
    for (let i = 0; i < this.overlayNodes.length; i += 1) {
      const node = this.overlayNodes[i];
      if (!node) continue;
      const cl = node.classList;
      let open = false;
      if (cl.contains('modal-mask') || cl.contains('detail-drawer') || cl.contains('drawer-mask')) {
        open = cl.contains('open');
      } else {
        open = !node.hidden && (cl.contains('ctx-menu') || cl.contains('col-manager') || cl.contains('open') || cl.contains('show'));
      }
      if (open) { any = true; break; }
    }
    const was = this.overlayOpen;
    this.overlayOpen = any;
    if (initial) return;
    if (any === was) return;
    if (any) {
      if (this.previewMode && this._isSettingsOpen()) {
        this._clearHoverTarget();
      } else {
        this.previewMode = false;
        this._setCanvasZ(35);
        this._clearHoverTarget();
        this._beginFadeOut();
      }
    } else {
      this.previewMode = false;
      this._setCanvasZ(35);
      if (this.fadeTarget < 1) {
        this.fade = 1;
        this.fadeTarget = 1;
      }
      this._clearHoverTarget();
    }
  }

  _setCanvasZ(z) {
    if (!this.canvas) return;
    const s = String(z);
    if (this.canvas.style.zIndex !== s) this.canvas.style.zIndex = s;
    if (z >= 75) this.canvas.classList.add('overdrive-preview');
    else this.canvas.classList.remove('overdrive-preview');
  }

  _onContextLost() {
    this.pacer.stop();
    this._clearHoverTarget();
  }

  _onContextRestored(ok) {
    if (this.state === S_OFF || !ok || !this.renderer) return;
    this._refreshPalette();
    this._applyResize();
    this.pool.fullDirty = true;
    if (this._hasEffectWork()) {
      this.state = S_ACTIVE;
      if (!this.pacer.running) this.pacer.start();
    }
  }

  // ---------- 对外触发 ----------

  emit(kind, domEl, opts) {
    if (this.state === S_OFF || this.destroyed || !this.renderer || this.renderer.lost) return false;
    if (this.cfg.mode === 'off') return false;
    if (!domEl && kind !== 'theme') return false;
    if (this.overlayOpen && !this._isSettingsOpen()) return false;
    if (document.hidden) return false;

    let ek = 0;
    let variant = 0;
    if (kind === 'fire') ek = K_FIRE;
    else if (kind === 'splash') {
      const v = (opts && opts.variant) || this.cfg.splashVariant;
      if (v === 'water') { ek = K_WATER; variant = 1; } else { ek = K_CRYO; variant = 0; }
    } else if (kind === 'pulse') ek = K_PULSE;
    else if (kind === 'charge') ek = K_CHARGE;
    else if (kind === 'theme') ek = K_THEME;
    else return false;
    if (ek === K_THEME) this._refreshPalette();

    const threshold = ek === K_CHARGE ? 0.08 : 0.22;
    for (let i = 0; i < this.emitters.length; i += 1) {
      const em = this.emitters[i];
      if (!em.active || em.kind !== ek) continue;
      if ((ek === K_WATER || ek === K_CRYO) && em.variant !== variant) continue;
      if (this.simTime - em.start < threshold) return true;
    }

    // 触觉与 emit 同帧同步调用
    if (kind === 'fire') Haptics.triggerHaptic('fire');
    else if (kind === 'splash') Haptics.triggerHaptic('splash');
    else if (kind === 'theme') Haptics.triggerHaptic('splash');
    else Haptics.triggerHaptic('pulse');

    const slot = this._findEmitterSlot();
    const em = slot;
    em.active = true;
    em.kind = ek;
    em.variant = variant;
    em.start = this.simTime;
    em.seed = this.pool.rand() * 100;
    em.gain = clamp(0.65 + (this.cfg.intensity / 100) * 0.65, 0.55, 1.4) * (MODE_GAIN[this.cfg.mode] || 1);
    em.tot[0] = 0; em.tot[1] = 0; em.tot[2] = 0; em.tot[3] = 0;
    em.cnt[0] = 0; em.cnt[1] = 0; em.cnt[2] = 0; em.cnt[3] = 0;
    em.delay[0] = 0; em.delay[1] = 0; em.delay[2] = 0; em.delay[3] = 0;
    em.win[0] = 0.5; em.win[1] = 0.5; em.win[2] = 0.5; em.win[3] = 0.5;
    em.x = 0; em.y = 0; em.w = 0; em.h = 0; em.cx = this.vw * 0.5; em.cy = this.vh * 0.5;
    em.radius = 90; em.aspect = 1; em.end = this.simTime + 2.4;

    em.perim = 0; em.px0 = 0; em.py0 = 0; em.pw = 0; em.ph = 0;
    em.headerH = 34; em.rowH = 34; em.scanSpeed = 1.05;
    em.shatterAt = -1; em.shatterDone = true;

    const kindStr = (opts && typeof opts.kind === 'string') ? opts.kind : '';
    const pal = this.palette;
    const accent = pal.accent;
    const ok = pal.ok;
    const err = pal.err;
    const cryo = pal.cryo;
    const water = pal.water;
    const lightMode = this.cfg.mode === 'light';
    const durMul = this._durMul();

    if (ek === K_FIRE) {
      // 轻量成功反馈: 贴合卡片边框的细彗星(accent+ok) + 周长向外微光 (vivid 再加一道极淡细外扩波)
      this._resolveTableRect(kindStr, domEl, 0, this.structRect, false);
      const R = this.structRect;
      em.x = R.left; em.w = R.width; em.y = R.top; em.h = R.height;
      em.cx = R.left + R.width * 0.5; em.cy = R.top + R.height * 0.5;
      em.perim = 1;
      em.px0 = R.left; em.py0 = R.top; em.pw = R.width; em.ph = R.height;
      em.tot[0] = lightMode ? 10 : Math.max(12, Math.round(22 * this._densityMul()));
      em.delay[0] = 0.04; em.win[0] = 0.12;
      em.end = em.start + 0.92 * durMul;

      const comets = lightMode ? 1 : (this.cfg.mode === 'vivid' ? 3 : 2);
      this._addStruct(0, R.left, R.top, R.width, R.height, 0.72, accent[0], accent[1], accent[2],
        ok[0], ok[1], ok[2], comets, 1.38, 1.7, 0, 32);
      if (this.cfg.mode === 'vivid') {
        this._addStruct(1, R.left, R.top, R.width, R.height, 0.5, accent[0], accent[1], accent[2],
          ok[0], ok[1], ok[2], 1, 0.45, 0, 26, 38);
      }
    } else if (ek === K_WATER) {
      // 失败-水花: 外沿细浪(mode 4, light 跳过) + 珊瑚/红细冲击波(mode 1) + 四边向外细水滴
      this._resolveTableRect(kindStr, domEl, 1, this.structRect, false);
      const R = this.structRect;
      let cx = R.left + R.width * 0.5;
      if (opts && Number.isFinite(opts.x)) cx = clamp(opts.x, R.left, R.right);
      em.cx = cx; em.cy = R.top + R.height * 0.5;
      em.w = R.width; em.h = R.height;
      em.perim = 1;
      em.px0 = R.left; em.py0 = R.top; em.pw = R.width; em.ph = R.height;
      em.tot[3] = lightMode ? 14 : Math.max(16, Math.round(52 * this._densityMul()));
      em.delay[3] = 0; em.win[3] = 0.22;
      em.end = em.start + 1.35 * durMul;

      const uOrig = clamp((cx - R.left) / Math.max(1, R.width), 0.1, 0.9);
      if (!lightMode) {
        const wr = water[0] * 0.62 + err[0] * 0.38;
        const wg = water[1] * 0.82 + err[1] * 0.18;
        const wb = water[2] * 0.82 + err[2] * 0.18;
        const cr2 = err[0] * 0.75 + water[0] * 0.25;
        const cg2 = err[1] * 0.55 + water[1] * 0.45;
        const cb2 = err[2] * 0.55 + water[2] * 0.45;
        this._addStruct(4, R.left, R.top, R.width, R.height, 1.15, wr, wg, wb,
          cr2, cg2, cb2, uOrig, 34, 26, 0, 48);
      }
      this._addStruct(1, R.left, R.top, R.width, R.height, lightMode ? 0.5 : 0.55,
        err[0], err[1], err[2], water[0], water[1], water[2], 1, 0.45, 0, 28, 40);
    } else if (ek === K_CRYO) {
      // 失败-液氮: 边框外沿急冻结晶(mode 3, light 跳过) + 细红波 + 四边向外小冰晶
      this._resolveTableRect(kindStr, domEl, 1, this.structRect, false);
      const R = this.structRect;
      this._measureRows(this.structWrap, R);
      em.cx = R.left + R.width * 0.5; em.cy = R.top + R.height * 0.5;
      em.w = R.width; em.h = R.height;
      em.perim = 1;
      em.px0 = R.left; em.py0 = R.top; em.pw = R.width; em.ph = R.height;
      em.tot[3] = lightMode ? 12 : Math.max(16, Math.round(36 * this._densityMul()));
      em.delay[3] = 0; em.win[3] = 0.25;
      em.shatterAt = -1; em.shatterDone = true;
      em.end = em.start + 1.4 * durMul;

      const maxSpike = 20 + 14 * (clamp(this.cfg.intensity, 0, 100) / 100);
      if (!lightMode) {
        const cr1 = cryo[0] * 0.24 + err[0] * 0.76;
        const cg1 = cryo[1] * 0.24 + err[1] * 0.76;
        const cb1 = cryo[2] * 0.24 + err[2] * 0.76;
        this._addStruct(3, R.left, R.top, R.width, R.height, 1.25, cr1, cg1, cb1,
          cryo[0] * 0.55 + err[0] * 0.45, cryo[1] * 0.55 + err[1] * 0.45, cryo[2] * 0.55 + err[2] * 0.45,
          1, em.rowH, 0.8, maxSpike, 44);
      }
      this._addStruct(1, R.left, R.top, R.width, R.height, lightMode ? 0.5 : 0.55,
        err[0], err[1], err[2], cryo[0], cryo[1], cryo[2], 1, 0.45, 0, 28, 40);
    } else if (ek === K_PULSE) {
      // 空结果: 单道贴边细掠光(mode 5), 零粒子, 极短寿命
      this._resolveTableRect(kindStr, domEl, 0, this.structRect, false);
      const R = this.structRect;
      em.cx = R.left + R.width * 0.5; em.cy = R.top + R.height * 0.5;
      em.w = R.width; em.h = R.height;
      em.end = em.start + 0.62 * durMul + 0.05;
      this._addStruct(5, R.left, R.top, R.width, R.height, 0.62,
        accent[0], accent[1], accent[2], 1, 1, 1, 1, 0, 0, 0, 24);
    } else if (ek === K_CHARGE) {
      // 点击充能兜底: 仅 1 颗细彗星 0.35s, 无外扩波, 无粒子
      this._resolveTableRect(kindStr, domEl, 2, this.structRect, false);
      const R = this.structRect;
      em.cx = R.left + R.width * 0.5; em.cy = R.top + R.height * 0.5;
      em.w = R.width; em.h = R.height;
      em.end = em.start + 0.35 * durMul + 0.05;
      const s = this._addStruct(0, R.left, R.top, R.width, R.height, 0.35,
        accent[0], accent[1], accent[2], ok[0], ok[1], ok[2], 1, 1.45, 1.4, 0, 24);
      if (s) s.gain *= 0.65;
    } else if (ek === K_THEME) {
      // 主题切换兜底: domEl 附近小范围微光 + 极细单彗星一圈
      let hasEl = domEl && domEl.nodeType === 1 && readRect(domEl, this.structRect);
      if (!hasEl) this._resolveTableRect(kindStr, domEl, 2, this.structRect, false);
      const R = this.structRect;
      em.cx = R.left + R.width * 0.5; em.cy = R.top + R.height * 0.5;
      em.w = R.width; em.h = R.height;
      em.radius = 40; em.aspect = 1;
      em.perim = 1;
      em.px0 = R.left; em.py0 = R.top; em.pw = R.width; em.ph = R.height;
      em.tot[3] = 16;
      em.delay[3] = 0; em.win[3] = 0.12;
      em.end = em.start + 0.6 * durMul;
      const s = this._addStruct(0, R.left, R.top, R.width, R.height, 0.45,
        accent[0], accent[1], accent[2], ok[0], ok[1], ok[2], 1, 1.45, 1.2, 0, 24);
      if (s) s.gain *= 0.75;
    }

    if (this._isSettingsOpen()) {
      this.previewMode = true;
      this.previewStart = this.simTime;
      this._setCanvasZ(75);
    }

    this.fadeTarget = 1;
    if (this.fade < 1) this.fade = 1;
    this._wake();
    return true;
  }

  preview(point) {
    if (this.state === S_OFF || !this.renderer || this.renderer.lost) return false;
    if (this.overlayOpen && !this._isSettingsOpen()) return false;
    if (!this._isSettingsOpen()) return false;
    this._refreshPalette();
    this.previewMode = true;
    this.previewStart = this.simTime;
    this._setCanvasZ(75);
    let el = this.settingsCard;
    if (!el) el = this.settingsModal;
    if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      return this.emit('fire', el, { x: point.x, y: point.y });
    }
    return this.emit('fire', el, null);
  }

  _wake() {
    if (this.state === S_OFF || !this.renderer || this.renderer.lost) return;
    if (this.state !== S_ACTIVE) this.state = S_ACTIVE;
    if (!this.pacer.running && !document.hidden) this.pacer.start();
  }

  _densityMul() {
    const mode = MODE_DENSITY[this.cfg.mode];
    const d = (mode === undefined ? 1 : mode) * (clamp(this.cfg.intensity, 0, 100) / 60);
    return clamp(d, 0.25, 1.8);
  }

  // intensity 对结构体寿命的真实缩放: intensity=60 standard 时约为 1.0, 范围约 0.45~1.44
  _durMul() {
    const m = clamp(0.55 + (this.cfg.intensity / 100) * 0.75, 0.6, 1.25);
    return m * (this.cfg.mode === 'light' ? 0.75 : (this.cfg.mode === 'vivid' ? 1.15 : 1));
  }

  _applyFireCounts(em) {
    const d = this._densityMul();
    em.tot[0] = Math.max(12, Math.round(26 * d));
    em.tot[1] = 0;
    em.tot[2] = 0;
    em.tot[3] = 0;
  }

  _findEmitterSlot() {
    let oldest = this.emitters[0];
    for (let i = 0; i < this.emitters.length; i += 1) {
      const em = this.emitters[i];
      if (!em.active) return em;
      if (em.start < oldest.start) oldest = em;
    }
    return oldest;
  }

  _findRingSlot() {
    let oldest = this.rings[0];
    for (let i = 0; i < this.rings.length; i += 1) {
      const r = this.rings[i];
      if (!r.active) return r;
      if (r.birth < oldest.birth) oldest = r;
    }
    return oldest;
  }

  _findCrownSlot() {
    let oldest = this.crowns[0];
    for (let i = 0; i < this.crowns.length; i += 1) {
      const c = this.crowns[i];
      if (!c.active) return c;
      if (c.birth < oldest.birth) oldest = c;
    }
    return oldest;
  }

  _addRing(x, y, maxR, aspect, birth, life, thickness, r, g, b, alpha, seed) {
    const slot = this._findRingSlot();
    slot.active = true;
    slot.x = x; slot.y = y; slot.maxR = maxR; slot.aspect = aspect;
    slot.birth = birth; slot.life = life; slot.thickness = thickness;
    slot.r = r; slot.g = g; slot.b = b; slot.alpha = alpha; slot.seed = seed;
  }

  _addCrown(x, y, radius, aspectY, birth, life, r, g, b, alpha, seed, spike) {
    const slot = this._findCrownSlot();
    slot.active = true;
    slot.x = x; slot.y = y; slot.radius = radius; slot.aspectY = aspectY;
    slot.birth = birth; slot.life = life; slot.r = r; slot.g = g; slot.b = b;
    slot.alpha = alpha; slot.seed = seed; slot.spike = spike;
  }

  // 解析目标结果卡片矩形(.result-card 外框), 弹窗打开时优先取设置弹窗卡片
  _resolveTableRect(kindStr, domEl, pad, out, allowWrap) {
    this.structWrap = null;
    let el = null;
    const inSettings = this._isSettingsOpen();
    const usePad = inSettings ? Math.max(pad, 2) : pad;

    if (inSettings && this.settingsCard && readRect(this.settingsCard, out)) {
      el = this.settingsCard;
    } else {
      let zk = 'find';
      if (kindStr === 'agg' || kindStr === 'aggResult') zk = 'agg';
      else if (kindStr === 'distinct' || kindStr === 'top' || kindStr === 'statsResult') zk = 'distinct';
      const zone = zoneElement(zk);
      let fallback = null;
      let wrap = allowWrap && zone && zone.querySelector ? zone.querySelector('.table-wrap') : null;
      if (zone && zone.nodeType === 1 && readRect(zone, out)) {
        el = zone;
        fallback = zone;
      } else if (domEl && domEl.nodeType === 1 && readRect(domEl, out)) {
        el = domEl;
        fallback = domEl;
      } else if (wrap && readRect(wrap, out)) {
        el = wrap;
        fallback = wrap;
      }
      if (el && (out.width < 40 || out.height < 24)) {
        el = fallback;
      }
    }

    if (el) {
      out.left -= usePad; out.top -= usePad;
      out.right += usePad; out.bottom += usePad;
    } else {
      out.left = this.vw * 0.5 - Math.min(this.vw * 0.32, 380);
      out.right = this.vw * 0.5 + Math.min(this.vw * 0.32, 380);
      out.top = this.vh * 0.5 - Math.min(this.vh * 0.22, 170);
      out.bottom = this.vh * 0.5 + Math.min(this.vh * 0.22, 170);
    }
    // 最小尺寸下限放宽(宽 160, 高 64), 避免小结果框强行撑大框住邻近 UI
    if (out.right - out.left < 160) {
      const cx = (out.left + out.right) * 0.5;
      out.left = cx - 80; out.right = cx + 80;
    }
    if (out.bottom - out.top < 64) {
      const cy = (out.top + out.bottom) * 0.5;
      out.top = cy - 32; out.bottom = cy + 32;
    }
    out.left = clamp(out.left, 8, Math.max(8, this.vw - 168));
    out.top = clamp(out.top, 8, Math.max(8, this.vh - 72));
    out.right = Math.min(this.vw - 8, out.right);
    out.bottom = Math.min(this.vh - 8, out.bottom);
    out.width = out.right - out.left;
    out.height = out.bottom - out.top;

    if (el && el.classList && el.classList.contains('table-wrap')) this.structWrap = el;
    else if (el && el.querySelector) this.structWrap = el.querySelector('.table-wrap');
    return el;
  }

  _measureRows(wrap, R) {
    let headerH = 34;
    let rowH = 34;
    if (wrap && wrap.querySelector) {
      const thead = wrap.querySelector('thead');
      if (thead && thead.offsetHeight > 0) headerH = thead.offsetHeight;
      const tr = wrap.querySelector('tbody tr[data-doc-idx]') || wrap.querySelector('tbody tr');
      if (tr && tr.offsetHeight > 0) rowH = tr.offsetHeight;
    }
    this._rowHeaderH = clamp(headerH, 0, R.height * 0.45);
    this._rowHeight = clamp(rowH, 14, 80);
  }

  _findStructSlot() {
    let oldest = this.structures[0];
    for (let i = 0; i < this.structures.length; i += 1) {
      const s = this.structures[i];
      if (!s.active || this.simTime >= s.birth + s.life) { s.active = false; return s; }
      if (s.birth < oldest.birth) oldest = s;
    }
    return oldest;
  }

  _addStruct(mode, x, y, w, h, life, r1, g1, b1, r2, g2, b2, p1, p2, p3, p4, margin, delaySec) {
    const s = this._findStructSlot();
    const durScale = this._durMul();
    s.active = true; s.mode = mode;
    s.x = x; s.y = y; s.w = w; s.h = h;
    s.birth = this.simTime + (delaySec || 0);
    s.life = Math.max(0.18, life * durScale);
    s.durScale = durScale;
    s.seed = this.pool.rand() * 10;
    s.gain = clamp(0.65 + (this.cfg.intensity / 100) * 0.65, 0.55, 1.4) * (MODE_GAIN[this.cfg.mode] || 1);
    s.r1 = r1; s.g1 = g1; s.b1 = b1; s.r2 = r2; s.g2 = g2; s.b2 = b2;
    s.p1 = p1; s.p2 = p2; s.p3 = p3; s.p4 = p4;
    s.margin = margin;
    return s;
  }


  _beginFadeOut() {
    this._clearEmitterState();
    for (let i = 0; i < this.rings.length; i += 1) this.rings[i].active = false;
    for (let i = 0; i < this.crowns.length; i += 1) this.crowns[i].active = false;
    this._clearHoverTarget();
    this.fadeTarget = 0;
    this.previewMode = false;
    this._setCanvasZ(35);
    if (this.state !== S_OFF && this.renderer && !this.renderer.lost) {
      this.state = S_ACTIVE;
      if (!this.pacer.running && !document.hidden) this.pacer.start();
    }
  }

  _hardClearEffects() {
    this.pool.clear();
    this._clearEmitterState();
    for (let i = 0; i < this.rings.length; i += 1) this.rings[i].active = false;
    for (let i = 0; i < this.crowns.length; i += 1) this.crowns[i].active = false;
    this.fade = 1;
    this.fadeTarget = 1;
  }

  _clearEmitterState() {
    for (let i = 0; i < this.emitters.length; i += 1) {
      const em = this.emitters[i];
      em.active = false;
      em.cnt[0] = 0; em.cnt[1] = 0; em.cnt[2] = 0; em.cnt[3] = 0;
    }
    for (let i = 0; i < this.structures.length; i += 1) this.structures[i].active = false;
  }

  // ---------- 悬停光子扫描 ----------

  _onPointerMove(e) {
    if (this.state === S_OFF || this.destroyed) return;
    const h = this.hover;
    if (this.overlayOpen || !this.cfg.hoverEnabled) {
      if (h.hasTarget) this._fadeHover();
      return;
    }
    const t = e.target;
    let row = null;
    if (t && t.closest) row = t.closest('tr[data-doc-idx]');
    let wrap = null;
    if (row) {
      wrap = row.closest('.table-wrap');
      if (!wrap) row = null;
    }
    if (!row) {
      if (h.hasTarget) this._fadeHover();
      return;
    }
    if (h.target !== row) {
      h.snapNext = !h.hasTarget || h.alpha < 0.01;
      h.target = row;
      h.wrap = wrap;
      h.thead = wrap ? wrap.querySelector('thead') : null;
      h.hasTarget = true;
      h.alphaTarget = 1;
      h.lastMove = this.simTime;
    } else {
      h.lastMove = this.simTime;
      if (h.alphaTarget < 1) h.alphaTarget = 1;
      if (!h.hasTarget) h.hasTarget = true;
    }
    this.fadeTarget = 1;
    this._wake();
  }

  _onScroll() {
    if (this.state === S_OFF || this.destroyed) return;
    const h = this.hover;
    if (!h.hasTarget) return;
    if (this.overlayOpen || !this.cfg.hoverEnabled) {
      this._fadeHover();
      return;
    }
    if (!this.pacer.running && !document.hidden) {
      this.state = S_ACTIVE;
      this.pacer.start();
    }
  }

  _fadeHover() {
    const h = this.hover;
    if (!h.hasTarget && h.alpha <= 0.001) return;
    h.alphaTarget = 0;
    h.lastMove = -999;
    if (this.state !== S_OFF && !this.pacer.running && !document.hidden) {
      this.state = S_ACTIVE;
      this.pacer.start();
    }
  }

  _clearHoverTarget() {
    const h = this.hover;
    h.target = null; h.wrap = null; h.thead = null; h.headerH = 0;
    h.hasTarget = false; h.alpha = 0; h.alphaTarget = 0; h.snapNext = false;
    h.vx = 0; h.vy = 0; h.vw = 0; h.vh = 0;
  }

  _updateHover(dt) {
    const h = this.hover;
    const blocking = this.overlayOpen || !this.cfg.hoverEnabled;
    if (blocking) {
      if (h.hasTarget) this._clearHoverTarget();
      return;
    }
    if (h.hasTarget) {
      const row = h.target;
      const wrap = h.wrap;
      if (!row || !row.isConnected || !wrap || !wrap.isConnected) {
        this._clearHoverTarget();
        return;
      }
      if (h.thead) h.headerH = h.thead.offsetHeight || 0;
      const okR = readRect(row, this.rowRect);
      const okW = readRect(wrap, this.wrapRect);
      if (okR && okW && clipRowRect(this.rowRect, this.wrapRect, this.clipRect, h.headerH, 0)) {
        const tx = this.clipRect.left; const ty = this.clipRect.top;
        const tw = this.clipRect.width; const th = this.clipRect.height;
        if (Math.abs(tx - h.tx) > 0.6 || Math.abs(ty - h.ty) > 0.6 || Math.abs(tw - h.tw) > 0.6 || Math.abs(th - h.th) > 0.6) {
          h.lastMove = this.simTime;
        }
        h.tx = tx; h.ty = ty; h.tw = tw; h.th = th;
        if (h.snapNext) {
          h.x = tx; h.y = ty; h.w = tw; h.h = th;
          h.vx = 0; h.vy = 0; h.vw = 0; h.vh = 0;
          h.snapNext = false;
        }
      } else {
        h.alphaTarget = 0;
      }
      if (h.lastMove > -900 && this.simTime - h.lastMove > 0.18) h.alphaTarget = 0;

      const step = clamp(dt, 0.001, 0.033);
      const k = 520;
      const c = 34;
      h.vx += ((h.tx - h.x) * k - h.vx * c) * step;
      h.x += h.vx * step;
      h.vy += ((h.ty - h.y) * k - h.vy * c) * step;
      h.y += h.vy * step;
      h.vw += ((h.tw - h.w) * k - h.vw * c) * step;
      h.w += h.vw * step;
      h.vh += ((h.th - h.h) * k - h.vh * c) * step;
      h.h += h.vh * step;

      const rate = h.alphaTarget > 0 ? 22 : 14;
      const t = 1 - Math.exp(-clamp(dt, 0.001, 0.05) * rate);
      h.alpha += (h.alphaTarget - h.alpha) * t;
      if (h.alphaTarget <= 0 && h.alpha < 0.002) {
        this._clearHoverTarget();
      }
    }
  }

  // ---------- 模拟 / 发射 ----------

  _hasEffectWork() {
    if (this.pool.count > 0) return true;
    for (let i = 0; i < this.emitters.length; i += 1) if (this.emitters[i].active) return true;
    for (let i = 0; i < this.rings.length; i += 1) if (this.rings[i].active) return true;
    for (let i = 0; i < this.crowns.length; i += 1) if (this.crowns[i].active) return true;
    for (let i = 0; i < this.structures.length; i += 1) {
      const s = this.structures[i];
      if (!s.active) continue;
      if (this.simTime >= s.birth + s.life) s.active = false;
      else return true;
    }
    return false;
  }

  _hasWork() {
    const h = this.hover;
    if (h.hasTarget || h.alpha > 0.001) return true;
    if (this.fadeTarget < 1 && this.fade > 0.001) return true;
    return this._hasEffectWork();
  }

  _scheduleEmitters() {
    const pool = this.pool;
    let budget = this.governor.budget.frameSpawn;
    for (let e = 0; e < this.emitters.length; e += 1) {
      const em = this.emitters[e];
      if (!em.active) continue;
      let allDone = true;
      for (let cls = 0; cls < 4; cls += 1) {
        const total = em.tot[cls];
        if (total <= 0) continue;
        let target = 0;
        if (this.simTime >= em.start + em.delay[cls]) {
          const u = em.win[cls] > 0 ? (this.simTime - em.start - em.delay[cls]) / em.win[cls] : 1;
          target = Math.floor(total * clamp(u, 0, 1));
        }
        while (em.cnt[cls] < target && budget > 0) {
          const i = em.cnt[cls];
          em.cnt[cls] = i + 1;
          const birth = em.start + em.delay[cls] + em.win[cls] * ((i + 0.001) / total);
          this._spawnOne(em, cls, birth);
          budget -= 1;
          this.spawnedTotal += 1;
        }
        if (em.cnt[cls] < total) allDone = false;
      }
      if (!em.shatterDone && this.simTime >= em.shatterAt) {
        em.shatterDone = true;
        this._spawnShatter(em);
      }
      if (allDone && this.simTime >= em.end) em.active = false;
      if (budget <= 0) break;
    }
    pool.finalizeDirty();
  }

  // 沿矩形四边顺时针均匀采样, 结果写入临时标量字段(零对象分配)
  // 方向与 structure shader perimU 完全一致: 顶左->右, 右上->下, 底右->左, 左下->上
  _samplePerim(em) {
    const pw = Math.max(1, em.pw);
    const ph = Math.max(1, em.ph);
    const P = 2 * (pw + ph);
    const s = this.pool.rand() * P;
    let x; let y; let nx = 0; let ny = 0;
    if (s < pw) { x = em.px0 + s; y = em.py0; ny = -1; }
    else if (s < pw + ph) { x = em.px0 + pw; y = em.py0 + (s - pw); nx = 1; }
    else if (s < 2 * pw + ph) { x = em.px0 + pw - (s - pw - ph); y = em.py0 + ph; ny = 1; }
    else { x = em.px0; y = em.py0 + ph - (s - 2 * pw - ph); nx = -1; }
    this._spx = x; this._spy = y; this._snx = nx; this._sny = ny;
  }

  // 液氮冰壳在 2.44s 碎裂瞬间的二次内爆飞散(出生时刻严格对齐着色器闪光)
  _spawnShatter(em) {
    const pool = this.pool;
    const dm = this._densityMul();
    const n = Math.min(380, Math.round(220 * dm));
    const birth = em.shatterAt;
    for (let i = 0; i < n; i += 1) {
      const x = em.px0 + pool.rand() * em.pw;
      const y = em.py0 + em.headerH * 0.4 + pool.rand() * (em.ph - em.headerH * 0.4);
      let dx = x - em.cx;
      let dy = y - em.cy;
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      dx /= len; dy /= len;
      const sp = 230 + pool.rand() * 470;
      const isShard = (i % 6) !== 0;
      const mat = isShard ? 6 : 7;
      const intensity = isShard ? (1.35 + pool.rand() * 0.5) * em.gain : (1.0 + pool.rand() * 0.4) * em.gain;
      pool.write(
        x, y,
        dx * sp + (pool.rand() - 0.5) * 80,
        dy * sp * 0.8 - 70 - pool.rand() * 110,
        birth, isShard ? 0.95 + pool.rand() * 0.6 : 0.55 + pool.rand() * 0.4,
        isShard ? 4.8 + pool.rand() * 6.8 : 3.4 + pool.rand() * 3.6,
        pool.rand() * 100, mat, intensity, 0.35,
        isShard ? 760 : 320, 0.5, 26, 0.15, 0.0,
      );
      this.spawnedTotal += 1;
    }
  }

  _spawnOne(em, cls, birth) {
    const pool = this.pool;
    const gain = em.gain;
    const seed = pool.rand() * 100;
    let x = 0; let y = 0; let vx = 0; let vy = 0; let life = 1; let size = 10;
    let mat = 0; let intensity = 1; let stretch = 0; let gravity = 0; let drag = 1; let turb = 30;
    let colorMix = 0; let accentMix = 0;

    if (em.kind === K_FIRE) {
      if (cls === 0) {
        // 成功微光: 沿四边周长向外缓慢飘散的细小光点(mat 7, accent + ok)
        this._samplePerim(em);
        const nx = this._snx; const ny = this._sny;
        const spOut = 40 + pool.rand() * 70;
        const tang = (pool.rand() - 0.5) * 30;
        x = this._spx; y = this._spy;
        vx = nx * spOut + (-ny) * tang;
        vy = ny * spOut + nx * tang;
        life = 0.32 + pool.rand() * 0.2;
        size = 2.0 + pool.rand() * 1.5;
        mat = 7;
        intensity = (0.55 + pool.rand() * 0.3) * gain;
        gravity = 20;
        drag = 2.5;
        turb = 8;
        colorMix = 0.5;
        accentMix = 0.9;
      }
    } else if (em.kind === K_WATER) {
      if (cls === 3) {
        // 四边向外细水滴(mat 3), 绝不朝内
        this._samplePerim(em);
        const nx = this._snx; const ny = this._sny;
        const spOut = 80 + pool.rand() * 100;
        const tang = (pool.rand() - 0.5) * 90;
        x = this._spx; y = this._spy;
        vx = nx * spOut + (-ny) * tang;
        vy = ny * spOut + nx * tang - 30;
        life = 0.4 + pool.rand() * 0.25;
        size = 1.8 + pool.rand() * 2.2;
        mat = 3;
        intensity = (0.85 + pool.rand() * 0.3) * gain;
        stretch = 0.18;
        gravity = 320 + pool.rand() * 140;
        drag = 1.4;
        turb = 10;
        colorMix = 0.25;
        accentMix = 0.12;
      }
    } else if (em.kind === K_CRYO) {
      if (cls === 3) {
        // 四边向外飞溅细小冰晶(mat 6), colorMix 供渲染器混入 err 红调色
        this._samplePerim(em);
        const nx = this._snx; const ny = this._sny;
        const spOut = 90 + pool.rand() * 150;
        const tang = (pool.rand() - 0.5) * 100;
        x = this._spx; y = this._spy;
        vx = nx * spOut + (-ny) * tang;
        vy = ny * spOut + nx * tang - 20;
        life = 0.4 + pool.rand() * 0.2;
        size = 2.4 + pool.rand() * 2.6;
        mat = 6;
        intensity = (1.0 + pool.rand() * 0.35) * gain;
        stretch = 0.35;
        gravity = 260 + pool.rand() * 140;
        drag = 1.6;
        turb = 12;
        colorMix = 0.65;
        accentMix = 0.25;
      }
    } else if (em.kind === K_PULSE) {
      // 空结果: 少量极淡上沿微光(默认 tot=0 不发射)
      this._samplePerim(em);
      const nx = this._snx; const ny = this._sny;
      x = this._spx; y = this._spy;
      vx = nx * (20 + pool.rand() * 30);
      vy = ny * (20 + pool.rand() * 30);
      life = 0.35;
      size = 2.0;
      mat = 7;
      intensity = 0.6 * gain;
      gravity = 0;
      drag = 2.5;
      turb = 4;
      colorMix = 0.2;
      accentMix = 0.95;
    } else if (em.kind === K_THEME) {
      // 沿目标小矩形四边向外抛出主题色微光
      this._samplePerim(em);
      const nx = this._snx; const ny = this._sny;
      const spOut = 60 + pool.rand() * 90;
      x = this._spx; y = this._spy;
      vx = nx * spOut + (-ny) * (pool.rand() - 0.5) * 40;
      vy = ny * spOut + nx * (pool.rand() - 0.5) * 40;
      life = 0.32 + pool.rand() * 0.1;
      size = 2.2 + pool.rand() * 1.6;
      mat = 7;
      intensity = (0.8 + pool.rand() * 0.3) * gain;
      gravity = 0;
      drag = 2.2;
      turb = 10;
      colorMix = 0.4;
      accentMix = 1.0;
    }

    pool.write(x, y, vx, vy, birth, life, size, seed, mat, intensity, stretch, gravity, drag, turb, colorMix, accentMix);
  }

  _updatePreviewLifecycle() {
    if (!this.previewMode) return;
    if (!this._isSettingsOpen()) {
      this.previewMode = false;
      this._setCanvasZ(35);
      return;
    }
    if (this.simTime - this.previewStart > 0.35 && !this._hasEffectWork()) {
      this.previewMode = false;
      this._setCanvasZ(35);
    }
  }

  // ---------- 主循环 ----------

  _tick(ts, dt) {
    if (this.destroyed || this.state === S_OFF || !this.renderer || this.renderer.lost) return false;
    if (document.hidden) { this.pacer.stop(); return false; }

    if (this.cfg.frameMode === 'even' && !this.pacer.shouldRenderEven(ts)) {
      this.frameSkips += 1;
      return this._hasWork();
    }

    const rawDt = dt > 0 ? dt : 0;
    const dtSec = Math.min(0.1, rawDt / 1000);
    const dtSim = Math.min(0.05, rawDt / 1000);
    const now = ts || (typeof performance !== 'undefined' ? performance.now() : 0);

    if (rawDt > 0) {
      const prevDprCap = this.governor.budget.dprCap;
      this.governor.record(rawDt, this.pacer.baseline, now);
      if (this.governor.budget.dprCap !== prevDprCap) this._applyResize();
    }
    const gpuMs = this.renderer.consumeGpuMs();
    if (gpuMs >= 0 && rawDt > 0) {
      this.governor.recordGpu(gpuMs, this.pacer.baseline, now, rawDt);
    }

    if (dtSim > 0) this.simTime += dtSim;

    if (this.fadeTarget < 1 && this.fade > 0) {
      this.fade = Math.max(0, this.fade - dtSec * 5.5);
      if (this.fade <= 0.001) {
        this.fade = 0;
        this._hardClearEffects();
      }
    } else if (this.fade < 1) {
      this.fade = Math.min(1, this.fade + dtSec * 6);
    }

    this._updateHover(dtSim);
    this._updatePreviewLifecycle();

    this.pool.prune(this.simTime);
    this.pool.beginDirty();
    this._scheduleEmitters();

    const f = this.frame;
    f.vw = this.vw; f.vh = this.vh; f.simTime = this.simTime;
    f.volScale = this.governor.volScaleNow;
    f.bloomLevels = this.governor.budget.bloomLevels;
    f.bloomStrength = this.palette.bloom;
    f.exposure = this.palette.exposure;
    f.fade = this.fade;
    const h = this.hover;
    f.hoverActive = h.hasTarget && h.alpha > 0.001;
    f.hoverX = h.x; f.hoverY = h.y; f.hoverW = h.w; f.hoverH = h.h;
    f.hoverAlpha = h.alpha; f.hoverSeed = h.seed;
    f.modalOn = 0; f.modalFeather = 6;
    f.modalX = 0; f.modalY = 0; f.modalW = 0; f.modalH = 0;
    if (this.previewMode && this._isSettingsOpen() && this.settingsCard && readRect(this.settingsCard, this.modalRect)) {
      f.modalOn = 1;
      f.modalX = this.modalRect.left;
      f.modalY = this.modalRect.top;
      f.modalW = this.modalRect.width;
      f.modalH = this.modalRect.height;
    }

    const workBeforeRender = this._hasWork();
    f.bloomLevels = workBeforeRender ? this.governor.budget.bloomLevels : 0;
    this.drawCalls = this.renderer.render(this.pool, this.governor, f, this.rings, this.crowns, this.structures);
    this.frameCount += 1;

    this._updatePreviewLifecycle();

    if (!this._hasWork()) {
      if (this.state === S_ACTIVE) this.state = S_IDLE;
      return false;
    }
    this.state = S_ACTIVE;
    return true;
  }

  // ---------- 诊断 ----------

  getDiagnostics() {
    let activeEmitters = 0;
    for (let i = 0; i < this.emitters.length; i += 1) if (this.emitters[i].active) activeEmitters += 1;
    let activeRings = 0;
    for (let i = 0; i < this.rings.length; i += 1) if (this.rings[i].active) activeRings += 1;
    let activeCrowns = 0;
    for (let i = 0; i < this.crowns.length; i += 1) if (this.crowns[i].active) activeCrowns += 1;
    let activeStructures = 0;
    const structureModes = [];
    for (let i = 0; i < this.structures.length; i += 1) {
      if (this.structures[i].active) {
        activeStructures += 1;
        structureModes.push(this.structures[i].mode);
      }
    }
    const r = this.renderer;
    const stateName = this.state === S_ACTIVE ? 'active' : (this.state === S_IDLE ? 'idle' : 'off');
    return {
      state: stateName,
      running: this.pacer.running,
      visible: !document.hidden,
      simTime: Number(this.simTime.toFixed(2)),
      frameCount: this.frameCount,
      frameSkips: this.frameSkips,
      drawCalls: this.drawCalls,
      spawnedTotal: this.spawnedTotal,
      particles: this.pool.count,
      poolCapacity: this.pool.capacity,
      activeEmitters,
      activeRings,
      activeCrowns,
      activeStructures,
      structureModes,
      hover: { target: !!this.hover.target, alpha: Number(this.hover.alpha.toFixed(2)), hasTarget: this.hover.hasTarget },
      previewMode: this.previewMode,
      overlayOpen: this.overlayOpen,
      fade: Number(this.fade.toFixed(2)),
      canvas: this.canvas ? {
        width: this.canvas.width, height: this.canvas.height,
        cssWidth: this.vw, cssHeight: this.vh,
        dpr: this.dpr, effectiveDpr: r ? r.pixelRatio : 1,
        zIndex: this.canvas.style.zIndex,
      } : null,
      webgl2: !!(r && r.gl),
      renderer: r ? {
        info: r.rendererInfo.renderer,
        software: r.rendererInfo.software,
        hdr: r.hdr,
        timerQuery: r.rendererInfo.timerQuery,
        lost: r.lost,
        lostCount: r.lostCount,
        restoredCount: r.restoredCount,
      } : null,
      governor: this.governor.getDiagnostics(),
      pacer: {
        baselineMs: Number(this.pacer.baseline.toFixed(3)),
        medianMs: Number(this.pacer.percentile(0.5).toFixed(3)),
        p95Ms: Number(this.pacer.percentile(0.95).toFixed(3)),
        samples: this.pacer.getStatsCount(),
        divisor: this.pacer.divisor,
        frameMode: this.cfg.frameMode,
        baselineReady: this.baselineReady,
      },
      haptics: Haptics.getHapticsState(),
      config: {
        mode: this.cfg.mode, style: this.cfg.style, intensity: this.cfg.intensity,
        quality: this.cfg.quality, frameMode: this.cfg.frameMode,
        hoverEnabled: this.cfg.hoverEnabled, hapticsEnabled: this.cfg.hapticsEnabled,
        splashVariant: this.cfg.splashVariant, followReducedMotion: this.cfg.followReducedMotion,
      },
    };
  }
}
