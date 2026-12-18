// popup：本地截图（可视区 / 整页 / 元素，均不出浏览器） + 云端 API 入口
const $ = (id) => document.getElementById(id);

const els = {
  openSettings: $('openSettings'),
  progressBar: $('progressBar'),
  progressText: $('progressText'),
  progressCancel: $('progressCancel'),
  captureVisible: $('captureVisible'),
  captureFullPageLocal: $('captureFullPageLocal'),
  captureElementLocal: $('captureElementLocal'),
  captureFullPageCloud: $('captureFullPageCloud'),
  captureElementCloud: $('captureElementCloud'),
  showBrand: $('optShowBrand'),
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
  presetName: $('presetName'),
  savePreset: $('savePreset'),
  presetSelect: $('presetSelect'),
  deletePreset: $('deletePreset'),
  presetHint: $('presetHint'),
  headers: $('optHeaders'),
  cookies: $('optCookies'),
  openBatch: $('openBatch'),
  historyPanel: $('historyPanel'),
  historyList: $('historyList'),
  historyCount: $('historyCount'),
  clearHistory: $('clearHistory'),
  output: $('output'),
  status: $('status'),
};

// 最近一次本地截图（模板导出/复制代码的数据源）
let lastCapture = null;
// 已保存的截屏预设（最多 5 组，storage.sync，不含 API key）
let presets = [];
// 历史列表缓存（IndexedDB 中最近 20 张）
let historyItems = [];
// 本地整页/元素截图的中止标记（取消按钮或关闭 popup）
let captureAbort = false;

init();

async function init() {
  await renderStatus();
  els.openSettings.addEventListener('click', () => chrome.runtime.openOptionsPage());
  els.captureVisible.addEventListener('click', captureVisibleArea);
  els.captureFullPageLocal.addEventListener('click', captureLocalFullPage);
  els.captureElementLocal.addEventListener('click', startLocalElementPick);
  els.captureFullPageCloud.addEventListener('click', captureCloudFullPage);
  els.captureElementCloud.addEventListener('click', startCloudElementPick);
  els.openBatch.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('batch.html') });
  });

  els.exportImage.addEventListener('click', exportImage);
  $('copyDataUrl').addEventListener('click', (event) => copyAs('data', event.currentTarget));
  $('copyImgTag').addEventListener('click', (event) => copyAs('img', event.currentTarget));
  $('copyCss').addEventListener('click', (event) => copyAs('css', event.currentTarget));

  // 更重的本地编辑 / 自动化：引导到桌面版与 n8n 节点
  $('desktopLink').href = PageOps.DESKTOP_URL;
  $('n8nLink').href = PageOps.N8N_URL;

  els.savePreset.addEventListener('click', savePreset);
  els.deletePreset.addEventListener('click', deletePreset);
  els.presetSelect.addEventListener('change', applySelectedPreset);
  els.clearHistory.addEventListener('click', clearLocalHistory);

  await loadPresets();

  // 打开图标即捕获当前可视区（非 http(s) 页面不自动触发，避免报错噪音）
  const tab = await currentTab();
  if (isHttpPage(tab)) await captureVisibleArea();

  await renderHistory();
}

async function renderStatus() {
  const { apiKey } = await chrome.storage.sync.get('apiKey');
  const configured = (apiKey || '').trim().length > 0;
  els.status.innerHTML = configured
    ? '<span class="dot ok"></span>API key configured'
    : `<span class="dot off"></span>No API key — <a href="${PageOps.REGISTER_URL}" target="_blank" rel="noreferrer">Get one free →</a>`;
}

async function currentTab() {
  // 有些 Chrome 版本在 popup 里用 currentWindow 会拿到意外窗口，先取普通窗口里的活动标签页
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ active: true, windowType: 'normal' });
  } catch {
    tabs = [];
  }
  if (!tabs.length) {
    try {
      tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch {
      tabs = [];
    }
  }
  if (!tabs.length) return null;
  if (tabs.length === 1) return tabs[0];
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    const match = tabs.find((tab) => tab.windowId === win.id);
    if (match) return match;
  } catch {
    // 拿不到焦点窗口时退回第一个
  }
  return tabs[0];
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

function isHttpPage(tab) {
  return !!tab && /^https?:\/\//.test(tab.url || '');
}

function setBusy(busy) {
  [
    els.captureVisible,
    els.captureFullPageLocal,
    els.captureElementLocal,
    els.captureFullPageCloud,
    els.captureElementCloud,
  ].forEach((btn) => {
    btn.disabled = busy;
  });
}

function clearOutput() {
  els.output.className = 'output hidden';
  els.output.innerHTML = '';
  els.exportPanel.classList.add('hidden');
}

// 进度显示在顶栏下方的常驻条里，用户不用滚到底部才能看到
function showProgress(label, cancellable = false) {
  els.progressBar.classList.remove('hidden');
  els.progressText.textContent = label;
  els.progressCancel.classList.toggle('hidden', !cancellable);
  els.progressCancel.onclick = cancellable
    ? () => {
        captureAbort = true;
      }
    : null;
}

function updateProgress(label) {
  if (!els.progressBar.classList.contains('hidden')) els.progressText.textContent = label;
}

function hideProgress() {
  els.progressBar.classList.add('hidden');
  els.progressText.textContent = '';
  els.progressCancel.classList.add('hidden');
  els.progressCancel.onclick = null;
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

// chrome.tabs.captureVisibleTab 有每秒 2 次的上限；若 popup 侧调用受限，改由 service worker 截
async function captureVisibleWithRetry(tab) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    } catch (err) {
      lastError = err;
      const viaWorker = await send({ type: 'captureTab', tabId: tab.id, windowId: tab.windowId });
      if (viaWorker && viaWorker.ok && viaWorker.dataUrl) return viaWorker.dataUrl;
      if (viaWorker && viaWorker.message) lastError = new Error(viaWorker.message);
      await new Promise((resolve) => setTimeout(resolve, 400 + attempt * 500));
    }
  }
  throw lastError || new Error('Could not capture this tab.');
}

// ---------- 免费：可视区截图（纯本地） ----------
async function captureVisibleArea() {
  clearOutput();
  lastCapture = null;
  setBusy(true);
  showProgress('Capturing visible area…');
  try {
    const tab = await currentTab();
    if (!tab || tab.id == null) {
      showMessageCard({ title: 'No active tab', message: 'Open a normal web page, then click the extension again.' });
      return;
    }
    const dataUrl = await captureVisibleWithRetry(tab);
    const size = await imageSize(dataUrl);
    const metrics = await pageMetrics(tab && tab.id);
    lastCapture = {
      dataUrl,
      width: size.width,
      height: size.height,
      viewport: metrics && metrics.width ? { width: metrics.width, height: metrics.height } : { width: size.width, height: size.height },
      dpr: metrics && metrics.dpr ? Number(metrics.dpr) : 1,
      url: (tab && tab.url) || '',
      title: (tab && tab.title) || '',
      source: 'visible',
      ts: Date.now(),
    };
    renderLocalResult(lastCapture);
    els.exportPanel.classList.remove('hidden');
    // 历史写入失败不能把已经截好的图替换成错误卡片
    try {
      await PageOpsHistory.add(lastCapture);
      await renderHistory();
    } catch {
      // 忽略历史写入错误
    }
  } catch (err) {
    showMessageCard({
      title: 'Capture failed',
      message: `${(err && err.message) || err}. Note: chrome:// pages and the Chrome Web Store cannot be captured.`,
    });
  } finally {
    setBusy(false);
  }
}

// 读取页面自身的 DPR 与 CSS 视口尺寸（仅注入到当前标签页，用于元数据与历史信息）
async function pageMetrics(tabId) {
  if (tabId == null) return null;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        dpr: window.devicePixelRatio || 1,
        width: window.innerWidth,
        height: window.innerHeight,
      }),
    });
    return (res && res.result) || null;
  } catch {
    return null;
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

function sourceLabel(capture) {
  if (capture.source === 'fullpage') return 'full page';
  if (capture.source === 'element') return 'element';
  return 'visible area';
}

function renderLocalResult(capture) {
  hideProgress();
  const { dataUrl, width, height, dpr } = capture;
  const dprLabel = dpr && dpr !== 1 ? ` · ${Number(dpr.toFixed(2))}× DPR` : '';
  const truncated = capture.truncated ? ' · truncated at 30,000px' : '';
  els.output.className = 'output';
  els.output.innerHTML = `
    <div class="card">
      <img class="thumb" src="${dataUrl}" alt="Local screenshot" />
      <div class="meta">${width} × ${height}${dprLabel} · ${PageOps.formatBytes(PageOps.dataUrlBytes(dataUrl))} · ${sourceLabel(capture)} · local${truncated}</div>
      <div class="btnrow">
        <button id="downloadLocal" class="primary">Download PNG</button>
        <button id="copyLocal" class="ghost">Copy to clipboard</button>
      </div>
    </div>`;

  $('downloadLocal').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    try {
      await downloadCapture(capture, buildWatermark());
      flash(btn, 'Saved');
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

// 下载本地截图：水印与 PNG tEXt 元数据都在本地完成
async function downloadCapture(capture, watermark) {
  const meta = captureMeta(capture);
  let blob;
  let suffix;

  if (watermark && watermark.enabled) {
    const bitmap = await PageOpsRender.loadBitmap(capture.dataUrl);
    blob = await PageOpsRender.renderOriginal(bitmap, watermark);
    suffix = 'watermarked';
  } else {
    blob = await (await fetch(capture.dataUrl)).blob();
    suffix = 'screenshot';
  }

  const stamped = await PageOps.stampPng(blob, meta);
  PageOps.saveBlob(stamped, PageOps.fileNameFor(capture.url, suffix));
}

function captureMeta(capture) {
  return {
    url: capture.url,
    viewport: capture.viewport || { width: capture.width, height: capture.height },
    dpr: capture.dpr || 1,
    timestamp: capture.ts || Date.now(),
  };
}

function flash(btn, text) {
  const original = btn.textContent;
  btn.textContent = text;
  setTimeout(() => {
    btn.textContent = original;
  }, 1200);
}

// ---------- 免费：本地整页 / 元素（浏览器内完成，不经过 API） ----------
async function captureLocalFullPage() {
  clearOutput();
  lastCapture = null;
  const tab = await currentTab();
  if (!isHttpPage(tab)) {
    showMessageCard({ title: 'Page not supported', message: 'Only http(s) pages can be captured.' });
    return;
  }

  captureAbort = false;
  setBusy(true);
  showProgress('Preparing page…', true);

  try {
    const capture = await PageOpsLocalCapture.capture({
      tabId: tab.id,
      windowId: tab.windowId,
      mode: 'full',
      url: tab.url || '',
      title: tab.title || '',
      shouldAbort: () => captureAbort,
      onProgress: (done, total) => updateProgress(`Capturing ${done}/${total}…`),
    });
    lastCapture = capture;
    renderLocalResult(capture);
    els.exportPanel.classList.remove('hidden');
    try {
      await PageOpsHistory.add(capture);
      await renderHistory();
    } catch {
      // 历史写入失败不影响本次截图结果
    }
  } catch (err) {
    if (err && err.code === 'cancelled') {
      showMessageCard({ title: 'Capture cancelled', message: 'The page was restored to where it was.' });
    } else if (err && err.code === 'nested_scroll') {
      showMessageCard({
        title: 'Use Cloud full page',
        message: err.message,
        actions: [{ label: 'Cloud full page', action: 'cloud-fullpage', primary: true }],
      });
    } else if (err && err.code === 'inactive_tab') {
      showMessageCard({ title: 'Capture cancelled', message: err.message });
    } else {
      showMessageCard({
        title: 'Full-page capture failed',
        message: (err && err.message) || 'Could not capture this page.',
      });
    }
  } finally {
    setBusy(false);
  }
}

// 本地元素：popup 关闭后由 service worker 完成截图、入库，并在结果页展示
async function startLocalElementPick() {
  clearOutput();
  const tab = await currentTab();
  if (!isHttpPage(tab)) {
    showMessageCard({ title: 'Page not supported', message: 'Only http(s) pages can be captured.' });
    return;
  }

  setBusy(true);
  showProgress('Preparing element picker…');
  const res = await send({ type: 'startPick', mode: 'local' });
  setBusy(false);

  if (!res.ok) {
    showFailure(res);
    return;
  }
  window.close();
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
  // 品牌行由显式开关控制（免费用户也可以关掉），文案留空时用默认值
  const brandText = els.brand.value.trim() || PageOpsRender.DEFAULT_CONFIG.brandText;
  return {
    ...PageOpsRender.DEFAULT_CONFIG,
    templateId,
    title: els.posterTitle.value.trim(),
    subtitle: els.posterSubtitle.value.trim(),
    brandText,
    showBrand: !!els.showBrand.checked,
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
          viewport: lastCapture.viewport || { width: lastCapture.width, height: lastCapture.height },
          timestamp: Date.now(),
        },
        watermark
      );
      suffix = templateId;
    }

    const stamped = await PageOps.stampPng(blob, captureMeta(lastCapture));
    PageOps.saveBlob(stamped, PageOps.fileNameFor(lastCapture.url, suffix));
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

// ---------- P1：Capture presets（≤5 组，storage.sync，不含 API key） ----------

async function loadPresets() {
  presets = await PageOps.loadPresets();
  renderPresetSelect();
}

function renderPresetSelect() {
  const options = ['<option value="">No preset saved</option>'];
  presets.forEach((preset, index) => {
    options.push(`<option value="${index}">${PageOps.escapeHtml(preset.name)}</option>`);
  });
  els.presetSelect.innerHTML = options.join('');
  els.savePreset.disabled = presets.length >= PageOps.PRESET_LIMIT;
  presetHint(
    presets.length >= PageOps.PRESET_LIMIT
      ? 'Preset limit reached (5) — delete one to add another.'
      : `${presets.length}/${PageOps.PRESET_LIMIT} presets · saved to Chrome sync, never includes your API key.`
  );
}

function presetHint(text) {
  els.presetHint.textContent = text;
}

function applySelectedPreset() {
  const index = Number(els.presetSelect.value);
  const preset = presets[index];
  if (!preset) return;
  const options = preset.options || {};

  els.waitUntil.value = options.waitUntil || 'domcontentloaded';
  els.delayMs.value = options.delayMs != null ? String(options.delayMs) : '';
  els.width.value = options.viewport ? String(options.viewport.width) : '';
  els.height.value = options.viewport ? String(options.viewport.height) : '';
  els.device.value = options.device || '';
  els.colorScheme.value = options.colorScheme || '';
  els.autoScroll.checked = options.autoScroll !== false;
  els.fullPage.checked = options.fullPage !== false;
  presetHint(`Loaded “${preset.name}”.`);
}

async function savePreset() {
  if (presets.length >= PageOps.PRESET_LIMIT) {
    presetHint('Preset limit reached (5) — delete one to add another.');
    return;
  }
  const name = (els.presetName.value.trim() || `Preset ${presets.length + 1}`).slice(0, 24);
  const existing = presets.findIndex((item) => item.name.toLowerCase() === name.toLowerCase());
  const entry = { name, options: collectOptions(els.fullPage.checked) };

  if (existing >= 0) presets[existing] = entry;
  else presets.push(entry);
  const index = existing >= 0 ? existing : presets.length - 1;

  await PageOps.savePresets(presets);
  await loadPresets();
  els.presetSelect.value = String(index);
  els.presetName.value = '';
  presetHint(`Saved “${name}”.`);
}

async function deletePreset() {
  const index = Number(els.presetSelect.value);
  if (!Number.isInteger(index) || !presets[index]) {
    presetHint('Select a preset to delete.');
    return;
  }
  const [removed] = presets.splice(index, 1);
  await PageOps.savePresets(presets);
  await loadPresets();
  presetHint(`Deleted “${removed.name}”.`);
}

// ---------- P1：本地历史（IndexedDB，最近 20 张；读写逻辑在 history.js） ----------

async function renderHistory() {
  let items = [];
  try {
    items = await PageOpsHistory.list();
  } catch {
    els.historyPanel.classList.add('hidden');
    return;
  }
  historyItems = items;

  if (!items.length) {
    els.historyPanel.classList.add('hidden');
    return;
  }
  els.historyPanel.classList.remove('hidden');
  els.historyCount.textContent = `${items.length}/${PageOpsHistory.LIMIT}`;
  els.historyList.innerHTML = items
    .map((item) => `
      <div class="hist-row">
        <img class="hist-thumb" src="${item.dataUrl}" alt="" />
        <div class="hist-body">
          <div class="hist-title" title="${PageOps.escapeHtml(item.title || item.url)}">${PageOps.escapeHtml(PageOps.hostOf(item.url) || 'Page capture')}</div>
          <div class="hist-meta">${item.width}×${item.height} · ${PageOps.escapeHtml(sourceLabel(item))} · ${PageOps.formatBytes(PageOps.dataUrlBytes(item.dataUrl))} · ${relativeTime(item.ts)}</div>
          <div class="hist-actions">
            <button class="mini" data-act="load" data-id="${item.id}" type="button">Load</button>
            <button class="mini" data-act="download" data-id="${item.id}" type="button">PNG</button>
            <button class="mini" data-act="delete" data-id="${item.id}" type="button">Delete</button>
          </div>
        </div>
      </div>`)
    .join('');

  els.historyList.querySelectorAll('button[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => onHistoryAction(btn.dataset.act, Number(btn.dataset.id), btn));
  });
}

async function onHistoryAction(act, id, btn) {
  const item = historyItems.find((entry) => entry.id === id);
  if (!item) return;

  if (act === 'load') {
    lastCapture = item;
    renderLocalResult(item);
    els.exportPanel.classList.remove('hidden');
    els.output.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (act === 'download') {
    try {
      await downloadCapture(item, buildWatermark());
      flash(btn, 'Saved');
    } catch {
      flash(btn, 'Failed');
    }
    return;
  }
  if (act === 'delete') {
    try {
      await PageOpsHistory.remove(id);
    } catch {
      // 删除失败时保持列表不变
    }
    await renderHistory();
  }
}

async function clearLocalHistory() {
  try {
    await PageOpsHistory.clear();
  } catch {
    // 清理失败时保持现状
  }
  await renderHistory();
}

function relativeTime(ts) {
  const diff = Math.max(0, Date.now() - (ts || 0));
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} min ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} h ago`;
  return new Date(ts).toLocaleDateString();
}

// ---------- 高级：云端 API 截图 ----------

async function captureCloudFullPage() {
  clearOutput();
  const tab = await currentTab();
  if (!isHttpPage(tab)) {
    showMessageCard({ title: 'Page not supported', message: 'Only http(s) pages can be captured with the API.' });
    return;
  }
  if (!PageOps.canCloudReach(tab.url)) {
    showLocalOnly(tab.url);
    return;
  }

  setBusy(true);
  showProgress('Creating job — full-page captures can take a while…');
  const base = collectOptions(els.fullPage.checked);
  base.url = tab.url;

  // 手动 headers/cookies：解析失败直接提示，不发起请求
  const auth = PageOps.applyManualAuth(base, { headers: els.headers.value, cookies: els.cookies.value });
  if (!auth.ok) {
    setBusy(false);
    showMessageCard({ title: 'Manual headers / cookies', message: auth.message });
    return;
  }

  const created = await send({ type: 'createJob', params: auth.params });
  setBusy(false);

  if (!created.ok) {
    showFailure(created);
    return;
  }
  hideProgress();
  await PageOps.openResultTab({ jobId: created.jobId, url: tab.url });
}

async function startCloudElementPick() {
  clearOutput();
  const tab = await currentTab();
  if (!isHttpPage(tab)) {
    showMessageCard({ title: 'Page not supported', message: 'Only http(s) pages can be captured with the API.' });
    return;
  }
  if (!PageOps.canCloudReach(tab.url)) {
    showLocalOnly(tab.url);
    return;
  }

  setBusy(true);
  showProgress('Preparing element picker…');

  // 元素截图也带上手动 headers/cookies（随 pendingOptions 存入 session，拾取后清除）
  const auth = PageOps.applyManualAuth(collectOptions(false), { headers: els.headers.value, cookies: els.cookies.value });
  if (!auth.ok) {
    setBusy(false);
    showMessageCard({ title: 'Manual headers / cookies', message: auth.message });
    return;
  }

  const res = await send({ type: 'startPick', options: auth.params });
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
        message: 'Cloud full page, cloud element and batch captures run on the PageOps API — the free tier includes 500 screenshots per month.',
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
        actions: [
          { label: 'Try again', action: 'cloud-fullpage' },
          { label: 'Capture locally', action: 'local-fullpage' },
        ],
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
  hideProgress();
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
      } else if (action.action === 'cloud-fullpage') {
        captureCloudFullPage();
      } else if (action.action === 'local-fullpage') {
        captureLocalFullPage();
      } else if (action.action === 'visible') {
        captureVisibleArea();
      }
    });
  });
}
