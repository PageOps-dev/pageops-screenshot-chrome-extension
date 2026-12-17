// Background service worker：集中处理 PageOps API 调用、元素拾取注入与结果页跳转
importScripts('api.js');

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, code: 'internal', message: (err && err.message) || 'Unexpected extension error.' }));
  return true; // 保持消息通道，等待异步响应
});

async function handleMessage(msg, sender) {
  switch (msg && msg.type) {
    case 'createJob':
      return createJob(msg.params);
    case 'getJob':
      return getJob(msg.jobId);
    case 'testConnection':
      return testConnection();
    case 'startPick':
      return startPick(msg.options);
    case 'elementPicked':
      return onElementPicked(msg, sender);
    case 'pickCancelled':
      // 取消拾取时清掉暂存的手动 headers/cookies
      await chrome.storage.session.remove('pendingOptions');
      return { ok: true };
    default:
      return { ok: false, code: 'unknown', message: `Unknown message: ${msg && msg.type}` };
  }
}

async function readApiKey() {
  const { apiKey } = await chrome.storage.sync.get('apiKey');
  return (apiKey || '').trim();
}

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

// 统一 API 调用：附带 Bearer key、网络错误与状态码映射、Activity log 记录
async function callApi(path, init = {}, meta = {}) {
  const startedAt = Date.now();
  const method = init.method || 'GET';
  const key = await readApiKey();
  if (!key) return { ok: false, code: 'no_key', message: 'No API key configured.' };

  let res;
  try {
    res = await fetch(`${PageOps.API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
  } catch {
    await logActivity({
      type: meta.type || 'request',
      method,
      path,
      status: 0,
      ok: false,
      code: 'network',
      ms: Date.now() - startedAt,
      jobId: meta.jobId || '',
      requestBody: meta.requestBody || null,
    });
    return { ok: false, code: 'network', message: 'Network error — could not reach api.page-ops.com.' };
  }

  const body = await readJson(res);
  const ms = Date.now() - startedAt;
  const result = res.ok ? { ok: true, body } : PageOps.errorFor(res.status, body);

  await logActivity({
    type: meta.type || 'request',
    method,
    path,
    status: res.status,
    ok: res.ok,
    code: res.ok ? '' : result.code,
    ms,
    jobId: (body && body.jobId) || meta.jobId || '',
    requestBody: meta.requestBody || null,
  });

  if (!res.ok) return result;
  return { ok: true, body, status: res.status, ms };
}

// Activity log：最近 50 次 API 调用，存 storage.local，不含 API key
async function logActivity(entry) {
  try {
    const { activityLog } = await chrome.storage.local.get('activityLog');
    const list = Array.isArray(activityLog) ? activityLog : [];
    list.unshift({ ...entry, ts: Date.now() });
    await chrome.storage.local.set({ activityLog: list.slice(0, 50) });
  } catch {
    // 日志写入失败不影响主流程
  }
}

// 日志里不保留手动 headers/cookies 的具体值（避免 Cookie 落盘）
function sanitizeRequest(params) {
  if (!params || typeof params !== 'object') return null;
  const out = { ...params };
  if (out.headers) out.headers = '[redacted]';
  if (Array.isArray(out.cookies)) out.cookies = `[${out.cookies.length} cookie(s) redacted]`;
  else if (out.cookies) out.cookies = '[redacted]';
  return out;
}

async function createJob(params, type = 'createJob') {
  if (!params || !params.url) return { ok: false, code: 'bad_request', message: 'No page URL available for capture.' };

  const res = await callApi(
    '/screenshots',
    { method: 'POST', body: JSON.stringify(params) },
    { type, requestBody: sanitizeRequest(params) }
  );
  if (!res.ok) return res;

  const job = res.body || {};
  return {
    ok: true,
    jobId: job.jobId,
    status: job.status || 'pending',
    resultUrl: job.result && job.result.url,
    truncated: !!(job.result && job.result.truncated),
    maxHeight: job.result && job.result.maxHeight,
  };
}

async function getJob(jobId) {
  if (!jobId) return { ok: false, code: 'bad_request', message: 'Missing job id.' };

  const res = await callApi(`/screenshots/${encodeURIComponent(jobId)}`, {}, { type: 'getJob', jobId });
  if (!res.ok) return res;

  const job = res.body || {};
  return {
    ok: true,
    jobId: job.jobId || jobId,
    status: job.status,
    resultUrl: job.result && job.result.url,
    truncated: !!(job.result && job.result.truncated),
    maxHeight: job.result && job.result.maxHeight,
    errorMessage: job.errorMessage || '',
  };
}

// GET /webhook-endpoints 仅用于验证 key：200 有效、401 无效
async function testConnection() {
  const res = await callApi('/webhook-endpoints', {}, { type: 'testConnection' });
  if (!res.ok) return res;
  return { ok: true, message: 'Connected — API key accepted.' };
}

async function startPick(options) {
  const key = await readApiKey();
  if (!key) return { ok: false, code: 'no_key', message: 'No API key configured.' };

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.id == null) return { ok: false, code: 'no_tab', message: 'No active tab found.' };
  if (!/^https?:\/\//.test(tab.url || '')) {
    return { ok: false, code: 'unsupported_page', message: 'Only http(s) pages can be captured with the API.' };
  }

  await chrome.storage.session.set({ pendingOptions: options || {} });

  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: elementPicker });
  } catch {
    return { ok: false, code: 'inject_failed', message: 'Cannot access this page. Reload it and try again.' };
  }
  return { ok: true };
}

// 元素拾取完成后创建 job，并在新标签页展示结果
async function onElementPicked(msg, sender) {
  const { pendingOptions } = await chrome.storage.session.get('pendingOptions');
  // 拾取完成后立即清除会话中的参数（含手动 cookies）
  await chrome.storage.session.remove('pendingOptions');
  const tab = sender && sender.tab;
  const url = msg.url || (tab && tab.url) || '';

  const params = { ...(pendingOptions || {}), url, selector: msg.selector, fullPage: false };
  const created = await createJob(params);

  if (!created.ok) {
    await PageOps.openResultTab({ code: created.code, message: created.message, selector: msg.selector, url });
  } else {
    await PageOps.openResultTab({ jobId: created.jobId, selector: msg.selector, url });
  }
  return { ok: true };
}

// 注入到页面执行的拾取脚本（必须是自包含函数，不能引用外部变量）
function elementPicker() {
  if (window.__pageOpsPickerActive) return;
  window.__pageOpsPickerActive = true;

  const root = document.createElement('div');
  root.id = '__pageops-picker-root';
  root.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';

  const box = document.createElement('div');
  box.style.cssText =
    'position:fixed;display:none;pointer-events:none;border:2px solid #38bdf8;border-radius:4px;' +
    'background:rgba(56,189,248,.14);box-shadow:0 0 0 1px rgba(2,6,23,.55);';

  const hint = document.createElement('div');
  hint.textContent = 'Click an element to capture · Esc to cancel';
  hint.style.cssText =
    'position:fixed;left:50%;top:14px;transform:translateX(-50%);max-width:90vw;' +
    'background:#020617;color:#e2e8f0;font:12px/1.6 -apple-system,"Segoe UI",Roboto,sans-serif;' +
    'padding:7px 14px;border:1px solid #1e293b;border-radius:999px;' +
    'box-shadow:0 10px 30px rgba(0,0,0,.55);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';

  root.appendChild(box);
  root.appendChild(hint);
  document.documentElement.appendChild(root);

  let current = null;

  function selectorFor(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) {
      const escaped = CSS.escape(el.id);
      if (document.querySelectorAll(`#${escaped}`).length === 1) return `#${escaped}`;
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement && parts.length < 6) {
      let part = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        const sameTag = Array.prototype.filter.call(parent.children, (child) => child.tagName === node.tagName);
        if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ');
  }

  function onMove(e) {
    const el = e.target;
    if (!el || el.nodeType !== 1 || el === root || root.contains(el)) return;
    current = el;
    const r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = `${r.left}px`;
    box.style.top = `${r.top}px`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;
    hint.textContent = `${selectorFor(el)} — click to capture · Esc to cancel`;
  }

  function onClick(e) {
    e.preventDefault();
    e.stopPropagation();
    const el = current || e.target;
    if (!el || el.nodeType !== 1) return;
    const selector = selectorFor(el);
    cleanup();
    chrome.runtime.sendMessage({ type: 'elementPicked', selector, url: location.href });
  }

  function onKeyDown(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    cleanup();
    chrome.runtime.sendMessage({ type: 'pickCancelled' });
  }

  function swallow(e) {
    e.preventDefault();
    e.stopPropagation();
  }

  function cleanup() {
    window.__pageOpsPickerActive = false;
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('mousedown', swallow, true);
    document.removeEventListener('mouseup', swallow, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    root.remove();
  }

  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('mousedown', swallow, true);
  document.addEventListener('mouseup', swallow, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
}
