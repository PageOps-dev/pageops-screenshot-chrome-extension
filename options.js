// options：保存 / 掩码显示 API key，测试连接，注册引导
const $ = (id) => document.getElementById(id);

const input = $('apiKey');
const toggleReveal = $('toggleReveal');
const saveBtn = $('saveKey');
const testBtn = $('testConnection');
const maskedKey = $('maskedKey');
const feedback = $('feedback');
const registerLink = $('registerLink');
const logCount = $('logCount');
const logList = $('logList');
const clearLog = $('clearLog');

// Activity log 缓存（storage.local，最近 50 条）
let logEntries = [];

registerLink.href = PageOps.REGISTER_URL_OPTIONS;
$('desktopLink').href = PageOps.DESKTOP_URL;
$('n8nLink').href = PageOps.N8N_URL;

init();

async function init() {
  const { apiKey } = await chrome.storage.sync.get('apiKey');
  const key = (apiKey || '').trim();
  if (key) {
    input.value = key;
    maskedKey.textContent = mask(key);
  }

  saveBtn.addEventListener('click', saveKey);
  testBtn.addEventListener('click', testConnection);
  toggleReveal.addEventListener('click', () => {
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    toggleReveal.textContent = reveal ? 'Hide' : 'Show';
  });
  clearLog.addEventListener('click', clearLogEntries);
  logList.addEventListener('click', onLogClick);

  // 后台写入新日志时实时刷新
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.activityLog) renderLog();
  });

  await renderLog();
}

function mask(key) {
  if (!key) return 'not set';
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 4)}••••••${key.slice(-4)}`;
}

function setFeedback(text, kind) {
  feedback.textContent = text;
  feedback.className = `feedback ${kind || ''}`;
}

async function saveKey() {
  const key = input.value.trim();
  if (!key) {
    setFeedback('Enter an API key first.', 'err');
    return;
  }
  await chrome.storage.sync.set({ apiKey: key });
  maskedKey.textContent = mask(key);
  setFeedback('Saved.', 'ok');
}

async function testConnection() {
  // 先用输入框中的值，未保存时提示保存
  const key = input.value.trim();
  if (!key) {
    setFeedback('Enter an API key first.', 'err');
    return;
  }

  const stored = await chrome.storage.sync.get('apiKey');
  if ((stored.apiKey || '').trim() !== key) {
    setFeedback('Save the key before testing the connection.', 'err');
    return;
  }

  setFeedback('Testing…');
  testBtn.disabled = true;

  let res;
  try {
    res = await chrome.runtime.sendMessage({ type: 'testConnection' });
  } catch (err) {
    res = { ok: false, code: 'internal', message: (err && err.message) || 'Extension error.' };
  }

  testBtn.disabled = false;

  if (res && res.ok) {
    setFeedback('Connected — API key accepted (HTTP 200).', 'ok');
    return;
  }
  if (res && res.code === 'unauthorized') {
    setFeedback('API key rejected (HTTP 401). Check the key and save it again.', 'err');
    return;
  }
  setFeedback((res && res.message) || 'Connection test failed.', 'err');
}

// ---------- Activity log：状态码 / 耗时 / jobId / 错误码，可复制 cURL ----------

async function renderLog() {
  const { activityLog } = await chrome.storage.local.get('activityLog');
  logEntries = Array.isArray(activityLog) ? activityLog : [];

  if (!logEntries.length) {
    logCount.textContent = 'No calls yet.';
    logList.innerHTML = '<div class="log-empty">Cloud capture attempts appear here with status code, timing, job ID and error code.</div>';
    return;
  }

  logCount.textContent = `${logEntries.length} recent call${logEntries.length === 1 ? '' : 's'} (max 50).`;
  logList.innerHTML = logEntries
    .map((entry, index) => {
      const status = entry.status ? String(entry.status) : 'net';
      const parts = [`${entry.method || 'GET'} ${entry.path || ''}`, `${entry.ms} ms`];
      if (entry.jobId) parts.push(`job ${PageOps.shortId(entry.jobId)}`);
      if (entry.code) parts.push(`code ${entry.code}`);
      parts.push(new Date(entry.ts).toLocaleString());
      return `
        <div class="log-item">
          <div class="log-head">
            <span class="log-type">${PageOps.escapeHtml(entry.type || 'request')}</span>
            <span class="chip ${entry.ok ? 'ok' : 'err'}">${PageOps.escapeHtml(status)}</span>
            <button type="button" data-i="${index}">Copy cURL</button>
          </div>
          <div class="log-meta">${PageOps.escapeHtml(parts.join(' · '))}</div>
        </div>`;
    })
    .join('');
}

async function onLogClick(event) {
  const btn = event.target.closest('button[data-i]');
  if (!btn) return;
  const entry = logEntries[Number(btn.dataset.i)];
  if (!entry) return;
  const label = btn.textContent;
  try {
    await PageOps.copyText(PageOps.curlFor(entry));
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Copy failed';
  }
  setTimeout(() => {
    btn.textContent = label;
  }, 1200);
}

async function clearLogEntries() {
  await chrome.storage.local.remove('activityLog');
  await renderLog();
}
