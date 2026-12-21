// 自定义确认框: 统一替代浏览器原生 confirm, 支持多行文案与危险操作强调

let bound = false;
let resolver = null;
let lastFocus = null;

function closeConfirm(result) {
  const modal = document.getElementById('confirmModal');
  if (modal) modal.classList.remove('open');
  const done = resolver;
  resolver = null;
  if (lastFocus && typeof lastFocus.focus === 'function') {
    try { lastFocus.focus(); } catch (e) { /* ignore */ }
  }
  lastFocus = null;
  if (done) done(!!result);
}

function onKeydown(e) {
  const modal = document.getElementById('confirmModal');
  if (!modal || !modal.classList.contains('open')) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    else e.stopPropagation();
    closeConfirm(false);
  }
}

export function initConfirmDialog() {
  if (bound) return;
  bound = true;
  const modal = document.getElementById('confirmModal');
  if (!modal) return;
  const okBtn = document.getElementById('btnConfirmOk');
  const cancelBtn = document.getElementById('btnConfirmCancel');
  const closeBtn = document.getElementById('btnConfirmClose');
  if (okBtn) okBtn.addEventListener('click', () => closeConfirm(true));
  if (cancelBtn) cancelBtn.addEventListener('click', () => closeConfirm(false));
  if (closeBtn) closeBtn.addEventListener('click', () => closeConfirm(false));
  modal.addEventListener('mousedown', (e) => {
    if (e.target === modal) closeConfirm(false);
  });
  document.addEventListener('keydown', onKeydown, true);
}

export function askConfirm(opts) {
  const o = opts || {};
  initConfirmDialog();
  const modal = document.getElementById('confirmModal');
  if (!modal) return Promise.resolve(false);
  if (resolver) closeConfirm(false);
  return new Promise((resolve) => {
    resolver = resolve;
    lastFocus = document.activeElement;
    const title = document.getElementById('confirmTitle');
    const message = document.getElementById('confirmMessage');
    const okBtn = document.getElementById('btnConfirmOk');
    const cancelBtn = document.getElementById('btnConfirmCancel');
    if (title) title.textContent = String(o.title || '请确认');
    if (message) message.textContent = String(o.message == null ? '' : o.message);
    const danger = o.danger !== false;
    if (okBtn) {
      okBtn.textContent = String(o.confirmText || '确定');
      okBtn.className = 'btn slim ' + (danger ? 'danger' : 'primary');
    }
    if (cancelBtn) cancelBtn.textContent = String(o.cancelText || '取消');
    modal.classList.add('open');
    setTimeout(() => {
      const btn = document.getElementById('btnConfirmCancel') || document.getElementById('btnConfirmOk');
      if (btn) btn.focus();
    }, 0);
  });
}