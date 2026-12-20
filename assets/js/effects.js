// 查询反馈特效: Canvas 覆盖层 + 轻量粒子/水波引擎, 支持关闭、强度、样式与 reduced-motion

const LS_KEY = 'mqs_fx_settings_v1';
const DEFAULTS = {
  mode: 'standard',          // off | light | standard | vivid
  style: 'auto',             // auto | confetti | burst | ripple | sparkle | data
  intensity: 60,             // 0..100
  followReducedMotion: true,
};
const MODES = ['off', 'light', 'standard', 'vivid'];
const STYLES = ['auto', 'confetti', 'burst', 'ripple', 'sparkle', 'data'];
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
  const merged = Object.assign({}, current, next || {});
  if (!MODES.includes(merged.mode)) merged.mode = DEFAULTS.mode;
  if (!STYLES.includes(merged.style)) merged.style = DEFAULTS.style;
  merged.intensity = clampNumber(merged.intensity, 0, 100, DEFAULTS.intensity);
  merged.followReducedMotion = !!merged.followReducedMotion;
  current = merged;
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(current));
  } catch (e) { /* ignore */ }
  if (current.mode === 'off') clearAll();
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
  if (canvas && ctx) return true;
  canvas = document.getElementById('fxCanvas');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'fxCanvas';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
  }
  ctx = canvas.getContext('2d');
  if (!ctx) return false;
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);
  return true;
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
  const count = current.mode === 'vivid' ? 3 : current.mode === 'light' ? 1 : 2;
  for (let i = 0; i < count; i += 1) {
    addRing(p.x, p.y, {
      r: 4,
      maxR: (34 + i * 16) * Math.max(0.7, factor),
      life: 420 + i * 70,
      width: Math.max(1.6, 2.8 - i * 0.4),
      delay: i * 55,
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
  for (let i = 0; i < count; i += 1) {
    const angle = (Math.PI * 2 * i) / count + randomBetween(-0.18, 0.18);
    const speed = randomBetween(2.2, 8.2) * Math.min(1.35, Math.max(0.7, factor));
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
  if (outcome === 'error') return 'burst';
  if (outcome === 'empty') return 'ripple';
  return kind === 'find' ? 'confetti' : 'burst';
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
  }
}

export function fxClick(point, opts = {}) {
  if (reducedBlocked()) return;
  if (!ensureCanvas()) return;
  const factor = scaleFactor() * (opts.factor || 1);
  spawnClickRipple(point, factor);
  startLoop();
}

export function fxResult(outcome, opts = {}) {
  if (reducedBlocked()) return;
  if (!ensureCanvas()) return;
  const kind = opts.kind || 'find';
  const factor = scaleFactor();
  const target = setCanvasTarget(opts.point);
  if (outcome === 'cancelled') return;
  if (outcome === 'error') {
    addRing(target.x, target.y, { maxR: 36, life: 360, width: 2, color: '#ef4444' });
    spawnBurst(target.x, target.y, factor * 0.45, 14, { colors: ['#ef4444', '#f97316', '#fca5a5'], gravity: 0.12 });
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
    const n = current.mode === 'vivid' ? 5 : 4;
    for (let i = 0; i < n; i += 1) {
      addRing(target.x, target.y, {
        maxR: (96 + i * 18) * Math.max(0.7, factor),
        life: 760 + i * 90,
        width: Math.max(1.5, 3 - i * 0.35),
        delay: i * 95,
        color: i % 2 ? accentColor() : pick(PALETTE),
      });
    }
    spawnBurst(target.x, target.y, factor * 0.3, 10, { gravity: 0.03 });
  } else if (style === 'sparkle') {
    spawnSparkle(target.x, target.y, factor);
    addRing(target.x, target.y, { maxR: 44, life: 420, width: 1.6, color: accentColor() });
  } else if (style === 'data') {
    spawnData(target.x, target.y, factor);
  }
  startLoop();
}

export function fxPreview(point) {
  if (current.mode === 'off') {
    clearAll();
    return false;
  }
  if (current.followReducedMotion && prefersReduced()) return false;
  const p = setCanvasTarget(point);
  if (current.style === 'ripple') {
    fxResult('empty', { point: p, kind: 'find' });
  } else if (current.style === 'sparkle') {
    if (!ensureCanvas()) return false;
    spawnSparkle(p.x, p.y, scaleFactor());
    startLoop();
  } else if (current.style === 'data') {
    if (!ensureCanvas()) return false;
    spawnData(p.x, p.y, scaleFactor());
    startLoop();
  } else {
    fxResult('success', { point: p, kind: 'find' });
  }
  return true;
}

export function initEffects() {
  if (inited) return;
  inited = true;
  ensureCanvas();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearAll();
  });
}