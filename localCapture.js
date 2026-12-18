// 本地整页 / 元素截图引擎：注入 capturePage.js，滚动截帧后在 Canvas 拼接。
// 同一份代码在 popup 与 service worker 中运行（SW 无 document，用 OffscreenCanvas）。
const PageOpsLocalCapture = (() => {
  const FRAME_GAP = 620;         // captureVisibleTab 约 2 次/秒，留出余量
  const FRAME_SETTLE = 150;      // 每次滚动后等待重绘
  const MAX_CSS_HEIGHT = 30000;  // 超过该高度的部分截断（会给用户提示）
  const MAX_CANVAS_DIM = 30000;  // Canvas 单边上限
  const CANVAS_AREA_LIMIT = 260000000;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function abortError() {
    const err = new Error('Capture cancelled.');
    err.code = 'cancelled';
    return err;
  }

  async function inject(tabId) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['capturePage.js'] });
  }

  // 在孤立的 content world 里调用 capturePage.js 暴露的方法
  async function helper(tabId, method, payload) {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (name, data) => {
        const api = window.__pageopsCapture;
        return api && typeof api[name] === 'function' ? api[name](data) : null;
      },
      args: [method, payload === undefined ? null : payload],
    });
    return res ? res.result : null;
  }

  async function assertActive(tabId, windowId) {
    let tabs = [];
    try {
      tabs = await chrome.tabs.query({ active: true, windowId });
    } catch {
      tabs = [];
    }
    if (!tabs.length) {
      try {
        tabs = await chrome.tabs.query({ active: true, windowType: 'normal' });
      } catch {
        tabs = [];
      }
    }
    const tab = tabs.find((item) => item.id === tabId) || tabs[0];
    if (!tab || tab.id !== tabId) {
      const err = new Error('Capture cancelled — the tab is no longer active.');
      err.code = 'inactive_tab';
      throw err;
    }
  }

  async function captureFrame(tabId, windowId) {
    let lastError = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await assertActive(tabId, windowId);
      try {
        return await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      } catch (err) {
        lastError = err;
        // popup 侧受限时改由 service worker 截（service worker 内不重复转发）
        if (typeof document !== 'undefined') {
          try {
            const res = await chrome.runtime.sendMessage({ type: 'captureTab', tabId, windowId });
            if (res && res.ok && res.dataUrl) return res.dataUrl;
            if (res && res.message) lastError = new Error(res.message);
          } catch {
            // 忽略消息发送失败，继续重试
          }
        }
        await sleep(500 + attempt * 300);
      }
    }
    throw new Error((lastError && lastError.message) || 'Could not capture this tab.');
  }

  function makeCanvas(width, height) {
    if (typeof document !== 'undefined' && document.createElement) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      return canvas;
    }
    return new OffscreenCanvas(width, height);
  }

  function canvasToBlob(canvas) {
    return new Promise((resolve, reject) => {
      if (canvas.convertToBlob) {
        canvas.convertToBlob({ type: 'image/png' }).then(resolve).catch(reject);
        return;
      }
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Could not encode the image.'))),
        'image/png'
      );
    });
  }

  async function blobToDataUrl(blob) {
    if (typeof FileReader !== 'undefined') {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error || new Error('Could not read the image.'));
        reader.readAsDataURL(blob);
      });
    }
    // service worker 没有 FileReader：手动 base64
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return `data:${blob.type || 'image/png'};base64,${btoa(binary)}`;
  }

  async function bitmapFromDataUrl(dataUrl) {
    const blob = await (await fetch(dataUrl)).blob();
    return createImageBitmap(blob);
  }

  function dispose(bitmap) {
    if (bitmap && bitmap.close) bitmap.close();
  }

  async function readMetrics(tabId) {
    const metrics = await helper(tabId, 'prepare');
    if (!metrics) throw new Error('This page cannot be captured. Reload it and try again.');
    // 隐藏滚动条/固定元素后会让布局轻微变化，等一帧再取一次
    await sleep(120);
    return helper(tabId, 'prepare');
  }

  // 截取整页：预热懒加载 -> 逐屏截帧
  async function collectFrames({ tabId, windowId, metrics, onProgress, shouldAbort }) {
    const innerHeight = Math.max(1, Math.round(metrics.innerHeight));
    const totalCss = Math.min(metrics.scrollHeight || innerHeight, MAX_CSS_HEIGHT);
    const truncated = (metrics.scrollHeight || 0) > MAX_CSS_HEIGHT;

    const step = Math.max(200, Math.round(innerHeight * 0.85));
    for (let y = step, guard = 0; y < totalCss && guard < 40; y += step, guard += 1) {
      if (shouldAbort && shouldAbort()) throw abortError();
      await helper(tabId, 'scrollTo', { y });
      await sleep(70);
    }
    await helper(tabId, 'scrollTo', { y: 0 });
    await sleep(FRAME_SETTLE);

    const maxScroll = Math.max(0, Math.round(metrics.scrollHeight || innerHeight) - innerHeight);
    const positions = [];
    for (let pos = 0; pos < totalCss; pos += innerHeight) positions.push(Math.min(pos, maxScroll));
    if (!positions.length) positions.push(0);
    const lastPos = Math.max(0, Math.round(totalCss - innerHeight));
    if (positions[positions.length - 1] !== lastPos) positions.push(lastPos);
    const targets = [...new Set(positions)].sort((a, b) => a - b);

    const frames = [];
    let prevY = 0;

    for (let i = 0; i < targets.length; i += 1) {
      if (shouldAbort && shouldAbort()) throw abortError();
      const requested = targets[i];
      let state = await helper(tabId, 'scrollTo', { y: requested });
      await sleep(FRAME_SETTLE);
      let actualY = state && Number.isFinite(state.scrollY) ? state.scrollY : requested;

      // 平滑滚动 / 滚动劫持：多等一会儿再确认一次，确实不动才判定无法滚动
      if (i > 0 && Math.abs(actualY - prevY) < 2 && requested > prevY + 40) {
        await sleep(420);
        state = await helper(tabId, 'scrollTo', { y: requested });
        await sleep(FRAME_SETTLE);
        actualY = state && Number.isFinite(state.scrollY) ? state.scrollY : requested;
        if (Math.abs(actualY - prevY) < 2) {
          // 第一屏之后就完全滚不动：内部滚动容器或滚动被锁定
          if (i === 1 && prevY < 8) {
            const err = new Error(
              'The page did not scroll — it may use a nested scroll container or scroll locking. Use Cloud full page instead.'
            );
            err.code = 'nested_scroll';
            throw err;
          }
          // 实际高度比测得的短：按已截到的范围结束
          break;
        }
      }

      const dataUrl = await captureFrame(tabId, windowId);
      frames.push({ dataUrl, y: actualY });
      prevY = actualY;
      if (onProgress) onProgress(i + 1, targets.length);
      if (i < targets.length - 1) await sleep(FRAME_GAP);
    }

    if (!frames.length) {
      frames.push({ dataUrl: await captureFrame(tabId, windowId), y: 0 });
    }

    return {
      frames,
      totalCss: Math.min(totalCss, prevY + innerHeight),
      truncated,
      innerHeight,
    };
  }

  // 按 scrollY 把各帧画到一张长图上，重叠区域只保留一次
  async function stitchFrames(frames, innerWidth, innerHeight, totalCss) {
    if (!frames.length) throw new Error('Nothing was captured.');
    const first = await bitmapFromDataUrl(frames[0].dataUrl);
    const scaleX = first.width / innerWidth;

    const outWidth = first.width;
    const outHeight = Math.max(1, Math.round(totalCss * scaleX));
    let scale = 1;
    if (outHeight > MAX_CANVAS_DIM) scale = MAX_CANVAS_DIM / outHeight;
    if (outWidth * outHeight * scale * scale > CANVAS_AREA_LIMIT) {
      scale = Math.sqrt(CANVAS_AREA_LIMIT / (outWidth * outHeight));
    }

    const canvasWidth = Math.max(1, Math.round(outWidth * scale));
    const canvasHeight = Math.max(1, Math.round(outHeight * scale));
    const canvas = makeCanvas(canvasWidth, canvasHeight);
    const ctx = canvas.getContext('2d');
    const pxPerCss = canvasHeight / totalCss;

    let coveredCss = 0;
    for (let i = 0; i < frames.length; i += 1) {
      const frame = frames[i];
      const bitmap = i === 0 ? first : await bitmapFromDataUrl(frame.dataUrl);
      const topCss = Math.max(frame.y, coveredCss);
      const bottomCss = Math.min(frame.y + innerHeight, totalCss);
      if (bottomCss > topCss) {
        const srcTop = Math.round((topCss - frame.y) * scaleX);
        const srcBottom = Math.round((bottomCss - frame.y) * scaleX);
        const dstTop = Math.round(topCss * pxPerCss);
        const dstBottom = Math.round(bottomCss * pxPerCss);
        ctx.drawImage(
          bitmap,
          0,
          srcTop,
          bitmap.width,
          Math.max(1, srcBottom - srcTop),
          0,
          dstTop,
          canvasWidth,
          Math.max(1, dstBottom - dstTop)
        );
        coveredCss = bottomCss;
      }
      dispose(bitmap);
    }

    const blob = await canvasToBlob(canvas);
    return { dataUrl: await blobToDataUrl(blob), width: canvasWidth, height: canvasHeight };
  }

  async function captureFullPage({ tabId, windowId, onProgress, shouldAbort }) {
    await inject(tabId);
    const metrics = await readMetrics(tabId);

    const { frames, totalCss, truncated, innerHeight } = await collectFrames({
      tabId,
      windowId,
      metrics,
      onProgress,
      shouldAbort,
    });
    const stitched = await stitchFrames(frames, metrics.innerWidth, innerHeight, totalCss);

    return {
      ...stitched,
      viewport: { width: Math.round(metrics.innerWidth), height: Math.round(totalCss) },
      dpr: metrics.dpr || 1,
      truncated,
    };
  }

  async function captureElement({ tabId, windowId, rect, onProgress, shouldAbort }) {
    if (!rect || !(rect.width > 1) || !(rect.height > 1)) {
      throw new Error('The selected element has no visible area.');
    }

    await inject(tabId);
    const metrics = await readMetrics(tabId);
    const innerHeight = Math.max(1, Math.round(metrics.innerHeight));

    if (rect.height <= innerHeight - 2 && rect.width <= metrics.innerWidth + 2) {
      // 元素完整落在视口内：滚到元素附近截一帧再裁剪
      const maxScroll = Math.max(0, (metrics.scrollHeight || innerHeight) - innerHeight);
      const targetY = Math.min(Math.max(0, Math.round(rect.y - 20)), maxScroll);
      const state = await helper(tabId, 'scrollTo', { y: targetY });
      await sleep(FRAME_SETTLE);
      const dataUrl = await captureFrame(tabId, windowId);

      const bitmap = await bitmapFromDataUrl(dataUrl);
      const scaleX = bitmap.width / metrics.innerWidth;
      const scrollY = state && Number.isFinite(state.scrollY) ? state.scrollY : targetY;
      const scrollX = state && Number.isFinite(state.scrollX) ? state.scrollX : 0;

      const cropX = Math.max(0, Math.round((rect.x - scrollX) * scaleX));
      const cropY = Math.max(0, Math.round((rect.y - scrollY) * scaleX));
      const cropW = Math.min(
        Math.max(1, Math.round(rect.width * scaleX)),
        Math.max(1, bitmap.width - cropX)
      );
      const cropH = Math.min(
        Math.max(1, Math.round(rect.height * scaleX)),
        Math.max(1, bitmap.height - cropY)
      );

      const out = makeCanvas(cropW, cropH);
      out.getContext('2d').drawImage(bitmap, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
      const blob = await canvasToBlob(out);
      dispose(bitmap);

      return {
        dataUrl: await blobToDataUrl(blob),
        width: cropW,
        height: cropH,
        viewport: { width: Math.round(rect.width), height: Math.round(rect.height) },
        dpr: metrics.dpr || 1,
        truncated: false,
      };
    }

    // 元素高于视口：先整页拼接，再按矩形裁剪
    const { frames, totalCss, truncated, innerHeight: viewportHeight } = await collectFrames({
      tabId,
      windowId,
      metrics,
      onProgress,
      shouldAbort,
    });
    const stitched = await stitchFrames(frames, metrics.innerWidth, viewportHeight, totalCss);
    const bitmap = await bitmapFromDataUrl(stitched.dataUrl);
    const pxScale = bitmap.width / metrics.innerWidth;

    const cropX = Math.max(0, Math.round(rect.x * pxScale));
    const cropY = Math.max(0, Math.round(rect.y * pxScale));
    const cropW = Math.min(
      Math.max(1, Math.round(rect.width * pxScale)),
      Math.max(1, bitmap.width - cropX)
    );
    const cropH = Math.min(
      Math.max(1, Math.round(rect.height * pxScale)),
      Math.max(1, bitmap.height - cropY)
    );

    const out = makeCanvas(cropW, cropH);
    out.getContext('2d').drawImage(bitmap, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
    const blob = await canvasToBlob(out);
    dispose(bitmap);

    return {
      dataUrl: await blobToDataUrl(blob),
      width: cropW,
      height: cropH,
      viewport: { width: Math.round(rect.width), height: Math.round(rect.height) },
      dpr: metrics.dpr || 1,
      truncated,
    };
  }

  // 对外入口：无论成功失败都还原页面（含固定元素、滚动位置）
  async function capture(options) {
    const {
      tabId,
      windowId,
      mode = 'full',
      rect = null,
      onProgress = null,
      shouldAbort = null,
      url = '',
      title = '',
    } = options || {};

    try {
      const result = mode === 'element'
        ? await captureElement({ tabId, windowId, rect, onProgress, shouldAbort })
        : await captureFullPage({ tabId, windowId, onProgress, shouldAbort });

      return {
        ...result,
        url,
        title,
        source: mode === 'element' ? 'element' : 'fullpage',
        ts: Date.now(),
      };
    } finally {
      try {
        await helper(tabId, 'restore');
      } catch {
        // 页面已导航或关闭时忽略
      }
    }
  }

  return { capture, MAX_CSS_HEIGHT };
})();
