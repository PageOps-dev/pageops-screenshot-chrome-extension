// batch：批量 URL 截图 —— 最多 20 个，并发 3，429 自动退避，结果可下载
const $ = (id) => document.getElementById(id);

const els = {
  urls: $('batchUrls'),
  urlCount: $('urlCount'),
  waitUntil: $('optWaitUntil'),
  delayMs: $('optDelayMs'),
  width: $('optWidth'),
  height: $('optHeight'),
  device: $('optDevice'),
  colorScheme: $('optColorScheme'),
  fullPage: $('optFullPage'),
  autoScroll: $('optAutoScroll'),
  headers: $('optHeaders'),
  cookies: $('optCookies'),
  startBatch: $('startBatch'),
  stopBatch: $('stopBatch'),
  formMsg: $('formMsg'),
  summary: $('summary'),
  results: $('results'),
  downloadHint: $('downloadHint'),
  downloadAll: $('downloadAll'),
  clearResults: $('clearResults'),
  keyBanner: $('keyBanner'),
};

const MAX_URLS = 20;
const CONCURRENCY = 3;
const POLL_INTERVAL = 1500;
const POLL_TIMEOUT = 120000;
const MAX_RATE_RETRIES = 4;
// 进度只记 URL/状态/jobId，不写手动 headers/cookies
const STATE_KEY = 'batchState';

const STATUS_LABELS = {
  queued: 'queued',
  creating: 'starting',
  polling: 'waiting',
  done: 'done',
  failed: 'failed',
  stopped: 'stopped',
};

let items = [];
let cursor = 0;
let running = 0;
let stopped = false;
let batchActive = false;
let batchParams = null;
let persistTimer = null;

init();

async function init() {
  $('settingsLink').addEventListener('click', (event) => {
    event.preventDefault();
    chrome.runtime.openOptionsPage();
  });
  els.startBatch.addEventListener('click', startBatch);
  els.stopBatch.addEventListener('click', stopBatch);
  els.downloadAll.addEventListener('click', downloadAll);
  els.clearResults.addEventListener('click', clearResults);
  els.urls.addEventListener('input', updateUrlCount);
  els.results.addEventListener('click', onRowAction);

  updateUrlCount();
  await renderKeyBanner();
  await restoreState();
}

async function renderKeyBanner() {
  const { apiKey } = await chrome.storage.sync.get('apiKey');
  els.keyBanner.hidden = (apiKey || '').trim().length > 0;
}

function updateUrlCount() {
  const lines = els.urls.value.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
  els.urlCount.textContent = `${lines.length}/${MAX_URLS}`;
}

// ---------- storage.session：关掉页面后重新打开还能看到上一次批量 ----------

function persistState() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(async () => {
    try {
      if (!items.length) {
        await chrome.storage.session.remove(STATE_KEY);
        return;
      }
      await chrome.storage.session.set({
        [STATE_KEY]: {
          items: items.map((item) => ({
            url: item.url,
            status: item.status,
            jobId: item.jobId,
            resultUrl: item.resultUrl,
            error: item.error,
            truncated: item.truncated,
            // note（429 倒计时等临时提示）不持久化
          })),
          savedAt: Date.now(),
        },
      });
    } catch {
      // session 存储不可用时忽略，不影响当前批次
    }
  }, 250);
}

async function restoreState() {
  let saved;
  try {
    ({ [STATE_KEY]: saved } = await chrome.storage.session.get(STATE_KEY));
  } catch {
    return;
  }
  if (!saved || !Array.isArray(saved.items) || !saved.items.length) return;

  const known = ['queued', 'creating', 'polling', 'done', 'failed', 'stopped'];
  items = saved.items
    .filter((item) => item && typeof item.url === 'string')
    .map((item) => ({
      url: item.url,
      status: known.includes(item.status) ? item.status : 'failed',
      jobId: typeof item.jobId === 'string' ? item.jobId : '',
      resultUrl: typeof item.resultUrl === 'string' ? item.resultUrl : '',
      error: typeof item.error === 'string' ? item.error : '',
      note: '',
      truncated: !!item.truncated,
    }));
  if (!items.length) return;

  els.urls.value = items.map((item) => item.url).join('\n');
  updateUrlCount();

  // 有 jobId 的继续轮询（不会新建任务、不消耗额度）；其余标记为中断
  const resumable = [];
  items.forEach((item) => {
    if (item.status === 'polling' && item.jobId) {
      item.note = 'Resuming…';
      resumable.push(item);
    } else if (item.status === 'queued' || item.status === 'creating') {
      item.status = 'stopped';
      item.error = 'The page was closed before this job started.';
    }
  });

  renderResults();
  updateSummary();

  if (!resumable.length) return;

  batchActive = true;
  stopped = false;
  running = 0;
  cursor = items.length;
  els.startBatch.disabled = true;
  els.stopBatch.disabled = false;
  setFormMessage('Resuming job polling from the previous session.', 'ok');

  resumable.forEach((item) => {
    running += 1;
    renderItem(item);
    pollJob(item)
      .catch(() => {
        item.status = 'failed';
        item.error = 'Unexpected error while resuming polling.';
      })
      .finally(() => {
        running -= 1;
        renderItem(item);
        updateSummary();
        if (running === 0) finishBatch();
      });
  });
  updateSummary();
}

function setFormMessage(text, kind) {
  els.formMsg.textContent = text || '';
  els.formMsg.className = `msg${kind ? ` ${kind}` : ''}`;
}

function buildOptions() {
  const params = { fullPage: els.fullPage.checked };

  if (els.waitUntil.value) params.waitUntil = els.waitUntil.value;

  const delay = Number(els.delayMs.value);
  if (els.delayMs.value !== '' && Number.isFinite(delay) && delay >= 0) params.delayMs = Math.round(delay);

  const width = Number(els.width.value);
  const height = Number(els.height.value);
  if (width > 0 && height > 0) params.viewport = { width: Math.round(width), height: Math.round(height) };

  if (els.device.value) params.device = els.device.value;
  if (els.colorScheme.value) params.colorScheme = els.colorScheme.value;
  params.autoScroll = els.autoScroll.checked;
  return params;
}

// 一行一个 URL：允许省略协议，去重，校验 http(s)
function parseUrls(text) {
  const lines = String(text || '').split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
  const urls = [];
  const seen = new Set();
  const invalid = [];

  lines.forEach((line) => {
    const candidate = /^https?:\/\//i.test(line) ? line : `https://${line}`;
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      invalid.push(line);
      return;
    }
    if (!/^https?:$/.test(parsed.protocol)) {
      invalid.push(line);
      return;
    }
    if (seen.has(parsed.href)) return;
    seen.add(parsed.href);
    urls.push(parsed.href);
  });

  if (invalid.length) {
    const preview = invalid.slice(0, 3).join(', ');
    return { error: `Not a valid http(s) URL: ${preview}${invalid.length > 3 ? '…' : ''}` };
  }
  return { urls };
}

async function startBatch() {
  if (batchActive) return;

  const parsed = parseUrls(els.urls.value);
  if (parsed.error) return setFormMessage(parsed.error, 'err');
  if (!parsed.urls.length) return setFormMessage('Add at least one URL.', 'err');
  if (parsed.urls.length > MAX_URLS) {
    return setFormMessage(`Batch is limited to ${MAX_URLS} URLs (found ${parsed.urls.length}).`, 'err');
  }

  const auth = PageOps.applyManualAuth(buildOptions(), {
    headers: els.headers.value,
    cookies: els.cookies.value,
  });
  if (!auth.ok) return setFormMessage(auth.message, 'err');

  const { apiKey } = await chrome.storage.sync.get('apiKey');
  if (!(apiKey || '').trim()) {
    els.keyBanner.hidden = false;
    return setFormMessage('Add your API key in Settings first.', 'err');
  }

  items = parsed.urls.map((url) => ({
    url,
    status: 'queued',
    jobId: '',
    resultUrl: '',
    error: '',
    note: '',
    truncated: false,
  }));
  batchParams = auth.params;
  cursor = 0;
  running = 0;
  stopped = false;
  batchActive = true;
  els.startBatch.disabled = true;
  els.stopBatch.disabled = false;
  setFormMessage('');
  renderResults();
  updateSummary();
  pump();
}

function stopBatch() {
  if (!batchActive) return;
  stopped = true;
  els.stopBatch.disabled = true;
  items.forEach((item) => {
    if (item.status === 'queued') item.status = 'stopped';
  });
  renderResults();
  updateSummary();
  persistState();
}

// 并发调度：最多同时 3 个 URL；每个 URL 串行走 createJob → 轮询
function pump() {
  while (!stopped && running < CONCURRENCY && cursor < items.length) {
    const item = items[cursor];
    cursor += 1;
    running += 1;

    processItem(item)
      .catch((err) => {
        item.status = 'failed';
        item.error = (err && err.message) || 'Unexpected extension error.';
      })
      .finally(() => {
        running -= 1;
        renderItem(item);
        updateSummary();
        pump();
      });
  }

  if (running === 0 && (stopped || cursor >= items.length)) finishBatch();
}

function finishBatch() {
  if (!batchActive) return;
  batchActive = false;
  els.startBatch.disabled = false;
  els.stopBatch.disabled = true;
  updateSummary();
  persistState();
}

async function processItem(item) {
  if (stopped) {
    item.status = 'stopped';
    return;
  }

  if (!PageOps.canCloudReach(item.url)) {
    item.status = 'failed';
    item.error = 'Only reachable on your machine — the cloud browser cannot open local or intranet hosts.';
    return;
  }

  item.status = 'creating';
  renderItem(item);

  const created = await createJobWithBackoff(item, { ...batchParams, url: item.url });
  if (!created) {
    item.status = 'stopped';
    return;
  }
  if (!created.ok) {
    item.status = 'failed';
    item.error = describeError(created);
    return;
  }

  item.jobId = created.jobId || '';
  item.note = '';
  item.status = 'polling';
  renderItem(item);

  await pollJob(item);
}

// 429 退避重试：1s → 2s → 4s → 8s，之后按失败处理
async function createJobWithBackoff(item, params) {
  for (let attempt = 0; attempt <= MAX_RATE_RETRIES; attempt += 1) {
    if (stopped) return null;

    const res = await send({ type: 'createJob', params });
    if (res && res.ok) return res;

    const rateLimited = res && res.code === 'rate_limited';
    if (rateLimited && attempt < MAX_RATE_RETRIES) {
      const wait = 1000 * 2 ** attempt;
      item.note = `Rate limited — retrying in ${Math.round(wait / 1000)}s`;
      renderItem(item);
      await sleep(wait);
      continue;
    }
    return res || { ok: false, code: 'internal', message: 'No response from the extension.' };
  }
  return { ok: false, code: 'rate_limited', message: 'Rate limited after several retries.' };
}

async function pollJob(item) {
  const deadline = Date.now() + POLL_TIMEOUT;

  while (!stopped) {
    await sleep(POLL_INTERVAL);
    if (stopped) break;

    if (Date.now() > deadline) {
      item.status = 'failed';
      item.error = `Still processing after ${Math.round(POLL_TIMEOUT / 1000)}s — check the job in your PageOps dashboard.`;
      return;
    }

    const res = await send({ type: 'getJob', jobId: item.jobId });
    if (res && !res.ok && res.code === 'rate_limited') {
      // 轮询阶段的 429 只放慢节奏，不算失败
      await sleep(2000);
      continue;
    }
    if (!res || !res.ok) {
      item.status = 'failed';
      item.error = res ? describeError(res) : 'No response from the extension.';
      return;
    }

    if (res.status === 'completed') {
      item.status = 'done';
      item.resultUrl = res.resultUrl || '';
      item.truncated = !!res.truncated;
      return;
    }
    if (res.status === 'failed') {
      item.status = 'failed';
      item.error = res.errorMessage || 'Capture failed on the PageOps side.';
      return;
    }
    if (res.status === 'expired') {
      item.status = 'failed';
      item.error = 'Job expired before it completed.';
      return;
    }
  }

  item.status = 'stopped';
}

function describeError(res) {
  switch (res.code) {
    case 'no_key':
      return 'No API key configured.';
    case 'unauthorized':
      return 'API key rejected (HTTP 401) — check it in Settings.';
    case 'quota':
      return 'Monthly quota exceeded (HTTP 402).';
    case 'rate_limited':
      return 'Rate limited (HTTP 429) after several retries.';
    case 'network':
      return 'Network error — could not reach api.page-ops.com.';
    case 'bad_request':
      return res.message || 'Request rejected (HTTP 400).';
    default:
      return res.message || `Request failed (${res.code || 'unknown'}).`;
  }
}

function statusChip(item) {
  const label = STATUS_LABELS[item.status] || item.status;
  const kind = item.status === 'done'
    ? 'done'
    : item.status === 'failed' || item.status === 'stopped'
      ? 'failed'
      : item.status === 'queued'
        ? ''
        : 'active';
  return `<span class="chip ${kind}">${PageOps.escapeHtml(label)}</span>`;
}

function rowHtml(item, index) {
  const meta = [];
  if (item.jobId) meta.push(`job ${PageOps.shortId(item.jobId)}`);
  if (item.note) meta.push(item.note);
  if (item.error) meta.push(item.error);
  if (item.truncated) meta.push('truncated at plan height cap');

  const thumb = item.status === 'done' && item.resultUrl
    ? `<img class="thumb" src="${PageOps.escapeHtml(item.resultUrl)}" alt="" />`
    : '';

  const actions = item.status === 'done' && item.resultUrl
    ? `<div class="row-actions">
        <button data-act="copy" data-index="${index}" type="button">Copy URL</button>
        <button data-act="download" data-index="${index}" type="button" title="Saves to Chrome's default download folder">Download</button>
        <button data-act="open" data-index="${index}" type="button">Open</button>
      </div>`
    : '';

  return `
    <div class="row ${item.status}" data-row="${index}">
      <div class="row-main">
        <div class="row-head">
          <span class="idx">${index + 1}</span>
          <span class="url" title="${PageOps.escapeHtml(item.url)}">${PageOps.escapeHtml(item.url)}</span>
          ${statusChip(item)}
        </div>
        ${meta.length ? `<div class="row-meta">${PageOps.escapeHtml(meta.join(' · '))}</div>` : ''}
        ${actions}
      </div>
      ${thumb}
    </div>`;
}

function renderResults() {
  if (!items.length) {
    els.results.innerHTML = '<div class="empty">Paste URLs above, adjust the options, then start the batch.</div>';
    persistState();
    return;
  }
  els.results.innerHTML = items.map((item, index) => rowHtml(item, index)).join('');
  persistState();
}

// 只重绘单行，避免每 1.5s 轮询导致整列表闪烁
function renderItem(item) {
  const index = items.indexOf(item);
  if (index < 0) return;
  const row = els.results.querySelector(`[data-row="${index}"]`);
  if (!row) return;
  row.outerHTML = rowHtml(item, index);
  persistState();
}

function updateSummary() {
  const done = items.filter((item) => item.status === 'done' && item.resultUrl).length;
  els.downloadAll.disabled = batchActive || done === 0;
  els.clearResults.disabled = batchActive || items.length === 0;

  if (!items.length) {
    els.summary.textContent = 'No batch running.';
    return;
  }
  const count = (status) => items.filter((item) => item.status === status).length;
  const failed = count('failed') + count('stopped');
  const pending = items.length - count('done') - failed;
  els.summary.textContent = `${items.length} URLs · ${count('done')} done · ${failed} failed · ${pending} in progress`;
}

// 一键下载全部已完成结果：逐条 fetch，避免 CORS 失败时连开 20 个标签页
async function downloadAll() {
  const done = items.filter((item) => item.status === 'done' && item.resultUrl);
  if (!done.length) return;

  const label = els.downloadAll.textContent;
  els.downloadAll.disabled = true;
  let saved = 0;

  for (let i = 0; i < done.length; i += 1) {
    els.downloadAll.textContent = `Downloading ${i + 1}/${done.length}…`;
    const item = done[i];
    try {
      const res = await fetch(item.resultUrl, { mode: 'cors' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      // 同名文件加序号，避免浏览器反复提示覆盖
      const name = PageOps.fileNameFor(item.url, 'screenshot').replace(/\.png$/, `-${i + 1}.png`);
      PageOps.saveBlob(blob, name);
      saved += 1;
    } catch {
      // 跨域受限的结果请用行内 Open 单条查看
    }
    await sleep(400); // 给 Chrome 连续下载留出间隔
  }

  els.downloadAll.textContent = `Saved ${saved}/${done.length}`;
  els.downloadHint.textContent = saved === done.length
    ? `Saved ${saved} file${saved === 1 ? '' : 's'} to Chrome's default download folder.`
    : `Saved ${saved}/${done.length} — the rest could not be fetched, use Open per row.`;
  setTimeout(() => {
    els.downloadAll.textContent = label;
    updateSummary();
  }, 1600);
}

function clearResults() {
  if (batchActive) return;
  items = [];
  cursor = 0;
  setFormMessage('');
  renderResults();
  updateSummary();
  persistState(); // items 为空时 persistState 会删除已存的状态
}

async function onRowAction(event) {
  const btn = event.target.closest('button[data-act]');
  if (!btn) return;

  const item = items[Number(btn.dataset.index)];
  if (!item || !item.resultUrl) return;

  if (btn.dataset.act === 'open') {
    chrome.tabs.create({ url: item.resultUrl });
    return;
  }

  if (btn.dataset.act === 'copy') {
    try {
      await PageOps.copyText(item.resultUrl);
      flash(btn, 'Copied');
    } catch {
      flash(btn, 'Copy failed');
    }
    return;
  }

  if (btn.dataset.act === 'download') {
    btn.disabled = true;
    const outcome = await PageOps.saveRemoteImage(item.resultUrl, PageOps.fileNameFor(item.url, 'screenshot'));
    btn.disabled = false;
    if (outcome === 'saved') {
      els.downloadHint.textContent = "Saved to Chrome's default download folder.";
      flash(btn, 'Saved');
    } else {
      els.downloadHint.textContent = 'Could not fetch the file directly — opened it in a new tab; save it from there.';
    }
  }
}

function flash(btn, text) {
  const original = btn.textContent;
  btn.textContent = text;
  setTimeout(() => {
    btn.textContent = original;
  }, 1200);
}

async function send(msg) {
  try {
    return await chrome.runtime.sendMessage(msg);
  } catch (err) {
    return { ok: false, code: 'internal', message: (err && err.message) || 'Extension error.' };
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
