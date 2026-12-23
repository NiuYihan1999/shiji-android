// Runs in <head> before the app is drawn. Android owns its preference so the
// activity and the first WebView frame can use the same colors on cold start.
window.ShijiTheme = (() => {
  const labels = {system:'跟随系统', light:'日间', dark:'夜间'};
  const storageKey = 'shiji.appearance.mode';
  const systemColors = window.matchMedia('(prefers-color-scheme: dark)');
  const isMode = value => Object.prototype.hasOwnProperty.call(labels, value);
  let mode = 'system';

  function browserMode() {
    try {
      const saved = localStorage.getItem(storageKey);
      return isMode(saved) ? saved : 'system';
    } catch (_) { return mode; }
  }

  function systemIsDark() {
    try {
      if (typeof window.ShijiAppearance?.isSystemDark === 'function') {
        return window.ShijiAppearance.isSystemDark();
      }
    } catch (_) { /* Standalone pages use the browser preference. */ }
    return systemColors.matches;
  }

  function summary() {
    if (mode !== 'system') return labels[mode];
    return labels.system + ' · ' + labels[document.documentElement.dataset.theme];
  }

  function apply() {
    const theme = mode === 'system' ? (systemIsDark() ? 'dark' : 'light') : mode;
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#121916' : '#f7f8f4';
    const menu = document.getElementById('appearance-menu');
    if (!menu) return;
    menu.querySelector('[data-appearance-summary]').textContent = summary();
    for (const radio of menu.querySelectorAll('input[name="appearance-mode"]')) {
      radio.checked = radio.value === mode;
    }
  }

  function sync() {
    try {
      const saved = window.ShijiAppearance?.getMode();
      if (isMode(saved)) mode = saved;
    } catch (_) { /* Keep the current choice if the native view is closing. */ }
    apply();
  }

  function choose(next) {
    if (!isMode(next)) return;
    const native = window.ShijiAppearance;
    try {
      if (typeof native?.setMode === 'function') {
        if (native.setMode(next) === false) throw Error();
      } else {
        localStorage.setItem(storageKey, next);
      }
      mode = next;
    } catch (_) {
      if (!native) mode = next;
      App.toast(native ? '未能保存外观设置，请重试。' : '已切换外观，此次选择仅在本次打开时有效。');
    }
    apply();
  }

  mode = browserMode();
  sync();
  document.addEventListener('change', event => {
    if (event.target.matches?.('#appearance-menu input[name="appearance-mode"]')) choose(event.target.value);
  });
  if (systemColors.addEventListener) systemColors.addEventListener('change', sync);
  else systemColors.addListener(sync);
  window.addEventListener('storage', event => {
    if (event.key === storageKey || event.key === null) {
      mode = browserMode();
      sync();
    }
  });
  window.addEventListener('pageshow', sync);
  return {get mode() { return mode; }, labels, summary, sync};
})();
