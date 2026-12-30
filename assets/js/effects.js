// 查询反馈特效: Canvas 覆盖层 + 轻量粒子/水波引擎, 支持关闭、强度、样式与 reduced-motion

const LS_KEY = 'mqs_fx_settings_v1';
const DEFAULTS = {
  mode: 'standard',          // off | light | standard | vivid
  style: 'auto',             // auto | confetti | burst | ripple | sparkle | data | overdrive
  intensity: 60,             // 0..100
  followReducedMotion: true,
  quality: 'auto',           // auto | high | medium | low
  frameMode: 'native',       // native | even
  hoverEnabled: false,       // Overdrive 行悬停光框(默认关闭)
  hapticsEnabled: false,     // Overdrive 触觉反馈(默认关闭)
  splashVariant: 'cryo',     // cryo | water (Overdrive 错误反馈材质)
};
const MODES = ['off', 'light', 'standard', 'vivid'];
const STYLES = ['auto', 'confetti', 'burst', 'ripple', 'sparkle', 'data', 'overdrive'];
const QUALITIES = ['auto', 'high', 'medium', 'low'];
const FRAME_MODES = ['native', 'even'];
const SPLASH_VARIANTS = ['cryo', 'water'];
const PALETTE = ['#4c9aff', '#22d3ee', '#a78bfa', '#f472b6', '#facc15', '#34d399', '#fb923c'];
const DATA_CHARS = '01{}[]<>$:._=+*#?';

let current = loadSettings();
let canvas = null;
let ctx = null;
let dpr = 1;
let vw = 0;
let vh = 0;
let rafId = 0;
let lastTs = 0;
let particles = [];
let rings = [];
let inited = false;
let classicResizeBound = false;
let classicVisibilityBound = false;
let od = null;
let odLive = false;
let odFailed = false;
let odLoading = null;
let reducedMq = null;
let reducedHandler = null;

function clampNumber(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return Object.assign({}, DEFAULTS);
    const obj = JSON.parse(raw);
    const out = Object.assign({}, DEFAULTS);
    if (obj && typeof obj === 'object') {
      if (MODES.includes(obj.mode)) out.mode = obj.mode;
      if (STYLES.includes(obj.style)) out.style = obj.style;
      out.intensity = clampNumber(obj.intensity, 0, 100, DEFAULTS.intensity);
      if (typeof obj.followReducedMotion === 'boolean') out.followReducedMotion = obj.followReducedMotion;
      if (QUALITIES.includes(obj.quality)) out.quality = obj.quality;
      if (FRAME_MODES.includes(obj.frameMode)) out.frameMode = obj.frameMode;
      if (typeof obj.hoverEnabled === 'boolean') out.hoverEnabled = obj.hoverEnabled;
      if (typeof obj.hapticsEnabled === 'boolean') out.hapticsEnabled = obj.hapticsEnabled;
      if (SPLASH_VARIANTS.includes(obj.splashVariant)) out.splashVariant = obj.splashVariant;
    }
    return out;
  } catch (e) {
    return Object.assign({}, DEFAULTS);
  }
}

export function getFxSettings() {
  return Object.assign({}, current);
}

export function saveFxSettings(next) {
  const prevMode = current.mode;
  const prevStyle = current.style;
  const merged = Object.assign({}, current, next || {});
  if (!MODES.includes(merged.mode)) merged.mode = DEFAULTS.mode;
  if (!STYLES.includes(merged.style)) merged.style = DEFAULTS.style;
  merged.intensity = clampNumber(merged.intensity, 0, 100, DEFAULTS.intensity);
  merged.followReducedMotion = !!merged.followReducedMotion;
  if (!QUALITIES.includes(merged.quality)) merged.quality = DEFAULTS.quality;
  if (!FRAME_MODES.includes(merged.frameMode)) merged.frameMode = DEFAULTS.frameMode;
  merged.hoverEnabled = typeof merged.hoverEnabled === 'boolean' ? merged.hoverEnabled : false;
  merged.hapticsEnabled = !!merged.hapticsEnabled;
  if (!SPLASH_VARIANTS.includes(merged.splashVariant)) merged.splashVariant = DEFAULTS.splashVariant;
  current = merged;
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(current));
  } catch (e) { /* ignore */ }
  if (current.mode === 'off') {
    hideClassicCanvas();
    teardownOverdrive();
    return getFxSettings();
  }
  if (current.style === 'overdrive') {
    if (prevStyle !== 'overdrive' || prevMode === 'off') hideClassicCanvas();
    syncOverdrive();
  } else {
    const wasOverdrive = prevStyle === 'overdrive';
    teardownOverdrive();
    if (wasOverdrive) hideClassicCanvas();
  }
  return getFxSettings();
}

function prefersReduced() {
  try {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (e) {
    return false;
  }
}

function reducedBlocked() {
  return current.mode === 'off' || (current.followReducedMotion && prefersReduced());
}

function ensureCanvas() {
  if (canvas && ctx) {
    canvas.classList.add('active');
    return true;
  }
  canvas = document.getElementById('fxCanvas');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'fxCanvas';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
  }
  ctx = canvas.getContext('2d');
  if (!ctx) return false;
  canvas.classList.add('active');
  resizeCanvas();
  if (!classicResizeBound) {
    window.addEventListener('resize', resizeCanvas);
    classicResizeBound = true;
  }
  if (!classicVisibilityBound) {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearAll();
    });
    classicVisibilityBound = true;
  }
  return true;
}

function hideClassicCanvas() {
  particles = [];
  rings = [];
  stopLoop();
  if (ctx) {
    try { ctx.clearRect(0, 0, vw, vh); } catch (e) { /* ignore */ }
  }
  const c = canvas || document.getElementById('fxCanvas');
  if (c) c.classList.remove('active');
}

function resizeCanvas() {
  if (!canvas || !ctx) return;
  dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  vw = window.innerWidth || 1280;
  vh = window.innerHeight || 800;
  canvas.width = Math.max(1, Math.round(vw * dpr));
  canvas.height = Math.max(1, Math.round(vh * dpr));
  canvas.style.width = vw + 'px';
  canvas.style.height = vh + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function accentColor() {
  try {
    const c = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    if (c) return c;
  } catch (e) { /* ignore */ }
  return '#4c9aff';
}

function palette() {
  return [accentColor()].concat(PALETTE);
}

function scaleFactor() {
  const modeBase = { light: 0.45, standard: 1, vivid: 1.65, off: 0 }[current.mode] || 1;
  const user = Math.max(0.2, Math.min(1.8, current.intensity / 60));
  return modeBase * user;
}

function setCanvasTarget(point) {
  if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
    return { x: point.x, y: point.y };
  }
  const btn = document.getElementById('btnRun');
  if (btn && btn.getBoundingClientRect) {
    const r = btn.getBoundingClientRect();
    if (r.width > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return { x: vw * 0.72, y: vh * 0.55 };
}

export function centerOf(el) {
  if (el && el.getBoundingClientRect) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return null;
}

function randomBetween(a, b) {
  return a + Math.random() * (b - a);
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function addRing(x, y, opts = {}) {
  rings.push({
    x,
    y,
    r: opts.r || 4,
    maxR: opts.maxR || 64,
    life: opts.life || 480,
    age: -(opts.delay || 0),
    width: opts.width || 2.4,
    color: opts.color || accentColor(),
  });
}

function addParticle(p) {
  particles.push(Object.assign({
    x: 0, y: 0, vx: 0, vy: 0, gravity: 0.08, drag: 0.992,
    life: 1000, maxLife: 1000, size: 4, color: '#4c9aff',
    shape: 'dot', rot: 0, vr: 0, text: '', w: 5, h: 10,
  }, p));
}

function spawnClickRipple(point, factor) {
  const p = setCanvasTarget(point);
  const count = current.mode === 'vivid' ? 2 : 1;
  for (let i = 0; i < count; i += 1) {
    addRing(p.x, p.y, {
      r: 3,
      maxR: (i === 0 ? 28 : 36) * Math.max(0.8, Math.min(1.2, factor)),
      life: 340,
      width: 1.8,
      delay: i * 40,
      color: accentColor(),
    });
  }
}

function spawnConfetti(x, y, factor, countBase) {
  const count = Math.round(countBase * factor);
  const pal = palette();
  for (let i = 0; i < count; i += 1) {
    const angle = randomBetween(-Math.PI * 0.92, -Math.PI * 0.08);
    const speed = randomBetween(3.4, 9.5) * Math.min(1.4, Math.max(0.75, factor));
    addParticle({
      x: x + randomBetween(-8, 8),
      y: y + randomBetween(-4, 4),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 1.8,
      gravity: 0.17,
      drag: 0.991,
      life: randomBetween(850, 1450),
      maxLife: 1450,
      shape: 'rect',
      w: randomBetween(4, 8),
      h: randomBetween(7, 14),
      size: randomBetween(5, 9),
      rot: randomBetween(0, Math.PI * 2),
      vr: randomBetween(-0.28, 0.28),
      color: pick(pal),
    });
  }
}

function spawnBurst(x, y, factor, countBase, options = {}) {
  const count = Math.round(countBase * factor);
  const pal = options.colors || palette();
  const speedScale = options.speedScale || 1;
  for (let i = 0; i < count; i += 1) {
    const angle = (Math.PI * 2 * i) / Math.max(1, count) + randomBetween(-0.18, 0.18);
    const speed = randomBetween(2.2, 8.2) * speedScale * Math.min(1.35, Math.max(0.7, factor));
    addParticle({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      gravity: options.gravity == null ? 0.08 : options.gravity,
      drag: 0.985,
      life: randomBetween(480, 920),
      maxLife: 920,
      shape: Math.random() < 0.45 ? 'star' : 'dot',
      size: randomBetween(2.2, 5.2),
      color: pick(pal),
    });
  }
}

function spawnSparkle(x, y, factor) {
  const count = Math.round(34 * factor);
  const pal = palette();
  for (let i = 0; i < count; i += 1) {
    addParticle({
      x: x + randomBetween(-52, 52) * factor,
      y: y + randomBetween(-18, 18),
      vx: randomBetween(-1.2, 1.2),
      vy: randomBetween(-3.4, -0.8),
      gravity: 0.018,
      drag: 0.994,
      life: randomBetween(700, 1300),
      maxLife: 1300,
      shape: 'star',
      size: randomBetween(3.5, 8),
      rot: randomBetween(0, Math.PI * 2),
      vr: randomBetween(-0.08, 0.08),
      color: pick(pal),
    });
  }
}

function spawnData(x, y, factor) {
  const count = Math.round(38 * factor);
  const pal = [accentColor(), '#22d3ee', '#34d399', '#a78bfa'];
  for (let i = 0; i < count; i += 1) {
    addParticle({
      x: x + randomBetween(-34, 34),
      y: y + randomBetween(-8, 8),
      vx: randomBetween(-1.4, 1.4),
      vy: randomBetween(-4.2, -1.2),
      gravity: 0.012,
      drag: 0.995,
      life: randomBetween(650, 1250),
      maxLife: 1250,
      shape: 'char',
      size: randomBetween(10, 16),
      text: DATA_CHARS[Math.floor(Math.random() * DATA_CHARS.length)],
      color: pick(pal),
    });
  }
  addRing(x, y, { maxR: 78 * factor, life: 520, width: 2, color: pal[1] });
}

function resolveStyle(outcome, kind) {
  if (current.style !== 'auto') return current.style;
  return 'ripple';
}

function startLoop() {
  if (rafId) return;
  if (!ensureCanvas()) return;
  lastTs = 0;
  rafId = requestAnimationFrame(tick);
}

function stopLoop() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  lastTs = 0;
}

function clearAll() {
  particles = [];
  rings = [];
  stopLoop();
  if (ctx) ctx.clearRect(0, 0, vw, vh);
  const c = canvas || document.getElementById('fxCanvas');
  if (c) c.classList.remove('active');
}

function tick(ts) {
  rafId = 0;
  if (document.hidden) {
    clearAll();
    return;
  }
  if (!ctx) return;
  if (!lastTs) lastTs = ts;
  const dt = Math.min(34, Math.max(8, ts - lastTs));
  lastTs = ts;
  const step = dt / 16.67;
  ctx.clearRect(0, 0, vw, vh);

  for (let i = rings.length - 1; i >= 0; i -= 1) {
    const ring = rings[i];
    ring.age += dt;
    if (ring.age < 0) continue;
    const t = ring.age / ring.life;
    if (t >= 1) {
      rings.splice(i, 1);
      continue;
    }
    const eased = 1 - Math.pow(1 - t, 2.2);
    const r = ring.r + (ring.maxR - ring.r) * eased;
    const alpha = Math.max(0, (1 - t) * 0.7);
    ctx.beginPath();
    ctx.arc(ring.x, ring.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = ring.color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = ring.width * (1 - t * 0.55);
    ctx.stroke();
  }

  for (let i = particles.length - 1; i >= 0; i -= 1) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) {
      particles.splice(i, 1);
      continue;
    }
    p.vx *= Math.pow(p.drag, step);
    p.vy = p.vy * Math.pow(p.drag, step) + p.gravity * step;
    p.x += p.vx * step;
    p.y += p.vy * step;
    p.rot += p.vr * step;
    const t = p.life / p.maxLife;
    const alpha = t < 0.3 ? Math.max(0, t / 0.3) : 1;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = p.color;
    ctx.strokeStyle = p.color;
    if (p.shape === 'rect') {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      const squash = Math.abs(Math.cos(p.rot * 1.7)) * 0.75 + 0.25;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * squash);
      ctx.restore();
    } else if (p.shape === 'star') {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      const r = p.size;
      ctx.beginPath();
      for (let k = 0; k < 8; k += 1) {
        const rad = k % 2 === 0 ? r : r * 0.36;
        const a = (Math.PI / 4) * k;
        const px = Math.cos(a) * rad;
        const py = Math.sin(a) * rad;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else if (p.shape === 'char') {
      ctx.save();
      ctx.font = '600 ' + Math.round(p.size) + 'px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(p.text, p.x, p.y);
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.globalAlpha = 1;
  if (rings.length || particles.length) {
    rafId = requestAnimationFrame(tick);
  } else {
    ctx.clearRect(0, 0, vw, vh);
    lastTs = 0;
    if (canvas) canvas.classList.remove('active');
  }
}

function classicFxClick(point, opts = {}) {
  if (reducedBlocked()) return;
  if (!ensureCanvas()) return;
  const factor = scaleFactor() * (opts.factor || 1);
  spawnClickRipple(point, factor);
  startLoop();
}

function classicFxResult(outcome, opts = {}) {
  if (outcome === 'cancelled' || reducedBlocked()) return;
  if (!ensureCanvas()) return;
  const kind = opts.kind || 'find';
  const factor = scaleFactor();
  let target = setCanvasTarget(opts.point);
  const rippleStyle = outcome === 'success' ? resolveStyle('success', kind) : null;
  if (rippleStyle === 'ripple' || outcome === 'error' || outcome === 'empty') {
    const zone = zoneElForKind(kind);
    const dot = zone && zone.querySelector ? (zone.querySelector('.result-status .dot') || zone.querySelector('.result-status')) : null;
    const p = centerOf(dot) || centerOf(zone);
    if (p) target = p;
  }
  if (outcome === 'error') {
    addRing(target.x, target.y, { maxR: 42, life: 380, width: 1.8, color: '#ef4444' });
    spawnBurst(target.x, target.y, factor * 0.4, 8, {
      colors: ['#ef4444', '#fca5a5'],
      gravity: 0.1,
      speedScale: 0.55,
    });
    startLoop();
    return;
  }
  if (outcome === 'empty') {
    const p = target;
    for (let i = 0; i < 3; i += 1) {
      addRing(p.x, p.y, {
        maxR: (42 + i * 18) * Math.max(0.7, factor),
        life: 520 + i * 80,
        width: 2,
        delay: i * 90,
        color: accentColor(),
      });
    }
    spawnBurst(p.x, p.y, factor * 0.35, 10, { gravity: 0.03 });
    startLoop();
    return;
  }
  const style = resolveStyle('success', kind);
  if (style === 'confetti') {
    spawnConfetti(target.x, target.y, factor, kind === 'find' ? 66 : 38);
    addRing(target.x, target.y, { maxR: 30, life: 300, width: 1.8, color: accentColor() });
  } else if (style === 'burst') {
    spawnBurst(target.x, target.y, factor, kind === 'find' ? 46 : 34);
    addRing(target.x, target.y, { maxR: 52 * factor, life: 380, width: 2, color: accentColor() });
  } else if (style === 'ripple') {
    const n = current.mode === 'vivid' ? 3 : 2;
    for (let i = 0; i < n; i += 1) {
      addRing(target.x, target.y, {
        maxR: 30 + i * 14,
        life: 340 + i * 40,
        width: 1.6,
        delay: i * 60,
        color: accentColor(),
      });
    }
  } else if (style === 'sparkle') {
    spawnSparkle(target.x, target.y, factor);
    addRing(target.x, target.y, { maxR: 44, life: 420, width: 1.6, color: accentColor() });
  } else if (style === 'data') {
    spawnData(target.x, target.y, factor);
  }
  startLoop();
}

function classicFxPreview(point) {
  if (current.mode === 'off') {
    clearAll();
    return false;
  }
  if (current.followReducedMotion && prefersReduced()) return false;
  const p = setCanvasTarget(point);
  if (current.style === 'ripple') {
    classicFxResult('empty', { point: p, kind: 'find' });
  } else if (current.style === 'sparkle') {
    if (!ensureCanvas()) return false;
    spawnSparkle(p.x, p.y, scaleFactor());
    startLoop();
  } else if (current.style === 'data') {
    if (!ensureCanvas()) return false;
    spawnData(p.x, p.y, scaleFactor());
    startLoop();
  } else {
    classicFxResult('success', { point: p, kind: 'find' });
  }
  return true;
}

// ---------- Overdrive 门面桥接(按需动态加载, 关闭/经典模式零增量成本) ----------

function isOverdriveStyle() {
  return current.style === 'overdrive';
}

function buildOdConfig() {
  return {
    mode: current.mode,
    style: current.style,
    intensity: current.intensity,
    followReducedMotion: current.followReducedMotion,
    quality: current.quality,
    frameMode: current.frameMode,
    hoverEnabled: current.hoverEnabled,
    hapticsEnabled: current.hapticsEnabled,
    splashVariant: current.splashVariant,
  };
}

function loadOverdriveModule() {
  if (od) return Promise.resolve(od);
  if (odFailed) return Promise.resolve(null);
  if (!odLoading) {
    odLoading = import('./overdrive/index.js').then((m) => {
      od = m.Overdrive || m.default || null;
      return od;
    }).catch((err) => {
      odFailed = true;
      od = null;
      try { console.warn('[effects] Overdrive 模块加载失败, 已回退经典特效', err); } catch (e) { /* ignore */ }
      return null;
    });
  }
  return odLoading;
}

function watchReduced() {
  if (reducedMq || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  try {
    reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedHandler = () => { syncOverdrive(); };
    if (reducedMq.addEventListener) reducedMq.addEventListener('change', reducedHandler);
    else if (reducedMq.addListener) reducedMq.addListener(reducedHandler);
  } catch (e) {
    reducedMq = null;
    reducedHandler = null;
  }
}

function unwatchReduced() {
  if (reducedMq && reducedHandler) {
    try {
      if (reducedMq.removeEventListener) reducedMq.removeEventListener('change', reducedHandler);
      else if (reducedMq.removeListener) reducedMq.removeListener(reducedHandler);
    } catch (e) { /* ignore */ }
  }
  reducedMq = null;
  reducedHandler = null;
}

function teardownOverdrive() {
  unwatchReduced();
  if (od && odLive) {
    try { od.destroy(); } catch (e) { /* ignore */ }
  }
  odLive = false;
}

function startOverdriveModule(m) {
  let ok = false;
  try {
    ok = m.init(buildOdConfig());
  } catch (err) {
    ok = false;
    try { console.warn('[effects] Overdrive 初始化异常, 已回退经典特效', err); } catch (e) { /* ignore */ }
  }
  if (ok) {
    odLive = true;
    return true;
  }
  odFailed = true;
  unwatchReduced();
  try { m.destroy(); } catch (e) { /* ignore */ }
  return false;
}

function syncOverdrive() {
  if (!isOverdriveStyle() || odFailed || reducedBlocked()) {
    teardownOverdrive();
    if (current.mode === 'off') hideClassicCanvas();
    return;
  }
  watchReduced();
  if (od && odLive) {
    try { od.configure(buildOdConfig()); } catch (e) { /* ignore */ }
    return;
  }
  loadOverdriveModule().then((m) => {
    if (!m || !isOverdriveStyle() || odFailed || reducedBlocked()) return;
    if (!odLive) startOverdriveModule(m);
  }).catch(() => { /* ignore */ });
}

function withOverdriveReady(fn) {
  if (od && odLive) { fn(); return; }
  if (odFailed) return;
  loadOverdriveModule().then((m) => {
    if (!m || !isOverdriveStyle() || reducedBlocked()) return;
    if (!odLive && !startOverdriveModule(m)) return;
    fn();
  }).catch(() => { /* ignore */ });
}

function zoneElForKind(kind) {
  let id = 'findResult';
  if (kind === 'agg') id = 'aggResult';
  else if (kind === 'distinct' || kind === 'top') id = 'statsResult';
  return document.getElementById(id)
    || document.querySelector('.panel.active .result-card')
    || document.getElementById('findResult')
    || document.body;
}

function dispatchOdResult(outcome, opts) {
  if (!od || !odLive) return false;
  if (outcome === 'cancelled') return true;
  if (od.isReady && !od.isReady()) return true;
  const o = opts || {};
  const kind = o.kind || 'find';
  if (outcome === 'error') {
    const zone = zoneElForKind(kind);
    let target = null;
    if (zone && zone.querySelector) {
      target = zone.querySelector('.result-status.err, .modal-error, .error, [data-kind="error"]')
        || zone.querySelector('.result-status.err');
    }
    if (!target) target = zone;
    return od.emit('splash', target, { variant: current.splashVariant, kind });
  }
  const zone = zoneElForKind(kind);
  if (outcome === 'empty') {
    return od.emit('pulse', zone, { empty: true, kind });
  }
  return od.emit('fire', zone, { kind });
}

export function fxClick(point, opts = {}) {
  if (reducedBlocked()) return;
  if (isOverdriveStyle() && !odFailed) {
    // Overdrive 下点击执行不触发 charge, 避免与结果回来的光效重叠; 仅预热加载模块
    if (!odLive) syncOverdrive();
    return;
  }
  classicFxClick(point, opts);
}

const errFlashTimers = new WeakMap();

function triggerErrorFlash(kind) {
  if (current.mode === 'off' || reducedBlocked()) return;
  const el = zoneElForKind(kind);
  if (!el || !el.classList) return;
  const prev = errFlashTimers.get(el);
  if (prev) clearTimeout(prev);
  el.classList.remove('fx-err-flash');
  void el.offsetWidth;
  el.classList.add('fx-err-flash');
  const timer = setTimeout(() => {
    el.classList.remove('fx-err-flash');
    errFlashTimers.delete(el);
  }, 460);
  errFlashTimers.set(el, timer);
}

export function fxResult(outcome, opts = {}) {
  if (outcome === 'cancelled') return;
  if (outcome === 'error') triggerErrorFlash(opts && opts.kind);
  if (isOverdriveStyle()) {
    if (outcome === 'cancelled' || reducedBlocked()) return;
    if (od && odLive) { dispatchOdResult(outcome, opts); return; }
    if (odFailed) { classicFxResult(outcome, opts); return; }
    withOverdriveReady(() => {
      if (odFailed) classicFxResult(outcome, opts);
      else dispatchOdResult(outcome, opts);
    });
    return;
  }
  classicFxResult(outcome, opts);
}

export function fxPreview(point) {
  if (isOverdriveStyle()) {
    if (current.mode === 'off' || reducedBlocked()) {
      if (current.mode === 'off') hideClassicCanvas();
      return false;
    }
    if (od && odLive) {
      try { return Promise.resolve(od.preview(point || null)).catch(() => false); } catch (e) { return false; }
    }
    if (odFailed) return classicFxPreview(point);
    return loadOverdriveModule().then((m) => {
      if (!m || !isOverdriveStyle() || reducedBlocked()) return false;
      if (!odLive && !startOverdriveModule(m)) return classicFxPreview(point);
      return Promise.resolve(od.preview(point || null)).catch(() => false);
    }).catch(() => false);
  }
  return classicFxPreview(point);
}

let lastThemeRingTs = 0;

function spawnLocalThemeRing(originEl) {
  const now = Date.now();
  if (now - lastThemeRingTs < 120) return;
  lastThemeRingTs = now;
  let x = vw * 0.5;
  let y = vh * 0.3;
  let maxR = 64;
  if (originEl && originEl.getBoundingClientRect) {
    const r = originEl.getBoundingClientRect();
    if (r.width > 0) {
      x = r.left + r.width / 2;
      y = r.top + r.height / 2;
      maxR = Math.min(64, r.width * 0.6 + 18);
    }
  }
  if (!ensureCanvas()) return;
  addRing(x, y, { maxR, life: 320, width: 1.6, color: accentColor() });
  startLoop();
}

export function fxThemePulse(originEl) {
  if (current.mode === 'off' || reducedBlocked()) return;
  spawnLocalThemeRing(originEl);
}

export function initEffects() {
  if (inited) return;
  inited = true;
  if (isOverdriveStyle()) {
    syncOverdrive();
    return;
  }
  if (reducedBlocked()) {
    clearAll();
    return;
  }
  ensureCanvas();
}
