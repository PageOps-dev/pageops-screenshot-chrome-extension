// options：保存 / 掩码显示 API key，测试连接，注册引导
const $ = (id) => document.getElementById(id);

const input = $('apiKey');
const toggleReveal = $('toggleReveal');
const saveBtn = $('saveKey');
const testBtn = $('testConnection');
const maskedKey = $('maskedKey');
const feedback = $('feedback');
const registerLink = $('registerLink');

registerLink.href = PageOps.REGISTER_URL_OPTIONS;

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
