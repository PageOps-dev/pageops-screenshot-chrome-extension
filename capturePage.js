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
    scrollBehaviors: [],
    watchdog: 0,
  };

  function isPageRoot(el) {
    return !el || el === document.documentElement || el === document.body || el === document.scrollingElement;
  }

  // 找真正的滚动容器：多数站点是文档本身，也有不少后台应用把滚动放在 #app 之类的容器上
  function findScrollRoot() {
    const doc = document.documentElement;
    if (doc && doc.scrollHeight > doc.clientHeight + 8) return doc;
    const scrolling = document.scrollingElement;
    if (scrolling && scrolling !== doc && scrolling.scrollHeight > scrolling.clientHeight + 8) return scrolling;
    if (document.body && document.body.scrollHeight > document.body.clientHeight + 8) {
      const overflowY = getComputedStyle(document.body).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll') return document.body;
    }

    let best = null;
    let bestArea = 0;
    const nodes = document.querySelectorAll('div, main, section, article');
    const limit = Math.min(nodes.length, 1500);
    for (let i = 0; i < limit; i += 1) {
      const el = nodes[i];
      if (el.scrollHeight <= el.clientHeight + 40) continue;
      const style = getComputedStyle(el);
      if (style.overflowY !== 'auto' && style.overflowY !== 'scroll') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < window.innerWidth * 0.5 || rect.height < window.innerHeight * 0.5) continue;
      const area = rect.width * rect.height;
      if (area > bestArea) {
        best = el;
        bestArea = area;
      }
    }
    return best;
  }

  function metrics() {
    const root = state.root || findScrollRoot() || document.scrollingElement || document.documentElement;
    state.root = root;
    const pageRoot = isPageRoot(root);
    const doc = document.documentElement;
    const body = document.body;
    const viewportHeight = pageRoot ? window.innerHeight : root.clientHeight;
    const scrollTop = pageRoot ? window.scrollY : root.scrollTop;
    const scrollLeft = pageRoot ? window.scrollX : root.scrollLeft;
    const scrollHeight = Math.max(
      root.scrollHeight || 0,
      pageRoot && body ? body.scrollHeight : 0,
      pageRoot ? (doc ? doc.clientHeight : 0) : 0,
      viewportHeight
    );
    return {
      scrollHeight,
      innerHeight: viewportHeight,
      innerWidth: window.innerWidth,
      dpr: window.devicePixelRatio || 1,
      scrollX: scrollLeft,
      scrollY: scrollTop,
      root: pageRoot ? 'window' : root.tagName.toLowerCase(),
    };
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

    state.styleEl = document.createElement('style');
    state.styleEl.id = '__pageops-capture-style';
    state.styleEl.textContent = 'html{scroll-behavior:auto!important}::-webkit-scrollbar{display:none!important}';
    (document.head || document.documentElement).appendChild(state.styleEl);

    state.hidden = hideFloating();

    // 页面若设置了 scroll-behavior: smooth，滚动会带动画，逐帧截图会错位
    [document.documentElement, document.body].forEach((el) => {
      if (!el) return;
      state.scrollBehaviors.push({
        el,
        value: el.style.getPropertyValue('scroll-behavior'),
        priority: el.style.getPropertyPriority('scroll-behavior'),
      });
      el.style.setProperty('scroll-behavior', 'auto', 'important');
    });

    // 记录真实滚动容器的位置，结束后原样还原
    state.root = findScrollRoot();
    if (state.root && !isPageRoot(state.root)) {
      state.scrollBehaviors.push({
        el: state.root,
        value: state.root.style.getPropertyValue('scroll-behavior'),
        priority: state.root.style.getPropertyPriority('scroll-behavior'),
      });
      state.root.style.setProperty('scroll-behavior', 'auto', 'important');
    }
    const info = metrics();
    state.scrollX = info.scrollX;
    state.scrollY = info.scrollY;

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
    const root = state.root || document.scrollingElement || document.documentElement;
    state.lastPing = Date.now();

    if (isPageRoot(root)) {
      window.scrollTo(0, Math.max(0, Math.round(y)));
      return {
        scrollY: Math.round(window.scrollY),
        scrollX: Math.round(window.scrollX),
        innerHeight: window.innerHeight,
      };
    }

    root.scrollTop = Math.max(0, Math.round(y));
    return {
      scrollY: Math.round(root.scrollTop),
      scrollX: Math.round(root.scrollLeft),
      innerHeight: root.clientHeight,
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
    state.scrollBehaviors.forEach(({ el, value, priority }) => {
      if (value) el.style.setProperty('scroll-behavior', value, priority);
      else el.style.removeProperty('scroll-behavior');
    });
    state.scrollBehaviors = [];
    if (state.styleEl) {
      state.styleEl.remove();
      state.styleEl = null;
    }
    const root = state.root;
    if (root && !isPageRoot(root)) {
      root.scrollTop = state.scrollY;
      root.scrollLeft = state.scrollX;
    }
    window.scrollTo(state.scrollX, state.scrollY);
    state.root = null;
    return true;
  }

  window.addEventListener('pagehide', () => {
    if (state.active) restore();
  }, { once: true });

  window.__pageopsCapture = { prepare, scrollTo: scroll, restore, metrics };
})();
