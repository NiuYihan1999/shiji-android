// The native side owns the civil-day check, release comparison and verified download URL.
const ShijiUpdates = (() => {
  let status = '', pending = null, showing = false, busy = false;
  const bridge = () => window.ShijiNative;

  function refresh() {
    const label = document.getElementById('release-update-status');
    if (!label) return;
    label.textContent = status || bridge()?.updateStatus?.() || '当前版本 ' + SHIJI_APP_VERSION;
    const control = document.querySelector('[data-action="check-update"]');
    if (control) control.disabled = busy;
  }
  function check(manual) {
    if (typeof bridge()?.checkForUpdates !== 'function') {
      if (manual) { status = '请在安卓版食记中检查更新。'; refresh(); }
      return;
    }
    if (manual) { status = '正在检查 GitHub 发布版本…'; busy = true; refresh(); }
    bridge().checkForUpdates(Boolean(manual));
  }
  async function present() {
    if (!pending || showing || document.hidden || document.querySelector('dialog[open]')) return;
    const release = pending;
    pending = null;
    showing = true;
    try {
      const accepted = await App.confirmAction({
        title: '更新到食记 ' + release.version + '？',
        description: '当前版本为 ' + release.installed + '。安装包将从食记的 GitHub 发布页下载。',
        note: '下载后点按 APK，按系统提示覆盖安装，原有记录会保留。',
        confirmLabel: '下载更新', cancelLabel: '稍后'
      });
      if (accepted) bridge()?.downloadUpdate?.(release.tag);
    } finally { showing = false; if (pending) setTimeout(present, 0); }
  }
  function receive(message) {
    if (!message || typeof message.message !== 'string') return;
    busy = false;
    status = (message.installed ? '当前版本 ' + message.installed + ' · ' : '') + message.message;
    refresh();
    if (message.type === 'available') { pending = message; present(); }
    else {
      pending = null;
      if (message.manual) App.toast(message.message);
    }
  }
  function start() {
    bridge()?.journalReady?.();
    refresh();
    document.addEventListener('close', () => setTimeout(present, 0), true);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) { check(false); present(); }
    });
    window.addEventListener('shiji-clock-change', () => { if (!document.hidden) check(false); });
    check(false);
  }
  return { start, check, receive, refresh };
})();
window.ShijiUpdates = ShijiUpdates;
