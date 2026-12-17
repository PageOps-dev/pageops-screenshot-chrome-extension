// popup：本地可视区截图（免费） + 两个 API 入口（全页 / 元素）
const $ = (id) => document.getElementById(id);

const els = {
  openSettings: $('openSettings'),
  captureVisible: $('captureVisible'),
  captureFullPage: $('captureFullPage'),
  captureElement: $('captureElement'),
  waitUntil: $('optWaitUntil'),
  delayMs: $('optDelayMs'),
  width: $('optWidth'),
  height: $('optHeight'),
  device: $('optDevice'),
  colorScheme: $('optColorScheme'),
  autoScroll: $('optAutoScroll'),
  fullPage: $('optFullPage'),
  exportPanel: $('exportPanel'),
  template: $('optTemplate'),
  background: $('optBackground'),
  posterTitle: $('optPosterTitle'),
  posterSubtitle: $('optPosterSubtitle'),
  accent: $('optAccent'),
  brand: $('optBrand'),
  watermark: $('optWatermark'),
  watermarkText: $('optWatermarkText'),
  watermarkPos: $('optWatermarkPos'),
  watermarkOpacity: $('optWatermarkOpacity'),
  exportImage: $('exportImage'),
  output: $('output'),
  status: $('status'),
};

// 最近一次本地截图（模板导出/复制代码的数据源）
let lastCapture = null;

init();

async function init() {
  await renderStatus();
  els.openSettings.addEventListener('click', () => chrome.runtime.openOptionsPage());
  els.captureVisible.addEventListener('click', captureVisibleArea);
  els.captureFullPage.addEventListener('click', captureFullPage);
  els.captureElement.addEventListener('click', startElementPick);

  els.exportImage.addEventListener('click', exportImage);
  $('copyDataUrl').addEventListener('click', (event) => copyAs('data', event.currentTarget));
  $('copyImgTag').addEventListener('click', (event) => copyAs('img', event.currentTarget));
  $('copyCss').addEventListener('click', (event) => copyAs('css', event.currentTarget));

  // 打开图标即捕获当前可视区（非 http(s) 页面不自动触发，避免报错噪音）
  const tab = await currentTab();
  if (isApiCapturable(tab)) captureVisibleArea();
}

async function renderStatus() {
  const { apiKey } = await chrome.storage.sync.get('apiKey');
  const configured = (apiKey || '').trim().length > 0;
  els.status.innerHTML = configured
    ? '<span class="dot ok"></span>API key configured'
    : `<span class="dot off"></span>No API key — <a href="${PageOps.REGISTER_URL}" target="_blank" rel="noreferrer">Get one free →</a>`;
}

async function currentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// 本地/内网地址：云端浏览器无法解析，直接引导用本地可视区截图
function showLocalOnly(url) {
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    // 保留原始字符串
  }
  showMessageCard({
    title: 'Only reachable on your machine',
    message: `${host} resolves only on your local machine or network, so the PageOps cloud browser cannot open it. Use the local Visible capture instead.`,
    actions: [{ label: 'Capture visible area', action: 'visible', primary: true }],
  });
}

function isApiCapturable(tab) {
  return !!tab && /^https?:\/\//.test(tab.url || '');
}

function setBusy(busy) {
  [els.captureVisible, els.captureFullPage, els.captureElement].forEach((btn) => {
    btn.disabled = busy;
  });
}

function clearOutput() {
  els.output.className = 'output hidden';
  els.output.innerHTML = '';
  els.exportPanel.classList.add('hidden');
}

function showProgress(label) {
  els.output.className = 'output';
  els.output.innerHTML = `<div class="card progress"><span class="spinner"></span><span>${PageOps.escapeHtml(label)}</span></div>`;
}

function collectOptions(fullPageFlag) {
  const params = { fullPage: fullPageFlag };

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

async function send(msg) {
  try {
    return await chrome.runtime.sendMessage(msg);
  } catch (err) {
    return { ok: false, code: 'internal', message: (err && err.message) || 'Extension error.' };
  }
}

// ---------- 免费：可视区截图（纯本地） ----------
async function captureVisibleArea() {
  clearOutput();
  lastCapture = null;
  setBusy(true);
  showProgress('Capturing visible area…');
  try {
    const tab = await currentTab();
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    const size = await imageSize(dataUrl);
    lastCapture = {
      dataUrl,
      width: size.width,
      height: size.height,
      url: (tab && tab.url) || '',
      title: (tab && tab.title) || '',
    };
    renderLocalResult(dataUrl, size.width, size.height);
    els.exportPanel.classList.remove('hidden');
  } catch (err) {
    showMessageCard({
      title: 'Capture failed',
      message: `${(err && err.message) || err}. Note: chrome:// pages and the Chrome Web Store cannot be captured.`,
    });
  } finally {
    setBusy(false);
  }
}

function imageSize(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('Could not read the captured image'));
    img.src = dataUrl;
  });
}

function renderLocalResult(dataUrl, width, height) {
  els.output.className = 'output';
  els.output.innerHTML = `
    <div class="card">
      <img class="thumb" src="${dataUrl}" alt="Visible area screenshot" />
      <div class="meta">${width} × ${height} · ${PageOps.formatBytes(PageOps.dataUrlBytes(dataUrl))} · local capture</div>
      <div class="btnrow">
        <button id="downloadLocal" class="primary">Download PNG</button>
        <button id="copyLocal" class="ghost">Copy to clipboard</button>
      </div>
    </div>`;

  $('downloadLocal').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    const watermark = buildWatermark();
    try {
      if (!watermark.enabled) {
        PageOps.saveDataUrl(dataUrl, PageOps.fileNameFor(lastCapture.url, 'screenshot'));
        return;
      }
      const bitmap = await PageOpsRender.loadBitmap(dataUrl);
      const blob = await PageOpsRender.renderOriginal(bitmap, watermark);
      PageOps.saveBlob(blob, PageOps.fileNameFor(lastCapture.url, 'watermarked'));
    } catch {
      flash(btn, 'Failed');
    }
  });

  $('copyLocal').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    try {
      await PageOps.copyPng(dataUrl);
      flash(btn, 'Copied');
    } catch {
      flash(btn, 'Copy failed');
    }
  });
}

function flash(btn, text) {
  const original = btn.textContent;
  btn.textContent = text;
  setTimeout(() => {
    btn.textContent = original;
  }, 1200);
}

// ---------- 本地导出：模板海报 / 水印 / 复制为代码 ----------

function buildWatermark() {
  const text = els.watermarkText.value.trim();
  return {
    enabled: els.watermark.checked && text.length > 0,
    text,
    position: els.watermarkPos.value,
    opacity: Number(els.watermarkOpacity.value),
  };
}

function buildPosterConfig(templateId) {
  const brandText = els.brand.value.trim();
  return {
    ...PageOpsRender.DEFAULT_CONFIG,
    templateId,
    title: els.posterTitle.value.trim(),
    subtitle: els.posterSubtitle.value.trim(),
    brandText,
    showBrand: brandText.length > 0,
    accentColor: els.accent.value,
    backgroundStyle: els.background.value,
  };
}

async function exportImage() {
  if (!lastCapture) return;
  const btn = els.exportImage;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Rendering…';
  try {
    const bitmap = await PageOpsRender.loadBitmap(lastCapture.dataUrl);
    const watermark = buildWatermark();
    const templateId = els.template.value;
    let blob;
    let suffix;

    if (templateId === 'original') {
      blob = await PageOpsRender.renderOriginal(bitmap, watermark);
      suffix = watermark.enabled ? 'watermarked' : 'screenshot';
    } else {
      blob = await PageOpsRender.renderPoster(
        bitmap,
        buildPosterConfig(templateId),
        {
          url: lastCapture.url,
          viewport: { width: lastCapture.width, height: lastCapture.height },
          timestamp: Date.now(),
        },
        watermark
      );
      suffix = templateId;
    }

    PageOps.saveBlob(blob, PageOps.fileNameFor(lastCapture.url, suffix));
    btn.textContent = 'Saved';
  } catch (err) {
    showMessageCard({ title: 'Export failed', message: (err && err.message) || 'Could not render the image.' });
  } finally {
    setTimeout(() => {
      btn.textContent = label;
      btn.disabled = false;
    }, 1200);
  }
}

async function copyAs(kind, btn) {
  if (!lastCapture) return;
  const { dataUrl, url } = lastCapture;
  const host = PageOps.hostOf(url) || 'page';
  const text = kind === 'img'
    ? `<img src="${dataUrl}" alt="Screenshot of ${host}">`
    : kind === 'css'
      ? `background-image: url("${dataUrl}");`
      : dataUrl;
  try {
    await PageOps.copyText(text);
    flash(btn, 'Copied');
  } catch {
    flash(btn, 'Copy failed');
  }
}

// ---------- 高级：云端 API 截图 ----------

async function captureFullPage() {
  clearOutput();
  const tab = await currentTab();
  if (!isApiCapturable(tab)) {
    showMessageCard({ title: 'Page not supported', message: 'Only http(s) pages can be captured with the API.' });
    return;
  }
  if (!PageOps.canCloudReach(tab.url)) {
    showLocalOnly(tab.url);
    return;
  }

  setBusy(true);
  showProgress('Creating job — full-page captures can take a while…');
  const params = collectOptions(els.fullPage.checked);
  params.url = tab.url;

  const created = await send({ type: 'createJob', params });
  setBusy(false);

  if (!created.ok) {
    showFailure(created);
    return;
  }
  await PageOps.openResultTab({ jobId: created.jobId, url: tab.url });
}

async function startElementPick() {
  clearOutput();
  const tab = await currentTab();
  if (!isApiCapturable(tab)) {
    showMessageCard({ title: 'Page not supported', message: 'Only http(s) pages can be captured with the API.' });
    return;
  }
  if (!PageOps.canCloudReach(tab.url)) {
    showLocalOnly(tab.url);
    return;
  }

  setBusy(true);
  showProgress('Preparing element picker…');
  const res = await send({ type: 'startPick', options: collectOptions(false) });
  setBusy(false);

  if (!res.ok) {
    showFailure(res);
    return;
  }
  // 关闭 popup，让页面上的拾取遮罩可直接操作
  window.close();
}

// ---------- 错误 / 引导卡片 ----------

function showFailure(res) {
  switch (res.code) {
    case 'no_key':
      return showMessageCard({
        title: 'API key required',
        message: 'Full-page and element captures run on the PageOps API — the free tier includes 500 screenshots per month.',
        actions: [
          { label: 'Get a free API key →', href: PageOps.REGISTER_URL, primary: true },
          { label: 'Open settings', action: 'settings' },
        ],
      });
    case 'unauthorized':
      return showMessageCard({
        title: 'API key rejected',
        message: 'Check the key in Settings — it may have been rotated or revoked.',
        actions: [{ label: 'Open settings', action: 'settings', primary: true }],
      });
    case 'quota':
      return showMessageCard({
        title: 'Quota exceeded',
        message: 'Your monthly PageOps quota is used up. Upgrade your plan to keep capturing.',
        actions: [{ label: 'Upgrade plan', href: PageOps.UPGRADE_URL, primary: true }],
      });
    case 'rate_limited':
      return showMessageCard({
        title: 'Rate limited',
        message: 'PageOps is receiving too many requests. Try again in a moment.',
        actions: [{ label: 'Try again', action: 'fullpage' }],
      });
    case 'unsupported_page':
      return showMessageCard({
        title: 'Page not supported',
        message: 'Only http(s) pages can be captured with the API.',
      });
    default:
      return showMessageCard({ title: 'Capture failed', message: res.message || 'Unexpected error.' });
  }
}

function showMessageCard({ title, message, actions = [] }) {
  const buttons = actions
    .map((action, index) => `<button class="${action.primary ? 'primary' : 'ghost'}" data-i="${index}">${PageOps.escapeHtml(action.label)}</button>`)
    .join('');

  els.output.className = 'output';
  els.output.innerHTML = `
    <div class="card error">
      <div class="err-title">${PageOps.escapeHtml(title)}</div>
      <div class="meta">${PageOps.escapeHtml(message)}</div>
      ${buttons ? `<div class="btnrow">${buttons}</div>` : ''}
    </div>`;

  actions.forEach((action, index) => {
    const btn = els.output.querySelector(`[data-i="${index}"]`);
    if (!btn) return;
    btn.addEventListener('click', () => {
      if (action.href) {
        chrome.tabs.create({ url: action.href });
      } else if (action.action === 'settings') {
        chrome.runtime.openOptionsPage();
      } else if (action.action === 'fullpage') {
        captureFullPage();
      } else if (action.action === 'visible') {
        captureVisibleArea();
      }
    });
  });
}
