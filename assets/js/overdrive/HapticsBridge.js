// 触觉反馈桥: 优先 navigator.playHaptics, 回退 navigator.vibrate
// 仅在初始化后挂 reduced-motion 监听; 全部 try/catch, 不可用只提示一次 debug
// emit 时同步调用, 不等待 Promise

const PATTERNS = {
  fire: { play: 'collide', vib: [120, 60, 180] },
  splash: { play: 'step', vib: [60] },
  pulse: { play: 'hover', vib: [15] },
};

let enabled = false;
let inited = false;
let prefersReduced = false;
let debugLogged = false;
let mql = null;
let mqlListener = null;

function ensureMql() {
  if (mql || typeof matchMedia !== 'function') return;
  try {
    mql = matchMedia('(prefers-reduced-motion: reduce)');
    prefersReduced = !!mql.matches;
    mqlListener = () => { prefersReduced = !!mql.matches; };
    if (mql.addEventListener) mql.addEventListener('change', mqlListener);
    else if (mql.addListener) mql.addListener(mqlListener);
  } catch (e) {
    mql = null;
    mqlListener = null;
  }
}

export function initHaptics() {
  if (inited) return;
  inited = true;
  ensureMql();
}

export function destroyHaptics() {
  if (mql && mqlListener) {
    try {
      if (mql.removeEventListener) mql.removeEventListener('change', mqlListener);
      else if (mql.removeListener) mql.removeListener(mqlListener);
    } catch (e) { /* ignore */ }
  }
  mql = null;
  mqlListener = null;
  inited = false;
  enabled = false;
  prefersReduced = false;
}

export function setHapticsEnabled(on) {
  enabled = !!on;
}

export function enableHaptics() { enabled = true; }
export function disableHaptics() { enabled = false; }

export function triggerHaptic(kind) {
  if (!enabled || prefersReduced || !inited) return false;
  const p = PATTERNS[kind] || PATTERNS.pulse;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.playHaptics === 'function') {
      const res = navigator.playHaptics(p.play);
      if (res && typeof res.catch === 'function') res.catch(() => {});
      if (res !== false) return true;
    }
  } catch (e) { /* fall through */ }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      const ok = navigator.vibrate(p.vib);
      if (ok) return true;
    }
  } catch (e) { /* fall through */ }
  if (!debugLogged) {
    debugLogged = true;
    try { console.debug('[overdrive] 当前设备不支持触觉反馈, 已静默跳过'); } catch (e) { /* ignore */ }
  }
  return false;
}

export function getHapticsState() {
  return { supported: false, enabled, prefersReduced, inited };
}