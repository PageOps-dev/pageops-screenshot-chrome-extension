// 共享常量与工具：service worker（importScripts）与 popup / options / result 页面共用
const PageOps = {
  API_BASE: 'https://api.page-ops.com/api/v1',
  REGISTER_URL: 'https://app.page-ops.com/register?utm_source=chrome-ext&utm_medium=popup',
  REGISTER_URL_OPTIONS: 'https://app.page-ops.com/register?utm_source=chrome-ext&utm_medium=options-page',
  UPGRADE_URL: 'https://app.page-ops.com/en-US/pricing?utm_source=chrome-ext&utm_medium=quota',

  // HTTP 状态码 -> 统一的用户可读错误
  errorFor(status, body) {
    const detail = body && (typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : '');
    switch (status) {
      case 400:
        return { ok: false, code: 'bad_request', message: `Request rejected: ${detail || 'invalid parameters'}` };
      case 401:
        return { ok: false, code: 'unauthorized', message: 'API key rejected — check the key in Settings.' };
      case 402:
        return { ok: false, code: 'quota', message: 'Monthly quota exceeded.', link: { href: PageOps.UPGRADE_URL, label: 'Upgrade plan' } };
      case 404:
        return { ok: false, code: 'not_found', message: 'Job not found or expired (results are kept for 7 days).' };
      case 429:
        return { ok: false, code: 'rate_limited', message: 'Rate limited by PageOps. Try again in a moment.' };
      default:
        return { ok: false, code: `http_${status}`, message: `Request failed (HTTP ${status}).` };
    }
  },

  escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  },

  shortId(id) {
    return id ? String(id).slice(0, 8) : '';
  },

  // 云端浏览器无法解析的主机名：localhost、内网 IP、*.local 等单机/内网地址
  canCloudReach(url) {
    let host;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return false;
    }
    if (!host) return false;
    if (host === 'localhost' || host.endsWith('.localhost')) return false;
    if (/\.(local|internal|intranet|lan|home\.arpa|test|invalid)$/.test(host)) return false;

    // IPv6（URL.hostname 带方括号）
    if (host.startsWith('[')) {
      const addr = host.slice(1, -1);
      if (addr === '::1' || addr === '::') return false;
      if (/^f[cd]/i.test(addr) || /^fe[89ab]/i.test(addr)) return false; // ULA / 链路本地
      return true;
    }

    const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4) {
      const a = Number(v4[1]);
      const b = Number(v4[2]);
      if (a === 0 || a === 10 || a === 127) return false;
      if (a === 192 && b === 168) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 169 && b === 254) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
      return true;
    }

    // 单标签主机名（如 http://myserver）只在本地网络内解析
    return host.includes('.');
  },

  // data URL 的实际字节数（base64 长度换算）
  dataUrlBytes(dataUrl) {
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
    return Math.floor((base64.length * 3) / 4) - padding;
  },

  formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  },

  async copyText(text) {
    await navigator.clipboard.writeText(text);
  },

  // 把 PNG data URL 写入剪贴板（扩展页面内，用户手势触发）
  async copyPng(dataUrl) {
    const blob = await (await fetch(dataUrl)).blob();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  },

  saveDataUrl(dataUrl, filename) {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  },

  saveBlob(blob, filename) {
    const objectUrl = URL.createObjectURL(blob);
    PageOps.saveDataUrl(objectUrl, filename);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  },

  hostOf(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  },

  // 下载文件名：域名-路径-模板/水印标记-时间.png
  fileNameFor(url, suffix) {
    let hostName = 'screenshot';
    let path = '';
    try {
      const parsed = new URL(url);
      hostName = parsed.hostname.replace(/^www\./, '') || hostName;
      path = parsed.pathname
        .replace(/^\/+|\/+$/g, '')
        .replace(/[^a-z0-9]+/gi, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40);
    } catch {
      // 非标准 URL 时退回默认前缀
    }
    const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
    return `${[hostName, path, suffix, stamp].filter(Boolean).join('-')}.png`;
  },

  // 远端图片：优先 fetch 后保存；跨域受限时回退为在新标签页打开
  async saveRemoteImage(url, filename) {
    try {
      const res = await fetch(url, { mode: 'cors' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      PageOps.saveDataUrl(objectUrl, filename);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      return 'saved';
    } catch {
      await chrome.tabs.create({ url });
      return 'opened';
    }
  },

  // 打开结果页（轮询、超时与结果展示都在该页面完成）
  openResultTab(meta = {}) {
    const q = new URLSearchParams();
    if (meta.jobId) q.set('jobId', meta.jobId);
    if (meta.selector) q.set('selector', meta.selector);
    if (meta.url) q.set('url', meta.url);
    if (meta.code) q.set('code', meta.code);
    if (meta.message) q.set('message', meta.message);
    return chrome.tabs.create({ url: chrome.runtime.getURL(`result.html?${q.toString()}`) });
  },
};
