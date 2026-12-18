// 注入到页面执行的本地截图辅助脚本（孤立世界）：
// prepare 记录并隐藏固定/吸顶元素、锁定滚动行为；scrollTo / settle 驱动逐帧截图；
// restore 完整还原页面。popup 或 service worker 关闭后由看门狗自动还原。
(() => {
  if (window.__pageopsCapture) return;

  const state = {
    active: false,
    lastPing: 0,
    scrollX: 0,
    scrollY: 0,
    hidden: [],
    styleEl: null,
    watchdog: 0,
  };

  function metrics() {
    const doc = document.documentElement;
    const body = document.body;
    const scrollHeight = Math.max(
      doc ? doc.scrollHeight : 0,
      body ? body.scrollHeight : 0,
      doc ? doc.clientHeight : 0,
      window.innerHeight
    );
    return {
      scrollHeight,
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
      dpr: window.devicePixelRatio || 1,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      nestedScroll: detectNestedScroll(),
    };
  }

  // 页面本身不滚动、但内部有大的滚动容器时，逐帧拼接会不完整
  function detectNestedScroll() {
    if (document.documentElement.scrollHeight > window.innerHeight + 8) return false;
    const nodes = document.querySelectorAll('div, main, section, article, [class*="scroll"]');
    const limit = Math.min(nodes.length, 800);
    for (let i = 0; i < limit; i += 1) {
      const el = nodes[i];
      if (el.scrollHeight <= el.clientHeight + 40) continue;
      const style = getComputedStyle(el);
      if (style.overflowY !== 'auto' && style.overflowY !== 'scroll') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > window.innerWidth * 0.6 && rect.height > window.innerHeight * 0.5) return true;
    }
    return false;
  }

  // 固定头部/吸顶侧栏会在每一帧重复出现，截图期间临时隐藏（保留布局占位）
  function hideFloating() {
    const items = [];
    const all = document.querySelectorAll('body *');
    const limit = Math.min(all.length, 6000);
    for (let i = 0; i < limit; i += 1) {
      const el = all[i];
      if (el.id && el.id.indexOf('__pageops') === 0) continue;
      const style = getComputedStyle(el);
      if (style.position !== 'fixed' && style.position !== 'sticky') continue;
      items.push({ el, cssText: el.getAttribute('style') || '' });
      el.style.setProperty('visibility', 'hidden', 'important');
    }
    return items;
  }

  function prepare() {
    if (state.active) {
      state.lastPing = Date.now();
      return metrics();
    }

    state.scrollX = window.scrollX;
    state.scrollY = window.scrollY;

    state.styleEl = document.createElement('style');
    state.styleEl.id = '__pageops-capture-style';
    state.styleEl.textContent = 'html{scroll-behavior:auto!important}::-webkit-scrollbar{display:none!important}';
    (document.head || document.documentElement).appendChild(state.styleEl);

    state.hidden = hideFloating();
    state.active = true;
    state.lastPing = Date.now();
    // popup 中断（例如被关闭）时，8 秒无心跳后自行还原页面
    state.watchdog = setInterval(() => {
      if (state.active && Date.now() - state.lastPing > 8000) restore();
    }, 1000);

    return metrics();
  }

  function scroll(data) {
    const y = typeof data === 'number'
      ? data
      : (data && Number.isFinite(data.y) ? data.y : 0);
    window.scrollTo(0, Math.max(0, Math.round(y)));
    state.lastPing = Date.now();
    return {
      scrollY: Math.round(window.scrollY),
      scrollX: Math.round(window.scrollX),
      innerHeight: window.innerHeight,
    };
  }

  function restore() {
    state.lastPing = Date.now();
    if (!state.active) return true;
    state.active = false;
    if (state.watchdog) {
      clearInterval(state.watchdog);
      state.watchdog = 0;
    }
    state.hidden.forEach(({ el, cssText }) => {
      if (cssText) el.setAttribute('style', cssText);
      else el.removeAttribute('style');
    });
    state.hidden = [];
    if (state.styleEl) {
      state.styleEl.remove();
      state.styleEl = null;
    }
    window.scrollTo(state.scrollX, state.scrollY);
    return true;
  }

  window.addEventListener('pagehide', () => {
    if (state.active) restore();
  }, { once: true });

  window.__pageopsCapture = { prepare, scrollTo: scroll, restore, metrics };
})();
