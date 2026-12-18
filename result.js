// result：轮询 job 状态、超时提示、结果展示（复制 URL / 下载 / 打开）
const view = $('view');
const contextEl = $('context');

const TIMEOUT_MS = 60000;
const INTERVAL_MS = 1500;

const query = new URLSearchParams(location.search);
const jobId = query.get('jobId') || '';
const selector = query.get('selector') || '';
const targetUrl = query.get('url') || '';
const localId = query.get('local') || '';

let startedAt = 0;
let timer = null;

function $(id) {
  return document.getElementById(id);
}

$('settingsLink').addEventListener('click', (event) => {
  event.preventDefault();
  chrome.runtime.openOptionsPage();
});

if (localId) initLocal();
else init();
async function initLocal() {
  contextEl.textContent = 'Local capture — stored in your browser';
  $('footNote').textContent =
    'This capture stays in your browser. Open the extension popup → Recent captures to apply templates or a watermark.';

  let item = null;
  try {
    item = await PageOpsHistory.get(Number(localId));
  } catch {
    item = null;
  }
  if (!item) {
    showMessageCard({
      title: 'Capture not found',
      message: 'It was removed from local history or browser storage was cleared.',
    });
    return;
  }
  showLocalResult(item);
}

function showLocalResult(item) {
  const source = item.source === 'element' ? 'element' : item.source === 'fullpage' ? 'full page' : 'visible area';
  const truncated = item.truncated ? ' · truncated at 30,000px' : '';
  view.innerHTML = `
    <div class="card">
      <img class="thumb" src="${item.dataUrl}" alt="Local screenshot" />
      <div class="meta">${item.width} × ${item.height} · ${PageOps.formatBytes(PageOps.dataUrlBytes(item.dataUrl))} · ${source}${truncated}</div>
      <div class="meta">${PageOps.escapeHtml(item.url || '')}</div>
      <div class="btnrow">
        <button id="downloadLocalResult" class="primary">Download PNG</button>
        <button id="copyLocalResult">Copy to clipboard</button>
      </div>
    </div>`;

  $('downloadLocalResult').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const blob = await (await fetch(item.dataUrl)).blob();
      const stamped = await PageOps.stampPng(blob, {
        url: item.url,
        viewport: item.viewport || { width: item.width, height: item.height },
        dpr: item.dpr || 1,
        timestamp: item.ts || Date.now(),
      });
      PageOps.saveBlob(stamped, PageOps.fileNameFor(item.url, item.source || 'screenshot'));
      flash(btn, 'Saved');
    } catch {
      flash(btn, 'Failed');
    } finally {
      btn.disabled = false;
    }
  });

  $('copyLocalResult').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    try {
      await PageOps.copyPng(item.dataUrl);
      flash(btn, 'Copied');
    } catch {
      flash(btn, 'Copy failed');
    }
  });
}

function init() {
  const parts = [];
  if (selector) parts.push(`selector ${selector}`);
  if (targetUrl) parts.push(targetUrl);
  contextEl.textContent = parts.join(' · ') || 'Element screenshot';
  contextEl.title = parts.join(' · ');

  const code = query.get('code');
  if (code) {
    showFailure({ code, message: query.get('message') || 'Capture failed.' });
    return;
  }
  if (!jobId) {
    showFailure({ code: 'bad_request', message: 'No job id was provided.' });
    return;
  }
  startPolling();
}

async function send(msg) {
  try {
    return await chrome.runtime.sendMessage(msg);
  } catch (err) {
    return { ok: false, code: 'internal', message: (err && err.message) || 'Extension error.' };
  }
}

function stopTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

function startPolling() {
  stopTimer();
  startedAt = Date.now();
  schedulePoll();
}

function schedulePoll() {
  if (Date.now() - startedAt > TIMEOUT_MS) {
    showTimeout();
    return;
  }
  renderProgress();
  timer = setTimeout(poll, INTERVAL_MS);
}

async function poll() {
  const res = await send({ type: 'getJob', jobId });
  if (!res.ok) {
    showFailure(res);
    return;
  }
  if (res.status === 'completed') {
    stopTimer();
    showResult(res);
    return;
  }
  if (res.status === 'failed') {
    stopTimer();
    const error = res.errorMessage || '';
    // 云端浏览器打不开本地/内网地址时，给出明确指引
    if (/ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED|ERR_CONNECTION_REFUSED|ERR_ADDRESS_UNREACHABLE|ERR_TIMED_OUT/i.test(error)) {
      showMessageCard({
        title: 'Page not reachable from the cloud',
        message: `${error} — captures run on PageOps' cloud browser, which cannot resolve localhost or intranet hosts. Use the local Visible capture instead.`,
      });
      return;
    }
    showMessageCard({
      title: 'Capture failed',
      message: error || 'The capture failed on the PageOps side. Try again with a shorter delay or a different waitUntil.',
    });
    return;
  }
  if (res.status === 'expired') {
    stopTimer();
    showMessageCard({
      title: 'Job expired',
      message: 'Screenshot results are kept for 7 days. Run the capture again from the extension popup.',
    });
    return;
  }
  schedulePoll();
}

function renderProgress() {
  view.innerHTML = `
    <div class="card">
      <div class="row-center"><span class="spinner"></span><span>Processing your screenshot…</span></div>
      <p>Full-page captures can take longer than viewport captures.</p>
      <div class="meta">Job <span class="mono">${PageOps.escapeHtml(PageOps.shortId(jobId))}</span> · polling every 1.5s · timeout 60s</div>
    </div>`;
}

function showResult(res) {
  const url = res.resultUrl || '';
  const truncated = res.truncated ? ` · truncated at ${res.maxHeight || 10000}px (Free plan cap)` : '';

  view.innerHTML = `
    <div class="card">
      <img class="thumb" src="${PageOps.escapeHtml(url)}" alt="Screenshot result" />
      <div class="meta">Job <span class="mono">${PageOps.escapeHtml(PageOps.shortId(res.jobId || jobId))}</span> · captured via PageOps API${truncated}</div>
      <div class="urlrow">
        <input id="resultUrl" readonly value="${PageOps.escapeHtml(url)}" />
        <button id="copyUrl" class="primary">Copy URL</button>
      </div>
      <div class="btnrow">
        <button id="downloadImage" class="primary">Download image</button>
        <button id="openImage">Open in new tab</button>
      </div>
    </div>`;

  $('copyUrl').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    try {
      await PageOps.copyText(url);
      flash(btn, 'Copied');
    } catch {
      flash(btn, 'Copy failed');
    }
  });

  $('downloadImage').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    const outcome = await PageOps.saveRemoteImage(url, `pageops-${jobId || 'screenshot'}.png`);
    btn.disabled = false;
    if (outcome === 'saved') flash(btn, 'Saved');
  });

  $('openImage').addEventListener('click', () => {
    chrome.tabs.create({ url });
  });
}

function showTimeout() {
  stopTimer();
  view.innerHTML = `
    <div class="card">
      <h2>Still processing</h2>
      <p>This job has been running for more than 60 seconds. Full-page jobs can take longer — you can check again, or look it up manually.</p>
      <div class="urlrow">
        <input readonly value="${PageOps.escapeHtml(jobId)}" />
        <button id="copyJobId">Copy job ID</button>
      </div>
      <div class="btnrow">
        <button id="checkAgain" class="primary">Check again</button>
      </div>
    </div>`;

  $('copyJobId').addEventListener('click', async (event) => {
    try {
      await PageOps.copyText(jobId);
      flash(event.currentTarget, 'Copied');
    } catch {
      flash(event.currentTarget, 'Copy failed');
    }
  });
  $('checkAgain').addEventListener('click', startPolling);
}

function showFailure(res) {
  switch (res.code) {
    case 'no_key':
      return showMessageCard({
        title: 'API key required',
        message: 'Add your PageOps API key to run cloud captures. The free tier includes 500 screenshots per month.',
        actions: [
          { label: 'Get a free API key →', href: PageOps.REGISTER_URL_OPTIONS, primary: true },
          { label: 'Open settings', action: 'settings' },
        ],
      });
    case 'unauthorized':
      return showMessageCard({
        title: 'API key rejected',
        message: 'PageOps returned HTTP 401. Open Settings and save a valid API key.',
        actions: [{ label: 'Open settings', action: 'settings', primary: true }],
      });
    case 'quota':
      return showMessageCard({
        title: 'Quota exceeded',
        message: 'PageOps returned HTTP 402 — your monthly quota is used up.',
        actions: [{ label: 'Upgrade plan', href: PageOps.UPGRADE_URL, primary: true }],
      });
    case 'rate_limited':
      return showMessageCard({
        title: 'Rate limited',
        message: 'PageOps returned HTTP 429. Wait a moment, then start the capture again from the extension popup.',
      });
    case 'not_found':
      return showMessageCard({
        title: 'Job not found',
        message: 'This job does not exist or its result expired (results are kept for 7 days).',
      });
    default:
      return showMessageCard({ title: 'Capture failed', message: res.message || 'Unexpected error.' });
  }
}

function showMessageCard({ title, message, actions = [] }) {
  const buttons = actions
    .map((action, index) => `<button class="${action.primary ? 'primary' : ''}" data-i="${index}">${PageOps.escapeHtml(action.label)}</button>`)
    .join('');

  view.innerHTML = `
    <div class="card error">
      <div class="err-title">${PageOps.escapeHtml(title)}</div>
      <p>${PageOps.escapeHtml(message)}</p>
      ${buttons ? `<div class="btnrow">${buttons}</div>` : ''}
    </div>`;

  actions.forEach((action, index) => {
    const btn = view.querySelector(`[data-i="${index}"]`);
    if (!btn) return;
    btn.addEventListener('click', () => {
      if (action.href) chrome.tabs.create({ url: action.href });
      else if (action.action === 'settings') chrome.runtime.openOptionsPage();
    });
  });
}

function flash(btn, text) {
  const original = btn.textContent;
  btn.textContent = text;
  setTimeout(() => {
    btn.textContent = original;
  }, 1200);
}
