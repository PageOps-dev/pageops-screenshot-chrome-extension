// 共享常量与工具：service worker（importScripts）与 popup / options / result 页面共用
const PageOps = {
  API_BASE: 'https://api.page-ops.com/api/v1',
  REGISTER_URL: 'https://app.page-ops.com/register?utm_source=chrome-ext&utm_medium=popup',
  REGISTER_URL_OPTIONS: 'https://app.page-ops.com/register?utm_source=chrome-ext&utm_medium=options-page',
  UPGRADE_URL: 'https://app.page-ops.com/en-US/pricing?utm_source=chrome-ext&utm_medium=quota',
  DESKTOP_URL: 'https://github.com/PageOps-dev/pageops-screenshot-desktop-tool?utm_source=chrome-ext&utm_medium=popup&utm_campaign=desktop',
  N8N_URL: 'https://github.com/PageOps-dev/n8n-nodes-pageops?utm_source=chrome-ext&utm_medium=popup&utm_campaign=n8n',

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
  // 用 downloads API 保存远端文件：不经过 fetch，因此不受结果图 CDN 的 CORS 限制
  async downloadRemote(url, filename) {
    if (!chrome.downloads || !chrome.downloads.download) return 'unsupported';
    try {
      await new Promise((resolve, reject) => {
        chrome.downloads.download(
          { url, filename, conflictAction: 'uniquify', saveAs: false },
          (id) => {
            const error = chrome.runtime.lastError;
            if (error || id === undefined) reject(new Error((error && error.message) || 'Download failed.'));
            else resolve(id);
          }
        );
      });
      return 'saved';
    } catch {
      return 'failed';
    }
  },

  async saveRemoteImage(url, filename) {
    // 首选 downloads API；失败再退回 fetch（需要 CORS），最后才开新标签页
    const direct = await PageOps.downloadRemote(url, filename);
    if (direct === 'saved') return 'saved';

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
    if (meta.local != null) q.set('local', String(meta.local));
    return chrome.tabs.create({ url: chrome.runtime.getURL(`result.html?${q.toString()}`) });
  },

  // ---------- P2：手动 headers / cookies（仅随本次请求发送，不落盘） ----------
  // headers 输入：JSON 对象，例如 {"Referer": "https://example.com"}
  parseHeadersInput(text) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) return { ok: true, value: null };

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, message: 'Headers must be a JSON object, e.g. {"Referer": "https://example.com"}' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, message: 'Headers must be a JSON object (key → value).' };
    }

    const out = {};
    for (const [key, value] of Object.entries(parsed)) {
      const name = key.trim();
      // 认证头由扩展固定为 PageOps key，长度与主机头由服务端接管
      if (!name || BLOCKED_HEADERS.has(name.toLowerCase())) continue;
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        return { ok: false, message: `Header "${name}" must be a string.` };
      }
      out[name] = String(value);
      if (Object.keys(out).length >= 30) break;
    }
    return { ok: true, value: Object.keys(out).length ? out : null };
  },

  // cookies 输入：Cookie 头文本（a=1; b=2）、JSON 对象或 API 的 cookies[] 数组
  parseCookiesInput(text) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) return { ok: true, value: null };

    if (raw.startsWith('[') || raw.startsWith('{')) {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { ok: false, message: 'Cookies look like JSON but could not be parsed.' };
      }

      if (Array.isArray(parsed)) {
        const list = [];
        for (const entry of parsed) {
          if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string' || !entry.name) {
            return { ok: false, message: 'Each cookie object needs a "name" and a "value".' };
          }
          list.push(normalizeCookie(entry));
          if (list.length >= 50) break;
        }
        return list.length ? { ok: true, value: list } : { ok: true, value: null };
      }

      if (parsed && typeof parsed === 'object') {
        const list = Object.entries(parsed)
          .filter(([name, value]) => name.trim() && (typeof value === 'string' || typeof value === 'number'))
          .map(([name, value]) => ({ name: name.trim(), value: String(value) }))
          .slice(0, 50);
        return list.length
          ? { ok: true, value: list }
          : { ok: false, message: 'The cookie JSON object has no "name": "value" pairs.' };
      }
      return { ok: false, message: 'Cookies must be Cookie header text, a JSON object or a JSON array.' };
    }

    const list = [];
    raw.split(';').forEach((pair) => {
      const index = pair.indexOf('=');
      if (index <= 0) return;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (name) list.push({ name, value });
    });
    if (!list.length) return { ok: false, message: 'Could not read any "name=value" pairs from the cookie text.' };
    return { ok: true, value: list.slice(0, 50) };
  },

  // 把手动 headers/cookies 合入请求体；解析失败时返回可展示的错误
  applyManualAuth(params, inputs = {}) {
    const headers = PageOps.parseHeadersInput(inputs.headers);
    if (!headers.ok) return { ok: false, message: headers.message };

    const cookies = PageOps.parseCookiesInput(inputs.cookies);
    if (!cookies.ok) return { ok: false, message: cookies.message };

    const out = { ...params };
    if (headers.value) out.headers = headers.value;
    if (cookies.value && cookies.value.length) out.cookies = cookies.value;
    return { ok: true, params: out };
  },

  // ---------- P1：Capture presets（最多 5 组，存 storage.sync，绝不含 API key） ----------
  PRESET_LIMIT: 5,

  async loadPresets() {
    const { presets } = await chrome.storage.sync.get('presets');
    const list = Array.isArray(presets) ? presets : [];
    // 只保留截屏参数字段，避免历史版本写入的杂物（含 apiKey）被带出来
    return list
      .filter((item) => item && typeof item.name === 'string' && item.options && typeof item.options === 'object')
      .map((item) => ({ name: item.name.slice(0, 24), options: pickCaptureOptions(item.options) }))
      .slice(0, PageOps.PRESET_LIMIT);
  },

  async savePresets(presets) {
    const safe = (Array.isArray(presets) ? presets : [])
      .slice(0, PageOps.PRESET_LIMIT)
      .map((item) => ({ name: String(item.name || '').slice(0, 24), options: pickCaptureOptions(item.options) }));
    await chrome.storage.sync.set({ presets: safe });
  },

  // ---------- P1：Activity log 的 cURL 复制（key 用环境变量占位，不落盘） ----------
  curlFor(entry = {}) {
    const method = entry.method && entry.method !== 'GET' ? `-X ${entry.method} ` : '';
    const lines = [
      `curl ${method}"${PageOps.API_BASE}${entry.path || ''}"`,
      '  -H "Authorization: Bearer $PAGEOPS_API_KEY"',
    ];
    if (entry.requestBody) {
      lines.push('  -H "Content-Type: application/json"');
      lines.push(`  -d '${JSON.stringify(entry.requestBody).replace(/'/g, "'\\''")}'`);
    }
    return lines.join(' \\\n');
  },

  // ---------- P1：PNG tEXt 元数据（URL / viewport / DPR / 时间戳） ----------
  // 在 IEND 之前插入 tEXt 块；纯本地操作，不产生任何网络请求。
  async stampPng(blob, meta = {}) {
    if (!blob || blob.type !== 'image/png') return blob;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (bytes.length < 8 || SIGNATURE.some((value, i) => bytes[i] !== value)) return blob;

    const extras = [];
    if (meta.url) extras.push(pngTextChunk('PageOps.URL', encodeURI(meta.url)));
    if (meta.viewport && meta.viewport.width && meta.viewport.height) {
      extras.push(pngTextChunk('PageOps.Viewport', `${meta.viewport.width}x${meta.viewport.height}`));
    }
    if (meta.dpr) extras.push(pngTextChunk('PageOps.DPR', String(meta.dpr)));
    if (meta.timestamp) extras.push(pngTextChunk('PageOps.Captured', new Date(meta.timestamp).toISOString()));
    if (!extras.length) return blob;

    const parts = [bytes.subarray(0, 8)];
    let offset = 8;
    let inserted = false;
    while (offset + 8 <= bytes.length) {
      const length = readUint32(bytes, offset);
      const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
      const end = offset + 8 + length + 4;
      if (end > bytes.length) return blob;
      if (type === 'IEND' && !inserted) {
        parts.push(...extras);
        inserted = true;
      }
      parts.push(bytes.subarray(offset, end));
      offset = end;
    }
    if (!inserted) return blob;
    return new Blob(parts, { type: 'image/png' });
  },
};

// 预设里允许出现的字段（仅截屏参数，绝不含 apiKey）
const PRESET_OPTION_FIELDS = ['fullPage', 'waitUntil', 'delayMs', 'viewport', 'device', 'colorScheme', 'autoScroll'];

// 手动 headers 中不允许覆盖的请求头（认证由扩展统一注入）
const BLOCKED_HEADERS = new Set(['authorization', 'host', 'content-length', 'connection']);

function normalizeCookie(entry) {
  const cookie = { name: String(entry.name), value: String(entry.value == null ? '' : entry.value) };
  if (typeof entry.domain === 'string' && entry.domain) cookie.domain = entry.domain;
  if (typeof entry.path === 'string' && entry.path) cookie.path = entry.path;
  if (entry.secure === true) cookie.secure = true;
  if (entry.httpOnly === true) cookie.httpOnly = true;
  if (typeof entry.sameSite === 'string' && entry.sameSite) cookie.sameSite = entry.sameSite;
  const expires = Number(entry.expires);
  if (Number.isFinite(expires) && expires > 0) cookie.expires = Math.round(expires);
  return cookie;
}

function pickCaptureOptions(options) {
  const source = options && typeof options === 'object' ? options : {};
  const out = {};
  PRESET_OPTION_FIELDS.forEach((key) => {
    if (source[key] !== undefined) out[key] = source[key];
  });
  if (out.viewport && typeof out.viewport === 'object') {
    const width = Number(out.viewport.width);
    const height = Number(out.viewport.height);
    out.viewport = width > 0 && height > 0 ? { width: Math.round(width), height: Math.round(height) } : undefined;
    if (!out.viewport) delete out.viewport;
  }
  return out;
}

// ---------- PNG 块工具（CRC32 自编，无第三方依赖） ----------
function readUint32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function writeUint32(bytes, offset, value) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

let crcTable = null;

function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let value = i;
      for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
      crcTable[i] = value >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// tEXt 块使用 Latin-1 编码，非可打印字符统一替换为 "?"（分隔符 NUL 必须保留）
function pngTextChunk(keyword, text) {
  const clean = (value) => String(value).replace(/[^\x20-\xff]/g, '?');
  const raw = `${clean(keyword)}\u0000${clean(text)}`;
  const data = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);

  const type = [0x74, 0x45, 0x58, 0x74]; // "tEXt"
  const body = new Uint8Array(4 + type.length + data.length);
  writeUint32(body, 0, data.length);
  body.set(type, 4);
  body.set(data, 8);

  const chunk = new Uint8Array(body.length + 4);
  chunk.set(body, 0);
  writeUint32(chunk, body.length, crc32(body.subarray(4)));
  return chunk;
}
