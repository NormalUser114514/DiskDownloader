// ==UserScript==
// @name         网盘下载助手（DiskDownloader）
// @namespace    disk-downloader
// @version      1.3.4
// @description  在百度网盘 / 夸克网盘分享页解析文件，在线预览压缩包及其中的常见文档，并支持浏览器直接下载、Gopeed、cURL、aria2
// @author       DiskDownloader
// @match        https://pan.baidu.com/s/*
// @match        https://yun.baidu.com/s/*
// @match        https://pan.baidu.com/share/init*
// @match        https://pan.quark.cn/s/*
// @match        https://pan.quark.cn/share/*
// @run-at       document-idle
// @noframes
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_download
// @grant        GM_registerMenuCommand
// @grant        GM_cookie
// @grant        GM_openInTab
// @connect      pan.baidu.com
// @connect      yun.baidu.com
// @connect      pan.quark.cn
// @connect      drive-pc.quark.cn
// @connect      baidu.com
// @connect      *.baidu.com
// @connect      baidupcs.com
// @connect      *.baidupcs.com
// @connect      quark.cn
// @connect      *.quark.cn
// @connect      cjjd19.com
// @connect      *.cjjd19.com
// @connect      127.0.0.1
// @connect      localhost
// ==/UserScript==

(function () {
  'use strict';

  // ==========================================================================
  // 常量
  // ==========================================================================

  const APP_NAME = '网盘下载助手';
  const APP_VERSION = '1.3.4';
  const GOPEED_DEFAULT_BASE = 'http://127.0.0.1:9999';
  const DEBUG_DOWNLOAD = true;

  function debugLog(event, detail) {
    if (!DEBUG_DOWNLOAD) return;
    const entry = {
      time: new Date().toISOString(),
      event,
      detail: detail === undefined ? null : detail
    };
    try {
      const bucket = Array.isArray(window.__diskDownloaderDebug) ? window.__diskDownloaderDebug : [];
      bucket.push(entry);
      if (bucket.length > 80) bucket.shift();
      window.__diskDownloaderDebug = bucket;
    } catch {
      // 页面不允许挂调试数组时，仍尽量写控制台。
    }
    try {
      console.log('[DiskDownloader]', event, detail === undefined ? '' : detail);
    } catch {
      // ignore
    }
  }

  function debugManagerInfo() {
    let manager = null;
    try {
      if (typeof GM_info !== 'undefined' && GM_info) {
        manager = {
          scriptHandler: GM_info.scriptHandler || '',
          version: GM_info.version || '',
          downloadMode: GM_info.downloadMode || '',
          sandboxMode: GM_info.sandboxMode || '',
          scriptVersion: GM_info.script && GM_info.script.version ? GM_info.script.version : ''
        };
      }
    } catch (error) {
      manager = { error: String(error && error.message ? error.message : error) };
    }
    return {
      appVersion: APP_VERSION,
      gmDownload: typeof GM_download,
      gmXhr: typeof GM_xmlhttpRequest,
      createObjectURL: typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function',
      manager
    };
  }

  function debugDownloadUrl(url) {
    try {
      const parsed = new URL(String(url || ''), location.href);
      return {
        host: parsed.host,
        path: parsed.pathname,
        filePath: parsed.searchParams.get('path') || ''
      };
    } catch {
      return { raw: String(url || '').slice(0, 120) };
    }
  }
  // Chrome Web Store 和 Microsoft Edge Add-ons 的 Tampermonkey 扩展 ID 不同。
  const TAMPERMONKEY_CHROME_EXTENSION_ID = 'dhdgffkkebhmkfjojejmpbldmpobfkfo';
  const TAMPERMONKEY_EDGE_EXTENSION_ID = 'iikmkjmpaadaobahmlepeloendndfphd';

  // 夸克换链接口要求客户端 UA。
  const QUARK_CLIENT_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
    'quark-cloud-drive/3.20.0 Chrome/112.0.5615.165 Electron/24.1.3.8 Safari/537.36 ' +
    'Channel/pckk_other_ch';

  const QUARK_API_BASE = 'https://drive-pc.quark.cn/1/clouddrive';
  const BAIDU_ORIGIN = 'https://pan.baidu.com';

  const LIMITS = {
    maxScanFiles: 3000,
    maxScanNodes: 6000,
    maxResolveFiles: 500,
    pageSize: 100,
    scanDelayMs: 220,
    baiduResolveDelayMs: 320,
    quarkResolveDelayMs: 650,
    quarkResolveBatchSize: 15,
    baiduSignTtlMs: 5 * 60 * 1000,
    requestTimeoutMs: 30000,
    baiduShareDirectSoftLimit: 20,
    gmDownloadSilentMs: 2000,
    transferredDownloadStallMs: 60000,
    transferredFetchStartMs: 15000,
    transferredProgressUiMs: 400,
    transferredWriteBufferBytes: 1024 * 1024
  };

  const BAIDU_ERROR_MESSAGES = {
    '-9': '提取码错误，请检查后重试。',
    '-62': '触发了百度验证码或风控。请打开分享页手动完成验证，再刷新页面重试。',
    '-6': '百度网盘登录已失效，请重新登录后刷新页面。',
    '2': '分享链接不存在或已失效。',
    '105': '缺少必要的分享参数，请刷新分享页后重试。',
    '112': '分享页面已过期，请刷新页面后重试。',
    '113': '分享页面已过期，请刷新页面后重试。',
    '115': '获取文件列表失败，请刷新页面后重试。',
    '116': '分享不存在或已失效。',
    '118': '没有下载权限：请确认已登录百度网盘，并且该文件允许下载。',
    '121': '本次选择的文件过多，请减少数量后重试。',
    '140': '分享链接不存在。',
    '145': '分享链接不存在。',
    '9019': '需要提取码，或页面访问令牌已过期，请刷新页面后重试。',
    '31090': '打包后的文件过大，平台拒绝下载。',
    '31326': '下载授权失败，请刷新页面后重新解析。',
    '31426': '下载授权失败，请刷新页面后重新解析。'
  };

  const QUARK_ERROR_MESSAGES = {
    '41007': '提取码错误，请检查后重试。',
    '41008': '当前分享需要提取码。',
    '41009': '提取码错误，请检查后重试。',
    '41010': '分享内容因违规被屏蔽，无法获取。',
    '41012': '分享已被取消。',
    '24000': '提取码错误，请检查后重试。',
    '24001': '分享已失效，可能已被取消或删除。',
    '20002': '夸克网盘登录已失效，请重新登录后刷新页面。',
    '31001': '请先在浏览器中登录夸克网盘，然后再解析直链。',
    '23018': '超出游客可直接取链的文件大小上限，请登录夸克网盘后重试。'
  };

  class AppError extends Error {
    constructor(message, options = {}) {
      super(message);
      this.name = 'AppError';
      this.code = options.code;
      this.needPasscode = Boolean(options.needPasscode);
      this.fatal = Boolean(options.fatal);
      this.cause = options.cause;
    }
  }

  // ==========================================================================
  // 基础工具（纯函数，可在 Node 中单测）
  // ==========================================================================

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function stripBom(text) {
    return String(text ?? '').replace(/^\uFEFF/, '').trim();
  }

  function parseJsonText(text) {
    const cleaned = stripBom(text);
    if (!cleaned) throw new AppError('接口返回了空内容，请刷新页面后重试。');
    try {
      return JSON.parse(cleaned);
    } catch (error) {
      throw new AppError('接口返回了无法解析的数据，请刷新页面后重试。', { cause: error });
    }
  }

  function formatBytes(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return '未知大小';
    if (number < 1024) return Math.round(number) + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let size = number;
    let index = -1;
    do {
      size /= 1024;
      index += 1;
    } while (size >= 1024 && index < units.length - 1);
    const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2;
    return size.toFixed(digits) + ' ' + units[index];
  }

  function formatClock(timestamp) {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '';
    return [date.getHours(), date.getMinutes(), date.getSeconds()]
      .map((part) => String(part).padStart(2, '0'))
      .join(':');
  }

  function sanitizeFileName(value, maxLength = 180) {
    let name = String(value ?? '')
      .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
      .replace(/[<>:"/\\|?*]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/g, '');
    if (!name || name === '.' || name === '..') name = 'download';
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) name = '_' + name;
    if (name.length > maxLength) {
      const extension = /\.[A-Za-z0-9]{1,12}$/.exec(name);
      const suffix = extension ? extension[0] : '';
      name = name.slice(0, Math.max(1, maxLength - suffix.length)) + suffix;
    }
    return name;
  }

  function appendCounter(name, counter) {
    const dot = name.lastIndexOf('.');
    if (dot > 0 && name.length - dot <= 16) {
      return name.slice(0, dot) + ' (' + counter + ')' + name.slice(dot);
    }
    return name + ' (' + counter + ')';
  }

  function makeUniqueNames(rawNames) {
    const used = new Set();
    return rawNames.map((rawName) => {
      const base = sanitizeFileName(rawName);
      let candidate = base;
      let counter = 2;
      while (used.has(candidate.toLowerCase())) {
        candidate = appendCounter(base, counter);
        counter += 1;
      }
      used.add(candidate.toLowerCase());
      return candidate;
    });
  }

  function normalizeHttpUrl(value) {
    const raw = String(value ?? '').trim();
    if (!raw) throw new AppError('接口没有返回下载地址。');
    let url = raw;
    if (url.startsWith('//')) url = 'https:' + url;
    if (!/^https?:\/\//i.test(url)) {
      throw new AppError('接口返回的下载地址不是有效的 http(s) 链接。');
    }
    return url;
  }

  function sanitizeHeaderValue(value) {
    return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  }

  function decodeSekey(value) {
    const raw = String(value || '');
    if (!raw) return '';
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  function shellQuote(value, shell = 'posix') {
    const text = String(value ?? '');
    if (shell === 'powershell') return "'" + text.replace(/'/g, "''") + "'";
    return "'" + text.replace(/'/g, "'\\''") + "'";
  }

  function resolveShell(preference, userAgent = '') {
    if (preference === 'powershell' || preference === 'posix') return preference;
    return /Windows/i.test(String(userAgent)) ? 'powershell' : 'posix';
  }

  // ==========================================================================
  // 压缩包在线预览：类型判断（纯逻辑）
  // ==========================================================================

  const PREVIEW_MEDIA_TYPES = {
    png: ['image', 'image/png'],
    jpg: ['image', 'image/jpeg'],
    jpeg: ['image', 'image/jpeg'],
    jfif: ['image', 'image/jpeg'],
    gif: ['image', 'image/gif'],
    webp: ['image', 'image/webp'],
    bmp: ['image', 'image/bmp'],
    avif: ['image', 'image/avif'],
    ico: ['image', 'image/x-icon'],
    apng: ['image', 'image/apng'],
    mp4: ['video', 'video/mp4'],
    m4v: ['video', 'video/mp4'],
    webm: ['video', 'video/webm'],
    ogv: ['video', 'video/ogg'],
    mov: ['video', 'video/quicktime'],
    mkv: ['video', 'video/x-matroska'],
    avi: ['video', 'video/x-msvideo'],
    wmv: ['video', 'video/x-ms-wmv'],
    flv: ['video', 'video/x-flv'],
    mpg: ['video', 'video/mpeg'],
    mpeg: ['video', 'video/mpeg'],
    '3gp': ['video', 'video/3gpp'],
    m2ts: ['video', 'video/mp2t'],
    rmvb: ['video', 'application/vnd.rn-realmedia-vbr'],
    rm: ['video', 'application/vnd.rn-realmedia'],
    mp3: ['audio', 'audio/mpeg'],
    wav: ['audio', 'audio/wav'],
    flac: ['audio', 'audio/flac'],
    m4a: ['audio', 'audio/mp4'],
    aac: ['audio', 'audio/aac'],
    ogg: ['audio', 'audio/ogg'],
    oga: ['audio', 'audio/ogg'],
    opus: ['audio', 'audio/ogg'],
    weba: ['audio', 'audio/webm'],
    wma: ['audio', 'audio/x-ms-wma'],
    pdf: ['pdf', 'application/pdf'],
    docx: ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    xlsx: ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    pptx: ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']
  };

  const PREVIEW_TEXT_EXTENSIONS = new Set([
    'txt', 'text', 'log', 'md', 'markdown', 'mdx', 'rst',
    'json', 'jsonc', 'json5', 'xml', 'xsl', 'xsd', 'svg',
    'html', 'htm', 'css', 'scss', 'sass', 'less', 'csv', 'tsv',
    'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'env', 'properties',
    'sql', 'graphql', 'gql', 'proto',
    'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'cs',
    'py', 'pyw', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'java', 'kt', 'kts', 'scala',
    'go', 'rs', 'rb', 'php', 'pl', 'lua', 'r', 'dart', 'swift', 'm', 'mm',
    'vue', 'svelte', 'sh', 'bash', 'zsh', 'bat', 'cmd', 'ps1', 'psd1', 'psm1',
    'tex', 'latex', 'diff', 'patch', 'nfo', 'srt', 'vtt', 'ass', 'ssa', 'gradle', 'groovy'
  ]);

  const PREVIEW_TEXT_FILENAMES = new Set([
    'makefile', 'dockerfile', 'license', 'readme', 'changelog', 'authors', 'notice', 'procfile'
  ]);

  const PREVIEW_KIND_LABELS = {
    text: '文本',
    image: '图片',
    video: '视频',
    audio: '音频',
    pdf: 'PDF',
    docx: 'Word 文档',
    xlsx: 'Excel 表格',
    pptx: 'PowerPoint 演示文稿',
    unsupported: '不支持预览'
  };

  function getPreviewBaseName(name) {
    const parts = String(name ?? '').split(/[\\/]/);
    return parts[parts.length - 1] || '';
  }

  function getPreviewFileExtension(name) {
    const base = getPreviewBaseName(name);
    const dot = base.lastIndexOf('.');
    if (dot <= 0 || dot === base.length - 1) return '';
    return base.slice(dot + 1).toLowerCase();
  }

  function getPreviewFileKind(name) {
    const ext = getPreviewFileExtension(name);
    const type = PREVIEW_MEDIA_TYPES[ext];
    if (type) return type[0];
    if (PREVIEW_TEXT_EXTENSIONS.has(ext)) return 'text';
    if (!ext && PREVIEW_TEXT_FILENAMES.has(getPreviewBaseName(name).toLowerCase())) return 'text';
    return 'unsupported';
  }

  function getPreviewMime(name) {
    const type = PREVIEW_MEDIA_TYPES[getPreviewFileExtension(name)];
    if (type) return type[1];
    return getPreviewFileKind(name) === 'text' ? 'text/plain;charset=utf-8' : 'application/octet-stream';
  }

  function getPreviewKindLabel(kind) {
    return PREVIEW_KIND_LABELS[kind] || '文件';
  }

  const FILE_ICON_KIND_BY_EXT = {
    zip: 'archive', rar: 'archive', '7z': 'archive', tar: 'archive', gz: 'archive', tgz: 'archive',
    bz2: 'archive', xz: 'archive', cab: 'archive', iso: 'archive', '7zip': 'archive',
    exe: 'executable', msi: 'executable', apk: 'executable', dmg: 'executable', pkg: 'executable',
    com: 'executable', scr: 'executable', app: 'executable',
    pdf: 'document', doc: 'document', docx: 'document', txt: 'document', text: 'document',
    md: 'document', markdown: 'document', rtf: 'document', odt: 'document', pages: 'document', log: 'document',
    xls: 'spreadsheet', xlsx: 'spreadsheet', csv: 'spreadsheet', ods: 'spreadsheet',
    ppt: 'presentation', pptx: 'presentation', odp: 'presentation', key: 'presentation',
    png: 'image', jpg: 'image', jpeg: 'image', jfif: 'image', gif: 'image', webp: 'image',
    bmp: 'image', avif: 'image', ico: 'image', apng: 'image', svg: 'image',
    mp4: 'video', m4v: 'video', webm: 'video', ogv: 'video', mov: 'video', mkv: 'video',
    avi: 'video', wmv: 'video', flv: 'video', mpg: 'video', mpeg: 'video', '3gp': 'video',
    m2ts: 'video', rmvb: 'video', rm: 'video',
    mp3: 'audio', wav: 'audio', flac: 'audio', m4a: 'audio', aac: 'audio', ogg: 'audio',
    oga: 'audio', opus: 'audio', weba: 'audio', wma: 'audio',
    c: 'code', h: 'code', cc: 'code', cpp: 'code', cxx: 'code', hpp: 'code', hh: 'code', cs: 'code',
    py: 'code', pyw: 'code', pyi: 'code', js: 'code', mjs: 'code', cjs: 'code', jsx: 'code', ts: 'code', tsx: 'code',
    java: 'code', kt: 'code', kts: 'code', scala: 'code', go: 'code', rs: 'code', rb: 'code',
    php: 'code', pl: 'code', pm: 'code', lua: 'code', r: 'code', dart: 'code', swift: 'code', m: 'code', mm: 'code',
    vue: 'code', svelte: 'code', sh: 'code', bash: 'code', zsh: 'code', fish: 'code',
    bat: 'code', cmd: 'code', ps1: 'code', psm1: 'code', psd1: 'code',
    html: 'code', htm: 'code', css: 'code', scss: 'code', sass: 'code', less: 'code',
    json: 'code', jsonc: 'code', xml: 'code', sql: 'code', yml: 'code', yaml: 'code', toml: 'code',
    vb: 'code', vbs: 'code', fs: 'code', fsx: 'code', groovy: 'code', gradle: 'code',
    asm: 'code', s: 'code', hs: 'code', erl: 'code', ex: 'code', exs: 'code', clj: 'code',
    nim: 'code', zig: 'code', jl: 'code', cmake: 'code', ipynb: 'code'
  };

  function getFileIconKind(name) {
    if (getArchivePreviewCandidate(name)) return 'archive';
    const ext = getPreviewFileExtension(name);
    if (FILE_ICON_KIND_BY_EXT[ext]) return FILE_ICON_KIND_BY_EXT[ext];
    if (!ext && PREVIEW_TEXT_FILENAMES.has(getPreviewBaseName(name).toLowerCase())) return 'document';
    return 'file';
  }

  function getArchivePreviewCandidate(name) {
    const base = getPreviewBaseName(name).toLowerCase();
    if (!base) return '';
    // 分卷包通常以 .zip.001 / .7z.001 / .part1.rar / .r00 / .z01 结尾。
    // 先判断分卷，避免把 .part1.rar 当成普通 RAR 后才发现读不了。
    if (
      /\.(?:zip|rar|7z)\.\d{3,}$/.test(base) ||
      /\.part\d+\.rar$/.test(base) ||
      /\.r\d{2}$/.test(base) ||
      /\.z\d{2}$/.test(base)
    ) {
      return 'split';
    }
    if (/\.(?:zip|rar|7z)$/.test(base)) return 'archive';
    return '';
  }

  function decodePreviewText(bytes) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
    if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(data);
    }
    if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(data);
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      // 非 UTF-8 文件按中文 Windows 常见的 GB18030 再试一次；二进制文件仍会显示乱码。
      try {
        return new TextDecoder('gb18030').decode(data);
      } catch {
        return new TextDecoder('utf-8').decode(data);
      }
    }
  }

  function decodeArchiveNameBytes(bytes) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
    if (!data.length) return '';
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      try {
        return new TextDecoder('gb18030').decode(data);
      } catch {
        return new TextDecoder('utf-8').decode(data);
      }
    }
  }

  function recoverPreviewEntryName(name, nameBytes) {
    const current = String(name ?? '').replace(/\\/g, '/');
    if (!current.includes('\uFFFD')) return current;
    if (!nameBytes || !nameBytes.length) return current;
    const recovered = decodeArchiveNameBytes(nameBytes).replace(/\\/g, '/').replace(/\0.*$/, '');
    return recovered || current;
  }

  // ==========================================================================
  // 链接解析
  // ==========================================================================

  function parseShareLink(input) {
    let url;
    try {
      url = new URL(String(input));
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();

    if (host === 'pan.quark.cn' || host.endsWith('.quark.cn')) {
      const match = url.pathname.match(/^\/(?:s|share)\/([A-Za-z0-9]+)/);
      if (!match) return null;
      return {
        platform: 'quark',
        id: match[1],
        pwdId: match[1],
        passcode: url.searchParams.get('pwd') || url.searchParams.get('passcode') || ''
      };
    }

    if (host === 'pan.baidu.com' || host === 'yun.baidu.com') {
      let surl = '';
      let shareCode = '';
      const pathMatch = url.pathname.match(/^\/s\/([A-Za-z0-9_-]+)/);
      if (pathMatch) {
        const raw = pathMatch[1];
        shareCode = raw;
        // /s/<shareCode> 的首字符是链接类型前缀（旧链接为 1，文件夹分享可能是 5 等），
        // 列表接口的 shorturl 参数需要去掉这一位。
        surl = raw.length > 1 ? raw.slice(1) : raw;
      } else if (/^\/share\/init\/?$/i.test(url.pathname)) {
        surl = url.searchParams.get('surl') || '';
        shareCode = surl ? '1' + surl : '';
      }
      if (!surl) return null;
      return {
        platform: 'baidu',
        id: shareCode,
        surl,
        shareCode,
        passcode: url.searchParams.get('pwd') || ''
      };
    }

    return null;
  }

  function isSharePageUrl(input) {
    return Boolean(parseShareLink(input));
  }

  function shareKey(input) {
    const link = parseShareLink(input);
    if (!link) return '';
    return link.platform + ':' + (link.platform === 'quark' ? link.pwdId : link.surl);
  }

  // ==========================================================================
  // HTTP / 请求构造
  // ==========================================================================

  function buildUrl(base, params = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue;
      search.set(key, String(value));
    }
    const query = search.toString();
    if (!query) return base;
    return base + (base.includes('?') ? '&' : '?') + query;
  }

  function quarkBaseParams(now = Date.now()) {
    return {
      pr: 'ucpro',
      fr: 'pc',
      uc_param_str: '',
      __dt: '1000',
      __t: String(now)
    };
  }

  function buildQuarkTokenUrl(now = Date.now()) {
    return buildUrl(QUARK_API_BASE + '/share/sharepage/token', quarkBaseParams(now));
  }

  function buildQuarkTokenBody(pwdId, passcode = '') {
    return {
      pwd_id: String(pwdId),
      passcode: String(passcode || ''),
      support_visit_limit_private_share: true
    };
  }

  function buildQuarkDetailUrl({ pwdId, stoken, pdirFid = '0', page = 1, pageSize = LIMITS.pageSize, now = Date.now() }) {
    return buildUrl(QUARK_API_BASE + '/share/sharepage/detail', {
      ...quarkBaseParams(now),
      ver: '2',
      pwd_id: String(pwdId),
      stoken: String(stoken || ''),
      pdir_fid: String(pdirFid),
      force: '0',
      _page: String(page),
      _size: String(pageSize),
      _fetch_banner: '0',
      _fetch_share: '0',
      fetch_relate_conversation: '0',
      _fetch_total: '1',
      _sort: 'file_type:asc,file_name:asc'
    });
  }

  function buildQuarkDownloadUrl(now = Date.now()) {
    return buildUrl(QUARK_API_BASE + '/file/download', {
      entry: 'ft',
      fr: 'pc',
      pr: 'ucpro',
      __dt: '1000',
      __t: String(now)
    });
  }

  function buildQuarkDownloadBody({ fids, fidTokens, pwdId, stoken }) {
    return {
      fids: Array.isArray(fids) ? fids.map(String) : [],
      fids_token: Array.isArray(fidTokens) ? fidTokens.map((item) => String(item || '')) : [],
      pwd_id: String(pwdId),
      stoken: String(stoken || '')
    };
  }

  function baiduWebParams(extra = {}) {
    return {
      channel: 'chunlei',
      web: '1',
      app_id: '250528',
      clienttype: '0',
      ...extra
    };
  }

  function buildBaiduVerifyUrl({ surl, now = Date.now(), bdstoken = '', logid = '' }) {
    return buildUrl(BAIDU_ORIGIN + '/share/verify', baiduWebParams({
      surl: String(surl),
      t: String(now),
      bdstoken,
      logid
    }));
  }

  function buildBaiduVerifyBody(passcode) {
    const body = new URLSearchParams();
    body.set('pwd', String(passcode || ''));
    body.set('vcode', '');
    body.set('vcode_str', '');
    return body.toString();
  }

  function buildBaiduListUrl({
    surl = '',
    shareUk = '',
    shareId = '',
    dir = '/',
    root = false,
    page = 1,
    num = LIMITS.pageSize
  }) {
    const params = baiduWebParams({
      page: String(page),
      num: String(num),
      order: 'name',
      desc: '0'
    });
    if (root) {
      params.shorturl = String(surl);
      params.dir = '/';
      params.root = '1';
    } else {
      params.uk = String(shareUk);
      params.shareid = String(shareId);
      params.dir = String(dir || '/');
    }
    return buildUrl(BAIDU_ORIGIN + '/share/list', params);
  }

  function buildBaiduTplConfigUrl({ surl, shareCode = '', bdstoken = '', logid = '' }) {
    return buildUrl(BAIDU_ORIGIN + '/share/tplconfig', {
      fields: 'sign,timestamp',
      channel: 'chunlei',
      web: '1',
      app_id: '250528',
      clienttype: '0',
      view_mode: '1',
      surl: String(shareCode || ('1' + String(surl))),
      bdstoken,
      logid
    });
  }

  function buildBaiduTemplateVariableUrl({ fields, bdstoken = '', logid = '' }) {
    return buildUrl(BAIDU_ORIGIN + '/api/gettemplatevariable', baiduWebParams({
      fields: JSON.stringify(fields),
      bdstoken,
      logid
    }));
  }

  function buildBaiduDownloadUrl({ sign, timestamp, bdstoken = '', logid = '', jsToken = '' }) {
    return buildUrl(BAIDU_ORIGIN + '/api/sharedownload', baiduWebParams({
      sign,
      timestamp,
      bdstoken,
      logid,
      jsToken
    }));
  }

  function buildBaiduDownloadBody({ shareUk, shareId, fid, sekey = '' }) {
    const body = new URLSearchParams();
    body.set('encrypt', '0');
    body.set('type', 'dlink');
    body.set('product', 'share');
    body.set('uk', String(shareUk));
    body.set('primaryid', String(shareId));
    body.set('fid_list', JSON.stringify([String(fid)]));
    if (sekey) body.set('extra', JSON.stringify({ sekey: String(sekey) }));
    return body.toString();
  }

  function buildBaiduCreateUrl({ bdstoken = '', logid = '' } = {}) {
    return buildUrl(BAIDU_ORIGIN + '/api/create', baiduWebParams({
      a: 'commit',
      bdstoken,
      logid
    }));
  }

  function buildBaiduCreateBody(path) {
    const body = new URLSearchParams();
    body.set('path', String(path));
    body.set('isdir', '1');
    body.set('block_list', '[]');
    return body.toString();
  }

  function buildBaiduTransferUrl({ shareId, shareUk, sekey = '', bdstoken = '', logid = '' }) {
    return buildUrl(BAIDU_ORIGIN + '/share/transfer', baiduWebParams({
      shareid: String(shareId),
      from: String(shareUk),
      sekey: String(sekey || ''),
      ondup: 'newcopy',
      async: '1',
      bdstoken,
      logid
    }));
  }

  function buildBaiduTransferBody({ fid, path }) {
    const body = new URLSearchParams();
    body.set('fsidlist', JSON.stringify([String(fid)]));
    body.set('path', String(path));
    return body.toString();
  }

  function buildBaiduPcsDownloadUrl(path) {
    return buildUrl('https://d.pcs.baidu.com/rest/2.0/pcs/file', {
      method: 'download',
      app_id: '250528',
      path: String(path || '')
    });
  }

  // ==========================================================================
  // 响应解析 / 错误映射
  // ==========================================================================

  function makeQuarkError(response, stage = '') {
    const code = String(response && response.code !== undefined ? response.code : '');
    const message = QUARK_ERROR_MESSAGES[code] || (response && response.message) || '夸克网盘接口返回错误。';
    return new AppError(message + (code ? '（code ' + code + '）' : ''), {
      code,
      needPasscode: ['41007', '41008', '41009', '24000'].includes(code),
      fatal: ['31001', '20002', '41008', '41007', '41009', '24000', '41012', '41010'].includes(code) || stage === 'token'
    });
  }

  function makeBaiduError(response, stage = '') {
    const errno = String(response && response.errno !== undefined ? response.errno : '');
    const message =
      BAIDU_ERROR_MESSAGES[errno] ||
      (response && (response.show_msg || response.errmsg)) ||
      '百度网盘接口返回错误。';
    const needsCode = ['9019', '-9', '-62'];
    return new AppError(message + (errno ? '（errno ' + errno + '）' : ''), {
      code: errno,
      needPasscode: needsCode.includes(errno),
      fatal:
        ['-6', '112', '113', '9019', '-62', '31326', '31426'].includes(errno) ||
        stage === 'list-root' ||
        stage === 'verify'
    });
  }

  function extractDlinkFromBaiduResponse(response) {
    if (!response || typeof response !== 'object') return '';
    if (typeof response.list === 'string') return '';
    const candidates = [];
    if (Array.isArray(response.list)) candidates.push(...response.list);
    if (Array.isArray(response.dlink_list)) candidates.push(...response.dlink_list);
    const isHttpLike = (value) => /^(https?:)?\/\//i.test(String(value || ''));
    for (const item of candidates) {
      if (item && typeof item.dlink === 'string' && isHttpLike(item.dlink)) return item.dlink;
    }
    if (typeof response.dlink === 'string' && isHttpLike(response.dlink)) return response.dlink;
    return '';
  }

  function parseBaiduDownloadResponse(response) {
    const errno = Number(response && response.errno !== undefined ? response.errno : 0);
    if (errno !== 0) throw makeBaiduError(response, 'download');
    if (response && typeof response.list === 'string') {
      throw new AppError('该文件超出百度分享页直接下载的限制，请先保存到网盘后再下载。', {
        code: 'too-large',
        fatal: false
      });
    }
    const dlink = extractDlinkFromBaiduResponse(response);
    if (!dlink) throw new AppError('百度接口没有返回下载地址。', { code: 'empty', fatal: false });
    let item = null;
    if (Array.isArray(response.list)) item = response.list.find((entry) => entry && entry.dlink === dlink) || response.list[0];
    if (!item && Array.isArray(response.dlink_list)) {
      item = response.dlink_list.find((entry) => entry && entry.dlink === dlink) || response.dlink_list[0];
    }
    return {
      url: normalizeHttpUrl(dlink),
      name: (item && (item.server_filename || item.filename || item.file_name)) || '',
      size: Number((item && item.size) || 0)
    };
  }

  function extractQuarkItems(response) {
    if (!response || typeof response !== 'object') return [];
    const data = response.data;
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.list)) return data.list;
    return [];
  }

  function parseQuarkDownloadResponse(response) {
    if (!response || Number(response.code) !== 0) throw makeQuarkError(response, 'download');
    const rows = extractQuarkItems(response);
    const byFid = new Map();
    for (const row of rows) {
      if (!row || row.fid === undefined) continue;
      const url = row.download_url || row.downloadUrl || '';
      if (url) byFid.set(String(row.fid), { url: normalizeHttpUrl(url), raw: row });
    }
    return byFid;
  }

  function parseBaiduTemplateVars(response) {
    if (!response || Number(response.errno) !== 0) return {};
    for (const candidate of [response.result, response.data]) {
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) return candidate;
    }
    return {};
  }

  // ==========================================================================
  // Cookie 与下载请求头
  // ==========================================================================

  function cookiesToHeader(cookies) {
    const parts = [];
    const seen = new Set();
    for (const cookie of Array.isArray(cookies) ? cookies : []) {
      if (!cookie || !cookie.name) continue;
      const name = String(cookie.name);
      if (seen.has(name)) continue;
      seen.add(name);
      parts.push(name + '=' + String(cookie.value ?? ''));
    }
    return parts.join('; ');
  }

  function cookieHeaderToEntries(header) {
    return String(header || '')
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf('=');
        return index > 0
          ? { name: part.slice(0, index).trim(), value: part.slice(index + 1).trim() }
          : null;
      })
      .filter(Boolean);
  }

  function getCookieValue(header, name) {
    const found = cookieHeaderToEntries(header).find((entry) => entry.name === name);
    return found ? found.value : '';
  }

  function mergeCookieHeaders(...headers) {
    const cookies = [];
    for (const header of headers) cookies.push(...cookieHeaderToEntries(header));
    return cookiesToHeader(cookies);
  }

  function ensureBaiduSessionCookie(header) {
    const current = String(header || '');
    if (getCookieValue(current, 'BDUSS')) return current;
    const fallback = getCookieValue(current, 'BDUSS_BFESS');
    if (!fallback) return current;
    return current ? current + '; BDUSS=' + fallback : 'BDUSS=' + fallback;
  }

  function hasRequiredSessionCookie(platform, header) {
    if (platform === 'quark') return Boolean(getCookieValue(header, '__puus'));
    if (platform === 'baidu') {
      return Boolean(getCookieValue(header, 'BDUSS') || getCookieValue(header, 'BDUSS_BFESS'));
    }
    return Boolean(header);
  }

  function normalizeGopeedBase(base) {
    let value = String(base || '').trim().replace(/\/+$/, '');
    value = value.replace(/\/api\/v1(?:\/tasks)?$/i, '');
    if (!/^https?:\/\//i.test(value)) return '';
    return value;
  }

  function buildGopeedTask({ url, name, headers = {} }) {
    const safeHeaders = {};
    for (const [key, value] of Object.entries(headers || {})) {
      const cleaned = sanitizeHeaderValue(value);
      if (cleaned) safeHeaders[key] = cleaned;
    }
    const task = {
      req: {
        url: String(url),
        extra: {
          method: 'GET',
          header: safeHeaders
        }
      }
    };
    if (name) task.opts = { name: sanitizeFileName(name) };
    return task;
  }

  function buildGopeedUri(task) {
    return 'gopeed:///create?params=' + encodeURIComponent(base64EncodeUtf8(JSON.stringify(task)));
  }

  function buildGopeedApiUrl(base) {
    const normalized = normalizeGopeedBase(base);
    if (!normalized) throw new AppError('Gopeed API 地址无效，请填写形如 http://127.0.0.1:9999 的地址。');
    return normalized + '/api/v1/tasks';
  }

  function baiduUrlNeedsClientDownload(url) {
    try {
      const parsed = new URL(String(url || ''));
      return parsed.hostname === 'd.pcs.baidu.com' && parsed.pathname === '/rest/2.0/pcs/file';
    } catch {
      return false;
    }
  }

  function buildDownloadHeaders(platform, { cookie = '', referer = '', userAgent = '' } = {}) {
    const headers = {};
    const ua = sanitizeHeaderValue(userAgent);
    const ref = sanitizeHeaderValue(referer);
    const cookieHeader = sanitizeHeaderValue(cookie);
    const uaValue = platform === 'quark' ? QUARK_CLIENT_UA : ua;
    if (uaValue) headers['User-Agent'] = uaValue;
    if (ref) headers.Referer = ref;
    if (cookieHeader) headers.Cookie = cookieHeader;
    return headers;
  }

  function base64EncodeUtf8(text) {
    const bytes = new TextEncoder().encode(String(text));
    let binary = '';
    const chunk = 0x8000;
    for (let index = 0; index < bytes.length; index += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk));
    }
    if (typeof btoa === 'function') return btoa(binary);
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    throw new Error('当前环境不支持 Base64 编码');
  }

  function buildBaiduLogId(cookieHeader) {
    const baiduId = getCookieValue(cookieHeader, 'BAIDUID');
    if (!baiduId) return '';
    try {
      return base64EncodeUtf8(baiduId);
    } catch {
      return '';
    }
  }

  // ==========================================================================
  // cURL / aria2 导出
  // ==========================================================================

  function buildCurlCommand(entry, shell = 'posix') {
    const executable = shell === 'powershell' ? 'curl.exe' : 'curl';
    const parts = [
      executable,
      '-L',
      '--fail',
      '--retry',
      '3',
      '--output',
      shellQuote(sanitizeFileName(entry.downloadName || entry.name || 'download'), shell)
    ];
    if (entry.headers && entry.headers['User-Agent']) {
      parts.push('--header', shellQuote('User-Agent: ' + entry.headers['User-Agent'], shell));
    }
    if (entry.headers && entry.headers.Referer) {
      parts.push('--header', shellQuote('Referer: ' + entry.headers.Referer, shell));
    }
    if (entry.headers && entry.headers.Cookie) {
      parts.push('--header', shellQuote('Cookie: ' + entry.headers.Cookie, shell));
    }
    parts.push(shellQuote(entry.url, shell));
    return parts.join(' ');
  }

  function buildAria2Command(entry, shell = 'posix') {
    const parts = [
      'aria2c',
      '--continue=true',
      '--max-connection-per-server=8',
      '--split=8',
      '--min-split-size=1M',
      '--out=' + shellQuote(sanitizeFileName(entry.downloadName || entry.name || 'download'), shell)
    ];
    if (entry.headers && entry.headers['User-Agent']) {
      parts.push('--user-agent=' + shellQuote(entry.headers['User-Agent'], shell));
    }
    if (entry.headers && entry.headers.Referer) {
      parts.push('--referer=' + shellQuote(entry.headers.Referer, shell));
    }
    if (entry.headers && entry.headers.Cookie) {
      parts.push('--header=' + shellQuote('Cookie: ' + entry.headers.Cookie, shell));
    }
    parts.push(shellQuote(entry.url, shell));
    return parts.join(' ');
  }

  // ==========================================================================
  // 业务：文件树与选择（UI 和测试共用）
  // ==========================================================================

  function isFolderItem(item) {
    if (!item) return false;
    return (
      item.isDir === true ||
      item.is_dir === true ||
      item.dir === true ||
      item.file_type === 0 ||
      item.file_type === '0' ||
      item.obj_category === 'folder' ||
      Number(item.isdir) === 1
    );
  }

  function isFileItem(item) {
    return Boolean(item) && !isFolderItem(item);
  }

  function createRegistry() {
    const nodes = new Map();
    const roots = [];
    const fileNodes = [];
    let truncated = false;
    let stop = false;

    function add({ fid, parentId = null, name, size = 0, isDir = false, fidToken = '', apiPath = '' }) {
      if (stop) return null;
      if (fid === undefined || fid === null || fid === '') return null;
      const id = String(fid);
      if (nodes.has(id)) return nodes.get(id);
      if (nodes.size >= LIMITS.maxScanNodes) {
        truncated = true;
        stop = true;
        return null;
      }
      if (!isDir && fileNodes.length >= LIMITS.maxScanFiles) {
        truncated = true;
        stop = true;
        return null;
      }
      const parent = parentId ? nodes.get(parentId) : null;
      const node = {
        id,
        fid: id,
        parentId: parent ? parent.id : null,
        name: name || '未命名文件',
        size: Number(size) || 0,
        isDir: Boolean(isDir),
        fidToken: fidToken || '',
        apiPath: apiPath || '',
        depth: parent ? parent.depth + 1 : 0,
        childrenIds: [],
        relPath: '',
        selected: false,
        collapsed: parent ? parent.depth + 1 >= 1 : false,
        status: 'idle',
        error: '',
        result: null,
        leafCount: 0,
        totalSize: 0
      };
      node.relPath = parent ? parent.relPath + '/' + node.name : node.name;
      nodes.set(id, node);
      if (parent) parent.childrenIds.push(id);
      else roots.push(id);
      if (isFileItem(node)) fileNodes.push(id);
      return node;
    }

    function finish() {
      const ordered = [];
      const visit = (id) => {
        const node = nodes.get(id);
        if (!node) return;
        ordered.push(node);
        for (const childId of node.childrenIds) visit(childId);
      };
      for (const rootId of roots) visit(rootId);
      for (let index = ordered.length - 1; index >= 0; index -= 1) {
        const node = ordered[index];
        if (!node.isDir) {
          node.leafCount = 1;
          node.totalSize = node.size;
        } else {
          let count = 0;
          let size = 0;
          for (const childId of node.childrenIds) {
            const child = nodes.get(childId);
            if (!child) continue;
            count += child.leafCount;
            size += child.totalSize;
          }
          node.leafCount = count;
          node.totalSize = size;
        }
      }
      return {
        nodes,
        roots,
        ordered,
        fileNodes: fileNodes.map((id) => nodes.get(id)).filter(Boolean),
        truncated,
        fileCount: fileNodes.length,
        totalSize: roots.reduce((sum, id) => sum + (nodes.get(id)?.totalSize || 0), 0)
      };
    }

    return {
      add,
      finish,
      getFileCount: () => fileNodes.length,
      getNodeCount: () => nodes.size,
      isStopped: () => stop,
      markTruncated: () => {
        truncated = true;
      }
    };
  }

  function getRenderOrder(registry) {
    const result = [];
    const visit = (id, ancestorHidden) => {
      const node = registry.nodes.get(id);
      if (!node) return;
      result.push({ node, hidden: ancestorHidden });
      const childHidden = ancestorHidden || Boolean(node.collapsed);
      for (const childId of node.childrenIds) visit(childId, childHidden);
    };
    for (const rootId of registry.roots) visit(rootId, false);
    return result;
  }

  function computeSelection(nodeMap, roots) {
    let selectedCount = 0;
    let selectedSize = 0;
    const visit = (id) => {
      const node = nodeMap.get(id);
      if (!node) return { leafCount: 0, selectedCount: 0, selectedSize: 0 };
      if (!node.isDir) {
        const count = node.selected ? 1 : 0;
        const size = node.selected ? Number(node.size) || 0 : 0;
        return { leafCount: 1, selectedCount: count, selectedSize: size };
      }
      let leafCount = 0;
      let counts = 0;
      let sizes = 0;
      for (const childId of node.childrenIds) {
        const child = visit(childId);
        leafCount += child.leafCount;
        counts += child.selectedCount;
        sizes += child.selectedSize;
      }
      return { leafCount, selectedCount: counts, selectedSize: sizes };
    };
    for (const rootId of roots) {
      const part = visit(rootId);
      selectedCount += part.selectedCount;
      selectedSize += part.selectedSize;
    }
    return { selectedCount, selectedSize };
  }

  function computeSelectionStates(nodeMap, roots) {
    let selectedCount = 0;
    let selectedSize = 0;
    const visit = (id) => {
      const node = nodeMap.get(id);
      if (!node) return 0;
      if (!node.isDir) {
        node._leafCount = 1;
        node._selectedCount = node.selected ? 1 : 0;
        node._selectedSize = node.selected ? Number(node.size) || 0 : 0;
        return 1;
      }
      let leaves = 0;
      let count = 0;
      let size = 0;
      for (const childId of node.childrenIds) {
        const child = nodeMap.get(childId);
        if (!child) continue;
        leaves += visit(childId);
        count += child._selectedCount || 0;
        size += child._selectedSize || 0;
      }
      node._leafCount = leaves;
      node._selectedCount = count;
      node._selectedSize = size;
      return leaves;
    };
    for (const rootId of roots) {
      visit(rootId);
      const root = nodeMap.get(rootId);
      if (root) {
        selectedCount += root._selectedCount || 0;
        selectedSize += root._selectedSize || 0;
      }
    }
    return { selectedCount, selectedSize };
  }

  function getLeafDescendantIds(nodeMap, folderId) {
    const result = [];
    const visit = (id) => {
      const node = nodeMap.get(id);
      if (!node) return;
      if (!node.isDir) {
        result.push(node.id);
        return;
      }
      for (const childId of node.childrenIds) visit(childId);
    };
    visit(folderId);
    return result;
  }

  function setFolderSelection(nodeMap, folderId, checked) {
    for (const id of getLeafDescendantIds(nodeMap, folderId)) {
      const leaf = nodeMap.get(id);
      if (leaf) leaf.selected = Boolean(checked);
    }
  }

  // ==========================================================================
  // 导出（供 Node 测试）
  // ==========================================================================

  const internals = {
    APP_NAME,
    APP_VERSION,
    QUARK_CLIENT_UA,
    LIMITS,
    getPreviewBaseName,
    getPreviewFileExtension,
    getPreviewFileKind,
    getPreviewMime,
    getPreviewKindLabel,
    getArchivePreviewCandidate,
    getFileIconKind,
    decodePreviewText,
    decodeArchiveNameBytes,
    recoverPreviewEntryName,
    AppError,
    parseShareLink,
    isSharePageUrl,
    shareKey,
    formatBytes,
    formatClock,
    stripBom,
    parseJsonText,
    sanitizeFileName,
    appendCounter,
    makeUniqueNames,
    normalizeHttpUrl,
    sanitizeHeaderValue,
    decodeSekey,
    shellQuote,
    resolveShell,
    buildUrl,
    quarkBaseParams,
    buildQuarkTokenUrl,
    buildQuarkTokenBody,
    buildQuarkDetailUrl,
    buildQuarkDownloadUrl,
    buildQuarkDownloadBody,
    buildBaiduVerifyUrl,
    buildBaiduVerifyBody,
    buildBaiduListUrl,
    buildBaiduTplConfigUrl,
    buildBaiduTemplateVariableUrl,
    buildBaiduDownloadUrl,
    buildBaiduDownloadBody,
    buildBaiduCreateUrl,
    buildBaiduCreateBody,
    buildBaiduTransferUrl,
    buildBaiduTransferBody,
    buildBaiduPcsDownloadUrl,
    tampermonkeySettingsUrl,
    makeQuarkError,
    makeBaiduError,
    extractDlinkFromBaiduResponse,
    parseBaiduDownloadResponse,
    extractQuarkItems,
    parseQuarkDownloadResponse,
    parseBaiduTemplateVars,
    cookiesToHeader,
    cookieHeaderToEntries,
    getCookieValue,
    mergeCookieHeaders,
    ensureBaiduSessionCookie,
    hasRequiredSessionCookie,
    buildDownloadHeaders,
    normalizeGopeedBase,
    buildGopeedTask,
    buildGopeedUri,
    buildGopeedApiUrl,
    baiduUrlNeedsClientDownload,
    base64EncodeUtf8,
    buildBaiduLogId,
    buildCurlCommand,
    buildAria2Command,
    isFolderItem,
    isFileItem,
    createRegistry,
    getRenderOrder,
    computeSelection,
    computeSelectionStates,
    getLeafDescendantIds,
    setFolderSelection
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = internals;
    return;
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  // 压缩包预览组件（内嵌）：random-access-archive@0.1.0 + unrarit@0.0.6
  // 由原项目的 MIT / ISC / UnRAR 许可证约束，完整声明见仓库 THIRD_PARTY_NOTICES.md。
  // unrarit 含本地修复：通过实时 getter 暴露 WASM HEAPU8，修复内存增长后 RAR 解压报 detached ArrayBuffer。
  // __DD_PREVIEW_LIBS_START__
var DiskDownloaderPreviewLib=(()=>{var pr=Object.defineProperty;var gf=Object.getOwnPropertyDescriptor;var bf=Object.getOwnPropertyNames;var Ef=Object.prototype.hasOwnProperty;var $s=r=>{throw TypeError(r)};var Af=(r,e,t)=>e in r?pr(r,e,{enumerable:!0,configurable:!0,writable:!0,value:t}):r[e]=t;var Sf=(r,e)=>{for(var t in e)pr(r,t,{get:e[t],enumerable:!0})},Of=(r,e,t,n)=>{if(e&&typeof e=="object"||typeof e=="function")for(let s of bf(e))!Ef.call(r,s)&&s!==t&&pr(r,s,{get:()=>e[s],enumerable:!(n=gf(e,s))||n.enumerable});return r};var If=r=>Of(pr({},"__esModule",{value:!0}),r);var l=(r,e,t)=>Af(r,typeof e!="symbol"?e+"":e,t),eo=(r,e,t)=>e.has(r)||$s("Cannot "+t);var ze=(r,e,t)=>(eo(r,e,"read from private field"),t?t.call(r):e.get(r)),Ct=(r,e,t)=>e.has(r)?$s("Cannot add the same private member more than once"):e instanceof WeakSet?e.add(r):e.set(r,t),Ht=(r,e,t,n)=>(eo(r,e,"write to private field"),n?n.call(r,t):e.set(r,t),t);var Sh={};Sf(Sh,{ArchiveError:()=>z,cleanup:()=>ff,openArchive:()=>qi,unrarRaw:()=>of});var Re=class{constructor(){l(this,"promise")}get(e){if(!this.promise){let t=e();this.promise=t,t.catch(()=>{this.promise=void 0})}return this.promise}set(e){this.promise??(this.promise=Promise.resolve(e))}};var Lf=new TextDecoder,we=(r,e)=>{if(e)return new TextDecoder(e).decode(r);try{return new TextDecoder("utf-8",{fatal:!0}).decode(r)}catch(_){try{return new TextDecoder("gb18030").decode(r)}catch(__){return Lf.decode(r)}}};function ce(r,e=0){let t=r.length;if(!e)for(let o=0;o<t;o++)e+=r[o].length;let n=new Uint8Array(e),s=0;for(let o=0;o<t;o++)n.set(r[o],s),s+=r[o].length;return n}var to="0123456789abcdef",Tf=[],kn=new Uint8Array(128);for(let r=0;r<16;++r){let e=r*16;for(let t=0;t<16;++t)Tf[e+t]=to[r]+to[t];r<10?kn[48+r]=r:(kn[87+r]=r,kn[55+r]=r)}var qe=r=>r.toHex();var zf=new TextEncoder,Nt=r=>zf.encode(r),Rf=r=>r.toBase64();var kf={hex:qe,base64:Rf};async function Zt(r,e,t="sha-1"){typeof r=="string"&&(r=Nt(r));let n=new Uint8Array(await crypto.subtle.digest(t,r));return e?kf[e](n):n}function lt(r,e){if(r.byteLength!==e.byteLength)return!1;let t=r.byteLength;if(t<128){for(let o=0;o<t;o++)if(r[o]!==e[o])return!1;return!0}let n=t>>3;if((r.byteOffset&7)===0&&(e.byteOffset&7)===0){let o=new BigInt64Array(r.buffer,r.byteOffset,n),i=new BigInt64Array(e.buffer,e.byteOffset,n);for(let f=0;f<n;f++)if(o[f]!==i[f])return!1}else{let o=new DataView(r.buffer,r.byteOffset,t),i=new DataView(e.buffer,e.byteOffset,e.byteLength);for(let f=0;f<n;f++)if(o.getBigInt64(f<<3)!==i.getBigInt64(f<<3))return!1}let s=n<<3;for(let o=s;o<t;o++)if(r[o]!==e[o])return!1;return!0}var z=class extends Error{constructor(t,n,s){super(n,s);l(this,"code");this.name="ArchiveError",this.code=t}};function M(r){return new z("TRUNCATED",`The archive is truncated while reading ${r}.`)}function xr(r,e){return new z("CORRUPT_ARCHIVE",`The archive is corrupt: invalid ${e} data.`,{cause:r})}function R(r){return new z("CORRUPT_ARCHIVE",`The archive is corrupt: ${r}.`)}function Vt(r){return new z("INVALID_PASSWORD",`The password is invalid for ${r}.`)}function ke(r,e){return Math.ceil(r/e)*e}function yr(r){let e=new Uint8Array(r.length*2);for(let t=0;t<r.length;t++){let n=r.charCodeAt(t);e[t*2]=n&255,e[t*2+1]=n>>>8}return e}function ie(r,e){return e.every((t,n)=>r[n]===t)}var vf=256*1024*1024;function mr(r,e,t){let n=r.length+t;if(n*e>vf)throw new RangeError("The key derivation buffer is too large.");let s=new Uint8Array(n*e);for(let o=0;o<e;o++){let i=o*n+r.length;s.set(r,i-r.length),s[i]=o,s[i+1]=o>>>8,s[i+2]=o>>>16}return s}function te(r,e){return r[e]|r[e+1]<<8}function T(r,e){return(r[e]|r[e+1]<<8|r[e+2]<<16|r[e+3]<<24)>>>0}function Gt(r){return new Uint8Array([r,r>>>8,r>>>16,r>>>24])}function Ne(r,e){if(e+8>r.length)throw M("uint64 value");let t=T(r,e+4);if(t>2097151)throw new z("UNSUPPORTED_FORMAT","A 64-bit value exceeds Number.MAX_SAFE_INTEGER.");return t*4294967296+T(r,e)}function vn(r,e){let t=0,n=0,s=e;for(let o=0;o<10;o++){let i=r[s++];if(i===void 0)throw M("vint");if(t+=(i&127)*2**n,!Number.isSafeInteger(t))throw new z("UNSUPPORTED_FORMAT","A vint value exceeds Number.MAX_SAFE_INTEGER.");if((i&128)===0)return{value:t,bytes:s-e};n+=7}throw R("vint is too long")}function wr(r,e){return r===0?0:new Date((r>>9&127)+1980,(r>>5&15)-1,r&31,e>>11&31,e>>5&63,(e&31)*2).getTime()}var Ue=class{constructor(e,t){l(this,"data");l(this,"_what");l(this,"pos",0);this.data=e,this._what=t}get done(){return this.pos>=this.data.length}byte(){if(this.pos>=this.data.length)throw M(this._what);return this.data[this.pos++]}bytes(e){if(this.pos+e>this.data.length)throw M(this._what);let t=this.data.subarray(this.pos,this.pos+e);return this.pos+=e,t}u32(){return T(this.bytes(4),0)}vint(){let e=vn(this.data,this.pos);return this.pos+=e.bytes,e.value}};async function gr(r){return ce(await Array.fromAsync(r))}async function Oe(r,e,t){let n=r[Symbol.asyncIterator](),s=new Uint8Array(0);for(;s.length<e;){let{done:i,value:f}=await n.next();if(i)throw M(t);s=ce([s,f])}async function*o(){s.length>e&&(yield s.subarray(e)),yield*{[Symbol.asyncIterator]:()=>n}}return{head:s.subarray(0,e),rest:o()}}var xe=new Uint32Array(256*8);for(let r=0;r<256;r++){let e=r;for(let t=0;t<8;t++)e=e&1?3988292384^e>>>1:e>>>1;xe[r]=e>>>0}for(let r=256;r<xe.length;r++){let e=xe[r-256];xe[r]=e>>>8^xe[e&255]}function _n(r,e){return(xe[(r^e)&255]^r>>>8)>>>0}function Ie(r,e=0){e^=4294967295;let t=0;for(;t+8<=r.length;t+=8)e^=r[t]|r[t+1]<<8|r[t+2]<<16|r[t+3]<<24,e=xe[1792+(e&255)]^xe[1536+(e>>>8&255)]^xe[1280+(e>>>16&255)]^xe[1024+(e>>>24)]^xe[768+r[t+4]]^xe[512+r[t+5]]^xe[256+r[t+6]]^xe[r[t+7]];for(;t<r.length;t++)e=xe[(e^r[t])&255]^e>>>8;return(e^4294967295)>>>0}function br(r){return Ie(r.subarray(12,32))===T(r,8)}async function*dt(r,e,t,n=s=>s){if(e===void 0){yield*r;return}let s=0;for await(let i of r)s=Ie(i,s),yield i;let o=typeof e=="function"?await e():e;if(o!==void 0&&n(s)!==o)throw new z("INTEGRITY_ERROR",`CRC32 mismatch for ${t}.`)}var pt=class{constructor(e){l(this,"_value");l(this,"_password",new Re);l(this,"_keys",new Map);this._value=e}async require(e){let t=this._value,n=typeof t=="function"?await this._password.get(async()=>await t()):t;if(n===void 0)throw new z("PASSWORD_REQUIRED",e);return n}async deriveKey(e,t,n){let s=await this.require(t),o=this._keys.get(e);return o||(o=new Re,this._keys.set(e,o)),await o.get(()=>n(s))}};async function*Un(r){try{yield*r}catch(e){throw!(e instanceof z)||e.code!=="INTEGRITY_ERROR"&&e.code!=="CORRUPT_ARCHIVE"?e:new z("INVALID_PASSWORD","The password is wrong, or the encrypted data is corrupt.",{cause:e})}}function xt(r,e){let t=e.full&&(e.integrity!==!1||e.weakPasswordCheck)?e.crc:void 0,n=dt(r,t,e.name,e.convertCrc);return e.weakPasswordCheck?Un(n):n}var yt=class{constructor(e,t){l(this,"source");l(this,"options");l(this,"password");l(this,"seek","byte");l(this,"_header",new Re);this.source=e,this.options=t,this.password=new pt(t.password)}load(){return this._header.get(()=>this.readHeader())}async get(e){return(await this.load()).files[e]}},mt=class{constructor(){l(this,"_files",[]);l(this,"_iterator");l(this,"_done",!1);l(this,"_pending")}async get(e){for(;this._files.length<=e&&!this._done;)await(this._pending??(this._pending=this._next()));return this._files[e]}async _next(){this._iterator??(this._iterator=this[Symbol.asyncIterator]());let{done:e,value:t}=await this._iterator.next();e?this._done=!0:this._files.push(t),this._pending=void 0}},Er=class{constructor(e,t){l(this,"format");l(this,"seek");l(this,"_reader");this.format=e,this.seek=t.seek,this._reader=t}async*[Symbol.asyncIterator](){for(let e=0;;e++){let t=await this._reader.get(e);if(!t)return;yield t}}async get(e){if(!(!Number.isInteger(e)||e<0))return await this._reader.get(e)}async toArray(){return await Array.fromAsync(this)}};typeof ReadableStream<"u"&&(ReadableStream.prototype[Symbol.asyncIterator]||(ReadableStream.prototype[Symbol.asyncIterator]=function({preventCancel:r}={}){let e=this.getReader(),t=this,n=e.read();return{next(){let s=n;return n=e.read(),s},async return(s){return await n,e.releaseLock(),r||t.cancel(),{done:!0,value:s}},async throw(s){throw await this.return(),s},[Symbol.asyncIterator](){return this}}}),ReadableStream.prototype.getIterator||(ReadableStream.prototype.getIterator=function({preventCancel:r}={}){return this[Symbol.asyncIterator]({preventCancel:r})}));var Ar=class r{constructor(e){l(this,"_blob");this._blob=e}get size(){return this._blob.size}slice(e,t){let n=Math.max(0,Math.min(e,this.size));return new r(this._blob.slice(n,Math.max(n,Math.min(t,this.size))))}async read(e,t){return new Uint8Array(await this.slice(e,t)._blob.arrayBuffer())}async*stream(e,t){t-e<=64*1024?yield await this.read(e,t):yield*this.slice(e,t)._blob.stream()}};function ro(r,e){return{size:r.size,slice:(t,n)=>r.slice(t,n),stream:(t,n)=>r.stream(t,n),read:async(t,n)=>n<=e.length?e.slice(t,n):await r.read(t,n)}}function _f(r){let e=r;return typeof e?.size=="number"&&typeof e.slice=="function"&&typeof e.arrayBuffer=="function"&&typeof e.stream=="function"}function no(r){if(_f(r)){if(!Number.isFinite(r.size)||r.size<0)throw new TypeError("The source size must be a finite, non-negative number.");return new Ar(r)}if(r instanceof ArrayBuffer||ArrayBuffer.isView(r))return new Ar(new Blob([r]));throw new TypeError("The source must be a Blob-like object, an ArrayBuffer, or an ArrayBufferView.")}async function Le(r,e,t,n){if(t===0)return new Uint8Array(0);let s=await r.read(e,e+t);if(s.length!==t)throw M(n);return s}async function Sr(r,e,t){return Dn(r,e,await r.read(e,Math.min(e+t,r.size)))}function Dn(r,e,t){return async(n,s,o)=>n>=e&&n+s<=e+t.length?t.subarray(n-e,n-e+s):await Le(r,n,s,o)}var Uf=64*1024,wt=class{constructor(e,t,n=Uf){l(this,"_source");l(this,"_minimum");l(this,"_maximum");l(this,"_size");l(this,"_start",0);l(this,"_bytes",new Uint8Array(0));this._source=e,this._minimum=t,this._maximum=n,this._size=t}async read(e,t){let n=e-this._start;if(n>=0&&n+t<=this._bytes.length)return this._bytes.subarray(n,n+t);let s=this._bytes.length>0&&n>=0&&n-this._bytes.length<=this._size;return this._size=s?Math.min(this._size*2,this._maximum):this._minimum,this._bytes=await this._source.read(e,e+Math.max(t,this._size)),this._start=e,this._bytes.subarray(0,t)}async readExactly(e,t,n){let s=await this.read(e,t);if(s.length!==t)throw M(n);return s}};function so(r){let e=r[Symbol.asyncIterator]();return new ReadableStream({async pull(t){let{done:n,value:s}=await e.next();n?t.close():t.enqueue(s)},async cancel(){await e.return?.()}})}async function*W(r,e,t){if(t<=e)return;if(r.size!==void 0&&t>r.size)throw M(`bytes ${e} to ${t}`);let n=0;for await(let s of r.stream(e,t))s.byteLength&&(n+=s.byteLength,yield s);if(n<t-e)throw M(`bytes ${e} to ${t}`)}async function*Ze(r,e,t,n,s=!1){let o=0;for await(let i of r){let f=o;o+=i.byteLength;let c=Math.max(0,e-f),a=Math.min(i.byteLength,t-f);if(c<a&&(yield i.subarray(c,a)),o>=t&&!s)return}if(o<t)throw M(n);if(o>t)throw R(`${n} has more data than its declared size`)}async function*Or(r,e,t){let n=e.writable.getWriter(),s=e.readable.getReader(),o=s.read();async function*i(f){for(;;){let c=await(f?Promise.race([o,f]):o).catch(a=>{throw xr(a,t)});if(!c)return!1;if(c.done)return!0;c.value.byteLength&&(yield c.value),o=s.read()}}try{for await(let f of r)if(yield*i(n.write(f)))return;n.close().catch(()=>{}),yield*i()}finally{await Promise.allSettled([s.cancel(),n.abort()])}}function rt(r,e){return Or(r,new DecompressionStream(e),e)}var Df={arm:(r,e,t)=>{let n=r.getUint32(e,!0);if(n>>>24!==235)return;let s=((n&16777215)<<2)-(t+8)>>>2;r.setUint32(e,3942645760|s&16777215,!0)},arm64:(r,e,t)=>{let n=r.getUint32(e,!0);if(n>>>26===37)r.setUint32(e,2483027968|n-(t>>>2)&67108863,!0);else if((n&2667577344)>>>0===2415919104){let s=n>>>29&3|n>>>3&2097148;if(s+131072&1835008)return;let o=s-(t>>>12);r.setUint32(e,n&2415919135|(o&3)<<29|(o&262140)<<3|0-(o&131072)&14680064,!0)}},ppc:(r,e,t)=>{let n=r.getUint32(e);(n&4227858435)>>>0===1207959553&&r.setUint32(e,1207959553|(n&67108860)-t&67108860)},sparc:(r,e,t)=>{let n=r.getUint32(e),s=n>>>22;if(s!==256&&s!==511)return;let o=(n<<2)-t>>>2;r.setUint32(e,0-(o>>>22&1)<<22&1073741823|o&4194303|1073741824)}};async function*nt(r,e,t=0){let n=Df[e],s=new Uint8Array(0);for await(let o of r){let i=ce([s,o]),f=i.length-i.length%4,c=new DataView(i.buffer,i.byteOffset,f);for(let a=0;a<f;a+=4)n(c,a,t+a);t+=f,f&&(yield i.subarray(0,f)),s=i.slice(f)}s.length&&(yield s)}var Mf=[!0,!0,!0,!1,!0,!1,!1,!1],oo=[0,1,2,2,3,3,3,3];function Mn(r){return r===0||r===255}async function*Ir(r,e=0){let t=new Uint8Array(0),n=0;for await(let s of r){let o=ce([t,s]),i=0,f=-1;for(;i<o.length-4;i++){if((o[i]&254)!==232)continue;let a=i-f;if(a>3)n=0;else if(n=n<<a-1&7,n!==0&&(!Mf[n]||Mn(o[i+4-oo[n]]))){f=i,n=n<<1|1;continue}if(f=i,!Mn(o[i+4])){n=n<<1|1;continue}let h=T(o,i+1),u=0;for(;u=h-(e+i+5)>>>0,n!==0;){let d=oo[n]*8;if(!Mn(u>>>24-d&255))break;h=(u^(1<<32-d)-1)>>>0}u&=33554431,u|=-(u&16777216),o.set([u&255,u>>>8&255,u>>>16&255,u>>>24],i+1),i+=4}let c=i-f;n=c>3?0:n<<c-1,e+=i,i&&(yield o.subarray(0,i)),t=o.slice(i)}t.length&&(yield t)}async function*Lr(r,e){let t=new Uint8Array(e),n=0;for await(let s of r){let o=new Uint8Array(s.length);for(let i=0;i<s.length;i++)t[n]=s[i]+t[n],o[i]=t[n],++n===e&&(n=0);yield o}}var Pf=4,Ff=16*1024*1024,Ye=class{constructor(e,t){l(this,"size");l(this,"frames");l(this,"_decodeFrame");l(this,"_idle",[]);this.frames=e,this._decodeFrame=t;let n=e.at(-1);n?n.decompressedSize!==void 0&&(this.size=n.decompressedOffset+n.decompressedSize):this.size=0}get seek(){return this.frames.length>1?"frame":"restart"}async read(e,t){return await gr(this.stream(e,t))}async*stream(e,t){let n=Math.max(0,e),s=this.size===void 0?t:Math.min(t,this.size);if(s<=n)return;let o=this.frames.findLastIndex(h=>h.decompressedOffset<=n),i=this.frames[o].decompressedOffset,f=this._idle.filter(h=>h.position>=i&&h.position<=n).sort((h,u)=>h.position-u.position).at(-1);f?this._idle.splice(this._idle.indexOf(f),1):f={iterator:this._decodeFrom(o),position:i,pending:new Uint8Array(0)};let c=!1,a=!1;try{for(;f.position<s;){if(f.pending.length===0){let{done:d,value:x}=await f.iterator.next();if(d){a=!0,this.size??(this.size=f.position);break}f.pending=x}let h=f.pending.subarray(0,s-f.position),u=Math.max(0,n-f.position);f.pending=f.pending.subarray(h.length),f.position+=h.length,u<h.length&&(yield h.subarray(u))}}catch(h){throw c=!0,h}finally{if(!c&&!a&&(this.size===void 0||f.position<this.size)){let h=Math.min(Pf,Math.ceil((this.size??1/0)/Ff));this._idle.push(f);for(let u of this._idle.splice(0,this._idle.length-h))await u.iterator.return?.()}else await f.iterator.return?.()}}async*_decodeFrom(e){for(let t of this.frames.slice(e))t.decompressedSize!==0&&(yield*this._decodeFrame(t))}};function Pn(r){return new Ye([{decompressedOffset:0,decompressedSize:void 0}],r)}function io(r,e){return W(r,e.compressedOffset,e.compressedOffset+e.compressedSize)}function Tr(r,e){return new Ye([{decompressedOffset:0,decompressedSize:r}],e)}function fo(r){if(r.length<13)throw new Error("Truncated input");let e=new DataView(r.buffer,r.byteOffset,13),t=r[0];if(t>=225)throw new Error("Corrupted input: invalid LZMA properties");let n=t%9;t=t/9|0;let s=t%5,o=t/5|0,i=e.getUint32(1,!0),f=e.getUint32(5,!0),c=e.getUint32(9,!0),a=-1;if((f!==4294967295||c!==4294967295)&&(a=c*4294967296+f,!Number.isSafeInteger(a)))throw new Error("Unsupported input: uncompressed size is too large");return{lc:n,lp:s,pb:o,dictSize:i,uncompressedSize:a}}var gt=class{constructor(e,t,n=!1){l(this,"buf");l(this,"maxSize");l(this,"sink");l(this,"pos",0);l(this,"start",0);l(this,"wrapped",!1);this.maxSize=e,this.buf=new Uint8Array(n?e:Math.min(e,65536)),this.sink=t}getByte(e){let t=this.pos-e-1;return t<0&&(t+=this.buf.length),this.buf[t]}putByte(e){this.buf[this.pos++]=e,this.pos===this.buf.length&&this.onBufferEnd()}repeat(e,t){let n=this.wrapped?this.buf.length:this.pos;if(e<0||e>=n)throw new Error("Corrupted input: match distance is too large");for(;t>0;){let s=this.buf,o=this.pos-e-1;o<0&&(o+=s.length);let i=Math.min(t,s.length-this.pos,s.length-o);if(i<=e&&i>=32)s.copyWithin(this.pos,o,o+i),this.pos+=i;else for(let f=0;f<i;++f)s[this.pos++]=s[o+f];t-=i,this.pos===s.length&&this.onBufferEnd()}}flush(){this.pos>this.start&&this.sink(this.buf.subarray(this.start,this.pos)),this.start=this.pos}onBufferEnd(){if(!this.wrapped&&this.buf.length<this.maxSize){let e=new Uint8Array(Math.min(this.buf.length*2,this.maxSize));e.set(this.buf),this.buf=e;return}this.flush(),this.pos=0,this.start=0,this.wrapped=!0}};function co(r){r.fill(1024)}var _r=16,st=2,bt=8,Kt=8,ao=256,uu=st+bt+Kt+ao-1,ho=0,uo=1,Bn=2,Cn=Bn+_r*bt,Hn=Cn+_r*Kt,lo=Hn+ao,Fn=4,Bf=64,Nn=6,po=4,Ur=14,Cf=1<<Ur/2,jt=4,xo=1<<jt,lu=xo-1,Hf=4;function yo(r){return r<Fn+st?r-st:Fn-1}function Zn(r,e){return $n+(768<<r+e)}var Xt=class{constructor(e){l(this,"state",0);e!==void 0&&(this.state=e.state)}reset(){this.state=mo}get(){return this.state}set(e){this.state=e.state}updateLiteral(){this.state=Xf(this.state)}updateMatch(){this.state=Kf(this.state)}updateLongRep(){this.state=jf(this.state)}updateShortRep(){this.state=qf(this.state)}isLiteral(){return Yf(this.state)}};l(Xt,"STATES",12);var Et=Xt.STATES,Dr=7,mo=0,Nf=3,Zf=7,Vf=8,wo=9,Gf=10,go=11;function Xf(r){return r<=Nf?mo:r<=wo?r-3:r-6}function Kf(r){return r<Dr?Zf:Gf}function jf(r){return r<Dr?Vf:go}function qf(r){return r<Dr?wo:go}function Yf(r){return r<Dr}var Vn=0,Gn=Vn+Et*_r,Xn=Gn+Et,Kn=Xn+Et,jn=Kn+Et,qn=jn+Et,Yn=qn+Et*_r,bo=Yn+Fn*Bf,Qn=bo+Cf-Ur,Jn=Qn+xo,Wn=Jn+lo,$n=Wn+lo;function Eo(r,e){return bo+e-r-1}var zr=class{constructor(e,t,n,s){l(this,"posMask");l(this,"reps",new Int32Array(Hf));l(this,"state",new Xt);l(this,"probs");this.posMask=(1<<n)-1,this.probs=s??new Uint16Array(Zn(e,t))}reset(){this.reps[0]=0,this.reps[1]=0,this.reps[2]=0,this.reps[3]=0,this.state.reset(),co(this.probs)}},Rr=class{constructor(e,t){l(this,"lc");l(this,"literalPosMask");this.lc=e,this.literalPosMask=(1<<t)-1}getSubcoderIndex(e,t){let n=e>>8-this.lc,s=(t&this.literalPosMask)<<this.lc;return n+s}},kr=class{constructor(e,t){l(this,"probs");l(this,"literalOffset");this.probs=e,this.literalOffset=t}},vr=class{constructor(e,t){l(this,"probs");l(this,"coder");this.probs=e,this.coder=t}};var Qf=-1,At=class extends zr{constructor(t,n,s,o,i,f){super(s,o,i,f);l(this,"lz");l(this,"rc");l(this,"literalDecoder");l(this,"matchLenDecoder",new Mr(this.probs,Jn));l(this,"repLenDecoder",new Mr(this.probs,Wn));l(this,"outPos",0);this.lz=t,this.rc=n,this.literalDecoder=new es(this,s,o),this.reset()}endMarkerDetected(){return this.reps[0]===Qf}decode(t,n,s=t){let o=this.rc,i=this.lz,f=Math.min(s,t),c=!1;for(;this.outPos<f&&o.pos<=n;){let a=this.outPos&this.posMask;if(o.decodeBit(this.probs,Vn+(this.state.get()<<4)+a)===0)this.literalDecoder.decode(),++this.outPos;else{let h=o.decodeBit(this.probs,Gn+this.state.get())===0?this.decodeMatch(a):this.decodeRepMatch(a);if(this.endMarkerDetected()){c=!0;break}if(h>t-this.outPos)throw new Error("Corrupted input: data exceeds the declared size");i.repeat(this.reps[0],h),this.outPos+=h}}return o.normalize(),c}decodeMatch(t){this.state.updateMatch(),this.reps[3]=this.reps[2],this.reps[2]=this.reps[1],this.reps[1]=this.reps[0];let n=this.matchLenDecoder.decode(this.rc,t),s=this.rc.decodeBitTree(this.probs,Yn+(yo(n)<<Nn),Nn);if(s<po)this.reps[0]=s;else{let o=(s>>1)-1;this.reps[0]=(2|s&1)<<o,s<Ur?this.reps[0]|=this.rc.decodeReverseBitTree(this.probs,Eo(s,this.reps[0]),o):(this.reps[0]|=this.rc.decodeDirectBits(o-jt)<<jt,this.reps[0]|=this.rc.decodeReverseBitTree(this.probs,Qn,jt))}return n}decodeRepMatch(t){if(this.rc.decodeBit(this.probs,Xn+this.state.get())===0){if(this.rc.decodeBit(this.probs,qn+(this.state.get()<<4)+t)===0)return this.state.updateShortRep(),1}else{let n;this.rc.decodeBit(this.probs,Kn+this.state.get())===0?n=this.reps[1]:(this.rc.decodeBit(this.probs,jn+this.state.get())===0?n=this.reps[2]:(n=this.reps[3],this.reps[3]=this.reps[2]),this.reps[2]=this.reps[1]),this.reps[1]=this.reps[0],this.reps[0]=n}return this.state.updateLongRep(),this.repLenDecoder.decode(this.rc,t)}},es=class extends Rr{constructor(t,n,s){super(n,s);l(this,"decoder");l(this,"subdecoders");this.decoder=t,this.subdecoders=Array.from({length:1<<n+s},(o,i)=>new ts(t,$n+768*i))}decode(){let t=this.decoder,n=this.getSubcoderIndex(t.lz.getByte(0),t.outPos);this.subdecoders[n].decode()}},ts=class extends kr{constructor(t,n){super(t.probs,n);l(this,"decoder");this.decoder=t}decode(){let t=this.decoder,n=t.rc,s=this.probs,o=1;if(t.state.isLiteral())do o=o<<1|n.decodeBit(s,this.literalOffset+o);while(o<256);else{let i=t.lz.getByte(t.reps[0]),f=256,c,a;do i<<=1,c=i&f,a=n.decodeBit(s,this.literalOffset+f+c+o),o=o<<1|a,f&=0-a^~c;while(o<256)}t.lz.putByte(o&255),t.state.updateLiteral()}},Mr=class extends vr{decode(e,t){return e.decodeBit(this.probs,this.coder+ho)===0?e.decodeBitTree(this.probs,this.coder+Bn+t*bt,3)+st:e.decodeBit(this.probs,this.coder+uo)===0?e.decodeBitTree(this.probs,this.coder+Cn+t*Kt,3)+st+bt:e.decodeBitTree(this.probs,this.coder+Hn,8)+st+bt+Kt}};var St=class extends Error{constructor(t,n){super(t===void 0?`Output exceeds the limit of ${n} bytes`:`${t} bytes of output declared; limit was ${n} bytes`);l(this,"declaredSize");l(this,"maxOutputLength");this.name="OutputLimitError",this.declaredSize=t,this.maxOutputLength=n}};function Pr(r,e){if(r!==-1&&r>e)throw new St(r,e)}function Ao(r,e){let t=0;return n=>{if(t+=n.length,t>e)throw new St(void 0,e);r(n)}}var qt=5,Fr=64,It=class{constructor(){l(this,"range",0);l(this,"code",0);l(this,"input",new Uint8Array(0));l(this,"pos",0)}init(e,t){if(this.setInput(e,t),this.readByte()!==0)throw new Error("Corrupted input: invalid range coder header");this.range=4294967295,this.code=0;for(let n=1;n<qt;++n)this.code=(this.code<<8|this.readByte())>>>0;if(this.code===this.range)throw new Error("Corrupted input: invalid range coder header")}setInput(e,t){this.input=e,this.pos=t}isFinished(){return this.code===0}readByte(){if(this.pos>=this.input.length)throw new Error("Truncated input");return this.input[this.pos++]}normalize(){this.range<16777216&&(this.code=(this.code<<8|this.readByte())>>>0,this.range=this.range<<8>>>0)}decodeBit(e,t){this.normalize();let n=e[t],s=(this.range>>>11)*n,o;return this.code<s?(this.range=s,e[t]=n+(2048-n>>>5),o=0):(this.range-=s,this.code-=s,e[t]=n-(n>>>5),o=1),o}decodeBitTree(e,t,n){let s=1;do s=s<<1|this.decodeBit(e,t+s);while(s<1<<n);return s-(1<<n)}decodeReverseBitTree(e,t,n){let s=1,o=0,i=0;do{let f=this.decodeBit(e,t+s);s=s<<1|f,i|=f<<o++}while(s<1<<n);return i}decodeDirectBits(e){let t=0;do{this.normalize(),this.range>>>=1;let n=this.code-this.range>>>31;this.code=this.code-(this.range&n-1)>>>0,t=t<<1|1-n}while(--e!==0);return t}};var Wf=4096,$f=65536,rs=new Map,Br=class{constructor(e,t=0,n=!1,s=!1,o=1/0){l(this,"sink");l(this,"rc",new It);l(this,"header",null);l(this,"lzma",null);l(this,"lz",null);l(this,"pending",new Uint8Array(0));l(this,"rcStarted",!1);l(this,"done",!1);l(this,"paused",!1);l(this,"preallocateLimit");l(this,"reuse");l(this,"tolerateEarlyEndMarker");l(this,"maxOutputLength");l(this,"outputLength",0);l(this,"contiguousOutput",!1);this.sink=e,this.preallocateLimit=t,this.reuse=n,this.tolerateEarlyEndMarker=s,this.maxOutputLength=o}get uncompressedSize(){return this.header?.uncompressedSize}get inputPos(){return this.rc.pos}write(e){this.done||this.decode(e0(this.pending,e),!1)}end(){if(!this.done&&(this.decode(this.pending,!0),!this.done))throw new Error("Truncated input")}decodeInMemory(e,t){if(this.decode(e,!0,t),this.paused)return!1;if(!this.done)throw new Error("Truncated input");return!0}decode(e,t,n=1/0){let s=0;if(this.header===null){if(e.length<13){this.pending=e.slice();return}this.start(fo(e)),s=13}let o=this.lzma,i=this.lz,f=this.rc;if(this.rcStarted)this.paused?this.paused=!1:f.setInput(e,s);else{if(e.length-s<qt){if(t)throw new Error("Truncated input");this.pending=e.slice(s);return}f.init(e,s),this.rcStarted=!0}let c=this.header.uncompressedSize,a=c===-1?1/0:c,h=t?1/0:e.length-Fr,u=o.decode(a,h,n);if(!u&&o.outPos>=n&&o.outPos<a){this.paused=!0;return}if(!u&&o.outPos===c&&!f.isFinished()&&f.pos<=h&&(i.flush(),this.done=!0,u=o.decode(c+1,h),!u))throw new Error("Corrupted input: data exceeds the declared size");if(i.flush(),u){if(!this.tolerateEarlyEndMarker&&o.outPos<c)throw new Error("Corrupted input: end marker before the declared size");if(!f.isFinished())throw new Error("Corrupted input: invalid end marker");this.done=!0}else o.outPos===c&&f.isFinished()&&(this.done=!0);this.done?(this.pending=new Uint8Array(0),this.release()):this.pending=e.slice(f.pos)}release(){let e=this.lzma?.probs;this.reuse&&e!==void 0&&e.length<=$f&&rs.set(e.length,e)}start(e){this.tolerateEarlyEndMarker||Pr(e.uncompressedSize,this.maxOutputLength),this.header=e;let t=Math.max(e.dictSize,Wf);e.uncompressedSize!==-1&&(t=Math.max(Math.min(t,e.uncompressedSize),1)),t=Math.min(t,this.maxOutputLength+1);let n=e.uncompressedSize;this.contiguousOutput=n!==-1&&n>0&&t===n&&n<=this.preallocateLimit;let s=n===-1?void 0:n,o=f=>{if(!this.done){if(this.outputLength+=f.length,this.outputLength>this.maxOutputLength)throw new St(s,this.maxOutputLength);this.sink(f)}};this.lz=new gt(t,o,this.contiguousOutput);let i;if(this.reuse){let f=Zn(e.lc,e.lp);i=rs.get(f),rs.delete(f)}this.lzma=new At(this.lz,this.rc,e.lc,e.lp,e.pb,i)}};function e0(r,e){if(r.length===0)return e;if(e.length===0)return r;let t=new Uint8Array(r.length+e.length);return t.set(r),t.set(e,r.length),t}var Oo=65536,t0=6,Lt=class{constructor(e,t){l(this,"lz");l(this,"rc",new It);l(this,"lzma",null);l(this,"uncompressedSize",0);l(this,"compressedSize",0);l(this,"isLzmaChunk",!1);l(this,"needDictReset",!0);l(this,"needProps",!0);l(this,"endReached",!1);l(this,"outPos",0);l(this,"header",new Uint8Array(t0));l(this,"headerPos",0);l(this,"inBuf",new Uint8Array(Oo+Fr));l(this,"inPos",0);l(this,"_outputLength",0);l(this,"_inputPos",0);this.lz=new gt(e,t)}static getMemoryUsageKb(e){return 40+Oo/1024+Math.floor(f0(e)/1024)}get outputLength(){return this._outputLength}get inputPos(){return this._inputPos}write(e){this.decode(e,0,1/0)}end(){if(!this.endReached)throw new Error("Truncated input")}decodeInMemory(e,t){return this._inputPos=this.decode(e,this._inputPos,t),!this.endReached&&this._inputPos<e.length?!1:(this.end(),!0)}decode(e,t,n){for(;t<e.length&&!this.endReached&&this._outputLength<n;){if(this.uncompressedSize===0){t=this.readChunkHeader(e,t);continue}if(this.isLzmaChunk){let s=Math.min(this.compressedSize-this.inPos,e.length-t);this.inBuf.set(e.subarray(t,t+s),this.inPos),t+=s,this.inPos+=s,this.inPos===this.compressedSize&&this.decodeLzmaChunk()}else{let s=Math.min(this.uncompressedSize,e.length-t);r0(this.lz,e,t,s),t+=s,this.outPos+=s,this._outputLength+=s,this.uncompressedSize-=s}this.lz.flush()}return t}readChunkHeader(e,t){let n=this.header;n[this.headerPos++]=e[t++];let s=i0(n[0]),o=Math.min(s-this.headerPos,e.length-t);return n.set(e.subarray(t,t+o),this.headerPos),this.headerPos+=o,this.headerPos===s&&(this.headerPos=0,this.decodeChunkHeader()),t+o}decodeChunkHeader(){let e=this.header,t=e[0];if(t===0){this.endReached=!0;return}if(t>=224||t===1)this.needProps=!0,this.needDictReset=!1,n0(this.lz),this.outPos=0;else if(this.needDictReset)throw new Error("Corrupted input: the first LZMA2 chunk doesn't reset the dictionary");if(t>=128)if(this.isLzmaChunk=!0,this.uncompressedSize=(t&31)<<16,this.uncompressedSize+=ns(e,1)+1,this.compressedSize=ns(e,3)+1,this.inPos=0,t>=192)this.needProps=!1,this.decodeProps(e[5]);else{if(this.needProps)throw new Error("Corrupted input: LZMA2 chunk without properties");t>=160&&this.lzma.reset()}else{if(t>2)throw new Error("Corrupted input: invalid LZMA2 control byte");this.isLzmaChunk=!1,this.uncompressedSize=ns(e,1)+1}}decodeProps(e){if(e>224)throw new Error("Corrupted input: invalid LZMA2 properties");let t=e/45|0;e-=t*9*5;let n=e/9|0,s=e-n*9;if(s+n>4)throw new Error("Corrupted input: invalid LZMA2 properties");this.lzma=new At(this.lz,this.rc,s,n,t)}decodeLzmaChunk(){let e=this.lzma,t=this.outPos+this.uncompressedSize;if(s0(this.rc,this.inBuf,this.compressedSize),e.outPos=this.outPos,e.decode(t,this.compressedSize),e.outPos!==t||!o0(this.rc,this.compressedSize))throw new Error("Corrupted input: LZMA2 chunk doesn't match its sizes");this.outPos=t,this._outputLength+=this.uncompressedSize,this.uncompressedSize=0}};function r0(r,e,t,n){for(;n>0;){let s=Math.min(r.buf.length-r.pos,n);r.buf.set(e.subarray(t,t+s),r.pos),r.pos+=s,t+=s,n-=s,r.pos===r.buf.length&&r.onBufferEnd()}}function n0(r){r.flush(),r.start=0,r.pos=0,r.wrapped=!1,r.buf[r.buf.length-1]=0}function s0(r,e,t){if(t<qt)throw new Error("Corrupted input: LZMA2 chunk is too short");r.init(e,0)}function o0(r,e){return r.pos===e&&r.code===0}function i0(r){return r>=192?6:r>=128?5:r===1||r===2?3:1}function ns(r,e){return r[e]<<8|r[e+1]}function f0(r){return Math.ceil(r/16)*16}var Cr=class extends Error{constructor(t,n){super(`${t} KiB of memory would be needed; limit was ${n} KiB`);l(this,"memoryNeededKb");l(this,"memoryLimitKb");this.name="MemoryLimitError",this.memoryNeededKb=t,this.memoryLimitKb=n}};var Io=4096,Vu=768<<20;var Gu={1:{dictSize:1<<20,mode:"fast",matchFinder:"hc4",niceLen:128,depth:8},2:{dictSize:1<<21,mode:"fast",matchFinder:"hc4",niceLen:273,depth:24},3:{dictSize:1<<22,mode:"fast",matchFinder:"hc4",niceLen:273,depth:48},4:{dictSize:1<<20,mode:"normal",matchFinder:"bt4",niceLen:32,depth:0},5:{dictSize:1<<21,mode:"normal",matchFinder:"bt4",niceLen:64,depth:0},6:{dictSize:1<<22,mode:"normal",matchFinder:"bt4",niceLen:64,depth:0},7:{dictSize:1<<23,mode:"normal",matchFinder:"bt4",niceLen:64,depth:0},8:{dictSize:1<<24,mode:"normal",matchFinder:"bt4",niceLen:128,depth:0},9:{dictSize:1<<25,mode:"normal",matchFinder:"bt4",niceLen:273,depth:0}};function Lo(r={}){let e=r.maxOutputLength;return e===void 0?1/0:(Qe("maxOutputLength",e,0,Number.MAX_SAFE_INTEGER),e)}var To=4294967295;function zo(r){let{lc:e,lp:t,pb:n,dictSize:s,uncompressedSize:o,memoryLimitKb:i}=r;Qe("lc",e,0,8),Qe("lp",t,0,4),Qe("pb",n,0,4),Qe("dictSize",s,0,To),o!==void 0&&Qe("uncompressedSize",o,0,Number.MAX_SAFE_INTEGER);let f=Lo(r);ko(c0(s,e,t),i);let c={lc:e,lp:t,pb:n,dictSize:s,uncompressedSize:o??-1};return Pr(c.uncompressedSize,f),{header:c,maxOutputLength:f}}function Ro(r){let{dictSize:e,memoryLimitKb:t}=r;Qe("dictSize",e,Io,To);let n=Lo(r);return ko(Lt.getMemoryUsageKb(e),t),{dictSize:e,maxOutputLength:n}}function c0(r,e,t){return 10+Math.floor(a0(Math.max(r,Io))/1024)+Math.floor((2*768<<e+t)/1024)}function a0(r){return Math.ceil(r/16)*16}function ko(r,e){if(e!==void 0&&(Qe("memoryLimitKb",e,0,Number.MAX_SAFE_INTEGER),r>e))throw new Cr(r,e)}function Qe(r,e,t,n){if(!Number.isInteger(e)||e<t||e>n)throw new RangeError(`Invalid ${r}: ${e} (expected an integer ${t}-${n})`)}function vo(r){if(r instanceof Uint8Array)return r;if(ArrayBuffer.isView(r))return new Uint8Array(r.buffer,r.byteOffset,r.byteLength);if(r instanceof ArrayBuffer)return new Uint8Array(r);throw new TypeError("Expected an ArrayBuffer or an ArrayBufferView")}var Ku=64<<20;var ss=globalThis.TransformStream??class{constructor(){throw new Error("TransformStream is not available in this runtime")}};function os(r){let e,t=r(n=>e(n.slice()));return{start(n){e=s=>n.enqueue(s)},transform(n){t.write(vo(n))},flush(){t.end()}}}var Yt=class extends ss{constructor(e){let{header:t,maxOutputLength:n}=zo(e);super(os(s=>{let o=new Br(s,0,!1,!1,n);return o.start(t),o}))}},Qt=class extends ss{constructor(e){let{dictSize:t,maxOutputLength:n}=Ro(e);super(os(s=>new Lt(t,Ao(s,n))))}};function Hr(r,e,t){if(e.length<5)throw R("invalid LZMA properties");let n=e[0];return Or(r,new Yt({lc:n%9,lp:Math.floor(n/9)%5,pb:Math.floor(n/45),dictSize:Math.max(1,T(e,1)),uncompressedSize:t}),"LZMA")}function Nr(r,e){let t=e[0]??0;if(t>40)throw new z("UNSUPPORTED_COMPRESSION","The LZMA2 dictionary size is too large.");return Or(r,new Qt({dictSize:(2|t&1)*2**(Math.floor(t/2)+11)}),"LZMA2")}var Mo=[253,55,122,88,90,0],h0=[89,90],_o=12,Uo=12,u0=1,l0=[0,4,4,4,8,8,8,16,16,16,32,32,32,64,64,64],d0=3,p0=64,x0=128,y0=3,m0=4,w0=33,g0={5:"ppc",7:"arm",9:"sparc",10:"arm64"},Zr=class r extends Ye{constructor(t,n,s){super(n,o=>this._decodeBlock(o));l(this,"_source");l(this,"_checkId");this._source=t,this._checkId=s}static async open(t){let n=t.size-Uo,s=await Sr(t,Math.max(0,t.size-4096),4096),o=await s(n,Uo,"xz stream footer");if(!ie(o.subarray(10),h0))throw M("xz stream footer");if(Ie(o.subarray(4,10))!==T(o,0))throw R("xz stream footer CRC32 mismatch");let i=(T(o,4)+1)*4,f=n-i;if(f<_o)throw R("invalid xz index size");let c=Do(await s(f,i,"xz index"),"xz index");if(c.byte()!==0)throw R("invalid xz index");let a=c.vint(),h=[],u=_o,d=0;for(let x=0;x<a;x++){let S=c.vint(),E=c.vint();h.push({compressedOffset:u,compressedSize:S,decompressedOffset:d,decompressedSize:E}),u+=ke(S,4),d+=E}if(u!==f)throw new z("UNSUPPORTED_FORMAT","xz files with more than 1 stream are not supported.");return new r(t,h,o[9]&15)}async*_decodeBlock(t){let n=t.compressedOffset+t.compressedSize-l0[this._checkId],s=await this._readBlockHeader(W(this._source,t.compressedOffset,n)),o=s.data;for(let i of s.filters.toReversed())o=this._applyFilter(o,i);o=Ze(o,0,t.decompressedSize,"xz block"),yield*dt(o,()=>this._readCrc(t),"xz block")}async _readBlockHeader(t){let n="xz block header",s=await Oe(t,1,n),o=await Oe(s.rest,(s.head[0]+1)*4-1,n),i=Do(ce([s.head,o.head]),n);i.pos=1;let f=i.byte();f&p0&&i.vint(),f&x0&&i.vint();let c=(f&d0)+1,a=[];for(let h=0;h<c;h++){let u=i.vint(),d=i.vint();a.push({id:u,properties:i.bytes(d)})}return{filters:a,data:o.rest}}_applyFilter(t,{id:n,properties:s}){if(n===w0)return Nr(t,s);if(n===y0)return Lr(t,(s[0]??0)+1);let o=s.length>=4?T(s,0):0;if(n===m0)return Ir(t,o);let i=g0[n];if(i)return nt(t,i,o);throw new z("UNSUPPORTED_COMPRESSION",`The xz filter 0x${n.toString(16)} is not supported.`)}async _readCrc(t){if(this._checkId!==u0)return;let n=t.compressedOffset+ke(t.compressedSize,4);return T(await Le(this._source,n-4,4,"xz block check"),0)}};function Do(r,e){if(Ie(r.subarray(0,-4))!==T(r,r.length-4))throw R(`${e} CRC32 mismatch`);return new Ue(r,e)}var is=262144,b0=is/16;async function Po(r,e){let t=mr(ce([yr(r),e]),is,3),n=t.length/is,s=new Uint8Array(16);for(let f=0;f<16;f++)s[f]=(await Zt(t.subarray(0,(f*b0+1)*n),void 0,"sha-1"))[19];let o=await Zt(t,void 0,"sha-1");return{key:Uint8Array.from({length:16},(f,c)=>o[c^3]),iv:s}}async function Vr(r,e,t,n,s){let o=crypto.subtle;return new Uint8Array(await o.deriveBits({name:"PBKDF2",hash:r,salt:t,iterations:n},await o.importKey("raw",e,{name:"PBKDF2"},!1,["deriveBits"]),s*8))}var De=class r{constructor(e,t){l(this,"_key");l(this,"_iv");this._key=e,this._iv=t.slice()}static async create(e,t){return new r(await crypto.subtle.importKey("raw",e,{name:"AES-CBC"},!1,["decrypt","encrypt"]),t)}async decrypt(e){if(e.length===0)return new Uint8Array(0);if(e.length%16!==0)throw new RangeError("AES-CBC input length must be a multiple of 16.");let t=e.subarray(e.length-16),n=t.slice();n[15]^=1;let s=new Uint8Array(e.length+16);s.set(e),s.set(new Uint8Array(await crypto.subtle.encrypt({name:"AES-CBC",iv:new Uint8Array(16)},this._key,n)).subarray(0,16),e.length);let o=new Uint8Array(await crypto.subtle.decrypt({name:"AES-CBC",iv:this._iv},this._key,s));return this._iv.set(t),o.subarray(0,e.length)}async*decryptStream(e,t){let n=new Uint8Array(0);for await(let s of e){let o=n.length?ce([n,s]):s,i=o.length-o.length%16;i&&(yield await this.decrypt(o.subarray(0,i))),n=o.slice(i)}if(n.length)throw new z("CORRUPT_ARCHIVE",`The ${t} is not block aligned.`)}};var ve=class{constructor(e=""){l(this,"type");this.type=e}get _unsupported(){}get lastModifiedDate(){return new Date(this.lastModified)}get webkitRelativePath(){return this.name}async seek(){return this._unsupported?"unsupported":await this._seek()}slice(e=0,t=this.size,n=this.type){let s=i=>Math.min(Math.max(i<0?this.size+i:i,0),this.size),o=s(e);return new fs(this,o,Math.max(s(t)-o,0),n)}async*[Symbol.asyncIterator](){if(this.size<=0)return;let e=this._unsupported;if(e)throw new z(e.code,e.message);yield*this._read(0,this.size)}stream(){return so(this)}async arrayBuffer(){let e=new Uint8Array(this.size),t=0;for await(let n of this)e.set(n,t),t+=n.length;return e.buffer}async bytes(){return new Uint8Array(await this.arrayBuffer())}async text(){return we(await this.arrayBuffer())}async file(){return new File([await this.arrayBuffer()],this.name,{type:this.type,lastModified:this.lastModified})}},fs=class extends ve{constructor(t,n,s,o){super(o);l(this,"size");l(this,"_entry");l(this,"_start");this._entry=t,this._start=n,this.size=s}get name(){return this._entry.name}get lastModified(){return this._entry.lastModified}get capabilities(){return this._entry.capabilities}get _unsupported(){return this._entry._unsupported}_seek(){return this._entry._seek()}_read(t,n){return this._entry._read(this._start+t,this._start+n)}};var Fo=0;function Rt(r){return new z("INVALID_PASSWORD",`The ${r} header password is wrong.`)}var Tt=class extends mt{constructor(t,n){super();l(this,"source");l(this,"options");l(this,"password");l(this,"seek","byte");l(this,"_headers");this.source=t,this.options=n,this.password=new pt(n.password),this._headers=new wt(t,256)}static async open(t,n){let s=new this(t,n);return await s.hasEncryptedHeaders()&&await s.get(0),s}async readAhead(t){return(n,s,o)=>this._headers.readExactly(n,s,o)}async readBlock(t){let n=`${this.version} header`,s=await this.readAhead(t),o=this.headerSize(await s(t,7,n));if(o<7)throw M(n);return{header:await s(t,o,n),end:t+o}}async decryptBlock(t,n,s,o=i=>this.headerSize(i)){let i=`${this.version} encrypted header`,f=await n.decrypt(await s(t,16,i)),c=o(f),a=ke(c,16);return{header:(a>16?ce([f,await n.decrypt(await s(t+16,a-16,i))]):f).subarray(0,c),end:t+a}}},zt=class extends ve{constructor(t,n){super();l(this,"dataOffset");l(this,"_reader");this._reader=t,this.dataOffset=n}get capabilities(){return{encryption:this.encryption,compression:this.method===Fo?"store":"rar"}}get _unsupported(){let t=`${this._reader.version} entry ${this.name}`;if(this.split)return{code:"UNSUPPORTED_MULTIVOLUME",message:`The ${t} continues in another volume. Multi-volume RAR archives are not supported.`};if(this.encryption==="unknown")return{code:"UNSUPPORTED_ENCRYPTION",message:`The ${t} uses old RAR encryption, which is not supported.`};if(this.method!==Fo)return{code:"UNSUPPORTED_COMPRESSION",message:`${t} uses compression method ${this.method}.`}}async _seek(){return"byte"}async*_read(t,n){let s=this.encryption?await this.deriveKeys():void 0;yield*xt(this._decrypt(t,n,s),{name:this.name,crc:this.crc,full:t===0&&n===this.size,integrity:this._reader.options.integrity,weakPasswordCheck:!!this.encryption&&!this.hasPasswordCheck,convertCrc:s?.convertCrc})}async*_decrypt(t,n,s){let{source:o,version:i}=this._reader,{dataOffset:f}=this;if(!s){yield*W(o,f+t,f+n);return}let c=Math.floor(t/16)*16,a=W(o,f+Math.max(0,c-16),f+Math.min(ke(n,16),this.dataSize)),{head:h,rest:u}=c===0?{head:s.iv,rest:a}:await Oe(a,16,`${i} CBC IV`),d=await De.create(s.key,h);yield*Ze(d.decryptStream(u,`${i} AES stream`),t-c,n-c,`${i} entry ${this.name}`)}};var Xr=[82,97,114,33,26,7,0],Bo=115,Co=116,E0=122,A0=123,S0=32768,Ho=128,O0=1,I0=2,L0=4,No=256,Zo=1024,Vo=32,cs=8,Gr=class extends Tt{constructor(){super(...arguments);l(this,"version","RAR4")}deriveKey(t,n){return this.password.deriveKey(`rar4:${qe(t)}`,n,async s=>await Po(s,t))}async hasEncryptedHeaders(){if(this.source.size<14)return!1;let{header:t}=await this.readBlock(7);return t[2]===Bo&&(te(t,3)&Ho)!==0}async*[Symbol.asyncIterator](){let t=7,n=!1;for(;t+7<=this.source.size;){let{header:s,end:o}=n?await this._readEncryptedBlock(t):await this.readBlock(t);if(t=o,(Ie(s.subarray(2))&65535)!==te(s,0))throw n?Rt("RAR4"):R("RAR4 header CRC16 mismatch");let i=s[2],f=te(s,3);if(i===Bo){f&Ho&&(n=!0);continue}if(i===Co||i===E0){let c=new as(this,s,t);if(t=c.dataOffset+c.dataSize,t>this.source.size)throw M(`RAR4 entry ${c.name}`);i===Co&&(yield c);continue}if(i===A0)break;f&S0&&(t+=T(s,7))}}headerSize(t){return te(t,5)}async _readEncryptedBlock(t){let n=await this.readAhead(t),s=await n(t,cs,"RAR4 header salt"),{key:o,iv:i}=await this.deriveKey(s,"The RAR4 archive has encrypted headers."),f=t+cs;return await this.decryptBlock(f,await De.create(o,i),n,c=>{let a=this.headerSize(c);if(a<7||f+ke(a,16)>this.source.size)throw Rt("RAR4");return a})}},as=class extends zt{constructor(t,n,s){super(t,s);l(this,"hasPasswordCheck",!1);l(this,"_header");l(this,"_name");if(this._header=n,n.length<Vo||n.length<this._saltEnd)throw M("RAR4 file header")}get flags(){return te(this._header,3)}get _nameStart(){return Vo+(this.flags&No?8:0)}get _nameEnd(){return this._nameStart+te(this._header,26)}get _saltEnd(){return this._nameEnd+(this.flags&Zo?cs:0)}_highSize(t){return this.flags&No?T(this._header,t)*4294967296:0}get dataSize(){return T(this._header,7)+this._highSize(32)}get size(){return T(this._header,11)+this._highSize(36)}get crc(){return T(this._header,16)}get lastModified(){let t=T(this._header,20);return wr(t>>>16,t&65535)}get method(){return this._header[25]-48}get name(){if(this._name===void 0){let t=this._header.subarray(this._nameStart,this._nameEnd),n=t.indexOf(0);this._name=we(n<0?t:t.subarray(0,n))}return this._name}get salt(){return this.flags&Zo?this._header.subarray(this._nameEnd,this._saltEnd):void 0}get encryption(){if(this.flags&L0)return this._header[24]<29?"unknown":"aes"}get split(){return(this.flags&(O0|I0))!==0}async deriveKeys(){return await this._reader.deriveKey(this.salt??new Uint8Array(0),`The entry ${this.name} is encrypted.`)}};function Go(r){return r instanceof Uint8Array||ArrayBuffer.isView(r)&&r.constructor.name==="Uint8Array"&&"BYTES_PER_ELEMENT"in r&&r.BYTES_PER_ELEMENT===1}var Jt=r=>r?`"${r}" `:"";function Je(r,e=""){if(typeof r!="number")throw new TypeError(Jt(e)+"expected number, got "+typeof r);if(!Number.isSafeInteger(r)||r<0)throw new RangeError(Jt(e)+"expected integer >= 0, got "+r);return r}function Kr(r,e="outputLen"){if(Je(r,e),r>=2**29)throw new RangeError(Jt(e)+"expected fewer than 2^29 bytes");return r}function Xo(r,e=""){if(typeof r!="boolean")throw new TypeError(Jt(e)+"expected boolean, got type="+typeof r);return r}function Wt(r,e,t=""){if(Go(r)&&(e===void 0||r.length===e))return r;e!==void 0&&Je(e,"length");let n=Go(r),s=e!==void 0?` of length ${e}`:"",o=n?`length=${r.length}`:`type=${typeof r}`,i=Jt(t)+"expected Uint8Array"+s+", got "+o;throw n?new RangeError(i):new TypeError(i)}function Ko(r){if(typeof r!="function"||typeof r.create!="function")throw new TypeError("expected hash wrapped by utils.createHasher");if(Object.prototype.hasOwnProperty.call(r,"tupleMode")&&r.tupleMode)throw new TypeError("expected a byte-stream hash");if(Je(r.outputLen),Je(r.blockLen),r.outputLen<1||r.blockLen<1)throw new Error("hash blockLen / outputLen must be >= 1")}function ot(r,e=!0){if(e!==!0&&e!==!1)throw new TypeError('"checkFinished" expected boolean, got type='+typeof e);if(r.destroyed)throw new Error("hash was destroyed");if(e&&r.finished)throw new Error("digest() was already called")}function jr(r,e){Wt(r,void 0,"output");let t=e.outputLen;if(!(r.length>=t))throw new RangeError('"output" expected length >= '+t)}function $t(...r){for(let e=0;e<r.length;e++)r[e].fill(0)}function hs(r){return new DataView(r.buffer,r.byteOffset,r.byteLength)}function jo(r,e){try{return Kr(r.outputLen),r.update(e).digest()}catch(t){throw r.destroy(),t}}function qo(r){let e;try{return e=new Uint8Array(Kr(r.outputLen)),r.digestInto(e),e}catch(t){throw e&&$t(e),r.destroy(),t}}function us(r,e,t,n=!1){let s=Uint8Array.prototype,o=Object.getPrototypeOf,i=ArrayBuffer.isView,f=Object.prototype.hasOwnProperty,c=Object.getOwnPropertyDescriptor(o(s),Symbol.toStringTag).get;return Object.freeze(Object.assign((h,u)=>n&&u!==void 0||!i(h)||o(h)!==s||c.call(h)!=="Uint8Array"||f.call(h,"length")||f.call(h,"buffer")||f.call(h,"byteOffset")||f.call(h,"byteLength")||h.length>e?r(h,u):t(h,h.length),r))}function T0(r,e,t){let n=e(void 0);return r.outputLen=n.outputLen,r.blockLen=n.blockLen,r.canXOF=n.canXOF,r.create=s=>e(s),t&&Object.assign(r,t),Object.freeze(r)}function qr(r,e){return T0((n,s)=>{let o=r(s);try{return o.update(n).digest()}catch(i){throw o.destroy(),i}},r,e)}var Yo=r=>({oid:Uint8Array.from([6,9,96,134,72,1,101,3,4,2,r])});var Yr=class{constructor(e,t){l(this,"oHash");l(this,"iHash");l(this,"blockLen");l(this,"outputLen");l(this,"canXOF",!1);l(this,"finished",!1);l(this,"destroyed",!1);if(Ko(e),Wt(t,void 0,"key"),this.iHash=e.create(),typeof this.iHash.update!="function")throw new Error("expected Hash instance");this.blockLen=this.iHash.blockLen,this.outputLen=this.iHash.outputLen;let n=this.blockLen,s=new Uint8Array(n),o,i;try{if(t.length>n){let f=e.create();try{o=new Uint8Array(Kr(f.outputLen)),f.update(t).digestInto(o)}finally{f.destroy()}}s.set(o??t);for(let f=0;f<s.length;f++)s[f]^=54;this.iHash.update(s),this.oHash=i=e.create();for(let f=0;f<s.length;f++)s[f]^=106;i.update(s)}catch(f){throw this.iHash.destroy(),i?.destroy(),f}finally{$t(s),o&&$t(o)}}update(e){return ot(this),this.iHash.update(e),this}digestInto(e){ot(this),jr(e,this),this.finished=!0;let t=e.subarray(0,this.outputLen);this.iHash.digestInto(t),this.oHash.update(t),this.oHash.digestInto(t),this.destroy()}digest(){return ot(this),qo(this)}_cloneInto(e){let t=e;e||(e=Object.create(Object.getPrototypeOf(this),{}));let{oHash:n,iHash:s,finished:o,destroyed:i,blockLen:f,outputLen:c,canXOF:a}=this;return e=e,e.finished=o,e.destroyed=i,e.blockLen=f,e.outputLen=c,e.canXOF=a,e.oHash=n._cloneInto(t?.oHash),e.iHash=s._cloneInto(t?.iHash),e}clone(){return this._cloneInto()}destroy(){this.destroyed=!0,this.oHash.destroy(),this.iHash.destroy()}},Qr=(()=>{let r=((e,t,n)=>jo(new Yr(e,t),n));return r.create=(e,t)=>new Yr(e,t),r})();var z0=r=>r/2**32|0,R0=r=>r>>>0;function Qo(r,e,t,n){let s=z0(t),o=R0(t);r.setUint32(e,n?o:s,n),r.setUint32(e+4,n?s:o,n)}var kt=class{constructor(e,t,n,s){l(this,"blockLen");l(this,"outputLen");l(this,"canXOF",!1);l(this,"padOffset");l(this,"isLE");l(this,"buffer");l(this,"view");l(this,"finished",!1);l(this,"length",0);l(this,"pos",0);l(this,"destroyed",!1);Je(e,"blockLen"),Je(t,"outputLen"),Je(n,"padOffset"),Xo(s,"isLE"),this.blockLen=e,this.outputLen=t,this.padOffset=n,this.isLE=s,this.buffer=new Uint8Array(e),this.view=hs(this.buffer)}update(e){ot(this),Wt(e);let{view:t,buffer:n,blockLen:s}=this,o=e.length,i=!1;for(let f=0;f<o;){let c=Math.min(s-this.pos,o-f);if(c===s){if(o-f<2*s&&e.byteLength-f>=s){n.set(o===s?e:e.subarray(f,f+s)),this.process(t,0),n.fill(0),f+=s,i=!0;continue}let a=hs(e);for(;s<=o-f;f+=s)this.process(a,f);i=!0;continue}n.set(f===0&&c===o?e:e.subarray(f,f+c),this.pos),this.pos+=c,f+=c,this.pos===s&&(this.process(t,0),this.pos=0,i=!0)}return this.length+=e.length,i&&this.roundClean(),this}digestInto(e){ot(this),jr(e,this),this.finished=!0;let{buffer:t,view:n,blockLen:s,isLE:o}=this,{pos:i}=this;t[i++]=128,t.fill(0,i),this.padOffset>s-i&&(this.process(n,0),t.fill(0)),Qo(n,s-8,this.length*8,o),this.process(n,0),this.roundClean();let f=this.outputLen,c=f/4,a=this.get();if(f%4||c>a.length)throw new Error("invalid outputLen");for(let h=0,u=0;h<c;h++,u+=4){let d=a[h];o?(e[u]=d,e[u+1]=d>>>8,e[u+2]=d>>>16,e[u+3]=d>>>24):(e[u]=d>>>24,e[u+1]=d>>>16,e[u+2]=d>>>8,e[u+3]=d)}}digest(){let{buffer:e,outputLen:t}=this;this.digestInto(e);let n=e.slice(0,t);return this.destroy(),n}_cloneIntoMeta(e){let{buffer:t,length:n,finished:s,destroyed:o,pos:i}=this;return e.destroyed=o,e.finished=s,e.length=n,e.pos=i,i&&e.buffer.set(t),e}clone(){return this._cloneInto()}};function ls(r,e,t){let n=0;for(let s=2,o=0;o<r.length;s++){let i=2;for(;s%i;)i++;if(i===s){let f=e(s)%1*4294967296|0;r[o++]=f,n=(n<<5)-n+f|0}}if(n!==t)throw new Error("invalid SHA2 constants");return r}var ds=ls(new Uint32Array(8),Math.sqrt,-1516613119);var Jo=ls(new Int32Array(64),Math.cbrt,-366505483),Jr=new Int32Array(new ArrayBuffer(64)),ps=!1;function k0(r,e,t){r[e]=t>>>24,r[e+1]=t>>>16,r[e+2]=t>>>8,r[e+3]=t}var v0=new Int32Array(8);function Wo(r,e){let t=r[0],n=r[1],s=r[2],o=r[3],i=r[4],f=r[5],c=r[6],a=r[7],h=0,u=0;for(let d=0;d<64;d+=2){let x=d&15,S=e[x];if(d>=16){let D=e[x+1&15],v=e[x+14&15];S=(S+((D>>>7|D<<25)^(D>>>18|D<<14)^D>>>3)|0)+(e[x+9&15]+((v>>>17|v<<15)^(v>>>19|v<<13)^v>>>10)|0)|0,e[x]=S}h=((a+Jo[d]|0)+S|0)+(c^i&(f^c))|0,h=h+((i>>>6|i<<26)^(i>>>11|i<<21)^(i>>>25|i<<7))|0,u=((t>>>2|t<<30)^(t>>>13|t<<19)^(t>>>22|t<<10))+(t&n^s&(t^n))|0,a=c,c=f,f=i,i=o+h|0,o=s,s=n,n=t,t=h+u|0;let E=d+1&15,k=e[E];if(d>=16){let D=e[E+1&15],v=e[E+14&15];k=(k+((D>>>7|D<<25)^(D>>>18|D<<14)^D>>>3)|0)+(e[E+9&15]+((v>>>17|v<<15)^(v>>>19|v<<13)^v>>>10)|0)|0,e[E]=k}h=((a+Jo[d+1]|0)+k|0)+(c^i&(f^c))|0,h=h+((i>>>6|i<<26)^(i>>>11|i<<21)^(i>>>25|i<<7))|0,u=((t>>>2|t<<30)^(t>>>13|t<<19)^(t>>>22|t<<10))+(t&n^s&(t^n))|0,a=c,c=f,f=i,i=o+h|0,o=s,s=n,n=t,t=h+u|0}r[0]=t+r[0]|0,r[1]=n+r[1]|0,r[2]=s+r[2]|0,r[3]=o+r[3]|0,r[4]=i+r[4]|0,r[5]=f+r[5]|0,r[6]=c+r[6]|0,r[7]=a+r[7]|0}function _0(r,e,t,n,s,o){o.set(t);for(let f=0;;f+=64){let c=Math.min(64,Math.max(0,e-f)),a=0;for(;a+4<=c;a+=4){let x=f+a;s[a>>>2]=r[x]<<24|r[x+1]<<16|r[x+2]<<8|r[x+3]}for(let x=a>>>2;x<16;x++)s[x]=0;let h=0,u=24;for(;a<c;a++,u-=8)h|=r[f+a]<<u;e>=f&&c<64&&(s[a>>>2]=h|128<<u);let d=e-f<56;if(d&&(s[15]=e*8),Wo(o,s),d)break}let i=new Uint8Array(n);for(let f=0;f<n;f+=4)k0(i,f,o[f>>>2]);return i}function U0(r,e,t,n){let s=!ps,o=s?Jr:new Int32Array(16),i=s?v0:new Int32Array(8);s&&(ps=!0);try{return _0(r,e,t,n,o,i)}finally{for(let f=0;f<16;f++)o[f]=0;for(let f=0;f<8;f++)i[f]=0;s&&(ps=!1)}}function D0(r,e){let t=r.outputLen;return us(r,119,(n,s)=>U0(n,s,e,t))}var xs=class extends kt{constructor(t,n){super(64,t,8,!1);l(this,"S");let s=new Int32Array(8);s.set(n),this.S=s}get(){return this.S}_cloneInto(t){return(t||(t=new this.constructor)).S.set(this.S),this._cloneIntoMeta(t)}process(t,n){for(let s=0;s<16;s++,n+=4)Jr[s]=t.getInt32(n,!1);Wo(this.S,Jr)}roundClean(){for(let t=0;t<16;t++)Jr[t]=0}destroy(){this.destroyed=!0,this.buffer.fill(0);for(let t=0;t<8;t++)this.S[t]=0}},ys=class extends xs{constructor(){super(32,ds)}};var ms=D0(qr(()=>new ys,Yo(1)),ds);var er=8;async function $o(r,e,t){if(e.kdfCount>24)throw new RangeError(`RAR5 KDF count is too large: ${e.kdfCount}.`);return await Vr("SHA-256",Nt(r),e.salt,2**e.kdfCount+t,32)}async function ws(r,e,t){let[n,s,o]=await Promise.all([r(0),t?r(16):void 0,e.check?r(32):void 0]),i=!0;if(e.check&&o){let f=new Uint8Array(er);for(let c=0;c<o.length;c++)f[c%er]^=o[c];i=lt(f,e.check)}return{key:n,hashKey:s,passwordValid:i}}function ei(r){let e=r.subarray(0,er),t=r.subarray(er,er+4);return lt(ms(e).subarray(0,4),t)?e:void 0}function ti(r,e){let t=Qr(ms,e,Gt(r)),n=0;for(let s=0;s<t.length;s++)n^=t[s]<<(s&3)*8;return n>>>0}var en=[82,97,114,33,26,7,1,0],M0=1,P0=2,ri=4,F0=5,B0=1,C0=2,H0=8,N0=16,Z0=2,V0=4,G0=1,X0=1,K0=1,j0=1,q0=2,Y0=16,gs=16,Q0=12,Wr=class extends Tt{constructor(){super(...arguments);l(this,"version","RAR5");l(this,"_quickOpen")}deriveRounds(t,n){return async s=>await this.password.deriveKey(`rar5:${t.kdfCount}:${qe(t.salt)}:${s}`,n,async o=>await $o(o,t,s))}async hasEncryptedHeaders(){if(this.source.size<=8)return!1;let{header:t,end:n}=await this.readBlock(8);return ni(t,n).type===ri}async*[Symbol.asyncIterator](){let t=8,n;for(;t<this.source.size;){let s=t,o=await this._readHeader(s,n);if(t=o.nextOffset,o.type===M0)this._quickOpen??(this._quickOpen=await this._readQuickOpen(s,o,n).catch(i=>{if(!(i instanceof z))throw i;return new Map}));else if(o.type===ri){let i=si(o.fields,!1),{key:f,passwordValid:c}=await ws(this.deriveRounds(i,"The RAR5 archive has encrypted headers."),i,!1);if(!c)throw Rt("RAR5");n=f}else if(o.type===P0)yield new $r(this,o);else if(o.type===F0)break}}async _readHeader(t,n){let{header:s,end:o}=n?await this._readEncryptedBlock(t,n):await this.readBlock(t);if(Ie(s.subarray(4))!==T(s,0))throw n?Rt("RAR5"):R("RAR5 header CRC32 mismatch");let i=ni(s,o);if(i.nextOffset>this.source.size)throw M("RAR5 block data");return i}async _readQuickOpen(t,n,s){let o=new Map,i=oi(n,G0),f=i&&i.vint()&X0?i.vint():0;if(!f)return o;let c=t+f,a=new $r(this,await this._readHeader(c,s));if(a.name!=="QO")return o;let h=new Ue(await a.bytes(),"RAR5 quick open data");for(;!h.done;){let u=h.u32(),d=h.pos,x=h.vint()+h.pos;Ie(h.data.subarray(d,x))===u&&(h.vint(),o.set(c-h.vint(),h.bytes(h.vint()))),h.pos=x}return o}async readAhead(t){let n=this._quickOpen?.get(t);return n?Dn(this.source,t,n):await super.readAhead(t)}headerSize(t){let n=vn(t,4);return 4+n.bytes+n.value}async _readEncryptedBlock(t,n){let s=await this.readAhead(t),o=await s(t,gs,"RAR5 header IV");return await this.decryptBlock(t+gs,await De.create(n,o),s)}},$r=class extends zt{constructor(t,n){super(t,n.dataOffset);l(this,"name");l(this,"size");l(this,"lastModified");l(this,"dataSize");l(this,"method");l(this,"crc");l(this,"split");l(this,"_encryption");let{fields:s}=n,o=s.vint();this.size=s.vint(),s.vint(),this.lastModified=o&Z0?s.u32()*1e3:0,this.crc=o&V0?s.u32():void 0,this.method=(s.vint()&896)>>7,s.vint(),this.name=we(s.bytes(s.vint())),this.dataSize=n.dataSize,this.split=(n.flags&(H0|N0))!==0;let i=oi(n,K0);this._encryption=i&&si(i,!0)}get encryption(){return this._encryption?"aes":void 0}get hasPasswordCheck(){return this._encryption?.check!==void 0}async deriveKeys(){let t=this._encryption,{key:n,hashKey:s,passwordValid:o}=await ws(this._reader.deriveRounds(t,`The entry ${this.name} is encrypted.`),t,t.hashMac&&(this._reader.options.integrity!==!1||!this.hasPasswordCheck));if(!o)throw Vt(this.name);return{key:n,iv:t.iv,convertCrc:s?i=>ti(i,s):void 0}}};function ni(r,e){let t=new Ue(r,"RAR5 header");t.pos=4,t.vint();let n=t.vint(),s=t.vint(),o=s&B0?t.vint():0,i=s&C0?t.vint():0;return{type:n,flags:s,fields:t,headerData:r,extraSize:o,dataOffset:e,dataSize:i,nextOffset:e+i}}function si(r,e){r.vint();let t=r.vint();return{kdfCount:r.byte(),salt:r.bytes(Y0),iv:e?r.bytes(gs):new Uint8Array(0),check:t&j0?ei(r.bytes(Q0)):void 0,hashMac:(t&q0)!==0}}function oi(r,e){let t=r.headerData.subarray(r.headerData.length-r.extraSize),n=new Ue(t,"RAR5 header");for(;!n.done;){let s=n.vint(),o=n.pos;if(s<=0||o+s>t.length)break;if(n.vint()===e)return n;n.pos=o+s}}var J0=ArrayBuffer,re=Uint8Array,tn=Uint16Array,W0=Int16Array;var rn=Int32Array,bs=function(r,e,t){if(re.prototype.slice)return re.prototype.slice.call(r,e,t);(e==null||e<0)&&(e=0),(t==null||t>r.length)&&(t=r.length);var n=new re(t-e);return n.set(r.subarray(e,t)),n},rr=function(r,e,t,n){if(re.prototype.fill)return re.prototype.fill.call(r,e,t,n);for((t==null||t<0)&&(t=0),(n==null||n>r.length)&&(n=r.length);t<n;++t)r[t]=e;return r},$0=function(r,e,t,n){if(re.prototype.copyWithin)return re.prototype.copyWithin.call(r,e,t,n);for((t==null||t<0)&&(t=0),(n==null||n>r.length)&&(n=r.length);t<n;)r[e++]=r[t++]};var ec=["invalid zstd data","window size too large (>2046MB)","invalid block type","FSE accuracy too high","match distance too far back","unexpected EOF"],Y=function(r,e,t){var n=new Error(e||ec[r]);if(n.code=r,Error.captureStackTrace&&Error.captureStackTrace(n,Y),!t)throw n;return n},ii=function(r,e,t){for(var n=0,s=0;n<t;++n)s|=r[e++]<<(n<<3);return s},tc=function(r,e){return(r[e]|r[e+1]<<8|r[e+2]<<16|r[e+3]<<24)>>>0},rc=function(r,e){var t=r[0]|r[1]<<8|r[2]<<16;if(t==3126568&&r[3]==253){var n=r[4],s=n>>5&1,o=n>>2&1,i=n&3,f=n>>6;n&8&&Y(0);var c=6-s,a=i==3?4:i,h=ii(r,c,a);c+=a;var u=f?1<<f:s,d=ii(r,c,u)+(f==1&&256),x=d;if(!s){var S=1<<10+(r[5]>>3);x=S+(S>>3)*(r[5]&7)}x>2145386496&&Y(1);var E=new re((e==1?d||x:e?0:x)+12);return E[0]=1,E[4]=4,E[8]=8,{b:c+u,y:0,l:0,d:h,w:e&&e!=1?e:E.subarray(12),e:x,o:new rn(E.buffer,0,3),u:d,c:o,m:Math.min(131072,x)}}else if((t>>4|r[3]<<20)==25481893)return tc(r,4)+8;Y(0)},it=function(r){for(var e=0;1<<e<=r;++e);return e-1},nr=function(r,e,t){var n=(e<<3)+4,s=(r[e]&15)+5;s>t&&Y(3);for(var o=1<<s,i=o,f=-1,c=-1,a=-1,h=o,u=new J0(512+(o<<2)),d=new W0(u,0,256),x=new tn(u,0,256),S=new tn(u,512,o),E=512+(o<<1),k=new re(u,E,o),D=new re(u,E+o);f<255&&i>0;){var v=it(i+1),H=n>>3,oe=(1<<v+1)-1,q=(r[H]|r[H+1]<<8|r[H+2]<<16)>>(n&7)&oe,A=(1<<v)-1,N=oe-i-1,Q=q&A;if(Q<N?(n+=v,q=Q):(n+=v+1,q>A&&(q-=N)),d[++f]=--q,q==-1?(i+=q,k[--h]=f):i-=q,!q)do{var $=n>>3;c=(r[$]|r[$+1]<<8)>>(n&7)&3,n+=2,f+=c}while(c==3)}(f>255||i)&&Y(0);for(var Z=0,ee=(o>>1)+(o>>3)+3,J=o-1,ne=0;ne<=f;++ne){var L=d[ne];if(L<1){x[ne]=-L;continue}for(a=0;a<L;++a){k[Z]=ne;do Z=Z+ee&J;while(Z>=h)}}for(Z&&Y(0),a=0;a<o;++a){var I=x[k[a]]++,U=D[a]=s-it(I);S[a]=(I<<U)-o}return[n+7>>3,{b:s,s:k,n:D,t:S}]},nc=function(r,e){var t=0,n=-1,s=new re(292),o=r[e],i=s.subarray(0,256),f=s.subarray(256,268),c=new tn(s.buffer,268);if(o<128){var a=nr(r,e+1,6),h=a[0],u=a[1];e+=o;var d=h<<3,x=r[e];x||Y(0);for(var S=0,E=0,k=u.b,D=k,v=(++e<<3)-8+it(x);v-=k,!(v<d);){var H=v>>3;if(S+=(r[H]|r[H+1]<<8)>>(v&7)&(1<<k)-1,i[++n]=u.s[S],v-=D,v<d)break;H=v>>3,E+=(r[H]|r[H+1]<<8)>>(v&7)&(1<<D)-1,i[++n]=u.s[E],k=u.n[S],S=u.t[S],D=u.n[E],E=u.t[E]}++n>255&&Y(0)}else{for(n=o-127;t<n;t+=2){var oe=r[++e];i[t]=oe>>4,i[t+1]=oe&15}++e}var q=0;for(t=0;t<n;++t){var A=i[t];A>11&&Y(0),q+=A&&1<<A-1}var N=it(q)+1,Q=1<<N,$=Q-q;for($&$-1&&Y(0),i[n++]=it($)+1,t=0;t<n;++t){var A=i[t];++f[i[t]=A&&N+1-A]}var Z=new re(Q<<1),ee=Z.subarray(0,Q),J=Z.subarray(Q);for(c[N]=0,t=N;t>0;--t){var ne=c[t];rr(J,t,ne,c[t-1]=ne+f[t]*(1<<N-t))}for(c[0]!=Q&&Y(0),t=0;t<n;++t){var L=i[t];if(L){var I=c[L];rr(ee,t,I,c[L]=I+(1<<N-L))}}return[e,{n:J,b:N,s:ee}]},sc=nr(new re([81,16,99,140,49,198,24,99,12,33,196,24,99,102,102,134,70,146,4]),0,6)[1],oc=nr(new re([33,20,196,24,99,140,33,132,16,66,8,33,132,16,66,8,33,68,68,68,68,68,68,68,68,36,9]),0,6)[1],ic=nr(new re([32,132,16,66,102,70,68,68,68,68,36,73,2]),0,5)[1],ci=function(r,e){for(var t=r.length,n=new rn(t),s=0;s<t;++s)n[s]=e,e+=1<<r[s];return n},Es=new re(new rn([0,0,0,0,16843009,50528770,134678020,202050057,269422093]).buffer,0,36),fc=ci(Es,0),As=new re(new rn([0,0,0,0,0,0,0,0,16843009,50528770,117769220,185207048,252579084,16]).buffer,0,53),cc=ci(As,3),tr=function(r,e,t){var n=r.length,s=e.length,o=r[n-1],i=(1<<t.b)-1,f=-t.b;o||Y(0);for(var c=0,a=t.b,h=(n<<3)-8+it(o)-a,u=-1;h>f&&u<s;){var d=h>>3,x=(r[d]|r[d+1]<<8|r[d+2]<<16)>>(h&7);c=(c<<a|x)&i,e[++u]=t.s[c],h-=a=t.n[c]}(h!=f||u+1!=s)&&Y(0)},ac=function(r,e,t){var n=6,s=e.length,o=s+3>>2,i=o<<1,f=o+i;tr(r.subarray(n,n+=r[0]|r[1]<<8),e.subarray(0,o),t),tr(r.subarray(n,n+=r[2]|r[3]<<8),e.subarray(o,i),t),tr(r.subarray(n,n+=r[4]|r[5]<<8),e.subarray(i,f),t),tr(r.subarray(n),e.subarray(f),t)},hc=function(r,e,t){var n,s=e.b,o=r[s],i=o>>1&3;e.l=o&1;var f=o>>3|r[s+1]<<5|r[s+2]<<13,c=(s+=3)+f;if(i==1)return s>=r.length?void 0:(e.b=s+1,t?(rr(t,r[s],e.y,e.y+=f),t):rr(new re(f),r[s]));if(!(c>r.length)){if(i==0)return e.b=c,t?(t.set(r.subarray(s,c),e.y),e.y+=f,t):bs(r,s,c);if(i==2){var a=r[s],h=a&3,u=a>>2&3,d=a>>4,x=0,S=0;h<2?u&1?d|=r[++s]<<4|(u&2&&r[++s]<<12):d=a>>3:(S=u,u<2?(d|=(r[++s]&63)<<4,x=r[s]>>6|r[++s]<<2):u==2?(d|=r[++s]<<4|(r[++s]&3)<<12,x=r[s]>>2|r[++s]<<6):(d|=r[++s]<<4|(r[++s]&63)<<12,x=r[s]>>6|r[++s]<<2|r[++s]<<10)),++s;var E=t?t.subarray(e.y,e.y+e.m):new re(e.m),k=E.length-d;if(h==0)E.set(r.subarray(s,s+=d),k);else if(h==1)rr(E,r[s++],k);else{var D=e.h;if(h==2){var v=nc(r,s);x+=s-(s=v[0]),e.h=D=v[1]}else D||Y(0);(S?ac:tr)(r.subarray(s,s+=x),E.subarray(k),D)}var H=r[s++];if(H){H==255?H=(r[s++]|r[s++]<<8)+32512:H>127&&(H=H-128<<8|r[s++]);var oe=r[s++];oe&3&&Y(0);for(var q=[oc,ic,sc],A=2;A>-1;--A){var N=oe>>(A<<1)+2&3;if(N==1){var Q=new re([0,0,r[s++]]);q[A]={s:Q.subarray(2,3),n:Q.subarray(0,1),t:new tn(Q.buffer,0,1),b:0}}else N==2?(n=nr(r,s,9-(A&1)),s=n[0],q[A]=n[1]):N==3&&(e.t||Y(0),q[A]=e.t[A])}var $=e.t=q,Z=$[0],ee=$[1],J=$[2],ne=r[c-1];ne||Y(0);var L=(c<<3)-8+it(ne)-J.b,I=L>>3,U=0,ae=(r[I]|r[I+1]<<8)>>(L&7)&(1<<J.b)-1;I=(L-=ee.b)>>3;var he=(r[I]|r[I+1]<<8)>>(L&7)&(1<<ee.b)-1;I=(L-=Z.b)>>3;var de=(r[I]|r[I+1]<<8)>>(L&7)&(1<<Z.b)-1;for(++H;--H;){var Be=J.s[ae],Ke=J.n[ae],Ce=Z.s[de],je=Z.n[de],ut=ee.s[he],$e=ee.n[he];I=(L-=ut)>>3;var pe=1<<ut,me=pe+((r[I]|r[I+1]<<8|r[I+2]<<16|r[I+3]<<24)>>>(L&7)&pe-1);I=(L-=As[Ce])>>3;var Se=cc[Ce]+((r[I]|r[I+1]<<8|r[I+2]<<16)>>(L&7)&(1<<As[Ce])-1);I=(L-=Es[Be])>>3;var Te=fc[Be]+((r[I]|r[I+1]<<8|r[I+2]<<16)>>(L&7)&(1<<Es[Be])-1);if(I=(L-=Ke)>>3,ae=J.t[ae]+((r[I]|r[I+1]<<8)>>(L&7)&(1<<Ke)-1),I=(L-=je)>>3,de=Z.t[de]+((r[I]|r[I+1]<<8)>>(L&7)&(1<<je)-1),I=(L-=$e)>>3,he=ee.t[he]+((r[I]|r[I+1]<<8)>>(L&7)&(1<<$e)-1),me>3)e.o[2]=e.o[1],e.o[1]=e.o[0],e.o[0]=me-=3;else{var He=me-(Te!=0);He?(me=He==3?e.o[0]-1:e.o[He],He>1&&(e.o[2]=e.o[1]),e.o[1]=e.o[0],e.o[0]=me):me=e.o[0]}for(var A=0;A<Te;++A)E[U+A]=E[k+A];U+=Te,k+=Te;var et=U-me;if(et<0){var tt=-et,Rn=e.e+et;tt>Se&&(tt=Se);for(var A=0;A<tt;++A)E[U+A]=e.w[Rn+A];U+=tt,Se-=tt,et=0}for(var A=0;A<Se;++A)E[U+A]=E[et+A];U+=Se}if(U!=k)for(;k<E.length;)E[U++]=E[k++];else U=E.length;t?e.y+=U:E=bs(E,0,U)}else if(t){if(e.y+=d,k)for(var A=0;A<d;++A)E[A]=E[k+A]}else k&&(E=bs(E,k));return e.b=c,E}Y(2)}},fi=function(r,e){if(r.length==1)return r[0];for(var t=new re(e),n=0,s=0;n<r.length;++n){var o=r[n];t.set(o,s),s+=o.length}return t};var ai=(function(){function r(e){this.ondata=e,this.c=[],this.l=0,this.z=0}return r.prototype.push=function(e,t){if(typeof this.s=="number"){var n=Math.min(e.length,this.s);e=e.subarray(n),this.s-=n}var s=e.length,o=s+this.l;if(!this.s){if(t){if(!o){this.ondata(new re(0),!0);return}o<5&&Y(5)}else if(o<18){this.c.push(e),this.l=o;return}if(this.l&&(this.c.push(e),e=fi(this.c,o),this.c=[],this.l=0),typeof(this.s=rc(e))=="number")return this.push(e,t)}if(typeof this.s!="number"){if(o<(this.z||3)){t&&Y(5),this.c.push(e),this.l=o;return}if(this.l&&(this.c.push(e),e=fi(this.c,o),this.c=[],this.l=0),!this.z&&o<(this.z=e[this.s.b]&2?4:3+(e[this.s.b]>>3|e[this.s.b+1]<<5|e[this.s.b+2]<<13))){t&&Y(5),this.c.push(e),this.l=o;return}else this.z=0;for(;;){var i=hc(e,this.s);if(i)this.ondata(i,!1),$0(this.s.w,0,i.length),this.s.w.set(i,this.s.w.length-i.length);else{t&&Y(5);var f=e.subarray(this.s.b);this.s.b=0,this.c.push(f),this.l+=f.length;return}if(this.s.l){var c=e.subarray(this.s.b);this.s=this.s.c*4,this.push(c,t);return}}}else t&&Y(5)},r})();async function*We(r){let e=[],t=new ai(s=>{s.byteLength&&e.push(s)}),n=(s,o)=>{try{t.push(s,o)}catch(i){throw xr(i,"zstd")}};for await(let s of r)n(s),yield*e.splice(0);n(new Uint8Array(0),!0),yield*e.splice(0)}function hi(r){let e=new Uint8Array(16),t=r[0]??63,n=t&63;if((t&192)===0||r.length<2)return{cycles:n,salt:new Uint8Array(0),iv:e};let s=r[1],o=2+(t>>7&1)+(s>>4);return e.set(r.subarray(o,o+(t>>6&1)+(s&15))),{cycles:n,salt:r.subarray(2,o),iv:e}}async function ui(r,e,t){let n=ce([e,yr(r)]);if(t===63){let s=new Uint8Array(32);return s.set(n.subarray(0,32)),s}if(t>24)throw new RangeError(`7z key derivation cycle count is too large: ${t}.`);return await Zt(mr(n,2**t,8),void 0,"sha-256")}var fn=[55,122,188,175,39,28],Ls=0,uc=1,lc=2,dc=3,pc=4,xc=5,yc=6,mc=7,wc=8,li=9,Ts=10,gc=11,bc=12,Ec=13,Ac=14,Sc=17,Oc=20,Ic=23,zs="00",di="21",pi="030101",Rs="06f10701",xi="040108",yi="04f71101",mi={[zs]:r=>r,[di]:(r,e)=>Nr(r,e.properties),[pi]:(r,e,t,n)=>Hr(r,e.properties,n),[Rs]:(r,e,t)=>vc(r,e.properties,t),[xi]:r=>rt(r,"deflate-raw"),[yi]:r=>We(r),"03":(r,e)=>Lr(r,(e.properties[0]??0)+1),"03030103":r=>Ir(r),"03030205":r=>nt(r,"ppc"),"03030501":r=>nt(r,"arm"),"03030805":r=>nt(r,"sparc"),"0a":r=>nt(r,"arm64")},nn=class r extends yt{constructor(){super(...arguments);l(this,"_folderSources",[])}static async open(t,n){let s=new r(t,n),{folders:o}=await s.load();return o.some(i=>i.substreams.length>1&&!Os(i))&&(s.seek="restart"),s}folderSource(t,n){var s;return(s=this._folderSources)[n]??(s[n]=Tr(on(t.folders[n]),()=>this._decodeFolder(t,n)))}async readHeader(){let t=await Le(this.source,0,32,"7z start header");if(!ie(t,fn))throw new z("UNSUPPORTED_FORMAT","The 7z signature is invalid.");if(!br(t))throw R("7z start header CRC32 mismatch");let n=Ne(t,12)+32,s=Ne(t,20);if(s===0)return{folders:[],files:[]};let o=await Le(this.source,n,s,"7z next header");if(Ie(o)!==T(t,28))throw R("7z next header CRC32 mismatch");let i=await this._parseHeader(o),f=i.packInfo;if((f?32+f.packPos+vt(f.sizes):32)>n)throw R("7z packed streams overlap the header");return i}async _parseHeader(t){let n=new Is(t),s=n.byte();if(s===Ic){let f=Ss(n),c=f.folders.some(bi),a=dt(this._decodeFolder(f,0),f.folders[0]?.crc,"7z header");return await this._parseHeader(await gr(c?Un(a):a))}if(s!==uc)throw R("invalid 7z header");let o={folders:[]},i=[];for(let f of n)if(f===lc)for(;n.byte()!==Ls;)n.bytes(n.number());else if(f===dc)Ss(n);else if(f===pc)o=Ss(n);else if(f===xc)i=kc(n,this,o);else throw R(`unknown 7z header property 0x${f.toString(16)}`);return{...o,files:i}}async*_decodeFolder(t,n){let{folder:s,offset:o,size:i}=wi(t,n),f=gi(s);if(f)throw new z(f.code,f.message);let c=W(this.source,o,o+i),a=s.packedStreams[0];for(let h=0;a!==void 0&&h<s.coders.length;h++){let u=a,d=s.coders[u];if(!d)throw R("7z coder chain is broken");c=mi[d.method](c,d,this.password,s.unpackSizes[u]??0),a=s.bindPairs.find(x=>x.outIndex===u)?.inIndex}yield*Ze(c,0,on(s),"7z folder")}},sn=class extends ve{constructor(t,n,s,o,i){super();l(this,"name");l(this,"size");l(this,"lastModified");l(this,"_reader");l(this,"_streams");l(this,"_offset");l(this,"_folderIndex");l(this,"_crc");this._reader=t,this._streams=n,this.name=s,this.lastModified=o,this.size=i?.size??0,this._offset=i?.offset??0,this._folderIndex=i?.folderIndex,this._crc=i?.crc}get _folder(){return this._folderIndex===void 0?void 0:this._streams.folders[this._folderIndex]}get capabilities(){let t=this._folder?.coders.map(n=>n.method)??[];return{encryption:t.includes(Rs)?"aes":void 0,compression:_c(t)}}get _unsupported(){return this._folder&&gi(this._folder)}async _seek(){return!this._folder||Os(this._folder)?"byte":"restart"}async*_read(t,n){let s=this._folderIndex,o=this._folder,i;if(Os(o)){let f=wi(this._streams,s);if(this._offset+this.size>f.size)throw R(`7z entry ${this.name} is outside its folder`);i=W(this._reader.source,f.offset+this._offset+t,f.offset+this._offset+n)}else i=W(this._reader.folderSource(this._streams,s),this._offset+t,this._offset+n);yield*xt(i,{name:this.name,crc:this._crc,full:t===0&&n===this.size,integrity:this._reader.options.integrity,weakPasswordCheck:bi(o)})}};function Ss(r){let e,t=[];for(let s of r)if(s===yc)e=Lc(r);else if(s===mc)t.push(...Tc(r));else if(s===wc)Rc(r,t);else throw R(`unknown 7z streams property 0x${s.toString(16)}`);let n=0;for(let s of t)s.packIndex=n,n+=s.packedStreams.length;return{packInfo:e,folders:t}}function Lc(r){let e=r.number(),t=r.number(),n=[];for(let i of r)if(i===li)n=r.numbers(t);else if(i===Ts)r.digests(t);else throw R("invalid 7z pack info");if(n.length!==t)throw R("7z pack sizes are missing");let s=[],o=0;for(let i of n)s.push(o),o+=i;return{packPos:e,sizes:n,offsets:s}}function Tc(r){if(r.byte()!==gc)throw R("7z folder list is missing");let e=r.number();if(r.byte()!==0)throw new z("UNSUPPORTED_FORMAT","External 7z folders are not supported.");let n=Array.from({length:e},()=>zc(r));for(let s of r)if(s===bc)for(let o of n)o.unpackSizes=r.numbers(vt(o.coders.map(i=>i.numOutStreams)));else if(s===Ts){let o=r.digests(n.length);for(let[i,f]of n.entries())f.crc=o[i]}else throw R("invalid 7z unpack info");return n}function zc(r){let e=Array.from({length:r.number()},()=>{let f=r.byte(),c=qe(r.bytes(f&15)),a=(f&16)!==0,h=a?r.number():1,u=a?r.number():1,d=f&32?r.bytes(r.number()):new Uint8Array(0);return{method:c,numInStreams:h,numOutStreams:u,properties:d}}),t=vt(e.map(f=>f.numInStreams)),n=vt(e.map(f=>f.numOutStreams))-1,s=Array.from({length:n},()=>({inIndex:r.number(),outIndex:r.number()})),o=t-n,i;if(o===1){let f=new Set(s.map(a=>a.inIndex)),c=0;for(;f.has(c);)c++;i=[c]}else i=r.numbers(o);return{coders:e,bindPairs:s,packedStreams:i,packIndex:0,unpackSizes:[],substreams:[]}}function Rc(r,e){let t=e.map(()=>1),n,s,o=i=>e[i].crc!==void 0&&t[i]===1;for(let i of r)if(i===Ec)for(let f of e.keys())t[f]=r.number();else if(i===li)n=e.map((f,c)=>{if(t[c]===0)return[];let a=r.numbers(t[c]-1);return[...a,on(f)-vt(a)]});else if(i===Ts){let f=r.digests(vt(t.filter((a,h)=>!o(h)))),c=0;s=e.map((a,h)=>{if(o(h))return[a.crc];let u=c;return c+=t[h],f.slice(u,c)})}else throw R("invalid 7z substreams info");e.forEach((i,f)=>{let c=n?.[f]??[on(i)],a=s?.[f]??(o(f)?[i.crc]:[]);i.substreams=c.map((h,u)=>({size:h,crc:a[u]}))})}function kc(r,e,t){let{folders:n}=t,s=r.number(),o=[],i=new Array(s).fill(!1),f=new Array(s).fill(0);for(;;){let d=r.number();if(d===Ls)break;let x=r.number(),S=r.pos;if(d===Ac)i=r.bits(s);else if(d===Sc){if(r.byte()!==0)throw new z("UNSUPPORTED_FORMAT","External 7z names are not supported.");for(let E=0;E<s;E++)o.push(r.utf16String())}else if(d===Oc){let E=r.defined(s);if(r.byte()!==0)throw new z("UNSUPPORTED_FORMAT","External 7z timestamps are not supported.");for(let k=0;k<s;k++)if(E[k]){let D=r.bytes(8),v=new DataView(D.buffer,D.byteOffset).getBigUint64(0,!0);f[k]=Math.max(0,Number(v/10000n-11644473600000n))}}r.pos=S+x}let c=[],a=0,h=0,u=0;for(let d=0;d<s;d++){let x=o[d]??"";if(i[d]){c.push(new sn(e,t,x,f[d]));continue}for(;a<n.length&&h>=n[a].substreams.length;)a++,h=0,u=0;let S=n[a]?.substreams[h];if(!S)throw R("7z files do not match the substreams");c.push(new sn(e,t,x,f[d],{...S,folderIndex:a,offset:u})),u+=S.size,h++}return c}function wi(r,e){let t=r.packInfo,n=r.folders[e];if(!t||!n)throw R("7z folder is missing");let s=t.sizes[n.packIndex];if(s===void 0)throw R("7z pack size is missing");return{folder:n,offset:32+t.packPos+t.offsets[n.packIndex],size:s}}function Os(r){return r.coders.length===1&&r.coders[0].method===zs}function on(r){return r.unpackSizes.at(-1)??0}function gi(r){if(r.coders.some(t=>t.numInStreams!==1||t.numOutStreams!==1))return{code:"UNSUPPORTED_COMPRESSION",message:"7z coders with multiple streams are not supported."};let e=r.coders.find(({method:t})=>!mi[t]);if(e)return{code:"UNSUPPORTED_COMPRESSION",message:`Unsupported 7z coder 0x${e.method}.`}}async function*vc(r,e,t){let{salt:n,iv:s,cycles:o}=hi(e),i=await t.deriveKey(`7z:${o}:${qe(n)}`,"The 7z archive is encrypted.",async c=>await ui(c,n,o));yield*(await De.create(i,s)).decryptStream(r,"7z AES stream")}function _c(r){return r.includes(di)?"lzma2":r.includes(pi)?"lzma":r.includes(xi)?"deflate":r.includes(yi)?"zstd":r.includes(zs)?"store":"unknown"}function bi(r){return r.coders.some(e=>e.method===Rs)}function vt(r){return r.reduce((e,t)=>e+t,0)}var Is=class extends Ue{constructor(e){super(e,"7z header")}*[Symbol.iterator](){for(let e=this.byte();e!==Ls;e=this.byte())yield e}number(){let e=this.byte(),t=0;for(let n=0;n<8;n++){let s=128>>n;if((e&s)===0){t+=(e&s-1)*2**(8*n);break}t+=this.byte()*2**(8*n)}if(!Number.isSafeInteger(t))throw new z("UNSUPPORTED_FORMAT","A 7z number exceeds Number.MAX_SAFE_INTEGER.");return t}numbers(e){return Array.from({length:e},()=>this.number())}bits(e){let t=this.bytes(Math.ceil(e/8));return Array.from({length:e},(n,s)=>(t[s>>3]&128>>(s&7))!==0)}defined(e){return this.byte()?new Array(e).fill(!0):this.bits(e)}digests(e){return this.defined(e).map(t=>t?this.u32():void 0)}utf16String(){let e=this.pos;for(;this.pos+1<this.data.length;){if(this.data[this.pos]===0&&this.data[this.pos+1]===0){let t=we(this.data.subarray(e,this.pos),"utf-16le");return this.pos+=2,t}this.pos+=2}throw M("7z file name")}};var Uc=407710302,Dc=2408770225;async function cn(r){if(r.size<9)return;let e=await Le(r,r.size-9,9,"zstd seek table footer");if(T(e,5)!==Dc)return;let t=T(e,0),n=8+(e[4]&128?4:0),s=t*n+9,o=r.size-(8+s);if(o<0||t===0)return;let i=await Le(r,o,8+t*n,"zstd seek table");if(T(i,0)!==Uc||T(i,4)!==s)return;let f=i.subarray(8),c=[],a=0,h=0;for(let u=0;u<t;u++){let d=u*n,x=T(f,d),S=T(f,d+4);c.push({compressedOffset:a,compressedSize:x,decompressedOffset:h,decompressedSize:S}),a+=x,h+=S}if(a!==o)throw R("zstd seek table does not match the frame sizes");return c}function an(r,e){return new Ye(e,t=>We(io(r,t)))}var Me=512,Mc=[117,115,116,97,114],Ai=53,Pc=75,Si=76,Fc=103,Oi=120,Bc=new Set([0,48,49,50,Ai,55]),Cc=new Set([Pc,Si,Fc,Oi]),_t=class extends mt{constructor(t,n="store",s="byte",o){super();l(this,"source");l(this,"seek");l(this,"capabilities");l(this,"_firstHeader");l(this,"_headers");this.source=t,this.seek=s,this.capabilities={compression:n},this._firstHeader=o,this._headers=new wt(t,Me,n==="store"?void 0:Me)}async*[Symbol.asyncIterator](){let t=0,n,s;for(;;){let o=t===0&&this._firstHeader?this._firstHeader:await this._headers.read(t,Me);if(o.length<Me){if(this._isPastEnd(t))throw M("TAR entry data");return}if(o.every(d=>d===0))return;if(!sr(o))throw R("invalid TAR header checksum");let i=new ks(o),f=t+Me,c=i.size;if(!Number.isFinite(c)||c<0)throw R("invalid TAR entry size");if(Cc.has(i.type)){if(this._isPastEnd(f+c))throw M("TAR extended header");i.type===Si?n=(await this._readText(f,c)).replace(/\0+$/,""):i.type===Oi&&(s=Hc(await this._readText(f,c))),t=f+ke(c,Me);continue}let a=s?.path??n??i.name,h=s?.size??c,u=s?.mtime??i.mtime;if(this._isPastEnd(f+h))throw M(`TAR entry ${a}`);if(n=void 0,s=void 0,t=f+ke(h,Me),a&&Bc.has(i.type)){let d=i.type===Ai||a.endsWith("/");yield new vs(this,a,d?0:h,Number.isFinite(u)?u*1e3:0,f)}}}_isPastEnd(t){return this.source.size!==void 0&&t>this.source.size}async _readText(t,n){return we(await this._headers.readExactly(t,n,"TAR header data"))}},ks=class{constructor(e){l(this,"_block");this._block=e}get type(){return this._block[156]}get size(){return _s(this._block,124,12)}get mtime(){return _s(this._block,136,12)}get name(){let e=Ei(this._block,0,100),t=Ei(this._block,345,155);return t?`${t}/${e}`:e}},vs=class extends ve{constructor(t,n,s,o,i){super();l(this,"name");l(this,"size");l(this,"lastModified");l(this,"_reader");l(this,"_dataOffset");this._reader=t,this.name=n,this.size=s,this.lastModified=o,this._dataOffset=i}get capabilities(){return this._reader.capabilities}async _seek(){return this._reader.seek}_read(t,n){return W(this._reader.source,this._dataOffset+t,this._dataOffset+n)}};function Ii(r){return r.length>=Me&&ie(r.subarray(257),Mc)}function sr(r){if(r.length<Me)return!1;let e=_s(r,148,8);if(!Number.isFinite(e))return!1;let t=0,n=0;for(let s=0;s<Me;s++){let o=s>=148&&s<156?32:r[s];t+=o,n+=o<128?o:o-256}return e===t||e===n}function _s(r,e,t){let n=r[e];if(n&128){let i=n&127;for(let f=e+1;f<e+t;f++)i=i*256+r[f];return Number.isSafeInteger(i)?i:Number.NaN}let s=0,o=!1;for(let i=e;i<e+t;i++){let f=r[i];if(f===0||f===32){if(o)break;continue}if(f<48||f>55)return Number.NaN;s=s*8+(f-48),o=!0}return s}function Ei(r,e,t){let n=r.subarray(e,e+t),s=n.indexOf(0);return we(s<0?n:n.subarray(0,s))}function Hc(r){let e={},t=0;for(;t<r.length;){let n=r.indexOf(" ",t);if(n<0)break;let s=Number(r.slice(t,n));if(!Number.isFinite(s)||s<=0)break;let o=r.slice(n+1,t+s),i=o.indexOf("=");if(i>0){let f=o.slice(0,i),c=o.slice(i+1).replace(/\n$/,"");f==="path"?e.path=c:f==="size"?e.size=Number(c):f==="mtime"&&(e.mtime=Number(c))}t+=s}return e}var Nc={"tar.zst":"zstd","tar.gz":"deflate","tar.xz":"lzma2"};async function Zc(r,e){if(r==="tar.xz")return await Zr.open(e);if(r==="tar.gz")return Pn(()=>rt(W(e,0,e.size),"gzip"));let t=await cn(e);return t?an(e,t):Pn(()=>We(W(e,0,e.size)))}async function Li(r,e){let t=await Zc(r,e),n=await t.read(0,512);if(!n.every(s=>s===0)&&!sr(n))throw new z("UNSUPPORTED_FORMAT",`The ${r} file does not contain a TAR archive.`);return new _t(t,Nc[r],t.seek,n)}var or=Uint32Array.from([1732584193,4023233417,2562383102,271733878,3285377520]),p=new Int32Array(new ArrayBuffer(64)),Us=class extends kt{constructor(){super(64,20,8,!1);l(this,"A",or[0]|0);l(this,"B",or[1]|0);l(this,"C",or[2]|0);l(this,"D",or[3]|0);l(this,"E",or[4]|0)}get(){let{A:t,B:n,C:s,D:o,E:i}=this;return[t,n,s,o,i]}set(t,n,s,o,i){this.A=t|0,this.B=n|0,this.C=s|0,this.D=o|0,this.E=i|0}_cloneInto(t){return(t||(t=new this.constructor)).set(...this.get()),this._cloneIntoMeta(t)}process(t,n){for(let u=0;u<16;u++,n+=4)p[u]=t.getInt32(n,!1);let{A:s,B:o,C:i,D:f,E:c}=this,a,h;for(let u=0;u<15;u+=5)c=(((c+1518500249|0)+p[u]|0)+(f^o&(i^f))|0)+(s<<5|s>>>27)|0,o=o<<30|o>>>2,f=(((f+1518500249|0)+p[u+1]|0)+(i^s&(o^i))|0)+(c<<5|c>>>27)|0,s=s<<30|s>>>2,i=(((i+1518500249|0)+p[u+2]|0)+(o^c&(s^o))|0)+(f<<5|f>>>27)|0,c=c<<30|c>>>2,o=(((o+1518500249|0)+p[u+3]|0)+(s^f&(c^s))|0)+(i<<5|i>>>27)|0,f=f<<30|f>>>2,s=(((s+1518500249|0)+p[u+4]|0)+(c^i&(f^c))|0)+(o<<5|o>>>27)|0,i=i<<30|i>>>2;c=(((c+1518500249|0)+p[15]|0)+(f^o&(i^f))|0)+(s<<5|s>>>27)|0,o=o<<30|o>>>2,a=p[13]^p[8]^p[2]^p[0],h=p[0]=a<<1|a>>>31,f=(((f+1518500249|0)+h|0)+(i^s&(o^i))|0)+(c<<5|c>>>27)|0,s=s<<30|s>>>2,a=p[14]^p[9]^p[3]^p[1],h=p[1]=a<<1|a>>>31,i=(((i+1518500249|0)+h|0)+(o^c&(s^o))|0)+(f<<5|f>>>27)|0,c=c<<30|c>>>2,a=p[15]^p[10]^p[4]^p[2],h=p[2]=a<<1|a>>>31,o=(((o+1518500249|0)+h|0)+(s^f&(c^s))|0)+(i<<5|i>>>27)|0,f=f<<30|f>>>2,a=p[0]^p[11]^p[5]^p[3],h=p[3]=a<<1|a>>>31,s=(((s+1518500249|0)+h|0)+(c^i&(f^c))|0)+(o<<5|o>>>27)|0,i=i<<30|i>>>2;for(let u=20;u<40;u+=5)a=p[u+13&15]^p[u+8&15]^p[u+2&15]^p[u&15],h=p[u&15]=a<<1|a>>>31,c=(((c+1859775393|0)+h|0)+(o^(i^f))|0)+(s<<5|s>>>27)|0,o=o<<30|o>>>2,a=p[u+14&15]^p[u+9&15]^p[u+3&15]^p[u+1&15],h=p[u+1&15]=a<<1|a>>>31,f=(((f+1859775393|0)+h|0)+(s^(o^i))|0)+(c<<5|c>>>27)|0,s=s<<30|s>>>2,a=p[u+15&15]^p[u+10&15]^p[u+4&15]^p[u+2&15],h=p[u+2&15]=a<<1|a>>>31,i=(((i+1859775393|0)+h|0)+(c^(s^o))|0)+(f<<5|f>>>27)|0,c=c<<30|c>>>2,a=p[u&15]^p[u+11&15]^p[u+5&15]^p[u+3&15],h=p[u+3&15]=a<<1|a>>>31,o=(((o+1859775393|0)+h|0)+(f^(c^s))|0)+(i<<5|i>>>27)|0,f=f<<30|f>>>2,a=p[u+1&15]^p[u+12&15]^p[u+6&15]^p[u+4&15],h=p[u+4&15]=a<<1|a>>>31,s=(((s+1859775393|0)+h|0)+(i^(f^c))|0)+(o<<5|o>>>27)|0,i=i<<30|i>>>2;for(let u=40;u<60;u+=5)a=p[u+13&15]^p[u+8&15]^p[u+2&15]^p[u&15],h=p[u&15]=a<<1|a>>>31,c=(((c+-1894007588|0)+h|0)+(o&i|f&(o|i))|0)+(s<<5|s>>>27)|0,o=o<<30|o>>>2,a=p[u+14&15]^p[u+9&15]^p[u+3&15]^p[u+1&15],h=p[u+1&15]=a<<1|a>>>31,f=(((f+-1894007588|0)+h|0)+(s&o|i&(s|o))|0)+(c<<5|c>>>27)|0,s=s<<30|s>>>2,a=p[u+15&15]^p[u+10&15]^p[u+4&15]^p[u+2&15],h=p[u+2&15]=a<<1|a>>>31,i=(((i+-1894007588|0)+h|0)+(c&s|o&(c|s))|0)+(f<<5|f>>>27)|0,c=c<<30|c>>>2,a=p[u&15]^p[u+11&15]^p[u+5&15]^p[u+3&15],h=p[u+3&15]=a<<1|a>>>31,o=(((o+-1894007588|0)+h|0)+(f&c|s&(f|c))|0)+(i<<5|i>>>27)|0,f=f<<30|f>>>2,a=p[u+1&15]^p[u+12&15]^p[u+6&15]^p[u+4&15],h=p[u+4&15]=a<<1|a>>>31,s=(((s+-1894007588|0)+h|0)+(i&f|c&(i|f))|0)+(o<<5|o>>>27)|0,i=i<<30|i>>>2;for(let u=60;u<80;u+=5)a=p[u+13&15]^p[u+8&15]^p[u+2&15]^p[u&15],h=p[u&15]=a<<1|a>>>31,c=(((c+-899497514|0)+h|0)+(o^(i^f))|0)+(s<<5|s>>>27)|0,o=o<<30|o>>>2,a=p[u+14&15]^p[u+9&15]^p[u+3&15]^p[u+1&15],h=p[u+1&15]=a<<1|a>>>31,f=(((f+-899497514|0)+h|0)+(s^(o^i))|0)+(c<<5|c>>>27)|0,s=s<<30|s>>>2,a=p[u+15&15]^p[u+10&15]^p[u+4&15]^p[u+2&15],h=p[u+2&15]=a<<1|a>>>31,i=(((i+-899497514|0)+h|0)+(c^(s^o))|0)+(f<<5|f>>>27)|0,c=c<<30|c>>>2,a=p[u&15]^p[u+11&15]^p[u+5&15]^p[u+3&15],h=p[u+3&15]=a<<1|a>>>31,o=(((o+-899497514|0)+h|0)+(f^(c^s))|0)+(i<<5|i>>>27)|0,f=f<<30|f>>>2,a=p[u+1&15]^p[u+12&15]^p[u+6&15]^p[u+4&15],h=p[u+4&15]=a<<1|a>>>31,s=(((s+-899497514|0)+h|0)+(i^(f^c))|0)+(o<<5|o>>>27)|0,i=i<<30|i>>>2;this.set(s+this.A|0,o+this.B|0,i+this.C|0,f+this.D|0,c+this.E|0)}roundClean(){for(let t=0;t<16;t++)p[t]=0}destroy(){this.destroyed=!0,this.set(0,0,0,0,0),this.buffer.fill(0)}},Ti=qr(()=>new Us);function zi(r){return r instanceof Uint8Array||ArrayBuffer.isView(r)&&r.constructor.name==="Uint8Array"&&"BYTES_PER_ELEMENT"in r&&r.BYTES_PER_ELEMENT===1}var hn=r=>r?`"${r}" `:"";function Ri(r,e=""){if(typeof r!="boolean")throw new TypeError(hn(e)+"expected boolean, got type="+typeof r);return r}function Ds(r,e=""){if(typeof r!="number")throw new TypeError(hn(e)+"expected number, got "+typeof r);if(!Number.isSafeInteger(r)||r<0)throw new RangeError(hn(e)+"expected integer >= 0, got "+r);return r}function ye(r,e,t=""){if(zi(r)&&(e===void 0||r.length===e))return r;e!==void 0&&Ds(e,"length");let n=zi(r),s=e!==void 0?` of length ${e}`:"",o=n?`length=${r.length}`:`type=${typeof r}`,i=hn(t)+"expected Uint8Array"+s+", got "+o;throw n?new RangeError(i):new TypeError(i)}function Ms(r,e=!0){if(e!==!0&&e!==!1)throw new TypeError('"checkFinished" expected boolean, got type='+typeof e);if(r.destroyed)throw new Error("hash was destroyed");if(e&&r.finished)throw new Error("digest() was already called")}function Vc(r,e){ye(r,void 0,"output");let t=e.outputLen;if(!(r.length>=t))throw new RangeError('"output" expected length >= '+t)}function ki(r,e){if(Vc(r,e),!Cs(r))throw new Error("invalid output, must be aligned")}function un(r){return new Uint32Array(r.buffer,r.byteOffset,Math.floor(r.byteLength/4))}function ft(...r){for(let e=0;e<r.length;e++)r[e].fill(0)}var Ps=new Uint8Array(new Uint32Array([287454020]).buffer)[0]===68;function fe(r){return r<<24&4278190080|r<<8&16711680|r>>>8&65280|r>>>24&255}function Gc(r){for(let e=0;e<r.length;e++)r[e]=fe(r[e]);return r}var ct=Ps?r=>r:Gc;function vi(r,e){return!r.byteLength||!e.byteLength?!1:r.buffer===e.buffer&&r.byteOffset<e.byteOffset+e.byteLength&&e.byteOffset<r.byteOffset+r.byteLength}function Fs(r,e){if(vi(r,e)&&r.byteOffset<e.byteOffset)throw new RangeError("complex overlap of input and output is not supported")}function Bs(r,e,t=!0){if(Ds(r,"expectedLength"),Ri(t,"onlyAligned"),e===void 0)return new Uint8Array(r);if(ye(e,r,"output"),t&&!Cs(e))throw new Error("invalid output, must be aligned");return e}function Cs(r){return r.byteOffset%4===0}var se=16;var Xc=new Uint8Array(se),Kc=Uint8Array.from([0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1]),jc=283;function cr(r){if(![16,24,32].includes(r.length))throw new Error('"aes key" expected Uint8Array of length 16/24/32, got length='+r.length)}function Zs(r){return r<<1^jc&-(r>>7)}function Dt(r,e){let t=0;for(;e>0;e>>=1)t^=r&-(e&1),r=Zs(r);return t}var O=(()=>{let r=new Uint8Array(256);for(let t=0,n=1;t<256;t++,n^=Zs(n))r[t]=n;let e=new Uint8Array(256);e[0]=99;for(let t=0;t<255;t++){let n=r[255-t];n|=n<<8,e[r[t]]=(n^n>>4^n>>5^n>>6^n>>7^99)&255}return ft(r),e})(),ue=(()=>{let r=new Uint8Array(256);for(let e=0;e<256;e++)r[O[e]]=e;return r})(),qc=r=>r<<24|r>>>8,Mi=r=>r<<8|r>>>24,dn=r=>{let e=new Int32Array(256);for(let t=0;t<256;t++){let n=O[t],s=Dt(n,3)<<24|n<<16|n<<8|Dt(n,2);for(let o=0;o<r;o++)s=Mi(s);e[t]=s}return e},m=dn(0),g=dn(1),b=dn(2),w=dn(3),pn=r=>{let e=new Int32Array(256);for(let t=0;t<256;t++){let n=ue[t],s=Dt(n,11)<<24|Dt(n,13)<<16|Dt(n,9)<<8|Dt(n,14);for(let o=0;o<r;o++)s=Mi(s);e[t]=s}return e},ge=pn(0),be=pn(1),Ee=pn(2),Ae=pn(3),Yc=(()=>{let r=new Uint8Array(16);for(let e=0,t=1;e<16;e++,t=Zs(t))r[e]=t;return r})(),y=new Int32Array(60),_=new Int32Array(4),ir=new Int32Array(1024),Ut=new Uint8Array(se);var Pe=(r,e)=>r[e]|r[e+1]<<8|r[e+2]<<16|r[e+3]<<24,_e=(r,e,t)=>{r[e]=t,r[e+1]=t>>>8,r[e+2]=t>>>16,r[e+3]=t>>>24},_i=r=>O[r&255]|O[r>>>8&255]<<8|O[r>>>16&255]<<16|O[r>>>24]<<24;function Pi(r,e){ye(r,void 0,"aes key"),cr(r);let t=r.length,n=t>>>2,s=t+28;for(let o=0,i=0;o<n;o++,i+=4)e[o]=Pe(r,i);for(let o=n;o<s;o++){let i=e[o-1];o%n===0?i=_i(qc(i))^Yc[o/n-1]:n>6&&(o&7)===4&&(i=_i(i)),e[o]=e[o-n]^i}return s}function Qc(r,e){let t=Pi(r,e),n=t>>>1;for(let s=0;s<n;s+=4){let o=t-4-s;for(let i=0;i<4;i++){let f=e[s+i];e[s+i]=e[o+i],e[o+i]=f}}for(let s=4;s<t-4;s++){let o=e[s];e[s]=ge[O[o&255]]^be[O[o>>>8&255]]^Ee[O[o>>>16&255]]^Ae[O[o>>>24]]}return t}function Fi(r){ye(r,void 0,"aes key"),cr(r);let e=new Uint32Array(r.length+28);return Pi(r,e),e}function Jc(r){ye(r,void 0,"aes key"),cr(r);let e=new Uint32Array(r.length+28);return Qc(r,e),e}function Bi(r,e,t,n,s){let o=s-4;r^=y[0],e^=y[1],t^=y[2],n^=y[3];let i=0,f=0,c=0,a=0;for(let h=4;h<o-4;h+=8)i=m[r&255]^g[e>>>8&255]^b[t>>>16&255]^w[n>>>24]^y[h],f=m[e&255]^g[t>>>8&255]^b[n>>>16&255]^w[r>>>24]^y[h+1],c=m[t&255]^g[n>>>8&255]^b[r>>>16&255]^w[e>>>24]^y[h+2],a=m[n&255]^g[r>>>8&255]^b[e>>>16&255]^w[t>>>24]^y[h+3],r=m[i&255]^g[f>>>8&255]^b[c>>>16&255]^w[a>>>24]^y[h+4],e=m[f&255]^g[c>>>8&255]^b[a>>>16&255]^w[i>>>24]^y[h+5],t=m[c&255]^g[a>>>8&255]^b[i>>>16&255]^w[f>>>24]^y[h+6],n=m[a&255]^g[i>>>8&255]^b[f>>>16&255]^w[c>>>24]^y[h+7];i=m[r&255]^g[e>>>8&255]^b[t>>>16&255]^w[n>>>24]^y[o-4],f=m[e&255]^g[t>>>8&255]^b[n>>>16&255]^w[r>>>24]^y[o-3],c=m[t&255]^g[n>>>8&255]^b[r>>>16&255]^w[e>>>24]^y[o-2],a=m[n&255]^g[r>>>8&255]^b[e>>>16&255]^w[t>>>24]^y[o-1],_[0]=(O[i&255]|O[f>>>8&255]<<8|O[c>>>16&255]<<16|O[a>>>24]<<24)^y[o],_[1]=(O[f&255]|O[c>>>8&255]<<8|O[a>>>16&255]<<16|O[i>>>24]<<24)^y[o+1],_[2]=(O[c&255]|O[a>>>8&255]<<8|O[i>>>16&255]<<16|O[f>>>24]<<24)^y[o+2],_[3]=(O[a&255]|O[i>>>8&255]<<8|O[f>>>16&255]<<16|O[c>>>24]<<24)^y[o+3]}function Vs(r,e,t,n,s){let o=r.length-4;e^=r[0],t^=r[1],n^=r[2],s^=r[3];let i=0,f=0,c=0,a=0;for(let h=4;h<o-4;h+=8)i=m[e&255]^g[t>>>8&255]^b[n>>>16&255]^w[s>>>24]^r[h],f=m[t&255]^g[n>>>8&255]^b[s>>>16&255]^w[e>>>24]^r[h+1],c=m[n&255]^g[s>>>8&255]^b[e>>>16&255]^w[t>>>24]^r[h+2],a=m[s&255]^g[e>>>8&255]^b[t>>>16&255]^w[n>>>24]^r[h+3],e=m[i&255]^g[f>>>8&255]^b[c>>>16&255]^w[a>>>24]^r[h+4],t=m[f&255]^g[c>>>8&255]^b[a>>>16&255]^w[i>>>24]^r[h+5],n=m[c&255]^g[a>>>8&255]^b[i>>>16&255]^w[f>>>24]^r[h+6],s=m[a&255]^g[i>>>8&255]^b[f>>>16&255]^w[c>>>24]^r[h+7];return i=m[e&255]^g[t>>>8&255]^b[n>>>16&255]^w[s>>>24]^r[o-4],f=m[t&255]^g[n>>>8&255]^b[s>>>16&255]^w[e>>>24]^r[o-3],c=m[n&255]^g[s>>>8&255]^b[e>>>16&255]^w[t>>>24]^r[o-2],a=m[s&255]^g[e>>>8&255]^b[t>>>16&255]^w[n>>>24]^r[o-1],{s0:(O[i&255]|O[f>>>8&255]<<8|O[c>>>16&255]<<16|O[a>>>24]<<24)^r[o],s1:(O[f&255]|O[c>>>8&255]<<8|O[a>>>16&255]<<16|O[i>>>24]<<24)^r[o+1],s2:(O[c&255]|O[a>>>8&255]<<8|O[i>>>16&255]<<16|O[f>>>24]<<24)^r[o+2],s3:(O[a&255]|O[i>>>8&255]<<8|O[f>>>16&255]<<16|O[c>>>24]<<24)^r[o+3]}}function Ci(r,e,t,n,s){let o=r.length-4;e^=r[0],t^=r[1],n^=r[2],s^=r[3];let i=0,f=0,c=0,a=0;for(let h=4;h<o-4;h+=8)i=ge[e&255]^be[s>>>8&255]^Ee[n>>>16&255]^Ae[t>>>24]^r[h],f=ge[t&255]^be[e>>>8&255]^Ee[s>>>16&255]^Ae[n>>>24]^r[h+1],c=ge[n&255]^be[t>>>8&255]^Ee[e>>>16&255]^Ae[s>>>24]^r[h+2],a=ge[s&255]^be[n>>>8&255]^Ee[t>>>16&255]^Ae[e>>>24]^r[h+3],e=ge[i&255]^be[a>>>8&255]^Ee[c>>>16&255]^Ae[f>>>24]^r[h+4],t=ge[f&255]^be[i>>>8&255]^Ee[a>>>16&255]^Ae[c>>>24]^r[h+5],n=ge[c&255]^be[f>>>8&255]^Ee[i>>>16&255]^Ae[a>>>24]^r[h+6],s=ge[a&255]^be[c>>>8&255]^Ee[f>>>16&255]^Ae[i>>>24]^r[h+7];return i=ge[e&255]^be[s>>>8&255]^Ee[n>>>16&255]^Ae[t>>>24]^r[o-4],f=ge[t&255]^be[e>>>8&255]^Ee[s>>>16&255]^Ae[n>>>24]^r[o-3],c=ge[n&255]^be[t>>>8&255]^Ee[e>>>16&255]^Ae[s>>>24]^r[o-2],a=ge[s&255]^be[n>>>8&255]^Ee[t>>>16&255]^Ae[e>>>24]^r[o-1],{s0:(ue[i&255]|ue[a>>>8&255]<<8|ue[c>>>16&255]<<16|ue[f>>>24]<<24)^r[o],s1:(ue[f&255]|ue[i>>>8&255]<<8|ue[a>>>16&255]<<16|ue[c>>>24]<<24)^r[o+1],s2:(ue[c&255]|ue[f>>>8&255]<<8|ue[i>>>16&255]<<16|ue[a>>>24]<<24)^r[o+2],s3:(ue[a&255]|ue[c>>>8&255]<<8|ue[f>>>16&255]<<16|ue[i>>>24]<<24)^r[o+3]}}function Wc(r,e,t,n,s,o,i,f,c,a,h,u,d){let x=y[d],S=y[d+1],E=y[d+2],k=y[d+3],D=y[d+4],v=y[d+5],H=y[d+6],oe=y[d+7],q=y[d+8],A=y[d+9],N=y[d+10],Q=y[d+11],$=y[d+12],Z=y[d+13],ee=y[d+14],J=y[d+15],ne=y[d+16],L=y[d+17],I=y[d+18],U=y[d+19],ae=y[d+20],he=y[d+21],de=y[d+22],Be=y[d+23],Ke=y[d+24],Ce=y[d+25],je=y[d+26],ut=y[d+27],$e=y[d+28],pe=y[d+29],me=y[d+30],Se=y[d+31],Te=y[12],He=y[13],et=y[14],tt=y[15],Rn=y[16],cf=y[17],af=y[18],hf=y[19],uf=y[20],lf=y[21],df=y[22],pf=y[23],xf=y[24],yf=y[25],mf=y[26],wf=y[27];for(;h<u;h+=4,o++){let dr=r^(f?m[o^i]:w[o^i]),V=e^m[dr&255],G=t^w[dr>>>24],X=n^b[dr>>>16&255],K=s^g[dr>>>8&255],P=0,F=0,B=0,C=0;d>12&&(P=m[V&255]^g[G>>>8&255]^b[X>>>16&255]^w[K>>>24]^Te,F=m[G&255]^g[X>>>8&255]^b[K>>>16&255]^w[V>>>24]^He,B=m[X&255]^g[K>>>8&255]^b[V>>>16&255]^w[G>>>24]^et,C=m[K&255]^g[V>>>8&255]^b[G>>>16&255]^w[X>>>24]^tt,V=m[P&255]^g[F>>>8&255]^b[B>>>16&255]^w[C>>>24]^Rn,G=m[F&255]^g[B>>>8&255]^b[C>>>16&255]^w[P>>>24]^cf,X=m[B&255]^g[C>>>8&255]^b[P>>>16&255]^w[F>>>24]^af,K=m[C&255]^g[P>>>8&255]^b[F>>>16&255]^w[B>>>24]^hf,d>20&&(P=m[V&255]^g[G>>>8&255]^b[X>>>16&255]^w[K>>>24]^uf,F=m[G&255]^g[X>>>8&255]^b[K>>>16&255]^w[V>>>24]^lf,B=m[X&255]^g[K>>>8&255]^b[V>>>16&255]^w[G>>>24]^df,C=m[K&255]^g[V>>>8&255]^b[G>>>16&255]^w[X>>>24]^pf,V=m[P&255]^g[F>>>8&255]^b[B>>>16&255]^w[C>>>24]^xf,G=m[F&255]^g[B>>>8&255]^b[C>>>16&255]^w[P>>>24]^yf,X=m[B&255]^g[C>>>8&255]^b[P>>>16&255]^w[F>>>24]^mf,K=m[C&255]^g[P>>>8&255]^b[F>>>16&255]^w[B>>>24]^wf)),P=m[V&255]^g[G>>>8&255]^b[X>>>16&255]^w[K>>>24]^x,F=m[G&255]^g[X>>>8&255]^b[K>>>16&255]^w[V>>>24]^S,B=m[X&255]^g[K>>>8&255]^b[V>>>16&255]^w[G>>>24]^E,C=m[K&255]^g[V>>>8&255]^b[G>>>16&255]^w[X>>>24]^k,V=m[P&255]^g[F>>>8&255]^b[B>>>16&255]^w[C>>>24]^D,G=m[F&255]^g[B>>>8&255]^b[C>>>16&255]^w[P>>>24]^v,X=m[B&255]^g[C>>>8&255]^b[P>>>16&255]^w[F>>>24]^H,K=m[C&255]^g[P>>>8&255]^b[F>>>16&255]^w[B>>>24]^oe,P=m[V&255]^g[G>>>8&255]^b[X>>>16&255]^w[K>>>24]^q,F=m[G&255]^g[X>>>8&255]^b[K>>>16&255]^w[V>>>24]^A,B=m[X&255]^g[K>>>8&255]^b[V>>>16&255]^w[G>>>24]^N,C=m[K&255]^g[V>>>8&255]^b[G>>>16&255]^w[X>>>24]^Q,V=m[P&255]^g[F>>>8&255]^b[B>>>16&255]^w[C>>>24]^$,G=m[F&255]^g[B>>>8&255]^b[C>>>16&255]^w[P>>>24]^Z,X=m[B&255]^g[C>>>8&255]^b[P>>>16&255]^w[F>>>24]^ee,K=m[C&255]^g[P>>>8&255]^b[F>>>16&255]^w[B>>>24]^J,P=m[V&255]^g[G>>>8&255]^b[X>>>16&255]^w[K>>>24]^ne,F=m[G&255]^g[X>>>8&255]^b[K>>>16&255]^w[V>>>24]^L,B=m[X&255]^g[K>>>8&255]^b[V>>>16&255]^w[G>>>24]^I,C=m[K&255]^g[V>>>8&255]^b[G>>>16&255]^w[X>>>24]^U,V=m[P&255]^g[F>>>8&255]^b[B>>>16&255]^w[C>>>24]^ae,G=m[F&255]^g[B>>>8&255]^b[C>>>16&255]^w[P>>>24]^he,X=m[B&255]^g[C>>>8&255]^b[P>>>16&255]^w[F>>>24]^de,K=m[C&255]^g[P>>>8&255]^b[F>>>16&255]^w[B>>>24]^Be,P=m[V&255]^g[G>>>8&255]^b[X>>>16&255]^w[K>>>24]^Ke,F=m[G&255]^g[X>>>8&255]^b[K>>>16&255]^w[V>>>24]^Ce,B=m[X&255]^g[K>>>8&255]^b[V>>>16&255]^w[G>>>24]^je,C=m[K&255]^g[V>>>8&255]^b[G>>>16&255]^w[X>>>24]^ut,a[h]=c[h]^(O[P&255]|O[F>>>8&255]<<8|O[B>>>16&255]<<16|O[C>>>24]<<24)^$e,a[h+1]=c[h+1]^(O[F&255]|O[B>>>8&255]<<8|O[C>>>16&255]<<16|O[P>>>24]<<24)^pe,a[h+2]=c[h+2]^(O[B&255]|O[C>>>8&255]<<8|O[P>>>16&255]<<16|O[F>>>24]<<24)^me,a[h+3]=c[h+3]^(O[C&255]|O[P>>>8&255]<<8|O[F>>>16&255]<<16|O[B>>>24]<<24)^Se}}function Ui(r,e,t,n,s,o,i,f,c,a){let h=(e?n:fe(i))>>>0;if(a<=8){for(let L=0;L<a;L+=4)if(e?n=h:i=fe(h),Bi(n,s,o,i,r),c[L]=f[L]^_[0],c[L+1]=f[L+1]^_[1],c[L+2]=f[L+2]^_[2],c[L+3]=f[L+3]^_[3],h=h+1>>>0,!t&&!e&&h===0){let I=fe(o)+1>>>0;if(o=fe(I),I===0){let U=fe(s)+1>>>0;s=fe(U),U===0&&(n=fe(fe(n)+1>>>0))}}e?n=h:i=fe(h),_[0]=n,_[1]=s,_[2]=o,_[3]=i;return}let u=y[0],d=y[1],x=y[2],S=y[3],E=y[4],k=y[5],D=y[6],v=y[7],H=y[8],oe=y[9],q=y[10],A=y[11],N=r-32,Q=e?u&255:S>>>24,$,Z,ee,J;if(e){let L=s^d,I=o^x,U=i^S;$=g[L>>>8&255]^b[I>>>16&255]^w[U>>>24]^E,Z=m[L&255]^g[I>>>8&255]^b[U>>>16&255]^k,ee=m[I&255]^g[U>>>8&255]^w[L>>>24]^D,J=m[U&255]^b[L>>>16&255]^w[I>>>24]^v}else{let L=n^u,I=s^d,U=o^x;$=m[L&255]^g[I>>>8&255]^b[U>>>16&255]^E,Z=m[I&255]^g[U>>>8&255]^w[L>>>24]^k,ee=m[U&255]^b[L>>>16&255]^w[I>>>24]^D,J=g[L>>>8&255]^b[I>>>16&255]^w[U>>>24]^v}let ne=0;for(;ne<a;){let L=h&255,I=256-L<<2,U=ne+I<a?ne+I:a,ae,he,de;if(e){let pe=h^u;ae=Z^w[pe>>>24],he=ee^b[pe>>>16&255],de=J^g[pe>>>8&255]}else{let pe=fe(h)^S;ae=Z^b[pe>>>16&255],he=ee^g[pe>>>8&255],de=J^m[pe&255]}let Be=g[ae>>>8&255]^b[he>>>16&255]^w[de>>>24]^H,Ke=m[ae&255]^g[he>>>8&255]^b[de>>>16&255]^oe,Ce=m[he&255]^g[de>>>8&255]^w[ae>>>24]^q,je=m[de&255]^b[ae>>>16&255]^w[he>>>24]^A;Wc($,Be,Ke,Ce,je,L,Q,e,f,c,ne,U,N);let ut=U-ne>>>2,$e=h+ut>>>0;if(!t&&!e&&$e<h){let pe=fe(o)+1>>>0;if(o=fe(pe),pe===0){let He=fe(s)+1>>>0;s=fe(He),He===0&&(n=fe(fe(n)+1>>>0))}let me=n^u,Se=s^d,Te=o^x;$=m[me&255]^g[Se>>>8&255]^b[Te>>>16&255]^E,Z=m[Se&255]^g[Te>>>8&255]^w[me>>>24]^k,ee=m[Te&255]^b[me>>>16&255]^w[Se>>>24]^D,J=g[me>>>8&255]^b[Se>>>16&255]^w[Te>>>24]^v}h=$e,ne=U}e?n=h:i=fe(h),_[0]=n,_[1]=s,_[2]=o,_[3]=i}var Di=1073741824;function Hi(r,e,t,n,s,o,i,f,c){let a=f.length,h=a-a%se;if(h>0)if(Ps&&((f.byteOffset|c.byteOffset)&3)===0){let u=0;for(;u<h;){let d=h-u>Di?Di:h-u,x=d>>>2,S=new Int32Array(f.buffer,f.byteOffset+u,x),E=new Int32Array(c.buffer,c.byteOffset+u,x);Ui(r,e,t,n,s,o,i,S,E,x),n=_[0],s=_[1],o=_[2],i=_[3],u+=d}}else try{let u=0;for(;u<h;){let d=h-u>4096?4096:h-u,x=d>>>2;for(let S=0,E=u;S<x;S++,E+=4)ir[S]=Pe(f,E);Ui(r,e,t,n,s,o,i,ir,ir,x),n=_[0],s=_[1],o=_[2],i=_[3];for(let S=0,E=u;S<x;S++,E+=4)_e(c,E,ir[S]);u+=d}}finally{ir.fill(0)}if(h<a){Bi(n,s,o,i,r);try{_e(Ut,0,_[0]),_e(Ut,4,_[1]),_e(Ut,8,_[2]),_e(Ut,12,_[3]);for(let u=h,d=0;u<a;u++,d++)c[u]=f[u]^Ut[d]}finally{Ut.fill(0)}}_[0]=n,_[1]=s,_[2]=o,_[3]=i}function Ni(r){let e=r.length;if(e!==44&&e!==52&&e!==60)throw new Error("invalid expanded key length");for(let t=0;t<e;t++)y[t]=r[t];return e}function $c(r,e,t,n){ye(e,se,"nonce"),ye(t),n=Bs(t.length,n),Fs(t,n);let s=Ni(r);try{return Hi(s,!1,!1,Pe(e,0),Pe(e,4),Pe(e,8),Pe(e,12),t,n),_e(e,0,_[0]),_e(e,4,_[1]),_e(e,8,_[2]),_e(e,12,_[3]),n}finally{y.fill(0),_.fill(0)}}function ea(r,e,t,n,s){ye(t,se,"nonce"),ye(n),s=Bs(n.length,s),Fs(n,s);let o=Ni(r);try{return Hi(o,e,!0,Pe(t,0),Pe(t,4),Pe(t,8),Pe(t,12),n,s),e?_e(t,0,_[0]):_e(t,12,_[3]),s}finally{y.fill(0),_.fill(0)}}function Zi(r){return r instanceof Uint32Array||ArrayBuffer.isView(r)&&r.constructor.name==="Uint32Array"}function Hs(r,e){if(ye(e,16,"block"),!Zi(r))throw new Error("_encryptBlock accepts result of expandKeyLE");let t=un(e);ct(t);let{s0:n,s1:s,s2:o,s3:i}=Vs(r,t[0],t[1],t[2],t[3]);return t[0]=n,t[1]=s,t[2]=o,t[3]=i,ct(t),e}function ta(r,e){if(ye(e,16,"block"),!Zi(r))throw new Error("_decryptBlock accepts result of expandKeyLE");let t=un(e);ct(t);let{s0:n,s1:s,s2:o,s3:i}=Ci(r,t[0],t[1],t[2],t[3]);return t[0]=n,t[1]=s,t[2]=o,t[3]=i,ct(t),e}function fr(r){let e=0;for(let t=se-1;t>=0;t--){let n=(r[t]&128)>>>7;r[t]=r[t]<<1|e,e=n}return r[se-1]^=135&-e,r}function Mt(r,e){if(r.length!==e.length)throw new Error("xorBlock: blocks must have same length");for(let t=0;t<r.length;t++)r[t]=r[t]^e[t];return r}function Vi(r,e){if(e.length>r.length)throw new Error("xorend: expected len(B) <= len(A)");let t=r.length-e.length;for(let n=0;n<e.length;n++)r[t+n]=r[t+n]^e[n];return r}var Ns=class{constructor(e){l(this,"blockLen",se);l(this,"outputLen",se);l(this,"buffer");l(this,"pos");l(this,"finished");l(this,"destroyed");l(this,"k1");l(this,"k2");l(this,"x");l(this,"x32");l(this,"xk");ye(e,void 0,"aes key"),cr(e),this.xk=Fi(e),this.buffer=new Uint8Array(se),this.pos=0,this.finished=!1,this.destroyed=!1,this.x=new Uint8Array(se),this.x32=un(this.x);let t=new Uint8Array(se);Hs(this.xk,t),this.k1=fr(t),this.k2=fr(new Uint8Array(this.k1))}process(e,t){let{x:n,x32:s,xk:o}=this;for(let h=0;h<se;h++)n[h]^=e[t+h];ct(s);let{s0:i,s1:f,s2:c,s3:a}=Vs(o,s[0],s[1],s[2],s[3]);s[0]=i,s[1]=f,s[2]=c,s[3]=a,ct(s)}update(e){Ms(this),ye(e);let t=0;if(this.pos){let n=Math.min(se-this.pos,e.length);this.buffer.set(e.subarray(0,n),this.pos),this.pos+=n,t=n,this.pos===se&&t<e.length&&(this.process(this.buffer,0),this.pos=0)}for(;t+se<e.length;)this.process(e,t),t+=se;return t<e.length&&(this.buffer.set(e.subarray(t),0),this.pos=e.length-t),this}digestInto(e){Ms(this),ki(e,this),this.finished=!0;let t=e.subarray(0,this.outputLen),n=new Uint8Array(se);this.pos===se?(n.set(this.buffer),Mt(n,this.k1)):(n.set(this.buffer.subarray(0,this.pos)),n[this.pos]=128,Mt(n,this.k2)),t.set(this.x),Mt(t,n),Hs(this.xk,t),ft(n)}digest(){let{buffer:e,outputLen:t}=this;this.digestInto(e);let n=e.slice(0,t);return this.destroy(),n}destroy(){let{buffer:e,destroyed:t,x:n,xk:s,k1:o,k2:i}=this;t||(this.destroyed=!0,ft(e,n,s,o,i))}};function ln(r,e){return new Ns(e).update(r).digest()}function ra(r,e){cr(r);let t=e.length;if(t>127)throw new Error("s2v: expected <= 127 inputs");if(t===0)return ln(Kc,r);let n=ln(Xc,r);for(let f=0;f<t-1;f++){fr(n);let c=ln(e[f],r);Mt(n,c),ft(c)}let s=e[t-1];ye(s);let o;if(s.byteLength>=se)o=Vi(Uint8Array.from(s),n);else{let f=new Uint8Array(se);f.set(s),f[s.length]=128,o=Mt(fr(n),f),ft(f)}let i=ln(o,r);return ft(n,o),i}var xn=Object.freeze({expandKeyLE:Fi,expandKeyDecLE:Jc,encrypt:Vs,decrypt:Ci,encryptBlock:Hs,decryptBlock:ta,ctrCounter:$c,ctr32:ea,dbl:fr,xorBlock:Mt,xorend:Vi,s2v:ra});var ar=class{constructor(e,t=0){l(this,"_key");l(this,"_counter",new Uint8Array(16));l(this,"_keystream",new Uint8Array(16));l(this,"_keystreamOffset",16);this._key=xn.expandKeyLE(e),new DataView(this._counter.buffer).setUint32(0,1+Math.floor(t/16),!0),t&&(this._generateKeystream(),this._keystreamOffset=t%16)}process(e){let t=new Uint8Array(e.length),n=0;for(;n<e.length&&this._keystreamOffset<16;n++)t[n]=e[n]^this._keystream[this._keystreamOffset++];let s=e.subarray(n,n+(e.length-n&-16));if(s.length&&(t.set(xn.ctr32(this._key,!0,this._counter,s.byteOffset&3?s.slice():s),n),n+=s.length),n<e.length)for(this._generateKeystream();n<e.length;n++)t[n]=e[n]^this._keystream[this._keystreamOffset++];return t}_generateKeystream(){this._keystream=xn.ctr32(this._key,!0,this._counter,new Uint8Array(16)),this._keystreamOffset=0}};function Gs(r){if(!Number.isInteger(r)||r<1||r>3)throw new RangeError(`Invalid ZIP AES strength: ${r}.`);return r*4+4}async function Gi(r,e){let t=e.length*2,n=await Vr("SHA-1",Nt(r),e,1e3,t*2+2);return{encryptionKey:n.subarray(0,t),authenticationKey:n.subarray(t,t*2),passwordVerifier:n.subarray(t*2)}}var yn=class{constructor(e){l(this,"_keys",new Uint32Array([305419896,591751049,878082192]));for(let t=0;t<e.length;t++)this.update(e.charCodeAt(t)&255)}update(e){let t=this._keys;t[0]=_n(t[0],e),t[1]=Math.imul(t[1]+(t[0]&255)|0,134775813)+1,t[2]=_n(t[2],t[1]>>>24)}decrypt(e){let t=new Uint8Array(e.length);for(let n=0;n<e.length;n++){let s=e[n]^this._decryptByte();t[n]=s,this.update(s)}return t}_decryptByte(){let e=(this._keys[2]|2)&65535;return Math.imul(e,e^1)>>>8&255}};var En=101010256,Ks=67324752,na=101075792,sa=117853008,oa=33639248,mn=22,wn=46,gn=30,ia=1,fa=39169,ca=21589,aa={0:"store",8:"deflate",9:"deflate64",12:"bzip2",14:"lzma",93:"zstd",98:"ppmd"},Xi={store:r=>r,deflate:r=>rt(r,"deflate-raw"),async*lzma(r,e){let t=await Oe(r,4,"ZIP LZMA header"),n=await Oe(t.rest,te(t.head,2),"ZIP LZMA properties");yield*Hr(n.rest,n.head,e.size)},zstd:r=>We(r)},ha=new Uint8Array([31,139,8,0,0,0,0,0,0,0]),bn=class extends yt{async readHeader(){let e=await la(this.source),t=await e.read(e.centralDirectoryOffset,e.centralDirectorySize,"ZIP central directory"),n=[],s=0;for(let f=0;f<e.totalEntries;f++){if(s+wn>t.length)throw M("ZIP central directory record");if(T(t,s)!==oa)throw R("invalid central directory record");let c=s+wn+te(t,s+28)+te(t,s+30)+te(t,s+32);if(c>t.length)throw M("ZIP central directory record");n.push(new Xs(this,t,s,e)),s=c}let o=[...new Set(n.map(f=>f.localHeaderOffset))].sort((f,c)=>f-c),i=new Map(o.map((f,c)=>[f,o[c+1]??e.centralDirectoryOffset]));for(let f of n)f.entryEnd=i.get(f.localHeaderOffset);return{files:n}}},Xs=class extends ve{constructor(t,n,s,o){super();l(this,"size");l(this,"compressedSize");l(this,"localHeaderOffset");l(this,"diskStart");l(this,"aes");l(this,"entryEnd");l(this,"_reader");l(this,"_central");l(this,"_recordOffset");l(this,"_name");l(this,"_dataOffset",new Re);l(this,"_aesHeader",new Re);l(this,"_zstdSource",new Re);l(this,"_restartSource");this._reader=t,this._central=n,this._recordOffset=s;let i=this._extra;this.aes=pa(i);let f=this._uint32(20),c=this._uint32(24),a=this._uint16(34),h=this._uint32(42),u=js(i,ia);if(u){let d=0,x=()=>{let S=Ne(u,d);return d+=8,S};c===4294967295&&(c=x()),f===4294967295&&(f=x()),h===4294967295&&(h=x()),a===65535&&(a=T(u,d))}if(f===4294967295||c===4294967295||h===4294967295)throw new z("UNSUPPORTED_FORMAT","ZIP64 sizes exceed the supported range.");if(o.diskNumber===0&&a===0&&h+f>o.centralDirectoryOffset)throw R(`ZIP entry ${this.name} has data outside the archive data area`);this.size=c,this.compressedSize=f,this.localHeaderOffset=h,this.diskStart=a,this.entryEnd=o.centralDirectoryOffset}_uint16(t){return te(this._central,this._recordOffset+t)}_uint32(t){return T(this._central,this._recordOffset+t)}get flags(){return this._uint16(8)}get method(){return this.aes?.method??this._uint16(10)}get modTime(){return this._uint16(12)}get crc32(){return this._uint32(16)}get _nameEnd(){return this._recordOffset+wn+this._uint16(28)}get _extra(){return this._central.subarray(this._nameEnd,this._nameEnd+this._uint16(30))}get name(){return this._name??(this._name=we(this._central.subarray(this._recordOffset+wn,this._nameEnd)))}get lastModified(){return da(this._extra)??wr(this._uint16(14),this.modTime)}get compression(){return aa[this.method]??"unknown"}get encryption(){return this.aes?"aes":this.flags&64?"unknown":this.flags&1?"zipcrypto":void 0}get capabilities(){return{encryption:this.encryption,compression:this.compression}}get _unsupported(){if(this.diskStart!==0)return{code:"UNSUPPORTED_MULTIVOLUME",message:"Split ZIP archives are not supported."};if(this.encryption==="unknown")return{code:"UNSUPPORTED_ENCRYPTION",message:"ZIP PKWARE strong encryption is not supported."};if(!Xi[this.compression])return{code:"UNSUPPORTED_COMPRESSION",message:`ZIP compression method ${this.method} is not supported.`}}get _source(){return this._reader.source}async _seek(){return this.compression==="store"?this.encryption==="zipcrypto"?"restart":"byte":this._canHaveSeekTable?(await this._getZstdSource())?.seek??"restart":"restart"}get _canHaveSeekTable(){return this.compression==="zstd"&&!this.encryption}get _gzipChecksCrc(){return this.compression==="deflate"&&this.crc32!==0&&this._reader.options.integrity!==!1}async*_read(t,n){let s=t===0&&n===this.size;yield*xt(this._decode(t,n,s),{name:this.name,crc:this.crc32!==0&&!this._gzipChecksCrc?this.crc32:void 0,full:s,integrity:this._reader.options.integrity,weakPasswordCheck:this.encryption==="zipcrypto"})}async*_decode(t,n,s){if(this.compression==="store"&&!s&&this.encryption!=="zipcrypto"){yield*this._storedRange(t,n);return}if(!s&&this._canHaveSeekTable){let o=await this._getZstdSource();if(o){yield*W(o,t,n);return}}if(!s){this._restartSource??(this._restartSource=Tr(this.size,()=>this._decompress())),yield*W(this._restartSource,t,n);return}yield*Ze(this._decompress(),t,n,`ZIP entry ${this.name}`,!0)}_decompress(){return this._gzipChecksCrc?rt(this._gzipStream(),"gzip"):Xi[this.compression](this._compressedStream(),this)}async*_gzipStream(){yield ha,yield*this._compressedStream(),yield Gt(this.crc32),yield Gt(this.size)}async*_storedRange(t,n){if(!this.aes){let i=await this._getDataOffset();yield*W(this._source,i+t,i+n);return}let s=await this._getAesHeader(),o=new ar(s.keys.encryptionKey,t);for await(let i of W(this._source,s.cipherOffset+t,s.cipherOffset+n))yield o.process(i)}async*_dataStream(){if(this._dataOffset.promise){let i=await this._dataOffset.promise;return yield*W(this._source,i,i+this.compressedSize)}let t="ZIP local header",n=await Oe(W(this._source,this.localHeaderOffset,this.entryEnd),gn,t),s=Ki(n.head);this._dataOffset.set(this.localHeaderOffset+s);let o=await Oe(n.rest,s-gn,t);yield*Ze(o.rest,0,this.compressedSize,`ZIP entry ${this.name}`)}async*_compressedStream(){let{aes:t}=this;if(!t){yield*this.encryption==="zipcrypto"?this._zipCryptoStream():this._dataStream();return}let n=await Oe(this._dataStream(),Gs(t.strength)+2,"ZIP AES header"),s=await this._aesHeader.get(()=>this._parseAesHeader(n.head)),o=this._reader.options.integrity!==!1&&t.version===2?Qr.create(Ti,s.keys.authenticationKey):void 0,i=new ar(s.keys.encryptionKey),f=0,c=new Uint8Array(0);for await(let a of n.rest){let h=a.subarray(0,Math.max(0,s.cipherLength-f));f+=a.length,c=ce([c,a.subarray(h.length)]),h.length&&(o?.update(h),yield i.process(h))}if(o&&!lt(o.digest().subarray(0,10),c))throw new z("INTEGRITY_ERROR",`ZIP AES authentication failed for ${this.name}.`)}async*_zipCryptoStream(){let t=new yn(await this._reader.password.require(`The entry ${this.name} is encrypted.`)),n=await Oe(this._dataStream(),12,"ZIP crypto header"),s=this.flags&8?this.modTime>>>8:this.crc32>>>24;if(t.decrypt(n.head)[11]!==s)throw Vt(this.name);for await(let o of n.rest)yield t.decrypt(o)}_getDataOffset(){return this._dataOffset.get(()=>ua(this._source,this.localHeaderOffset))}_getZstdSource(){return this._zstdSource.get(async()=>{let t=await this._getDataOffset(),n=this._source.slice(t,t+this.compressedSize),s=await cn(n);if(!s)return;let o=an(n,s);if(o.size!==this.size)throw R("zstd seek table size does not match the ZIP entry size");return o})}_getAesHeader(){return this._aesHeader.get(async()=>{let t=await this._getDataOffset(),n=Gs(this.aes.strength)+2;return await this._parseAesHeader(await Le(this._source,t,n,"ZIP AES header"))})}async _parseAesHeader(t){let n=t.length-2,s=await this._reader.password.require(`The entry ${this.name} is encrypted.`),o=await Gi(s,t.subarray(0,n));if(!lt(o.passwordVerifier,t.subarray(n)))throw Vt(this.name);let i=this.compressedSize-t.length-10;if(i<0)throw R("invalid AES entry size");return{keys:o,cipherOffset:await this._getDataOffset()+t.length,cipherLength:i}}};async function ua(r,e){return e+Ki(await Le(r,e,gn,"ZIP local header"))}function Ki(r){if(T(r,0)!==Ks)throw R("invalid local file header");return gn+te(r,26)+te(r,28)}async function la(r){if(r.size<mn)throw R("ZIP file is too short");let e=r.size-Math.min(r.size,mn+65535),t=await Sr(r,e,r.size-e),n=await t(e,r.size-e,"ZIP end of central directory"),s=-1;for(let a=n.length-mn;a>=0;a--)if(T(n,a)===En){s=a;break}if(s<0)throw M("ZIP end of central directory");if(s+mn+te(n,s+20)>n.length)throw R("invalid ZIP comment length");let o=te(n,s+10),i=T(n,s+12),f=T(n,s+16),c=te(n,s+4);if(o===65535||i===4294967295||f===4294967295||c===65535){let a=await t(e+s-20,20,"ZIP64 locator");if(T(a,0)!==sa)throw R("ZIP64 locator not found");let h=await t(Ne(a,8),56,"ZIP64 end of central directory");if(T(h,0)!==na)throw R("ZIP64 end of central directory not found");o=Ne(h,32),i=Ne(h,40),f=Ne(h,48),c=T(h,16)}if(f+i>r.size)throw M("ZIP central directory");return{totalEntries:o,centralDirectorySize:i,centralDirectoryOffset:f,diskNumber:c,read:t}}function js(r,e){let t=0;for(;t+4<=r.length;){let n=t+4,s=n+te(r,t+2);if(s>r.length)return;if(te(r,t)===e)return r.subarray(n,s);t=s}}function da(r){let e=js(r,ca);if(!(!e||e.length<5||(e[0]&1)===0))return(T(e,1)|0)*1e3}function pa(r){let e=js(r,fa);if(!(!e||e.length<7))return{version:te(e,0),strength:e[4],method:te(e,5)}}var xa=[40,181,47,253],ya=[31,139],ma=[[77,90],[127,69,76,70]],wa=2*1024*1024;async function qi(r,e={}){let t=no(r),n=await t.read(0,512),s=await ji(t,n);if(!s){let i=await ga(t,n);i&&(t=i,n=await t.read(0,512),s=await ji(t,n))}if(e.format&&s&&e.format!==s)throw new z("FORMAT_MISMATCH",`The archive is ${s}, but the caller requested ${e.format}.`);let o=e.format??s;if(!o)throw new z("UNSUPPORTED_FORMAT","The archive format is not recognized.");return new Er(o,await ba(o,ro(t,n),e,n))}async function ji(r,e){if(e.length>=4&&T(e,0)===Ks||e.length>=22&&T(e,0)===En)return"zip";if(ie(e,Xr)||ie(e,en))return"rar";if(ie(e,fn))return"7z";if(ie(e,xa))return"tar.zst";if(ie(e,ya))return"tar.gz";if(ie(e,Mo))return"tar.xz";if(sr(e)||Ii(e))return"tar";if(r.size>=22&&T(await r.read(r.size-22,r.size),0)===En)return"zip"}async function ga(r,e){if(!ma.some(n=>ie(e,n)))return;let t=await r.read(0,wa);for(let n=1;n+32<=t.length;n++){if(t[n]!==82&&t[n]!==55)continue;let s=t.subarray(n,n+32);if(ie(s,Xr)||ie(s,en)||ie(s,fn)&&br(s))return r.slice(n,r.size)}}async function ba(r,e,t,n){switch(r){case"zip":return new bn(e,t);case"tar":return new _t(e);case"tar.zst":case"tar.gz":case"tar.xz":return await Li(r,e);case"7z":return await nn.open(e,t);case"rar":if(ie(n,en))return await Wr.open(e,t);if(ie(n,Xr))return await Gr.open(e,t);throw new z("UNSUPPORTED_FORMAT","The RAR signature is invalid.")}}function Ea(r){return r.arrayBuffer?r.arrayBuffer():new Promise((e,t)=>{let n=new FileReader;n.addEventListener("loadend",()=>{e(n.result)}),n.addEventListener("error",t),n.readAsArrayBuffer(r)})}function Qs(r){return typeof SharedArrayBuffer<"u"&&r instanceof SharedArrayBuffer}typeof process<"u"&&process.versions&&typeof process.versions.node<"u"&&typeof process.versions.electron>"u";var ur=class{constructor(e){l(this,"typedArray");this.typedArray=e instanceof ArrayBuffer||Qs(e)?new Uint8Array(e):new Uint8Array(e.buffer,e.byteOffset,e.byteLength)}async getLength(){return this.typedArray.byteLength}async read(e,t){return new Uint8Array(this.typedArray.buffer,this.typedArray.byteOffset+e,t)}},On=class{constructor(e){l(this,"blob");this.blob=e}async getLength(){return this.blob.size}async read(e,t){let n=this.blob.slice(e,e+t),s=await Ea(n);return new Uint8Array(s)}async sliceAsBlob(e,t,n=""){return this.blob.slice(e,e+t,n)}};var j,In,hr,le,at;function ef(){let r=In.buffer;hr=new Int8Array(r),le=new Uint8Array(r),at=new Uint32Array(r)}function zn(r){let e=r-24;return{excPtr:r,ptr:e,setType(t){at[e+4>>2]=t},getType(){return at[e+4>>2]},setCaught(t){hr[e+12]=t?1:0},getCaught(){return hr[e+12]!==0},setRethrown(t){hr[e+13]=t?1:0},getRethrown(){return hr[e+13]!==0},init(t,n){this.setAdjustedPtr(0),this.setType(t),at[e+8>>2]=n},setAdjustedPtr(t){at[e+16>>2]=t},getAdjustedPtr(){return at[e+16>>2]},getExceptionPtr(){if(j.__cxa_is_pointer_type(this.getType()))return at[r>>2];let t=this.getAdjustedPtr();return t!==0?t:r}}}var tf=[],ht=0;function Aa(r){let e=zn(r);return e.getCaught()||e.setCaught(!0),e.setRethrown(!1),tf.push(e),j.__cxa_increment_exception_refcount(e.excPtr),e.getExceptionPtr()}function Sa(){j.setThrew(0,0);let r=tf.pop();j.__cxa_decrement_exception_refcount(r.excPtr),ht=0}function Oa(r){return zn(r).getExceptionPtr()}function Ia(r,e,t){throw zn(r).init(e,t),ht=r,ht}function La(r){throw ht||(ht=r),ht}function qs(r){let e=ht;if(!e)return j.setTempRet0(0),0;let t=zn(e);t.setAdjustedPtr(e);let n=t.getType();if(!n)return j.setTempRet0(0),e;for(let s=0;s<r.length;s++){let o=r[s];if(o===0||o===n)break;if(j.__cxa_can_catch(o,n,t.ptr+16))return j.setTempRet0(o),e}return j.setTempRet0(n),e}function Ta(r,e,t){le.copyWithin(r,e,e+t)}function za(r){let e=le.length;r>>>=0;let t=2147483648;if(r>t)return!1;let n=(s,o)=>s+(o-s%o)%o;for(let s=1;s<=4;s*=2){let o=e*(1+.2/s);o=Math.min(o,r+100663296);let f=(Math.min(t,n(Math.max(r,o),65536))-In.buffer.byteLength+65535)/65536;try{return In.grow(f),ef(),!0}catch{}}return!1}var rf,An=[];function Ve(r){let e=An[r];return e||(r>=An.length&&(An.length=r+1),An[r]=e=rf.get(r)),e}function Fe(r){let e=j.stackSave();try{return r()}catch(t){if(j.stackRestore(e),t!==t+0)throw t;j.setThrew(1,0);return}}var Ra=new TextDecoder("utf8");function ka(r){if(!r)return"";let e=r;for(;le[e];)e++;return Ra.decode(le.subarray(r,e))}function va(r){let e=0;for(let t=0;t<r.length;++t){let n=r.charCodeAt(t);n<=127?e++:n<=2047?e+=2:n>=55296&&n<=57343?(e+=4,++t):e+=3}return e}function _a(r,e,t){let n=e,s=n+t-1;for(let o=0;o<r.length;++o){let i=r.charCodeAt(o);if(i>=55296&&i<=57343&&(i=65536+((i&1023)<<10)|r.charCodeAt(++o)&1023),i<=127){if(n>=s)break;le[n++]=i}else if(i<=2047){if(n+1>=s)break;le[n++]=192|i>>6,le[n++]=128|i&63}else if(i<=65535){if(n+2>=s)break;le[n++]=224|i>>12,le[n++]=128|i>>6&63,le[n++]=128|i&63}else{if(n+3>=s)break;le[n++]=240|i>>18,le[n++]=128|i>>12&63,le[n++]=128|i>>6&63,le[n++]=128|i&63}}le[n]=0}function Ua(r,e,t){let n=j[r];return e!=="string"&&(!t||t.every(s=>s==="number"||s==="boolean"))?n:function(...s){let o=j.stackSave();try{let i=[];for(let c=0;c<s.length;c++)if(t&&t[c]==="string"){let a=s[c],h=va(a)+1,u=j.stackAlloc(h);_a(a,u,h),i[c]=u}else i[c]=s[c];let f=n(...i);return e==="string"?ka(f):f}finally{j.stackRestore(o)}}}async function Da(r){let e=r,t={env:{__cxa_begin_catch:Aa,__cxa_end_catch:Sa,__cxa_find_matching_catch_2:()=>qs([]),__cxa_find_matching_catch_3:s=>qs([s]),__cxa_find_matching_catch_5:(s,o,i)=>qs([s,o,i]),__cxa_get_exception_ptr:Oa,__cxa_throw:Ia,__resumeException:La,abort:()=>{throw new WebAssembly.RuntimeError("abort")},emscripten_memcpy_js:Ta,emscripten_resize_heap:za,invoke_ii:(s,o)=>Fe(()=>Ve(s)(o)),invoke_iii:(s,o,i)=>Fe(()=>Ve(s)(o,i)),invoke_iiii:(s,o,i,f)=>Fe(()=>Ve(s)(o,i,f)),invoke_iiiii:(s,o,i,f,c)=>Fe(()=>Ve(s)(o,i,f,c)),invoke_v:s=>Fe(()=>Ve(s)()),invoke_vi:(s,o)=>Fe(()=>Ve(s)(o)),invoke_vii:(s,o,i)=>Fe(()=>Ve(s)(o,i)),invoke_viii:(s,o,i,f)=>Fe(()=>Ve(s)(o,i,f)),invoke_viiii:(s,o,i,f,c)=>Fe(()=>Ve(s)(o,i,f,c)),invoke_viji:(s,o,i,f,c)=>Fe(()=>j.dynCall_viji(s,o,i,f,c)),llvm_eh_typeid_for:s=>s},wasi_snapshot_preview1:{}},{instance:n}=await WebAssembly.instantiate(e.wasmBinary,t);return j=n.exports,In=j.memory,rf=j.__indirect_function_table,ef(),e._rar_alloc_context=j.rar_alloc_context,e._rar_free_context=j.rar_free_context,e._rar_decompress=j.rar_decompress,e._malloc=j.malloc,e._free=j.free,Object.defineProperty(e,"HEAPU8",{configurable:!0,enumerable:!0,get:()=>le}),e.cwrap=Ua,j.__wasm_call_ctors(),e}var Ma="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";async function Pa(){let r=Uint8Array.from(atob(Ma),n=>n.charCodeAt(0)),e=new DecompressionStream("gzip"),t=new Blob([r]).stream().pipeThrough(e);return await new Response(t).arrayBuffer()}var Sn=null,Pt=null;async function Fa(){let r=await Pa(),e=await Da({wasmBinary:r});return{allocContext:e.cwrap("rar_alloc_context","number",[]),freeContext:e.cwrap("rar_free_context","void",["number"]),decompress:e.cwrap("rar_decompress","number",["number","number","number","number","number","number","number","number","number"]),malloc:e._malloc,free:e._free,heap:()=>e.HEAPU8}}async function nf(){return Sn||Pt||(Pt=Fa().then(r=>(Sn=r,Pt=null,r)),Pt)}function Js(r){return r.method===0||r.method===48}function Ba(r,e){let t=r.malloc(e.byteLength);if(!t)throw new Error("WASM malloc failed");return r.heap().set(e,t),t}async function sf(r,e,t,n,s,o){let i=Ba(r,t),f=r.malloc(n.uncompressedSize);if(!f)throw r.free(i),new Error("WASM malloc failed for output buffer");try{let c=r.decompress(e,n.unpVer,n.winSize,i,t.byteLength,f,n.uncompressedSize,s?1:0,o?1:0);if(c!==0)throw new Error(`WASM decompression failed (code ${c})`);let a=new Uint8Array(n.uncompressedSize);return a.set(r.heap().subarray(f,f+n.uncompressedSize)),a.buffer}finally{r.free(i),r.free(f)}}async function Yi(r,e){if(e.encrypted)throw new Error(`encrypted entries are not supported: "${e.name}"`);if(e.isDirectory)return new ArrayBuffer(0);let t=await r.read(e.dataOffset,e.compressedSize);if(Js(e))return t.buffer.slice(t.byteOffset,t.byteOffset+t.byteLength);let n=await nf(),s=n.allocContext();try{return await sf(n,s,t,e,!1,!0)}finally{n.freeContext(s)}}async function Ca(r,e){if(e.length===0)return[];let t=new Array(e.length).fill(null),n=e.some(i=>!i.isDirectory&&!Js(i)),s=null,o=null;n&&(s=await nf(),o=s.allocContext());try{let i=!0;for(let f=0;f<e.length;f++){let c=e[f];if(c.isDirectory||c.compressedSize===0){c.isDirectory||(t[f]=new Blob([]));continue}if(c.encrypted)throw new Error(`encrypted entries are not supported: "${c.name}"`);let a=await r.read(c.dataOffset,c.compressedSize),h;Js(c)?h=a.buffer.slice(a.byteOffset,a.byteOffset+a.byteLength):(h=await sf(s,o,a,c,!0,i),i=!1),t[f]=new Blob([h])}}finally{o!==null&&s.freeContext(o)}return t}function Ha(){Sn=null,Pt=null}var Na=114,Za=115,Qi=116,Va=122,Ji=123,Ga=1,Xa=8,Ka=128,ja=4,qa=16,Wi=224,Ya=224,Qa=256,Ja=512,Wa=32768,$a=1,eh=2,th=3,rh=4,$i=5,nh=1,sh=2,oh=8,ih=16,fh=1,ch=4,ah=1,hh=2,uh=4,lh=8,dh=64,ph=7,xh=7;function Ys(r,e){return(r[e]|r[e+1]<<8)>>>0}function Ge(r,e){return r[e]+r[e+1]*256+r[e+2]*65536+r[e+3]*16777216>>>0}function yh(r,e){let t=0,n=1,s=0;for(let o=0;o<8;o++){if(e+o>=r.length)throw new Error("unexpected end reading vint");let i=r[e+o];if(t+=(i&127)*n,n*=128,s++,(i&128)===0)break}return{value:t,bytesRead:s}}var Ln=new TextDecoder("utf-8");function mh(r,e){if(!(e&Ja))return Ln.decode(r);let t=0;for(;t<r.length&&r[t]!==0;)t++;let n=r.slice(0,t),s=r.slice(t+1);if(s.length===0)return Ln.decode(n);let o=0,i=0,f=[],c=s[o++],a=0,h=0;for(;o<s.length;){h===0&&(a=s[o++],h=8);let u=a>>>6;switch(a=a<<2&255,h-=2,u){case 0:o<s.length&&(f[i++]=s[o++]);break;case 1:o<s.length&&(f[i++]=s[o++]|c<<8);break;case 2:o+1<s.length&&(f[i++]=s[o]|s[o+1]<<8,o+=2);break;case 3:{if(o>=s.length)break;let d=s[o++];if(d&128){if(o>=s.length)break;let x=s[o++];for(d=(d&127)+2;d>0&&i<t;d--,i++)f[i]=n[i]+x&255|c<<8}else for(d+=2;d>0&&i<t;d--,i++)f[i]=n[i];break}}}return String.fromCharCode(...f)}function wh(r){let e=r&65535,t=r>>>16&65535,n=t&31,s=(t>>>5&15)-1,o=(t>>>9&127)+1980,i=(e&31)*2,f=e>>>5&63,c=e>>>11&31;return new Date(o,s,n,c,f,i)}async function gh(r,e){let t=7,n=!1,s=!1,o=[];for(;t<e&&!(t+7>e);){let i=await r.read(t,Math.min(7,e-t));if(i.length<7)break;let f=i[2],c=Ys(i,3),a=Ys(i,5);if(a<7)throw new Error(`corrupt RAR4: block header too small (${a}) at offset ${t}`);if(t+a>e)throw new Error("corrupt RAR4: block header extends past end of file");let h=await r.read(t,a),u=0;switch(f){case Na:break;case Za:{if(c&Ka)throw new Error("encrypted RAR archives are not supported");n=(c&Xa)!==0,s=(c&Ga)!==0;break}case Qi:case Va:{if(a<32)throw new Error(`corrupt RAR4: file header too small (${a})`);let d=Ge(h,7),x=Ge(h,11),S=Ge(h,16),E=Ge(h,20),k=h[24],D=h[25],v=Ys(h,26),H=Ge(h,28),oe=32;if((c&Qa)!==0){if(a<40)throw new Error("corrupt RAR4: LHD_LARGE but header too small");let ee=Ge(h,32),J=Ge(h,36);d=d+ee*4294967296,x=x===4294967295&&J===4294967295?-1:x+J*4294967296,oe=40}if(a<oe+v)throw new Error("corrupt RAR4: header too small for filename");let A=h.slice(oe,oe+v),N=mh(A,c).replace(/\\/g,"/"),Q=(c&Wi)===Ya||k<20&&(H&16)!==0;Q&&!N.endsWith("/")&&(N+="/");let $=(c&ja)!==0,Z=(c&qa)!==0||n&&k<20;f===Qi&&o.push({name:N,nameBytes:A,uncompressedSize:x,compressedSize:d,method:D,unpVer:k,winSize:Q?0:65536<<((c&Wi)>>>5),dataOffset:t+a,isDirectory:Q,encrypted:$,isSolid:Z,crc32:S,mtime:wh(E),comment:null,commentBytes:null,format:4}),u=d;break}case Ji:t=e;break;default:c&Wa&&a>=11&&(u=Ge(h,7));break}if(f===Ji)break;t+=a+u}return{isSolid:n,isVolume:s,rawEntries:o}}async function bh(r,e){let t=8,n=!1,s=!1,o=[];for(;t<e&&!(t+7>e);){let i=await r.read(t,Math.min(7,e-t));if(i.length<7)break;let f=0,c=1,a=0;for(let A=0;A<3;A++){let N=i[4+A];if(f+=(N&127)*c,c*=128,a++,(N&128)===0)break}if(f===0)throw new Error("corrupt RAR5: zero block size");let h=4+a+f;if(h>2*1024*1024+7)throw new Error(`corrupt RAR5: header too large (${h})`);let u=Math.min(3-a,f),d=4+a,x;if(u>=f)x=i.slice(d,d+f);else{x=new Uint8Array(f),x.set(i.slice(d,d+u));let A=await r.read(t+4+a+u,f-u);x.set(A,u)}let S=0,E=()=>{let A=yh(x,S);return S+=A.bytesRead,A.value},k=()=>{let A=Ge(x,S);return S+=4,A},D=A=>{let N=x.slice(S,S+A);return S+=A,N},v=E(),H=E();H&nh&&E();let oe=H&sh?E():0,q=t+h;switch(v){case rh:throw new Error("encrypted RAR5 archives are not supported");case $a:{let A=E();n=(A&ch)!==0,s=(A&fh)!==0;break}case eh:{let A=E(),N=E();E();let Q=null;A&hh&&(Q=new Date(k()*1e3));let $=0;A&uh&&($=k());let Z=E(),ee=Z>>>ph&xh,J=(Z&dh)!==0,L=(Z&63)===0?50:70;E();let I=E(),U=D(I),ae=Ln.decode(U).replace(/\\/g,"/"),he=(A&ah)!==0,de=(A&lh)!==0;he&&!ae.endsWith("/")&&(ae+="/");let Be=(H&oh)!==0,Ke=(H&ih)!==0,Ce=Z>>>10&15,je=he?0:131072<<Ce;o.push({name:ae,nameBytes:U,uncompressedSize:de?-1:N,compressedSize:oe,method:ee,unpVer:L,winSize:je,dataOffset:q,isDirectory:he,encrypted:!1,isSolid:J||n,crc32:$,mtime:Q||new Date(0),comment:null,commentBytes:null,format:5,splitBefore:Be,splitAfter:Ke});break}case th:break;case $i:t=e;break}if(v===$i)break;t+=h+oe}return{isSolid:n,isVolume:s,rawEntries:o}}async function Eh(r){let e=await r.read(0,8);if(e[0]===82&&e[1]===97&&e[2]===114&&e[3]===33&&e[4]===26&&e[5]===7&&e[6]===1&&e[7]===0)return 5;if(e[0]===82&&e[1]===97&&e[2]===114&&e[3]===33&&e[4]===26&&e[5]===7&&e[6]===0)return 4;throw new Error("not a RAR archive (unrecognised signature)")}var lr,Ws=class{constructor(){l(this,"comment",null);l(this,"commentBytes",null);Ct(this,lr,[])}_trackBlob(e){ze(this,lr).push(e)}dispose(){Ht(this,lr,[])}[Symbol.dispose](){this.dispose()}};lr=new WeakMap;var Ft,Bt,Xe,Tn=class{constructor(e,t,n){l(this,"name");l(this,"nameBytes");l(this,"size");l(this,"compressedSize");l(this,"comment");l(this,"commentBytes");l(this,"lastModDate");l(this,"isDirectory");l(this,"encrypted");Ct(this,Ft);Ct(this,Bt);Ct(this,Xe);Ht(this,Ft,e),Ht(this,Bt,t),Ht(this,Xe,n),this.name=t.name,this.nameBytes=t.nameBytes,this.size=t.uncompressedSize,this.compressedSize=t.compressedSize,this.comment=t.comment,this.commentBytes=t.commentBytes,this.lastModDate=t.mtime,this.isDirectory=t.isDirectory,this.encrypted=t.encrypted}async arrayBuffer(){return ze(this,Xe)?ze(this,Xe).arrayBuffer():Yi(ze(this,Ft),ze(this,Bt))}async blob(e="application/octet-stream"){if(ze(this,Xe))return e==="application/octet-stream"?ze(this,Xe):new Blob([ze(this,Xe)],{type:e});let t=await Yi(ze(this,Ft),ze(this,Bt));return new Blob([t],{type:e})}async text(){let e=await this.arrayBuffer();return Ln.decode(new Uint8Array(e))}async json(){return JSON.parse(await this.text())}};Ft=new WeakMap,Bt=new WeakMap,Xe=new WeakMap;async function Ah(r){if(typeof Blob<"u"&&r instanceof Blob)return new On(r);if(r instanceof ArrayBuffer)return new ur(r);if(Qs(r))return new ur(r);if(typeof r=="object"&&r!==null&&"buffer"in r&&(Qs(r.buffer)||r.buffer instanceof ArrayBuffer))return new ur(r);if(typeof r=="string"){let e=await fetch(r);if(!e.ok)throw new Error(`failed http request ${r}, status: ${e.status}: ${e.statusText}`);return new On(await e.blob())}if(typeof r=="object"&&r!==null&&"getLength"in r&&typeof r.getLength=="function"&&"read"in r&&typeof r.read=="function")return r;throw new Error("unsupported source type")}async function of(r){let e=await Ah(r),t=await e.getLength();if(t>Number.MAX_SAFE_INTEGER)throw new Error(`file too large (${t} bytes)`);let n=await Eh(e),{isSolid:s,isVolume:o,rawEntries:i}=n===5?await bh(e,t):await gh(e,t);if(o)throw new Error("multi-volume RAR archives are not supported");let f=new Ws,c;if(s){let a=await Ca(e,i);c=i.map((h,u)=>{let d=a[u];return d&&f._trackBlob(d),new Tn(e,h,d)})}else c=i.map(a=>new Tn(e,a,null));return{rar:f,entries:c}}function ff(){Ha()}return If(Sh);})();
/*! Bundled license information:

lzma1/lib/index.js:
  (**
   * @license
   * Copyright Filip Seman
   * SPDX-License-Identifier: MIT OR Apache-2.0
   *)

@noble/ciphers/utils.js:
  (*! noble-ciphers - MIT License (c) 2023 Paul Miller (paulmillr.com) *)
*/
  // __DD_PREVIEW_LIBS_END__

  // ==========================================================================
  // 运行时：网络层
  // ==========================================================================

  function pageRequest(url, options = {}) {
    const timeout = options.timeout ?? LIMITS.requestTimeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const headers = {};
    for (const [key, value] of Object.entries(options.headers || {})) {
      const cleaned = sanitizeHeaderValue(value);
      if (cleaned) headers[key] = cleaned;
    }
    const init = {
      method: options.method || 'GET',
      headers,
      credentials: 'include',
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal
    };
    if (options.body !== undefined) init.body = options.body;
    return fetch(url, init)
      .then(async (response) => {
        const text = await response.text();
        return { status: response.status, text, url: response.url };
      })
      .catch((error) => {
        if (error && error.name === 'AbortError') {
          throw new AppError('请求超时，请检查网络后重试。', { cause: error });
        }
        throw new AppError('网络请求失败，请检查网络后重试。', { cause: error });
      })
      .finally(() => clearTimeout(timer));
  }

  function gmRequest(url, options = {}) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest !== 'function') {
        reject(new AppError('当前脚本管理器不支持 GM_xmlhttpRequest。'));
        return;
      }
      const timeout = options.timeout ?? LIMITS.requestTimeoutMs;
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      try {
        GM_xmlhttpRequest({
          method: options.method || 'GET',
          url,
          headers: options.headers || {},
          data: options.body,
          timeout,
          onload: (response) => {
            if (!response || (Number(response.status) === 0 && !response.responseText)) {
              finish(reject, new AppError('脚本管理器的网络请求失败，请检查网络或 @connect 权限。'));
              return;
            }
            finish(resolve, {
              status: Number(response.status) || 0,
              text: response.responseText || '',
              url: response.finalUrl || url
            });
          },
          onerror: () => finish(reject, new AppError('脚本管理器的网络请求失败，请检查网络或 @connect 权限。')),
          ontimeout: () => finish(reject, new AppError('网络请求超时，请检查网络后重试。')),
          onabort: () => finish(reject, new AppError('网络请求已取消。'))
        });
      } catch (error) {
        finish(reject, new AppError('无法发起网络请求：' + (error && error.message ? error.message : '未知错误'), { cause: error }));
      }
    });
  }

  function parseApiJson(response, label) {
    const text = stripBom(response && response.text);
    if (!text) {
      throw new AppError(label + '接口返回了空内容（HTTP ' + ((response && response.status) || '?') + '），请刷新页面后重试。');
    }
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new AppError(label + '接口返回了异常内容（HTTP ' + ((response && response.status) || '?') + '），请刷新页面后重试。', {
        cause: error
      });
    }
  }

  async function quarkRequestJson({ url, method = 'GET', body }) {
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    const headers = {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      'User-Agent': QUARK_CLIENT_UA
    };
    let response = null;
    let firstError = null;
    try {
      response = await gmRequest(url, { method, headers, body: serialized });
    } catch (error) {
      firstError = error;
    }
    if (!response) {
      try {
        response = await pageRequest(url, {
          method,
          headers: { Accept: headers.Accept, 'Content-Type': headers['Content-Type'] },
          body: serialized
        });
      } catch (error) {
        throw firstError || error;
      }
    }
    return parseApiJson(response, '夸克网盘');
  }

  async function baiduRequestJson({ url, method = 'GET', headers = {}, body }) {
    let response = null;
    let firstError = null;
    try {
      response = await pageRequest(url, { method, headers, body });
    } catch (error) {
      firstError = error;
    }
    if (!response) {
      try {
        response = await gmRequest(url, { method, headers, body });
      } catch (error) {
        throw firstError || error;
      }
    }
    return parseApiJson(response, '百度网盘');
  }

  async function fetchBaiduList(options) {
    const url = buildBaiduListUrl(options);
    const response = await baiduRequestJson({
      url,
      headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json, text/plain, */*' }
    });
    return response;
  }

  async function fetchBaiduTemplateVars(fields, { bdstoken = '', logid = '' } = {}) {
    const url = buildBaiduTemplateVariableUrl({ fields, bdstoken, logid });
    try {
      const response = await baiduRequestJson({
        url,
        headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json, text/plain, */*' }
      });
      return parseBaiduTemplateVars(response);
    } catch {
      return {};
    }
  }

  // ==========================================================================
  // 运行时：页面状态与 Cookie
  // ==========================================================================

  function getPageWindow() {
    try {
      if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow;
    } catch {
      // 某些脚本管理器不允许访问 unsafeWindow。
    }
    return window;
  }

  function firstNonEmpty(...values) {
    for (const value of values) {
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return '';
  }

  function documentCookieValue(name) {
    try {
      const prefix = String(name) + '=';
      for (const part of String(document.cookie || '').split(';')) {
        const trimmed = part.trim();
        if (trimmed.startsWith(prefix)) return trimmed.slice(prefix.length);
      }
    } catch {
      // ignore
    }
    return '';
  }

  function readBaiduPageState() {
    const win = getPageWindow();
    let locals = {};
    try {
      const element = document.getElementById('locals-data');
      if (element) {
        const parsed = JSON.parse(stripBom(element.textContent || ''));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) locals = parsed;
      }
    } catch {
      // 页面结构变化时继续尝试全局对象。
    }
    if (!locals || !Object.keys(locals).length) {
      try {
        const globalLocals = win.__DISK_SHARE_V2_LOCALS__;
        if (globalLocals && typeof globalLocals === 'object' && !Array.isArray(globalLocals)) {
          locals = { ...globalLocals };
        }
      } catch {
        // ignore
      }
    }
    // 旧版分享页会暴露 locals.dump()，仅在关键字段缺失时使用。
    if (!locals.shareid && !locals.shareId) {
      try {
        const getter = win.locals;
        if (getter && typeof getter.dump === 'function') {
          const dumped = getter.dump();
          if (dumped && typeof dumped === 'object') {
            for (const key of ['shareid', 'share_uk', 'bdstoken', 'sekey', 'currentSekey', 'jsToken', 'sign', 'timestamp']) {
              const value = dumped[key];
              if (value !== undefined && value !== null) locals[key] = value.value !== undefined ? value.value : value;
            }
          }
        }
      } catch {
        // ignore
      }
    }
    let yun = {};
    try {
      if (win.yunData && typeof win.yunData === 'object') yun = win.yunData;
    } catch {
      // ignore
    }
    const fileList = Array.isArray(locals.file_list)
      ? locals.file_list
      : Array.isArray(locals.fileList)
        ? locals.fileList
        : [];
    const loginRaw = firstNonEmpty(locals.loginstate, locals.loginState, yun.loginstate, yun.LOGINSTATE);
    const loginNumber = loginRaw === '' ? null : Number(loginRaw);
    const shareId = firstNonEmpty(locals.shareid, locals.shareId, yun.shareid, yun.SHAREID, yun.shareId);
    const shareUk = firstNonEmpty(locals.share_uk, locals.shareUk, yun.share_uk, yun.SHARE_UK);
    const uk = firstNonEmpty(locals.uk, yun.uk, yun.UK);
    const bdstoken = firstNonEmpty(locals.bdstoken, yun.bdstoken);
    const jsToken = firstNonEmpty(locals.jsToken, win.jsToken, yun.jsToken);
    const sign = firstNonEmpty(locals.sign, yun.PAGESIGN);
    const timestamp = firstNonEmpty(locals.timestamp, yun.PAGETIMESTAMP);
    const sekey = firstNonEmpty(
      locals.currentSekey,
      locals.sekey,
      win.currentSekey,
      documentCookieValue('BDCLND')
    );
    return {
      shareId: String(shareId || ''),
      shareUk: String(shareUk || ''),
      uk: String(uk || ''),
      bdstoken: String(bdstoken || ''),
      jsToken: String(jsToken || ''),
      sekey: String(sekey || ''),
      sign: String(sign || ''),
      timestamp: String(timestamp || ''),
      loginState: Number.isFinite(loginNumber) ? loginNumber : null,
      fileList,
      locals,
      yunData: yun
    };
  }

  function setBaiduSekeyCookie(randsk) {
    if (!randsk) return;
    try {
      document.cookie = 'BDCLND=' + randsk + '; path=/';
    } catch {
      // ignore
    }
  }

  function getCookieListApi() {
    try {
      if (typeof GM_cookie !== 'undefined' && GM_cookie && typeof GM_cookie.list === 'function') {
        return GM_cookie.list.bind(GM_cookie);
      }
    } catch {
      // ignore
    }
    try {
      if (typeof GM !== 'undefined' && GM && GM.cookie && typeof GM.cookie.list === 'function') {
        return GM.cookie.list.bind(GM.cookie);
      }
    } catch {
      // ignore
    }
    return null;
  }

  function gmCookieList(details) {
    return new Promise((resolve) => {
      let finished = false;
      const finish = (value) => {
        if (finished) return;
        finished = true;
        resolve(Array.isArray(value) ? value : []);
      };
      const listCookies = getCookieListApi();
      if (!listCookies) {
        finish([]);
        return;
      }
      const timer = setTimeout(() => finish([]), 2500);
      const accept = (cookies, error) => {
        if (error || !Array.isArray(cookies)) return;
        clearTimeout(timer);
        finish(cookies);
      };
      try {
        const maybePromise = listCookies(details || {}, accept);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then((cookies) => accept(cookies, null)).catch(() => {});
        }
      } catch {
        clearTimeout(timer);
        finish([]);
      }
    });
  }

  function cookieQueriesFor(platform) {
    const pageUrl = (() => {
      try {
        return String(location.href || '').split('#')[0];
      } catch {
        return '';
      }
    })();
    if (platform === 'quark') {
      return [
        pageUrl ? { url: pageUrl, partitionKey: {} } : null,
        { url: 'https://pan.quark.cn/', partitionKey: {} },
        { url: 'https://drive-pc.quark.cn/', partitionKey: {} },
        { name: '__puus', partitionKey: {} },
        { name: '__puus' },
        { partitionKey: {} }
      ].filter(Boolean);
    }
    return [
      pageUrl ? { url: pageUrl, partitionKey: {} } : null,
      { url: 'https://pan.baidu.com/', partitionKey: {} },
      { name: 'BDUSS', partitionKey: {} },
      { name: 'BDUSS' },
      { name: 'BDUSS_BFESS', partitionKey: {} },
      { name: 'BDUSS_BFESS' },
      { domain: '.baidu.com', partitionKey: {} },
      { domain: '.baidu.com', name: 'BDUSS' },
      { partitionKey: {} }
    ].filter(Boolean);
  }

  function readDocumentCookieHeader() {
    try {
      return String(document.cookie || '');
    } catch {
      return '';
    }
  }

  async function collectCookieHeader(platform) {
    const collected = [];
    let usedGm = false;
    for (const details of cookieQueriesFor(platform)) {
      const list = await gmCookieList(details);
      if (!list.length) continue;
      usedGm = true;
      collected.push(...list);
      const merged = platform === 'baidu'
        ? ensureBaiduSessionCookie(mergeCookieHeaders(cookiesToHeader(collected), readDocumentCookieHeader()))
        : mergeCookieHeaders(cookiesToHeader(collected), readDocumentCookieHeader());
      if (hasRequiredSessionCookie(platform, merged) && collected.length > 1) break;
    }
    const header = platform === 'baidu'
      ? ensureBaiduSessionCookie(mergeCookieHeaders(cookiesToHeader(collected), readDocumentCookieHeader()))
      : mergeCookieHeaders(cookiesToHeader(collected), readDocumentCookieHeader());
    if (header) return { header, source: usedGm ? 'gm' : 'document' };
    return { header: '', source: 'none' };
  }

  function credentialWarningFor(platform, cookieHeader, context) {
    if (platform === 'quark' && !getCookieValue(cookieHeader, '__puus')) {
      return '未读取到夸克的关键 Cookie（__puus）。下载直链可能返回 401/403；请使用支持 GM_cookie 的脚本管理器，或在下载器中手动补全 Cookie。';
    }
    if (platform === 'baidu' && !hasRequiredSessionCookie('baidu', cookieHeader)) {
      const loggedIn = context && (context.authenticated === true || context.loginState === 1);
      if (loggedIn) {
        return '未能读取 HttpOnly 的 BDUSS：浏览器解析和大文件转存会沿用当前登录态，通常不受影响；但复制的 cURL / aria2c 可能缺少登录 Cookie，请使用 Tampermonkey Beta，或在下载器里手动补全 Cookie。';
      }
      return '未读取到百度的关键 Cookie（BDUSS）。下载直链可能返回 403；请使用支持 GM_cookie 的脚本管理器，或在下载器中手动补全 Cookie。';
    }
    return '';
  }

  // ==========================================================================
  // 运行时：扫描分享
  // ==========================================================================

  function lastPathSegment(value) {
    const parts = String(value || '').split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  function joinRemotePath(parentDir, name) {
    const base = parentDir && parentDir !== '/' ? String(parentDir).replace(/\/+$/, '') : '';
    return base + '/' + String(name || '');
  }

  async function scanQuarkShare(link, passcode, onProgress) {
    const tokenJson = await quarkRequestJson({
      url: buildQuarkTokenUrl(),
      method: 'POST',
      body: buildQuarkTokenBody(link.pwdId, passcode)
    });
    if (Number(tokenJson.code) !== 0) throw makeQuarkError(tokenJson, 'token');
    const stoken = tokenJson.data && tokenJson.data.stoken ? String(tokenJson.data.stoken) : '';
    if (!stoken) throw new AppError('夸克接口未返回分享访问令牌，请刷新页面后重试。');
    const title = firstNonEmpty(tokenJson.data && tokenJson.data.title, '夸克网盘分享');
    const registry = createRegistry();
    const warnings = [];
    const queue = [{ pdirFid: '0', parentId: null, isRoot: true, label: title }];
    const queued = new Set(['0']);
    let scannedFolders = 0;
    let truncated = false;

    scanLoop: while (queue.length) {
      const job = queue.shift();
      let page = 1;
      while (true) {
        let detailJson;
        try {
          detailJson = await quarkRequestJson({
            url: buildQuarkDetailUrl({
              pwdId: link.pwdId,
              stoken,
              pdirFid: job.pdirFid,
              page
            })
          });
        } catch (error) {
          if (!job.isRoot && !error.fatal) {
            warnings.push('跳过目录“' + job.label + '”：' + error.message);
            break;
          }
          throw error;
        }
        if (Number(detailJson.code) !== 0) {
          const error = makeQuarkError(detailJson, 'detail');
          if (job.isRoot || error.fatal) throw error;
          warnings.push('跳过目录“' + job.label + '”：' + error.message);
          break;
        }
        const data = detailJson.data || {};
        const list = Array.isArray(data.list) ? data.list : [];
        for (const item of list) {
          if (registry.isStopped()) break scanLoop;
          const isDir = isFolderItem(item);
          const name = firstNonEmpty(item.file_name, item.server_filename, item.filename, '未命名文件');
          const fid = firstNonEmpty(item.fid, item.file_id);
          const node = registry.add({
            fid,
            parentId: job.parentId,
            name,
            size: item.size || 0,
            isDir,
            fidToken: firstNonEmpty(item.share_fid_token, item.fid_token)
          });
          if (!node) continue;
          if (isDir && !queued.has(node.id)) {
            queued.add(node.id);
            queue.push({ pdirFid: node.fid, parentId: node.id, isRoot: false, label: node.name });
          }
        }
        const total = Number(
          (detailJson.metadata && detailJson.metadata._total) ??
            (data.metadata && data.metadata._total) ??
            data.total ??
            0
        );
        onProgress({
          kind: 'scan',
          files: registry.getFileCount(),
          folders: scannedFolders,
          message: '正在读取分享目录'
        });
        if (registry.isStopped()) break scanLoop;
        if (list.length < LIMITS.pageSize) break;
        if (total > 0 && page * LIMITS.pageSize >= total) break;
        if (page > 200) break;
        page += 1;
        await sleep(LIMITS.scanDelayMs);
      }
      scannedFolders += 1;
      if (queue.length) await sleep(LIMITS.scanDelayMs);
    }

    const tree = registry.finish();
    truncated = tree.truncated;
    if (truncated) {
      warnings.push(
        '分享内容超过脚本单次扫描上限（最多 ' + LIMITS.maxScanFiles + ' 个文件），文件列表不完整，请分批处理或增大限制后重试。'
      );
    }
    onProgress({ kind: 'scan', files: tree.fileCount, folders: scannedFolders, message: '目录读取完成' });
    return {
      platform: 'quark',
      title,
      passcode,
      context: {
        pwdId: link.pwdId,
        stoken,
        passcode,
        title
      },
      nodes: tree.nodes,
      roots: tree.roots,
      ordered: tree.ordered,
      fileNodes: tree.fileNodes,
      truncated,
      warnings,
      loginWarning: false,
      loginKnown: false
    };
  }

  async function scanBaiduShare(link, passcode, onProgress) {
    let pageState = readBaiduPageState();
    let sekey = decodeSekey(pageState.sekey || '');
    const logid = buildBaiduLogId(document.cookie);

    if (passcode) {
      const verifyUrl = buildBaiduVerifyUrl({
        surl: link.surl,
        bdstoken: pageState.bdstoken,
        logid
      });
      const verifyJson = await baiduRequestJson({
        url: verifyUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: buildBaiduVerifyBody(passcode)
      });
      if (Number(verifyJson.errno) !== 0) throw makeBaiduError(verifyJson, 'verify');
      if (verifyJson.randsk) {
        const rawRandsk = String(verifyJson.randsk);
        // 写入 Cookie 用编码后的原文；请求体 extra.sekey 需要 URL decode。
        setBaiduSekeyCookie(rawRandsk);
        sekey = decodeSekey(rawRandsk);
      }
    }

    const rootJson = await fetchBaiduList({ surl: link.surl, root: true, page: 1 });
    if (Number(rootJson.errno) !== 0) throw makeBaiduError(rootJson, 'list-root');
    const shareUk = String(firstNonEmpty(rootJson.uk, pageState.shareUk));
    const shareId = String(firstNonEmpty(rootJson.share_id, rootJson.shareid, pageState.shareId));
    if (!shareUk || !shareId) {
      throw new AppError('未能从分享页读取分享者信息（uk / shareid），请刷新页面后重试。');
    }
    if (!sekey) sekey = decodeSekey(pageState.sekey || documentCookieValue('BDCLND') || '');

    const title = lastPathSegment(firstNonEmpty(rootJson.title, pageState.title, '百度网盘分享')) || '百度网盘分享';
    const registry = createRegistry();
    const warnings = [];
    const queue = [];
    const seenDirs = new Set();
    let scannedFolders = 0;

    const addItems = (items, parentId, parentDir) => {
      for (const item of Array.isArray(items) ? items : []) {
        if (registry.isStopped()) return;
        const isDir = isFolderItem(item);
        const name = firstNonEmpty(item.server_filename, item.server_name, item.filename, item.file_name, '未命名文件');
        const fid = firstNonEmpty(item.fs_id, item.fsid, item.file_id);
        const node = registry.add({
          fid,
          parentId,
          name,
          size: item.size || 0,
          isDir,
          apiPath: item.path || ''
        });
        if (!node) continue;
        if (isDir) {
          const dir = String(item.path || joinRemotePath(parentDir, name));
          if (dir && !seenDirs.has(dir)) {
            seenDirs.add(dir);
            queue.push({ parentId: node.id, dir, label: node.name, page: 1 });
          }
        }
      }
    };

    addItems(rootJson.list, null, '/');
    let scanStopped = registry.isStopped();
    let progressTick = 0;
    while (queue.length && !scanStopped) {
      const job = queue.shift();
      let page = 1;
      while (true) {
        let listJson;
        try {
          listJson = await fetchBaiduList({
            shareUk,
            shareId,
            dir: job.dir,
            page
          });
        } catch (error) {
          throw error;
        }
        if (Number(listJson.errno) !== 0) {
          const error = makeBaiduError(listJson, 'list-folder');
          if (error.fatal || error.needPasscode) throw error;
          warnings.push('跳过目录“' + job.label + '”：' + error.message);
          break;
        }
        addItems(listJson.list, job.parentId, job.dir);
        onProgress({
          kind: 'scan',
          files: registry.getFileCount(),
          folders: scannedFolders,
          message: '正在读取网盘目录'
        });
        if (registry.isStopped()) {
          scanStopped = true;
          break;
        }
        const list = Array.isArray(listJson.list) ? listJson.list : [];
        if (list.length < LIMITS.pageSize || page > 200) break;
        page += 1;
        await sleep(LIMITS.scanDelayMs);
      }
      if (!scanStopped) {
        scannedFolders += 1;
        if (queue.length) await sleep(LIMITS.scanDelayMs);
      }
      progressTick += 1;
      if (progressTick > 5000) break;
    }

    const tree = registry.finish();
    if (tree.truncated) {
      warnings.push(
        '分享内容超过脚本单次扫描上限（最多 ' + LIMITS.maxScanFiles + ' 个文件），文件列表不完整，请分批处理或增大限制后重试。'
      );
    }
    onProgress({ kind: 'scan', files: tree.fileCount, folders: scannedFolders, message: '目录读取完成' });
    return {
      platform: 'baidu',
      title,
      passcode,
      context: {
        surl: link.surl,
        shareCode: link.shareCode || ('1' + link.surl),
        shareUk,
        shareId,
        sekey,
        bdstoken: pageState.bdstoken || '',
        jsToken: pageState.jsToken || '',
        loginState: pageState.loginState,
        sign: pageState.sign || '',
        timestamp: pageState.timestamp || ''
      },
      nodes: tree.nodes,
      roots: tree.roots,
      ordered: tree.ordered,
      fileNodes: tree.fileNodes,
      truncated: tree.truncated,
      warnings,
      loginWarning: pageState.loginState === 0,
      loginKnown: pageState.loginState !== null
    };
  }

  function scanShare(link, passcode, onProgress) {
    if (link.platform === 'quark') return scanQuarkShare(link, passcode, onProgress);
    return scanBaiduShare(link, passcode, onProgress);
  }

  // ==========================================================================
  // 运行时：解析直链
  // ==========================================================================

  function setNodeResolved(node, url, headers) {
    node.status = 'resolved';
    node.error = '';
    node.result = {
      url,
      headers: { ...headers },
      resolvedAt: Date.now()
    };
    node.downloadName = sanitizeFileName(node.name);
  }

  function setNodeFailed(node, message) {
    node.status = 'error';
    node.error = String(message || '解析失败');
    node.result = null;
  }

  function assignResolvedNames(allFileNodes) {
    const resolved = allFileNodes.filter((node) => node.result && node.result.url);
    const used = new Set();
    for (const node of resolved) {
      const base = sanitizeFileName(node.name);
      let candidate = base;
      if (used.has(candidate.toLowerCase())) {
        const parentPath = node.relPath.split('/').slice(0, -1).join('__');
        if (parentPath) {
          const prefixed = sanitizeFileName(parentPath + '__' + node.name);
          if (!used.has(prefixed.toLowerCase())) candidate = prefixed;
        }
        let counter = 2;
        while (used.has(candidate.toLowerCase())) {
          candidate = appendCounter(candidate, counter);
          counter += 1;
        }
      }
      node.downloadName = candidate;
      used.add(candidate.toLowerCase());
    }
  }

  async function getBaiduSignInfo(ctx, headers) {
    const logid = buildBaiduLogId(headers.Cookie || '');
    let sign = ctx.sign || '';
    let timestamp = ctx.timestamp || '';
    let jsToken = ctx.jsToken || '';
    let fetchedAt = Date.now();

    // 这个接口只有登录态才返回数据。每次解析前都探测一次，既能拿到 jsToken，
    // 也能避免页面上的 loginstate 因其它标签页登录而过期，导致 118 被误判为未登录。
    const vars = await fetchBaiduTemplateVars(['jsToken', 'sign', 'timestamp', 'bdstoken'], {
      bdstoken: ctx.bdstoken || '',
      logid
    });
    if (vars.bdstoken) ctx.bdstoken = String(vars.bdstoken);
    if (vars.jsToken) jsToken = String(vars.jsToken);
    if (vars.sign && vars.timestamp) {
      sign = String(vars.sign);
      timestamp = String(vars.timestamp);
    }
    ctx.authenticated = Boolean(ctx.loginState === 1 || vars.bdstoken || vars.jsToken);

    if (!sign || !timestamp) {
      const response = await baiduRequestJson({
        url: buildBaiduTplConfigUrl({
          surl: ctx.surl,
          shareCode: ctx.shareCode || ('1' + ctx.surl),
          bdstoken: ctx.bdstoken || '',
          logid
        }),
        headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json, text/plain, */*' }
      });
      if (Number(response.errno) !== 0) throw makeBaiduError(response, 'tplconfig');
      const data = response.data || {};
      sign = String(data.sign || '');
      timestamp = String(data.timestamp || '');
    }
    if (!sign || !timestamp) {
      throw new AppError('未能获取百度分享页签名，请刷新页面后重试。');
    }
    return { sign, timestamp, jsToken, logid, fetchedAt };
  }

  async function transferBaiduNodeToOwnDisk(node, ctx, headers) {
    if (!ctx || !ctx.bdstoken) {
      throw new AppError('该文件超过百度分享页直链限制。自动转存需要有效的百度网盘登录状态，请登录后刷新页面重试。', {
        code: 'transfer-login',
        fatal: true
      });
    }
    const logid = buildBaiduLogId(headers.Cookie || '');
    let dir = ctx.transferDir || '';
    if (!dir) {
      dir = '/DiskDownloader_Temp_' + Date.now();
      const createResponse = await baiduRequestJson({
        url: buildBaiduCreateUrl({ bdstoken: ctx.bdstoken, logid }),
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: buildBaiduCreateBody(dir)
      });
      if (Number(createResponse.errno) !== 0) throw makeBaiduError(createResponse, 'create');
      ctx.transferDir = dir;
    }

    const transferResponse = await baiduRequestJson({
      url: buildBaiduTransferUrl({
        shareId: ctx.shareId,
        shareUk: ctx.shareUk,
        sekey: ctx.sekey || '',
        bdstoken: ctx.bdstoken,
        logid
      }),
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Requested-With': 'XMLHttpRequest'
      },
      body: buildBaiduTransferBody({ fid: node.fid, path: dir })
    });
    if (Number(transferResponse.errno) !== 0) throw makeBaiduError(transferResponse, 'transfer');

    const savedItems = [];
    if (Array.isArray(transferResponse.info)) savedItems.push(...transferResponse.info);
    if (transferResponse.extra && Array.isArray(transferResponse.extra.list)) savedItems.push(...transferResponse.extra.list);
    const saved = savedItems.find((item) => item && String(item.from_fs_id || '') === String(node.fid)) || savedItems[0] || null;
    const remotePath = String(
      (saved && (saved.to || saved.to_path)) || dir.replace(/\/+$/, '') + '/' + String(node.name || '')
    );

    return {
      url: buildBaiduPcsDownloadUrl(remotePath),
      headers: {
        ...headers,
        'User-Agent': 'pan.baidu.com',
        Referer: 'https://pan.baidu.com/disk/home'
      },
      remotePath
    };
  }

  async function resolveQuarkNodes(fileNodes, ctx, headers, hooks) {
    const total = fileNodes.length;
    let done = 0;
    const batchSize = LIMITS.quarkResolveBatchSize;
    let offset = 0;
    while (offset < fileNodes.length) {
      if (hooks.cancelled()) break;
      const batch = fileNodes.slice(offset, offset + batchSize);
      for (const node of batch) {
        node.status = 'resolving';
        node.error = '';
        hooks.rowChanged(node);
      }
      let response;
      try {
        response = await quarkRequestJson({
          url: buildQuarkDownloadUrl(),
          method: 'POST',
          body: buildQuarkDownloadBody({
            fids: batch.map((node) => node.fid),
            fidTokens: batch.map((node) => node.fidToken || ''),
            pwdId: ctx.pwdId,
            stoken: ctx.stoken
          })
        });
      } catch (error) {
        for (const node of batch) {
          setNodeFailed(node, error.message);
          hooks.rowChanged(node);
        }
        done += batch.length;
        hooks.progress({ done, total });
        if (error.fatal) throw error;
        offset += batchSize;
        continue;
      }
      if (Number(response.code) !== 0) {
        const error = makeQuarkError(response, 'download');
        for (const node of batch) {
          setNodeFailed(node, error.message);
          hooks.rowChanged(node);
        }
        done += batch.length;
        hooks.progress({ done, total });
        if (error.fatal || !error.code) throw error;
        offset += batchSize;
        if (offset < fileNodes.length) await sleep(LIMITS.quarkResolveDelayMs);
        continue;
      }
      const byFid = parseQuarkDownloadResponse(response);
      for (const node of batch) {
        const row = byFid.get(node.fid);
        if (row && row.url) {
          setNodeResolved(node, row.url, headers);
        } else {
          setNodeFailed(node, '接口未返回该文件的下载地址。');
        }
        done += 1;
        hooks.rowChanged(node);
      }
      hooks.progress({ done, total });
      offset += batchSize;
      if (offset < fileNodes.length) await sleep(LIMITS.quarkResolveDelayMs);
    }
  }

  async function resolveBaiduNodes(fileNodes, ctx, headers, hooks) {
    const total = fileNodes.length;
    let done = 0;
    let successCount = 0;
    let signInfo = await getBaiduSignInfo(ctx, headers);
    for (const node of fileNodes) {
      if (hooks.cancelled()) break;
      if (Date.now() - signInfo.fetchedAt > LIMITS.baiduSignTtlMs) {
        signInfo = await getBaiduSignInfo(ctx, headers);
      }
      node.status = 'resolving';
      node.error = '';
      hooks.rowChanged(node);
      try {
        const response = await baiduRequestJson({
          url: buildBaiduDownloadUrl({
            sign: signInfo.sign,
            timestamp: signInfo.timestamp,
            bdstoken: ctx.bdstoken || '',
            logid: signInfo.logid,
            jsToken: signInfo.jsToken || ctx.jsToken || ''
          }),
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: location.href
          },
          body: buildBaiduDownloadBody({
            shareUk: ctx.shareUk,
            shareId: ctx.shareId,
            fid: node.fid,
            sekey: ctx.sekey || ''
          })
        });
        let parsed;
        try {
          parsed = parseBaiduDownloadResponse(response);
        } catch (error) {
          if (!error || error.code !== 'too-large') throw error;
          const fallback = await transferBaiduNodeToOwnDisk(node, ctx, headers);
          parsed = {
            url: fallback.url,
            headers: fallback.headers,
            preferGmDownload: true,
            transferPath: fallback.remotePath
          };
        }
        setNodeResolved(node, parsed.url, parsed.headers || headers);
        if (parsed.preferGmDownload) {
          node.result.preferGmDownload = true;
          node.result.transferPath = parsed.transferPath || '';
        }
        successCount += 1;
      } catch (error) {
        const authenticated = ctx.authenticated === true || ctx.loginState === 1;
        if (error.code === '118' && !authenticated && successCount === 0) {
          const loginError = new AppError('未检测到有效的百度网盘登录。分享直链需要登录后才能获取，请登录后刷新页面再试。', {
            code: '118',
            fatal: true
          });
          setNodeFailed(node, loginError.message);
          hooks.rowChanged(node);
          throw loginError;
        }
        setNodeFailed(node, error.message);
        hooks.rowChanged(node);
        if (error.fatal) throw error;
      }
      hooks.rowChanged(node);
      done += 1;
      hooks.progress({ done, total });
      if (done < total) await sleep(LIMITS.baiduResolveDelayMs);
    }
  }

  async function resolveNodes(platform, selectedNodes, ctx, headers, hooks) {
    if (platform === 'quark') return resolveQuarkNodes(selectedNodes, ctx, headers, hooks);
    return resolveBaiduNodes(selectedNodes, ctx, headers, hooks);
  }

  // ==========================================================================
  // 运行时：复制、浏览器直链下载
  // ==========================================================================

  async function copyToClipboard(text) {
    const payload = String(text ?? '');
    try {
      if (typeof GM_setClipboard === 'function') {
        GM_setClipboard(payload);
        return true;
      }
    } catch {
      // fall through
    }
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(payload);
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  function openGopeedUri(uri) {
    try {
      const anchor = document.createElement('a');
      anchor.href = uri;
      anchor.style.display = 'none';
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      setTimeout(() => anchor.remove(), 1000);
      return true;
    } catch {
      return false;
    }
  }

  function taskPayloadForNode(node) {
    const entry = {
      url: node.result.url,
      downloadName: node.downloadName || sanitizeFileName(node.name),
      headers: node.result.headers || {}
    };
    return {
      entry,
      task: buildGopeedTask({
        url: entry.url,
        name: entry.downloadName,
        headers: entry.headers
      })
    };
  }

  async function pushTaskToGopeedApi(task) {
    const url = buildGopeedApiUrl(state.settings.gopeedBase);
    const headers = { 'Content-Type': 'application/json' };
    if (state.settings.gopeedToken) headers['X-Api-Token'] = state.settings.gopeedToken;
    let response;
    try {
      response = await gmRequest(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(task),
        timeout: 15000
      });
    } catch (error) {
      throw new AppError(
        (error && error.message ? error.message : '无法连接 Gopeed。') +
          ' 请确认 Gopeed 已启动，并在 设置 → 高级 中启用 TCP 协议、填写正确的地址和 Token。',
        { cause: error }
      );
    }
    let result;
    try {
      result = parseJsonText(response.text);
    } catch (error) {
      throw new AppError('Gopeed 返回了无法解析的内容（HTTP ' + response.status + '）。', { cause: error });
    }
    if (Number(result.code) !== 0) {
      throw new AppError('Gopeed 拒绝创建任务：' + (result.msg || '未知错误'));
    }
    return result;
  }

  async function sendNodeToGopeed(node) {
    assignResolvedNames(state.fileNodes);
    const { task, entry } = taskPayloadForNode(node);
    if (state.settings.gopeedEnabled && normalizeGopeedBase(state.settings.gopeedBase)) {
      try {
        await pushTaskToGopeedApi(task);
        showToast('已发送到 Gopeed：' + entry.downloadName, 'ok');
        return;
      } catch (error) {
        showToast('Gopeed API 推送失败：' + error.message, 'err', 6500);
        return;
      }
    }
    const uri = buildGopeedUri(task);
    const opened = openGopeedUri(uri);
    showToast(
      opened
        ? '已调用 Gopeed 协议；如果系统没有弹出 Gopeed，请到“下载器设置”启用 API 推送后重试。'
        : '无法唤起 Gopeed，请到“下载器设置”启用 API 推送后重试。',
      opened ? 'info' : 'err'
    );
  }

  async function sendAllResolvedToGopeed() {
    const resolved = state.fileNodes.filter((node) => node.result && node.result.url);
    if (!resolved.length) {
      showToast('还没有可发送的已解析文件。', 'info');
      return;
    }
    if (!state.settings.gopeedEnabled || !normalizeGopeedBase(state.settings.gopeedBase)) {
      showToast('批量发送需要在“下载器设置”中启用 Gopeed API，并填写有效的 Gopeed 地址。', 'info', 5000);
      return;
    }
    if (state.pushing) {
      showToast('正在发送任务，请稍候。', 'info');
      return;
    }
    assignResolvedNames(state.fileNodes);
    state.pushing = true;
    updateFooter();
    let success = 0;
    let failed = 0;
    let lastError = '';
    for (const node of resolved) {
      if (!state.pushing) break;
      const { task, entry } = taskPayloadForNode(node);
      try {
        await pushTaskToGopeedApi(task);
        success += 1;
        setStatus('正在发送到 Gopeed：' + success + ' / ' + resolved.length);
      } catch (error) {
        failed += 1;
        lastError = error.message;
        setStatus('Gopeed 发送失败：' + (entry.downloadName || node.name) + ' — ' + error.message);
        break;
      }
    }
    state.pushing = false;
    updateFooter();
    if (failed) {
      const skipped = Math.max(0, resolved.length - success - failed);
      const suffix = skipped ? ' 另有 ' + skipped + ' 个尚未发送。' : '';
      showToast(
        'Gopeed 批量发送中止：成功 ' + success + ' 个，失败 ' + failed + ' 个。' + suffix + (lastError ? ' ' + lastError : ''),
        'err',
        8000
      );
    } else {
      showToast('已发送 ' + success + ' 个任务到 Gopeed。', 'ok');
    }
    setStatus('');
  }

  function urlCopyHint(url) {
    if (baiduUrlNeedsClientDownload(url)) {
      return '已复制直链，并已开始下载。这个地址不能直接粘贴到浏览器地址栏，百度会返回 31326。';
    }
    return '已复制直链。若下载器返回 401/403，请改用浏览器下载或 cURL（它们会带上请求头）。';
  }

  function browserDownloadErrorText(error) {
    const code = error && error.error ? String(error.error) : '';
    if (code === 'not_enabled') return '脚本管理器的下载功能未开启';
    if (code === 'not_permitted') return '尚未授予脚本管理器下载权限';
    if (code === 'not_whitelisted') return '脚本管理器不允许下载这个文件扩展名';
    if (code === 'not_supported') return '当前脚本管理器不支持下载功能';
    if (error && typeof error.details === 'string' && error.details) return error.details;
    return '脚本管理器的下载请求失败';
  }

  function currentExtensionRuntimeId() {
    try {
      if (typeof chrome !== 'undefined' && chrome && chrome.runtime && chrome.runtime.id) {
        return String(chrome.runtime.id);
      }
    } catch {
      // ignore
    }
    return '';
  }

  function tampermonkeySettingsUrl(userAgent = navigator.userAgent || '', runtimeId = currentExtensionRuntimeId()) {
    const isEdge = /(?:Edg|EdgA|EdgiOS)\//i.test(userAgent);
    const detectedId = /^[a-p]{32}$/.test(String(runtimeId || '')) ? String(runtimeId) : '';
    const extensionId = detectedId || (isEdge ? TAMPERMONKEY_EDGE_EXTENSION_ID : TAMPERMONKEY_CHROME_EXTENSION_ID);
    return (isEdge ? 'extension://' : 'chrome-extension://') + extensionId + '/options.html#nav=settings';
  }

  function openTampermonkeyDownloadSettings() {
    try {
      GM_openInTab(tampermonkeySettingsUrl(), { active: true, insert: true, setParent: true });
      return true;
    } catch {
      return false;
    }
  }

  function showGmDownloadError(error) {
    const code = error && error.error ? String(error.error) : '';
    if (code === 'not_whitelisted') {
      const hint =
        '无法启动浏览器下载。脚本管理器不允许下载这个文件扩展名。请点下方链接，在 Tampermonkey 设置页把“通用 → 配置模式”从“新手”改成“高级”并保存；' +
        '页面会出现更多选项，找到“下载 BETA → Whitelisted File Extensions”，新增一项 .exe 并保存；然后回到本页，直接重新点击“浏览器下载”。';
      if (typeof GM_openInTab === 'function' && !/\bFirefox\//i.test(navigator.userAgent || '')) {
        showToast(hint, 'err', 0, {
          label: '打开篡改猴下载设置',
          onClick: () => {
            if (openTampermonkeyDownloadSettings()) return;
            showToast('未能自动打开设置页。请手动打开 Tampermonkey 设置：通用 → 配置模式改为高级，再到下载 BETA → Whitelisted File Extensions 新增 .exe 并保存。', 'err', 0);
          }
        });
      } else {
        showToast(hint + ' 请手动打开 Tampermonkey 设置页。', 'err', 0);
      }
      return;
    }
    showToast('无法启动浏览器下载。' + browserDownloadErrorText(error), 'err', 6000);
  }

  function triggerAnchorBrowserDownload(url, name) {
    try {
      const normalizedUrl = normalizeHttpUrl(url);
      const anchor = document.createElement('a');
      anchor.href = normalizedUrl;
      anchor.download = name;
      anchor.target = '_blank';
      anchor.rel = 'noopener';
      // 尽量模拟解析直链时使用的 Referer：百度使用完整分享页地址，夸克使用站点根地址。
      anchor.referrerPolicy = state.platform === 'baidu' ? 'unsafe-url' : 'strict-origin-when-cross-origin';
      anchor.style.display = 'none';
      (document.body || document.documentElement).appendChild(anchor);
      anchor.click();
      setTimeout(() => anchor.remove(), 1000);
      return true;
    } catch {
      return false;
    }
  }

  function responseHeaderValue(headers, name) {
    const source = String(headers || '');
    const pattern = new RegExp('^' + String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:\\s*(.*)$', 'im');
    const match = source.match(pattern);
    return match ? match[1].trim() : '';
  }

  function transferredPayloadError(response, blob, expectedSize) {
    const status = Number(response && response.status) || 0;
    // Tampermonkey 的 stream onloadstart 经常把 status 报成 0，这时改看实际内容。
    if (status && status !== 200 && status !== 206) return '网盘返回 HTTP ' + status + '，没有开始保存文件。';
    const headerType = responseHeaderValue(response && response.responseHeaders, 'content-type').toLowerCase();
    const blobType = String((blob && blob.type) || '').toLowerCase();
    const type = headerType || blobType;
    if (type.includes('text/html') || type.includes('application/json') || type.includes('text/plain')) {
      return '网盘没有返回文件内容。请确认账号仍登录，然后重新解析再下载。';
    }
    const size = Number(blob && blob.size) || 0;
    if (!size) return '网盘返回了空文件。';
    if (expectedSize >= 1024 * 1024 && size < 4096) return '网盘返回的内容和文件大小不符，没有保存到本地。';
    return '';
  }

  function transferredHeaderError(response) {
    const status = Number(response && response.status) || 0;
    if (status && status !== 200 && status !== 206) return '网盘返回 HTTP ' + status + '，没有开始保存文件。';
    const headerType = responseHeaderValue(response && response.responseHeaders, 'content-type').toLowerCase();
    if (headerType.includes('text/html') || headerType.includes('application/json') || headerType.includes('text/plain')) {
      return '网盘没有返回文件内容。请确认账号仍登录，然后重新解析再下载。';
    }
    return '';
  }

  function looksLikeErrorBytes(bytes) {
    if (!bytes) return false;
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer || bytes);
    if (!view.length) return false;
    let text = '';
    try {
      text = new TextDecoder('utf-8').decode(view.subarray(0, Math.min(view.length, 80))).trim().toLowerCase();
    } catch {
      return false;
    }
    return text.startsWith('<!doctype') || text.startsWith('<html') || text.startsWith('{') || text.startsWith('[');
  }

  function isByteStream(value) {
    return Boolean(value && typeof value.getReader === 'function');
  }

  function concatByteChunks(chunks, total) {
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      const view = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk.buffer || chunk);
      merged.set(view, offset);
      offset += view.byteLength;
    }
    return merged;
  }

  async function readByteStream(stream, onChunk, writable) {
    const reader = stream.getReader();
    const chunks = [];
    const pending = [];
    let pendingSize = 0;
    let loaded = 0;
    const flush = async () => {
      if (!pendingSize) return;
      const merged = concatByteChunks(pending, pendingSize);
      pending.length = 0;
      pendingSize = 0;
      if (writable) await writable.write(merged);
      else chunks.push(merged);
    };
    try {
      while (true) {
        const result = await reader.read();
        if (!result || result.done) break;
        const chunk = result.value;
        if (!chunk) continue;
        const size = Number(chunk.byteLength || chunk.length) || 0;
        pending.push(chunk);
        pendingSize += size;
        loaded += size;
        if (typeof onChunk === 'function') onChunk(loaded, chunk);
        if (pendingSize >= LIMITS.transferredWriteBufferBytes) await flush();
      }
      await flush();
    } finally {
      try { reader.releaseLock(); } catch { /* ignore */ }
    }
    if (writable) return null;
    return new Blob(chunks, { type: 'application/octet-stream' });
  }

  function getPageHostFunction(name) {
    const hosts = [];
    try {
      if (typeof unsafeWindow !== 'undefined' && unsafeWindow) hosts.push(unsafeWindow);
    } catch {
      // 沙箱拿不到页面对象时，退回当前 window。
    }
    hosts.push(window);
    for (const host of hosts) {
      try {
        if (host && typeof host[name] === 'function') return { host, fn: host[name] };
      } catch {
        // 某些环境下读取页面函数会抛错，继续尝试下一个宿主。
      }
    }
    return null;
  }

  function beginTransferredSaveTarget(name, directoryHandle) {
    if (directoryHandle && typeof directoryHandle.getFileHandle === 'function') {
      return directoryHandle.getFileHandle(name, { create: true }).then((handle) => handle.createWritable());
    }
    const picker = getPageHostFunction('showSaveFilePicker');
    if (!picker) return null;
    return picker.fn.call(picker.host, { suggestedName: name }).then((handle) => handle.createWritable());
  }

  function blobFromUnknownBody(body) {
    if (!body) return null;
    if (typeof Blob !== 'undefined' && body instanceof Blob) return body;
    if (typeof body.size === 'number' && typeof body.slice === 'function') return body;
    if (body instanceof ArrayBuffer) return new Blob([body], { type: 'application/octet-stream' });
    if (ArrayBuffer.isView(body)) return new Blob([body], { type: 'application/octet-stream' });
    return null;
  }

  function pageUrlApi() {
    try {
      if (typeof unsafeWindow !== 'undefined' && unsafeWindow && unsafeWindow.URL && typeof unsafeWindow.URL.createObjectURL === 'function') {
        return unsafeWindow.URL;
      }
    } catch {
      // 沙箱拿不到页面 URL 时，退回当前环境的 URL。
    }
    return typeof URL !== 'undefined' ? URL : null;
  }

  function saveBlobDownload(blob, name) {
    const urlApi = pageUrlApi();
    debugLog('blob-save-start', {
      name,
      blobType: blob && blob.type ? blob.type : '',
      blobSize: blob && blob.size ? blob.size : 0,
      blobCtor: blob && blob.constructor ? blob.constructor.name : typeof blob,
      createObjectURL: Boolean(urlApi && typeof urlApi.createObjectURL === 'function')
    });
    if (!blob || !urlApi || typeof urlApi.createObjectURL !== 'function') {
      debugLog('blob-save-skip', { reason: 'missing-blob-or-createObjectURL' });
      return false;
    }
    let objectUrl = '';
    try {
      objectUrl = urlApi.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = name;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      (document.body || document.documentElement).appendChild(anchor);
      anchor.click();
      debugLog('blob-save-clicked', {
        name,
        objectUrlPrefix: String(objectUrl || '').slice(0, 32),
        download: anchor.download,
        attached: Boolean(anchor.parentNode)
      });
      setTimeout(() => anchor.remove(), 1000);
      return true;
    } catch (error) {
      debugLog('blob-save-error', { message: String(error && error.message ? error.message : error) });
      if (objectUrl) {
        try { urlApi.revokeObjectURL(objectUrl); } catch { /* ignore */ }
      }
      return false;
    } finally {
      if (objectUrl) {
        const urlToRevoke = objectUrl;
        setTimeout(() => {
          try { urlApi.revokeObjectURL(urlToRevoke); } catch { /* ignore */ }
        }, 180000);
      }
    }
  }

  function enqueueTransferredBlobDownload(job) {
    transferredDownloadQueue.push(job);
    drainTransferredDownloads();
  }

  function drainTransferredDownloads() {
    if (transferredDownloadActive) return;
    const job = transferredDownloadQueue.shift();
    if (!job) return;
    transferredDownloadActive = true;
    runTransferredBlobDownload(job).finally(() => {
      transferredDownloadActive = false;
      drainTransferredDownloads();
    });
  }

  function transferredRequestHeaders(jobHeaders, extra) {
    const headers = {};
    for (const [key, value] of Object.entries(jobHeaders || {})) {
      if (/^cookie$/i.test(key)) continue;
      const cleaned = sanitizeHeaderValue(value);
      if (cleaned) headers[key] = cleaned;
    }
    if (extra) {
      for (const [key, value] of Object.entries(extra)) {
        const cleaned = sanitizeHeaderValue(value);
        if (cleaned) headers[key] = cleaned;
      }
    }
    return headers;
  }

  function reportTransferredProgress(name, loaded, total, speed, savingToDisk) {
    const action = savingToDisk ? '正在写入本地文件：' : '正在拉取文件：';
    const speedText = speed > 0 ? ' ' + formatBytes(speed) + '/s' : '';
    if (total > 0) {
      const percent = Math.max(0, Math.min(100, Math.round((loaded / total) * 100)));
      showToast(action + name + ' ' + percent + '%' + speedText, 'info', 0);
    } else if (loaded > 0) {
      showToast(action + name + ' ' + formatBytes(loaded) + speedText, 'info', 0);
    }
  }

  function requestTransferredProbe(job, headers) {
    const name = job.name;
    return new Promise((resolve, reject) => {
      let settled = false;
      let request = null;
      let handling = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(startTimer);
        fn(value);
      };
      let aborting = false;
      const startTimer = setTimeout(() => {
        debugLog('blob-probe-silent', { name, silentMs: LIMITS.transferredFetchStartMs });
        aborting = true;
        try { if (request && request.abort) request.abort(); } catch { /* ignore */ }
        finish(reject, new Error('拉取请求没有开始。请在脚本管理器里允许访问 d.pcs.baidu.com，然后重试。'));
      }, LIMITS.transferredFetchStartMs);
      const fail = (message) => {
        debugLog('blob-probe-fail', { name, message });
        aborting = true;
        try { if (request && request.abort) request.abort(); } catch { /* ignore */ }
        finish(reject, new Error(message));
      };
      const handleResponse = async (response, source) => {
        if (handling || settled) return;
        const status = Number(response && response.status) || 0;
        const stream = isByteStream(response && response.response);
        debugLog('blob-probe-response', {
          name,
          source,
          readyState: Number(response && response.readyState) || 0,
          status,
          contentType: responseHeaderValue(response && response.responseHeaders, 'content-type'),
          contentRange: responseHeaderValue(response && response.responseHeaders, 'content-range'),
          finalUrl: debugDownloadUrl(response && response.finalUrl ? response.finalUrl : job.url),
          stream
        });
        const headerProblem = transferredHeaderError(response);
        if (headerProblem) {
          handling = true;
          fail(headerProblem);
          return;
        }
        if (!stream && source === 'onloadstart') return;
        handling = true;
        try {
          if (stream) {
            const reader = response.response.getReader();
            const first = await reader.read();
            if (first && first.value && looksLikeErrorBytes(first.value)) {
              fail('网盘没有返回文件内容。请确认账号仍登录，然后重新解析再下载。');
              return;
            }
            try { await reader.cancel(); } catch { /* ignore */ }
          }
          finish(resolve, response);
          aborting = true;
          try { if (request && request.abort) request.abort(); } catch { /* ignore */ }
        } catch (error) {
          fail(error && error.message ? error.message : '探测已转存文件失败。');
        }
      };
      debugLog('blob-probe-start', {
        name,
        url: debugDownloadUrl(job.url),
        headerNames: Object.keys(headers),
        userAgent: headers['User-Agent'] || '',
        referer: headers.Referer || '',
        responseType: 'stream'
      });
      try {
        request = GM_xmlhttpRequest({
          method: 'GET',
          url: job.url,
          headers,
          responseType: 'stream',
          anonymous: false,
          timeout: LIMITS.transferredFetchStartMs,
          onreadystatechange: (response) => {
            debugLog('blob-probe-state', {
              name,
              readyState: Number(response && response.readyState) || 0,
              status: Number(response && response.status) || 0
            });
          },
          onloadstart: (response) => { handleResponse(response, 'onloadstart'); },
          onload: (response) => { handleResponse(response, 'onload'); },
          onerror: (error) => {
            debugLog('blob-probe-error', {
              name,
              error: error && error.error ? String(error.error) : '',
              details: error && error.details ? String(error.details) : '',
              status: Number(error && error.status) || 0
            });
            fail('拉取已转存文件失败，请检查网络或 @connect 权限。');
          },
          ontimeout: () => {
            debugLog('blob-probe-timeout', { name });
            fail('拉取已转存文件超时。');
          },
          onabort: () => {
            debugLog('blob-probe-abort', { name, settled });
            if (!settled && !aborting) finish(reject, new Error('探测请求被中止。'));
          }
        }) || null;
      } catch (error) {
        fail(error && error.message ? error.message : '无法探测已转存的文件。');
      }
    });
  }

  function requestTransferredStream(job, headers) {
    const name = job.name;
    const expectedSize = Number(job.expectedSize) || 0;
    return new Promise((resolve, reject) => {
      let settled = false;
      let request = null;
      let stallTimer = null;
      let startTimer = null;
      let consuming = false;
      let aborting = false;
      let lastUiAt = 0;
      let lastUiLoaded = 0;
      const savingToDisk = Boolean(job.writable);
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        if (stallTimer) clearTimeout(stallTimer);
        if (startTimer) clearTimeout(startTimer);
        fn(value);
      };
      const reportProgress = (loaded, total, force) => {
        const now = Date.now();
        if (!force && lastUiAt && now - lastUiAt < LIMITS.transferredProgressUiMs) return;
        const elapsed = Math.max(1, now - (lastUiAt || now));
        const speed = lastUiAt ? ((loaded - lastUiLoaded) / elapsed) * 1000 : 0;
        lastUiAt = now;
        lastUiLoaded = loaded;
        debugLog('blob-fetch-progress', { name, loaded, total, stream: true, savingToDisk });
        reportTransferredProgress(name, loaded, total, speed, savingToDisk);
      };
      const fail = (message) => {
        debugLog('blob-fetch-fail', { name, message });
        aborting = true;
        try { if (request && request.abort) request.abort(); } catch { /* ignore */ }
        finish(reject, new Error(message));
      };
      const armStall = () => {
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => fail('下载长时间没有进度，已停止。'), LIMITS.transferredDownloadStallMs);
      };
      const markStarted = () => {
        if (startTimer) {
          clearTimeout(startTimer);
          startTimer = null;
        }
        armStall();
      };
      const consume = async (response, source) => {
        if (consuming || settled) return;
        const body = response && (response.response || response.responseBlob);
        const status = Number(response && response.status) || 0;
        debugLog('blob-fetch-load', {
          name,
          source,
          readyState: Number(response && response.readyState) || 0,
          status,
          statusText: response && response.statusText ? String(response.statusText) : '',
          finalUrl: debugDownloadUrl(response && response.finalUrl ? response.finalUrl : job.url),
          contentType: responseHeaderValue(response && response.responseHeaders, 'content-type'),
          contentLength: responseHeaderValue(response && response.responseHeaders, 'content-length'),
          responseCtor: body && body.constructor ? body.constructor.name : typeof body,
          stream: isByteStream(body),
          expectedSize
        });
        const headerProblem = transferredHeaderError(response);
        if (headerProblem) {
          consuming = true;
          fail(headerProblem);
          return;
        }
        if (!isByteStream(body) && !blobFromUnknownBody(body) && source === 'onloadstart') return;
        consuming = true;
        markStarted();
        try {
          let blob = null;
          let written = 0;
          if (isByteStream(body)) {
            const total = Number(responseHeaderValue(response && response.responseHeaders, 'content-length')) || expectedSize;
            let checkedHead = false;
            blob = await readByteStream(body, (loaded, chunk) => {
              written = loaded;
              if (!checkedHead) {
                checkedHead = true;
                if (looksLikeErrorBytes(chunk)) {
                  throw new Error('网盘没有返回文件内容。请确认账号仍登录，然后重新解析再下载。');
                }
              }
              armStall();
              reportProgress(loaded, total, loaded >= total && total > 0);
            }, job.writable || null);
          } else {
            blob = blobFromUnknownBody(body);
            written = Number(blob && blob.size) || 0;
            if (job.writable && blob) await job.writable.write(blob);
          }
          const payload = job.writable ? { size: written, type: 'application/octet-stream' } : blob;
          const problem = transferredPayloadError(response, payload, expectedSize);
          if (problem) {
            fail(problem);
            return;
          }
          if (job.writable) await job.writable.close();
          finish(resolve, payload);
        } catch (error) {
          fail(error && error.message ? error.message : '读取已转存文件失败。');
        }
      };
      debugLog('blob-fetch-start', {
        name,
        url: debugDownloadUrl(job.url),
        headerNames: Object.keys(headers),
        userAgent: headers['User-Agent'] || '',
        referer: headers.Referer || '',
        expectedSize,
        responseType: 'stream',
        queue: transferredDownloadQueue.length
      });
      startTimer = setTimeout(() => {
        debugLog('blob-fetch-silent', { name, silentMs: LIMITS.transferredFetchStartMs });
        fail('拉取请求没有开始。请在脚本管理器里允许访问 d.pcs.baidu.com，然后重试。');
      }, LIMITS.transferredFetchStartMs);
      try {
        request = GM_xmlhttpRequest({
          method: 'GET',
          url: job.url,
          headers,
          responseType: 'stream',
          anonymous: false,
          onreadystatechange: (response) => {
            debugLog('blob-fetch-state', {
              name,
              readyState: Number(response && response.readyState) || 0,
              status: Number(response && response.status) || 0
            });
            if (Number(response && response.readyState) >= 2) markStarted();
          },
          onprogress: (event) => {
            markStarted();
            const loaded = Number(event && event.loaded) || 0;
            const total = Number(event && event.total) || expectedSize;
            reportProgress(loaded, total, false);
          },
          onloadstart: (response) => { consume(response, 'onloadstart'); },
          onload: (response) => { consume(response, 'onload'); },
          onerror: (error) => {
            debugLog('blob-fetch-error', {
              name,
              error: error && error.error ? String(error.error) : '',
              details: error && error.details ? String(error.details) : '',
              status: Number(error && error.status) || 0
            });
            fail('拉取已转存文件失败，请检查网络或 @connect 权限。');
          },
          ontimeout: () => {
            debugLog('blob-fetch-timeout', { name });
            fail('拉取已转存文件超时。');
          },
          onabort: () => {
            debugLog('blob-fetch-abort', { name, settled });
            if (!settled && !aborting) finish(reject, new Error('拉取请求被中止。'));
          }
        }) || null;
      } catch (error) {
        fail(error && error.message ? error.message : '无法拉取已转存的文件。');
      }
    });
  }

  async function runTransferredBlobDownload(job) {
    const name = job.name;
    if (typeof GM_xmlhttpRequest !== 'function') {
      debugLog('blob-fetch-missing-xhr', debugManagerInfo());
      showToast('无法启动浏览器下载。当前脚本管理器不能拉取已转存的文件。', 'err', 6500);
      return false;
    }
    const headers = transferredRequestHeaders(job.headers);
    let writable = null;
    if (job.savePromise) {
      try {
        writable = await job.savePromise;
      } catch (error) {
        const cancelled = error && (error.name === 'AbortError' || error.name === 'NotAllowedError');
        debugLog('blob-save-picker', {
          name,
          cancelled: Boolean(cancelled),
          message: String(error && error.message ? error.message : error)
        });
        if (cancelled) {
          showToast('已取消保存。', 'info', 4000);
          return false;
        }
      }
    }
    job.writable = writable;
    showToast(writable ? '已选择保存位置，开始写入：' + name : '正在拉取已转存的文件：' + name, 'info', 4000);
    try {
      const blob = await requestTransferredStream(job, headers);
      debugLog('blob-fetch-complete', {
        name,
        savedToDisk: Boolean(writable),
        blobSize: blob && blob.size ? blob.size : 0,
        expectedSize: Number(job.expectedSize) || 0
      });
      if (writable) {
        showToast('已保存到本地：' + name, 'ok', 5000);
        return true;
      }
      if (!saveBlobDownload(blob, name)) {
        showToast('无法启动浏览器下载。浏览器没能保存已拉取的文件。', 'err', 7000);
        return false;
      }
      showToast('已交给浏览器下载：' + name, 'ok', 5000);
      return true;
    } catch (error) {
      if (writable) {
        try { await writable.abort(); } catch { /* ignore */ }
      }
      const message = error && error.message ? error.message : '无法拉取已转存的文件。';
      debugLog('blob-fetch-fail', { name, message });
      showToast('无法启动浏览器下载。' + message, 'err', 7000);
      return false;
    }
  }

  function startGmBrowserDownload(url, name, headers, quiet, hooks = {}) {
    if (typeof GM_download !== 'function') {
      debugLog('gm-download-missing', debugManagerInfo());
      return false;
    }
    let observed = false;
    let handle = null;
    const seen = [];
    const observe = (kind, detail) => {
      observed = true;
      seen.push(kind);
      debugLog('gm-download-' + kind, detail || { name });
    };
    debugLog('gm-download-call', {
      name,
      url: debugDownloadUrl(url),
      headerNames: Object.keys(headers || {}),
      userAgent: headers && headers['User-Agent'] ? headers['User-Agent'] : '',
      referer: headers && headers.Referer ? headers.Referer : '',
      silentMs: Number(hooks.silentMs) || 0,
      manager: debugManagerInfo()
    });
    try {
      handle = GM_download({
        url,
        name,
        headers,
        saveAs: false,
        conflictAction: 'uniquify',
        onload: (result) => {
          observe('load', {
            name,
            resultType: result && result.constructor ? result.constructor.name : typeof result
          });
          if (!quiet) showToast('浏览器下载完成：' + name, 'ok');
        },
        onerror: (error) => {
          observe('error', {
            name,
            error: error && error.error ? String(error.error) : '',
            details: error && error.details ? String(error.details) : ''
          });
          if (typeof hooks.onFail === 'function') hooks.onFail(error);
          else showGmDownloadError(error);
        },
        ontimeout: () => {
          observe('timeout', { name });
          if (typeof hooks.onFail === 'function') hooks.onFail({ error: 'timeout' });
          else showToast('浏览器下载超时。', 'err', 6000);
        },
        onprogress: (progress) => observe('progress', {
          name,
          loaded: Number(progress && progress.loaded) || 0,
          total: Number(progress && progress.total) || 0,
          lengthComputable: Boolean(progress && progress.lengthComputable)
        })
      }) || null;
      debugLog('gm-download-returned', {
        name,
        hasAbort: Boolean(handle && typeof handle.abort === 'function'),
        handleType: handle && handle.constructor ? handle.constructor.name : typeof handle
      });
      if (hooks.silentMs > 0 && typeof hooks.onSilent === 'function') {
        setTimeout(() => {
          debugLog('gm-download-watchdog', {
            name,
            observed,
            seen,
            silentMs: hooks.silentMs
          });
          if (observed) return;
          try { if (handle && handle.abort) handle.abort(); } catch { /* ignore */ }
          hooks.onSilent();
        }, hooks.silentMs);
      }
      if (!quiet) showToast('已改用脚本管理器下载：' + name, 'info', 5000);
      return true;
    } catch (error) {
      debugLog('gm-download-throw', { name, message: String(error && error.message ? error.message : error) });
      showToast(error && error.message ? error.message : '无法启动浏览器下载。', 'err', 6000);
      return false;
    }
  }

  function startBrowserDownload(node, options = {}) {
    if (!node || !node.result || !node.result.url) return false;
    const quiet = Boolean(options.quiet);
    let url;
    try {
      url = normalizeHttpUrl(node.result.url);
    } catch (error) {
      showToast(error && error.message ? error.message : '下载地址无效。', 'err', 6000);
      return false;
    }
    const name = sanitizeFileName(node.downloadName || node.name || 'download');
    const headers = {};
    for (const [key, value] of Object.entries(node.result.headers || {})) {
      const cleaned = sanitizeHeaderValue(value);
      if (cleaned) headers[key] = cleaned;
    }

    debugLog('browser-download-click', {
      name,
      preferGmDownload: Boolean(node.result.preferGmDownload),
      size: Number(node.size) || 0,
      transferPath: node.result.transferPath || '',
      url: debugDownloadUrl(url),
      headerNames: Object.keys(headers),
      quiet,
      manager: debugManagerInfo()
    });
    if (node.result.preferGmDownload && !quiet) {
      showToast('调试信息已输出到浏览器控制台，过滤 DiskDownloader。', 'info', 4000);
    }

    if (node.result.preferGmDownload || baiduUrlNeedsClientDownload(url)) {
      return startTransferredBrowserDownload(node, url, name, headers, quiet, options);
    }

    // 先走页面里的真实下载，浏览器绑定的下载器才能拦截并弹出窗口。
    // GM_download 在 Tampermonkey 原生模式下会由扩展自己拉文件，下载器通常接不到。
    const ok = triggerAnchorBrowserDownload(url, name);
    if (ok) {
      if (!quiet) showToast('已交给浏览器下载：' + name, 'ok');
      return true;
    }
    return startGmBrowserDownload(url, name, headers, quiet);
  }

  function startTransferredStreamSave(node, url, name, headers, options = {}) {
    const gmHeaders = { ...headers };
    delete gmHeaders.Cookie;
    let savePromise = null;
    try {
      savePromise = beginTransferredSaveTarget(name, options.directoryHandle || null);
    } catch (error) {
      savePromise = Promise.reject(error);
    }
    enqueueTransferredBlobDownload({
      url,
      name,
      headers: gmHeaders,
      expectedSize: Number(node.size) || 0,
      savePromise
    });
  }

  function startTransferredBrowserDownload(node, url, name, headers, quiet, options = {}) {
    const gmHeaders = { ...headers };
    delete gmHeaders.Cookie;
    if (!gmHeaders['User-Agent']) gmHeaders['User-Agent'] = 'pan.baidu.com';
    if (!gmHeaders.Referer) gmHeaders.Referer = 'https://pan.baidu.com/disk/home';
    // 浏览器直接打开 PCS 地址不会带 pan.baidu.com，百度会返回 31326。
    // GM_download 对这条地址也经常没有回调，或把错误 JSON 存成文件。
    // 这里立刻用脚本请求带上 UA / Referer 拉取，再交给浏览器保存。
    if (!quiet) {
      showToast('正在下载：' + name + '。这个地址不能直接粘贴到浏览器地址栏。', 'info', 5000);
    }
    startTransferredStreamSave(node, url, name, gmHeaders, options);
    return true;
  }

  function downloadAllResolvedInBrowser() {
    const resolved = state.fileNodes.filter((node) => node.result && node.result.url);
    if (!resolved.length) {
      showToast('还没有可下载的已解析文件。', 'info');
      return;
    }
    assignResolvedNames(state.fileNodes);
    const transferredCount = resolved.filter((node) => {
      if (!node.result) return false;
      if (node.result.preferGmDownload) return true;
      try {
        return baiduUrlNeedsClientDownload(normalizeHttpUrl(node.result.url));
      } catch {
        return false;
      }
    }).length;
    let directoryPromise = null;
    if (transferredCount) {
      const picker = getPageHostFunction('showDirectoryPicker');
      if (picker) {
        try {
          directoryPromise = picker.fn.call(picker.host, { mode: 'readwrite' });
        } catch (error) {
          directoryPromise = Promise.reject(error);
        }
      }
    }
    const startAll = (directoryHandle) => {
      let started = 0;
      for (const node of resolved) {
        if (startBrowserDownload(node, { quiet: true, directoryHandle })) started += 1;
      }
      showToast(
        '已发起 ' + started + ' 个浏览器下载。' + (started > 1 ? '若浏览器询问是否允许下载多个文件，请选择允许。' : ''),
        started ? 'ok' : 'err',
        6000
      );
    };
    if (!directoryPromise) {
      startAll(null);
      return;
    }
    directoryPromise.then((directoryHandle) => startAll(directoryHandle)).catch((error) => {
      if (error && (error.name === 'AbortError' || error.name === 'NotAllowedError')) {
        showToast('已取消保存。', 'info', 4000);
        return;
      }
      startAll(null);
    });
  }

  function resolvedEntriesForCopy() {
    assignResolvedNames(state.fileNodes);
    const entries = state.fileNodes
      .filter((node) => node.result && node.result.url)
      .map((node) => ({
        url: node.result.url,
        name: node.name,
        downloadName: node.downloadName || sanitizeFileName(node.name),
        headers: node.result.headers || {}
      }));
    return entries;
  }

  async function copyResolvedText(text, okMessage, errorMessage) {
    const copied = await copyToClipboard(text);
    showToast(copied ? okMessage : errorMessage || '复制失败，请手动选择内容复制。', copied ? 'ok' : 'err');
  }

  function effectiveShell() {
    return resolveShell(state.settings.commandShell, navigator.userAgent || '');
  }

  // ==========================================================================
  // 界面：图标、样式、状态
  // ==========================================================================

  const ICONS = {
    download:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>',
    close:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    refresh:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/></svg>',
    folder:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h5l2 2h8A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>',
    file:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
    archive:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2.8h7.2L18.5 7.6v12.6a1.4 1.4 0 0 1-1.4 1.4H6.3a1.4 1.4 0 0 1-1.4-1.4V4.2A1.4 1.4 0 0 1 6.3 2.8z"/><path d="M13.2 2.8v5h5.3"/><rect x="6.25" y="9.9" width="11.6" height="6.4" rx="1.4" fill="currentColor" stroke="none"/><text x="12.05" y="14.65" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="900" font-size="6" letter-spacing="-.45" fill="var(--bg)" stroke="none">ZIP</text></svg>',
    executable:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 9h17"/><path d="M8 13.2h3.2v3.2H8z"/><path d="M13.2 13.5h3.3M13.2 16h2.2"/></svg>',
    document:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8 13h8M8 16.5h5.5"/></svg>',
    spreadsheet:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8 12.5h8M8 16h8M11.5 12.5V19"/></svg>',
    presentation:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><rect x="8" y="12" width="8" height="5.5" rx="0.8"/><path d="M10 17.5 12 20l2-2.5"/></svg>',
    image:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.4"/><path d="m7.5 16.5 3.2-3.4 2.3 2.3 2.2-2.6 3.3 3.7"/></svg>',
    video:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="6" width="13" height="12" rx="2"/><path d="m16.5 10 4-2.2v8.4L16.5 14z"/></svg>',
    audio:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V7.5l10-2V16"/><circle cx="7" cy="18" r="2.2"/><circle cx="17" cy="16" r="2.2"/></svg>',
    code:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 8-4 4 4 4"/><path d="m16 8 4 4-4 4"/><path d="m13 6-2 12"/></svg>',
    chevronRight:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
    chevronDown:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
    settings:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.8 19.3a1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.43 15a1.7 1.7 0 0 0-1.56-1.03H2.8a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.43 8.8a1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 8.8 4.43a1.7 1.7 0 0 0 1.03-1.56V2.8a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15 4.43a1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 8.8c.16.6.7 1.03 1.33 1.03h.09a2 2 0 1 1 0 4h-.09c-.64 0-1.18.43-1.33 1.17z"/></svg>',
    warn:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 2.2 18a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>'
  };

  const STYLES = `
    :host { all: initial; }
    [hidden] { display: none !important; }
    .dd-root {
      --bg: #ffffff;
      --surface: #f8fafc;
      --surface-2: #eef2f7;
      --text: #0f172a;
      --muted: #64748b;
      --border: #e2e8f0;
      --accent: #2563eb;
      --accent-hover: #1d4ed8;
      --accent-soft: #eff6ff;
      --primary-bg: #2563eb;
      --primary-hover: #1d4ed8;
      --ok: #047857;
      --ok-bg: #ecfdf5;
      --err: #b91c1c;
      --err-bg: #fef2f2;
      --warn: #92400e;
      --warn-bg: #fffbeb;
      --toast-bg: #0f172a;
      --toast-ok: #065f46;
      --toast-err: #991b1b;
      --shadow: 0 24px 70px rgba(15, 23, 42, .24), 0 2px 8px rgba(15, 23, 42, .08);
      --focus: 0 0 0 3px rgba(37, 99, 235, .28);
      position: absolute;
      inset: 0;
      pointer-events: none;
      color: var(--text);
      font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      color-scheme: light;
    }
    @media (prefers-color-scheme: dark) {
      .dd-root {
        --bg: #0f172a;
        --surface: #131c31;
        --surface-2: #1e293b;
        --text: #e2e8f0;
        --muted: #94a3b8;
        --border: #263247;
        --accent: #60a5fa;
        --accent-hover: #93c5fd;
        --accent-soft: #172554;
        --primary-bg: #2563eb;
        --primary-hover: #1d4ed8;
        --ok: #6ee7b7;
        --ok-bg: #052e22;
        --err: #fca5a5;
        --err-bg: #3b1216;
        --warn: #fcd34d;
        --warn-bg: #33270c;
        --toast-bg: #1e293b;
        --toast-ok: #065f46;
        --toast-err: #991b1b;
        --shadow: 0 24px 70px rgba(0, 0, 0, .55), 0 2px 8px rgba(0, 0, 0, .3);
        --focus: 0 0 0 3px rgba(96, 165, 250, .3);
        color-scheme: dark;
      }
    }
    .dd-root *, .dd-root *::before, .dd-root *::after { box-sizing: border-box; }
    .dd-root button, .dd-root input, .dd-root select { font: inherit; }
    .dd-root button { color: inherit; }
    .dd-root button:focus-visible, .dd-root input:focus-visible, .dd-root select:focus-visible, .dd-root summary:focus-visible {
      outline: none; box-shadow: var(--focus);
    }
    .dd-icon { display: inline-flex; width: 16px; height: 16px; flex: 0 0 auto; }
    .dd-icon svg { width: 100%; height: 100%; display: block; }

    .dd-fab {
      position: absolute; right: 20px; bottom: 20px; pointer-events: auto;
      display: inline-flex; align-items: center; gap: 8px;
      border: 0; border-radius: 999px; padding: 11px 17px;
      background: linear-gradient(135deg, #2563eb, #7c3aed);
      color: #fff; font-weight: 700; font-size: 13px; letter-spacing: .01em;
      box-shadow: 0 12px 30px rgba(37, 99, 235, .34);
      cursor: pointer; transition: transform .15s ease, box-shadow .15s ease;
    }
    .dd-fab:hover { transform: translateY(-1px); box-shadow: 0 16px 36px rgba(37, 99, 235, .42); }
    .dd-fab .dd-icon, .dd-fab > svg { width: 18px; height: 18px; flex: 0 0 auto; }
    .dd-panel {
      position: absolute; right: 20px; bottom: 76px; pointer-events: auto;
      width: min(780px, calc(100vw - 40px)); max-height: min(86vh, calc(100vh - 100px), 900px);
      display: flex; flex-direction: column; overflow: hidden;
      background: var(--bg); border: 1px solid var(--border); border-radius: 17px;
      box-shadow: var(--shadow);
    }
    .dd-head {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 13px 15px; border-bottom: 1px solid var(--border); flex: 0 0 auto;
    }
    .dd-brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .dd-logo {
      width: 36px; height: 36px; border-radius: 11px; display: inline-flex; align-items: center; justify-content: center;
      color: #fff; background: linear-gradient(135deg, #2563eb, #7c3aed); box-shadow: 0 7px 16px rgba(37, 99, 235, .28);
    }
    .dd-logo .dd-icon, .dd-logo > svg { width: 20px; height: 20px; }
    .dd-brand-text { display: flex; flex-direction: column; min-width: 0; line-height: 1.3; }
    .dd-brand-text strong { font-size: 15px; letter-spacing: .01em; }
    .dd-brand-text small { color: var(--muted); font-size: 10.5px; }
    .dd-head-right { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
    .dd-platform {
      display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px;
      background: var(--accent-soft); color: var(--accent); font-size: 11px; font-weight: 700; white-space: nowrap;
    }
    .dd-icon-btn {
      width: 31px; height: 31px; display: inline-flex; align-items: center; justify-content: center;
      border: 1px solid transparent; border-radius: 9px; background: transparent; cursor: pointer; color: var(--muted);
    }
    .dd-icon-btn:hover { background: var(--surface); border-color: var(--border); color: var(--text); }
    .dd-icon-btn > svg { width: 17px; height: 17px; display: block; }
    .dd-body { padding: 13px 15px 12px; overflow-y: auto; min-height: 0; flex: 1 1 auto; overscroll-behavior: contain; }
    .dd-share-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .dd-share-title { font-size: 14px; font-weight: 700; line-height: 1.45; min-width: 0; overflow-wrap: anywhere; }
    .dd-share-stats { flex: 0 0 auto; color: var(--muted); font-size: 11.5px; text-align: right; white-space: nowrap; padding-top: 2px; }
    .dd-passcode {
      display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px;
      padding: 9px 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface);
    }
    .dd-passcode label { font-size: 12px; color: var(--muted); font-weight: 600; }
    .dd-passcode input {
      flex: 1 1 130px; min-width: 90px; padding: 6px 9px; border: 1px solid var(--border); border-radius: 8px;
      background: var(--bg); color: var(--text); outline: none;
    }
    .dd-alert {
      margin-top: 10px; padding: 9px 11px; border: 1px solid transparent; border-radius: 10px;
      font-size: 12px; line-height: 1.6; white-space: pre-line; overflow-wrap: anywhere;
    }
    .dd-alert.dd-error { color: var(--err); background: var(--err-bg); border-color: color-mix(in srgb, var(--err) 22%, transparent); }
    .dd-alert.dd-warn { color: var(--warn); background: var(--warn-bg); border-color: color-mix(in srgb, var(--warn) 22%, transparent); }
    .dd-toolbar { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; margin-top: 11px; }
    .dd-selection { flex: 1 1 160px; color: var(--muted); font-size: 11.5px; min-width: 130px; }
    .dd-btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      border: 1px solid var(--border); border-radius: 9px; padding: 7px 10px;
      background: var(--surface); color: var(--text); font-size: 12px; line-height: 1.25;
      cursor: pointer; white-space: nowrap; transition: background .12s ease, border-color .12s ease, opacity .12s ease;
    }
    .dd-btn:hover:not(:disabled) { background: var(--surface-2); }
    .dd-btn:disabled { opacity: .45; cursor: not-allowed; }
    .dd-btn.dd-primary { background: var(--primary-bg); border-color: var(--primary-bg); color: #fff; font-weight: 700; }
    .dd-btn.dd-primary:hover:not(:disabled) { background: var(--primary-hover); border-color: var(--primary-hover); }
    .dd-btn .dd-icon, .dd-btn > svg { width: 14px; height: 14px; flex: 0 0 auto; }
    .dd-btn.dd-stop { background: var(--err-bg); border-color: color-mix(in srgb, var(--err) 30%, transparent); color: var(--err); }
    .dd-progress { display: flex; align-items: center; gap: 9px; margin-top: 10px; color: var(--muted); font-size: 11.5px; }
    .dd-progress-bar { flex: 1 1 auto; max-width: 230px; height: 4px; border-radius: 999px; background: var(--surface-2); overflow: hidden; }
    .dd-progress-bar > span { display: block; height: 100%; width: 0; border-radius: inherit; background: var(--accent); transition: width .2s ease; }
    .dd-progress.indeterminate .dd-progress-bar > span { width: 34%; animation: dd-slide 1.15s ease-in-out infinite; }
    @keyframes dd-slide { 0% { transform: translateX(-110%); } 100% { transform: translateX(310%); } }
    .dd-settings { margin-top: 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
    .dd-settings > summary {
      display: flex; align-items: center; gap: 6px; padding: 9px 11px; cursor: pointer;
      font-size: 12px; font-weight: 600; list-style: none; user-select: none;
    }
    .dd-settings > summary::-webkit-details-marker { display: none; }
    .dd-settings > summary::before { content: "▸"; color: var(--muted); font-size: 11px; }
    .dd-settings > summary > svg { width: 16px; height: 16px; flex: 0 0 auto; }
    .dd-settings[open] > summary::before { content: "▾"; }
    .dd-settings-body { display: grid; gap: 9px; padding: 0 11px 11px; }
    .dd-switch { display: flex; align-items: flex-start; gap: 9px; cursor: pointer; }
    .dd-switch input { margin-top: 2px; accent-color: var(--accent); }
    .dd-switch span { display: flex; flex-direction: column; gap: 1px; font-size: 12px; }
    .dd-switch small { color: var(--muted); font-size: 11px; line-height: 1.45; }
    .dd-grid-2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; }
    .dd-field { display: grid; gap: 4px; color: var(--muted); font-size: 11.5px; }
    .dd-field input, .dd-field select {
      width: 100%; min-width: 0; padding: 6px 8px; border: 1px solid var(--border); border-radius: 8px;
      background: var(--bg); color: var(--text); outline: none;
    }
    .dd-field input:disabled, .dd-field select:disabled { opacity: .55; }
    .dd-field-inline { grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 10px; }
    .dd-field-inline select { max-width: 180px; }
    .dd-hint { margin: 0; color: var(--muted); font-size: 11px; line-height: 1.55; }
    .dd-warn-text { color: var(--warn); }
    .dd-tree { margin-top: 10px; border: 1px solid var(--border); border-radius: 12px; overflow: hidden; background: var(--bg); }
    .dd-row {
      display: flex; align-items: center; flex-wrap: wrap; gap: 7px 10px; padding: 7px 10px;
      border-bottom: 1px solid var(--border); transition: background .1s ease;
    }
    .dd-row:last-child { border-bottom: 0; }
    .dd-row:hover { background: var(--surface); }
    .dd-main { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 240px; padding-left: calc(var(--depth, 0) * 17px); }
    .dd-chevron, .dd-chevron-spacer { width: 20px; height: 20px; flex: 0 0 auto; }
    .dd-chevron {
      display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 6px;
      background: transparent; color: var(--muted); cursor: pointer; padding: 0;
    }
    .dd-chevron:hover { background: var(--surface-2); color: var(--text); }
    .dd-chevron .dd-icon { width: 14px; height: 14px; }
    .dd-main input[type="checkbox"] { width: 16px; height: 16px; flex: 0 0 auto; accent-color: var(--accent); cursor: pointer; margin: 0; }
    .dd-main input[type="checkbox"]:disabled { cursor: not-allowed; opacity: .45; }
    .dd-type-icon { color: var(--muted); width: 18px; height: 18px; flex: 0 0 auto; }
    .dd-type-icon.dd-folder { color: #d97706; }
    .dd-type-icon.dd-kind-archive { color: #b45309; }
    .dd-type-icon.dd-kind-executable { color: #1d4ed8; }
    .dd-type-icon.dd-kind-document { color: #0369a1; }
    .dd-type-icon.dd-kind-spreadsheet { color: #047857; }
    .dd-type-icon.dd-kind-presentation { color: #c2410c; }
    .dd-type-icon.dd-kind-image { color: #7c3aed; }
    .dd-type-icon.dd-kind-video { color: #be123c; }
    .dd-type-icon.dd-kind-audio { color: #0f766e; }
    .dd-type-icon.dd-kind-code { color: #4338ca; }
    @media (prefers-color-scheme: dark) {
      .dd-type-icon.dd-folder { color: #fbbf24; }
      .dd-type-icon.dd-kind-archive { color: #fbbf24; }
      .dd-type-icon.dd-kind-executable { color: #93c5fd; }
      .dd-type-icon.dd-kind-document { color: #7dd3fc; }
      .dd-type-icon.dd-kind-spreadsheet { color: #6ee7b7; }
      .dd-type-icon.dd-kind-presentation { color: #fdba74; }
      .dd-type-icon.dd-kind-image { color: #c4b5fd; }
      .dd-type-icon.dd-kind-video { color: #fda4af; }
      .dd-type-icon.dd-kind-audio { color: #5eead4; }
      .dd-type-icon.dd-kind-code { color: #a5b4fc; }
    }
    .dd-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; }
    .dd-side { display: flex; align-items: center; justify-content: flex-end; gap: 6px; flex: 0 1 auto; flex-wrap: wrap; margin-left: auto; }
    .dd-size { color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .dd-badge { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px; font-size: 10.5px; white-space: nowrap; }
    .dd-badge.ok { background: var(--ok-bg); color: var(--ok); }
    .dd-badge.err { background: var(--err-bg); color: var(--err); cursor: pointer; }
    .dd-badge.busy { background: var(--accent-soft); color: var(--accent); }
    .dd-actions { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
    .dd-mini { border: 1px solid var(--border); border-radius: 7px; padding: 3px 7px; background: transparent; color: var(--muted); font-size: 10.5px; line-height: 1.3; cursor: pointer; }
    .dd-mini:hover { background: var(--surface-2); color: var(--text); }
    .dd-mini.dd-mini-primary { border-color: transparent; background: var(--accent-soft); color: var(--accent); font-weight: 700; }
    .dd-mini.dd-mini-primary:hover { background: var(--primary-bg); color: #fff; }
    .dd-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; min-height: 132px; padding: 20px 16px; color: var(--muted); font-size: 12.5px; text-align: center; }
    .dd-empty strong { color: var(--text); font-size: 13px; }
    .dd-spinner {
      width: 24px; height: 24px; border-radius: 50%; border: 2px solid var(--surface-2); border-top-color: var(--accent);
      animation: dd-spin .85s linear infinite;
    }
    @keyframes dd-spin { to { transform: rotate(360deg); } }
    .dd-foot {
      flex: 0 0 auto; display: flex; flex-direction: column; gap: 8px;
      padding: 10px 15px 12px; border-top: 1px solid var(--border); background: var(--bg);
    }
    .dd-foot-info { display: flex; align-items: center; justify-content: space-between; gap: 8px 12px; flex-wrap: wrap; color: var(--muted); font-size: 11.5px; }
    .dd-foot-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .dd-toast {
      position: absolute; left: 50%; top: 18px; transform: translateX(-50%); pointer-events: none;
      max-width: min(560px, calc(100vw - 36px)); padding: 9px 13px; border-radius: 10px;
      background: var(--toast-bg); color: #fff; font-size: 12px; line-height: 1.5;
      box-shadow: 0 10px 30px rgba(15, 23, 42, .25); z-index: 5; overflow-wrap: anywhere;
    }
    .dd-toast.ok { background: var(--toast-ok); color: #fff; }
    .dd-toast.err { background: var(--toast-err); color: #fff; }
    .dd-toast-link {
      display: block; pointer-events: auto; margin-top: 5px; padding: 0;
      border: 0; background: transparent; color: inherit; font: inherit; text-align: left;
      text-decoration: underline; text-underline-offset: 2px; cursor: pointer;
    }
    .dd-toast-link:focus-visible { outline: 2px solid #fff; outline-offset: 2px; border-radius: 3px; }
    .dd-preview {
      position: absolute; inset: 0; z-index: 20; pointer-events: auto;
      display: flex; align-items: center; justify-content: center;
      padding: 18px; background: rgba(15, 23, 42, .56); backdrop-filter: blur(3px);
    }
    .dd-preview-dialog {
      width: min(1180px, 100%); height: min(88vh, 880px); max-height: 100%;
      display: flex; flex-direction: column; overflow: hidden;
      border: 1px solid var(--border); border-radius: 16px; background: var(--bg);
      box-shadow: var(--shadow); outline: none;
    }
    .dd-preview-head {
      flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 12px 14px; border-bottom: 1px solid var(--border);
    }
    .dd-preview-heading { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .dd-preview-format {
      display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto;
      min-width: 48px; padding: 4px 8px; border-radius: 8px;
      background: var(--accent-soft); color: var(--accent); font-size: 11px; font-weight: 800; letter-spacing: .04em;
    }
    .dd-preview-title-wrap { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
    .dd-preview-title { font-size: 13.5px; display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 70vw; }
    .dd-preview-subtitle { color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .dd-preview-body { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: minmax(230px, 33%) minmax(0, 1fr); }
    .dd-preview-side { min-width: 0; min-height: 0; display: flex; flex-direction: column; border-right: 1px solid var(--border); background: var(--surface); }
    .dd-preview-search-wrap { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; padding: 10px; border-bottom: 1px solid var(--border); }
    .dd-preview-search {
      flex: 1 1 auto; min-width: 0; padding: 6px 8px; border: 1px solid var(--border); border-radius: 8px;
      background: var(--bg); color: var(--text); outline: none; font-size: 12px;
    }
    .dd-preview-search:disabled { opacity: .5; }
    .dd-preview-count { flex: 0 0 auto; color: var(--muted); font-size: 10.5px; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .dd-preview-list { position: relative; flex: 1 1 auto; min-height: 0; overflow: auto; overscroll-behavior: contain; }
    .dd-preview-rows { position: relative; min-height: 100%; }
    .dd-preview-row {
      position: absolute; left: 0; right: 0; width: 100%; height: 36px; display: flex; align-items: center; gap: 7px;
      padding: 0 10px; border: 0; background: transparent; color: var(--text); text-align: left; font-size: 12px; cursor: pointer;
    }
    .dd-preview-row:hover:not(:disabled) { background: var(--surface-2); }
    .dd-preview-row.is-active { background: var(--accent-soft); color: var(--accent); }
    .dd-preview-row:disabled { cursor: default; color: var(--muted); }
    .dd-preview-row .dd-type-icon { width: 16px; height: 16px; }
    .dd-preview-chevron { width: 14px; height: 14px; flex: 0 0 auto; color: var(--muted); }
    .dd-preview-chevron-spacer { display: inline-block; width: 14px; height: 14px; flex: 0 0 auto; }
    .dd-preview-row.is-folder:not(:disabled) .dd-preview-row-name { font-weight: 600; }
    .dd-preview-row-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1 1 auto; }
    .dd-preview-row-size { flex: 0 0 auto; color: var(--muted); font-size: 10.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .dd-preview-row.is-active .dd-preview-row-size { color: inherit; opacity: .8; }
    .dd-preview-list-empty { padding: 22px 10px; color: var(--muted); text-align: center; font-size: 12px; }
    .dd-preview-main { min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--bg); }
    .dd-preview-file {
      flex: 0 0 auto; padding: 11px 14px; border-bottom: 1px solid var(--border); min-height: 58px;
      display: flex; flex-direction: column; gap: 3px; justify-content: center;
    }
    .dd-preview-file-name { font-size: 12.5px; font-weight: 700; overflow-wrap: anywhere; line-height: 1.45; }
    .dd-preview-file-meta { color: var(--muted); font-size: 11px; overflow-wrap: anywhere; }
    .dd-preview-view {
      flex: 1 1 auto; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 14px;
      display: flex; flex-direction: column; align-items: stretch; gap: 10px;
    }
    .dd-preview-view.dd-preview-center { align-items: center; justify-content: center; text-align: center; color: var(--muted); font-size: 12.5px; gap: 9px; }
    .dd-preview-view.dd-preview-center strong { color: var(--text); font-size: 13.5px; }
    .dd-preview-view.dd-preview-center p { margin: 0; max-width: 560px; line-height: 1.7; white-space: pre-line; }
    .dd-preview-text {
      margin: 0; width: 100%; font: 12px/1.65 ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
      white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 4; color: var(--text); user-select: text;
    }
    .dd-preview-note {
      flex: 0 0 auto; color: var(--muted); background: var(--surface); border: 1px solid var(--border);
      border-radius: 8px; padding: 7px 9px; font-size: 11px; line-height: 1.5;
    }
    .dd-preview-media { display: block; max-width: 100%; max-height: calc(88vh - 220px); margin: auto; border-radius: 8px; background: var(--surface); }
    img.dd-preview-media { object-fit: contain; }
    video.dd-preview-media { width: 100%; background: #000; }
    audio.dd-preview-media { width: 100%; flex: 0 0 auto; }
    .dd-preview-pdf { width: 100%; flex: 1 1 auto; min-height: 480px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }
    .dd-preview-pdf-actions { flex: 0 0 auto; display: flex; justify-content: flex-end; }
    .dd-preview-pdf-actions a { color: var(--accent); font-size: 11.5px; text-decoration: none; }
    .dd-preview-pdf-actions a:hover { text-decoration: underline; }
    .dd-preview-view.dd-office-view { display: block; }
    .dd-office-view > .dd-preview-note { margin: 0 auto 12px; max-width: 920px; }
    .dd-office-document, .dd-office-slide, .dd-office-sheet {
      width: 100%; max-width: 920px; margin: 0 auto 14px; padding: 20px 24px;
      border: 1px solid var(--border); border-radius: 10px; background: var(--surface); color: var(--text);
    }
    .dd-office-document { font-size: 13px; line-height: 1.8; user-select: text; }
    .dd-office-document h1, .dd-office-document h2, .dd-office-document h3,
    .dd-office-document h4, .dd-office-document h5, .dd-office-document h6 {
      margin: 0.9em 0 0.35em; line-height: 1.35; font-weight: 700; color: var(--text);
    }
    .dd-office-document h1:first-child, .dd-office-document h2:first-child, .dd-office-document h3:first-child { margin-top: 0; }
    .dd-office-document h1 { font-size: 22px; }
    .dd-office-document h2 { font-size: 18px; }
    .dd-office-document h3 { font-size: 15.5px; }
    .dd-office-document h4, .dd-office-document h5, .dd-office-document h6 { font-size: 13.5px; }
    .dd-office-document p { margin: 0 0 0.6em; white-space: pre-wrap; overflow-wrap: anywhere; }
    .dd-office-document p.dd-office-list { padding-left: 1.1em; text-indent: -1.1em; }
    .dd-office-table-wrap { max-width: 100%; overflow-x: auto; margin: 10px 0 14px; }
    .dd-office-table, .dd-xlsx-table { border-collapse: collapse; color: var(--text); background: var(--bg); }
    .dd-office-table { font-size: 12px; }
    .dd-office-table td, .dd-office-table th, .dd-xlsx-table td, .dd-xlsx-table th {
      border: 1px solid var(--border); padding: 5px 8px; vertical-align: top; text-align: left;
      white-space: pre-wrap; overflow-wrap: anywhere;
    }
    .dd-office-table td { min-width: 70px; max-width: 420px; }
    .dd-office-table th { background: var(--surface-2); font-weight: 600; }
    .dd-office-slide { padding: 18px 22px; }
    .dd-office-slide-title { margin: 0 0 9px; color: var(--accent); font-size: 12px; font-weight: 800; letter-spacing: .02em; }
    .dd-office-slide p { margin: 0 0 0.55em; font-size: 13px; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
    .dd-office-slide p:last-child { margin-bottom: 0; }
    .dd-office-slide-empty { color: var(--muted); font-size: 12px; }
    .dd-xlsx-tabs { display: flex; flex-wrap: wrap; gap: 6px; width: 100%; max-width: 920px; margin: 0 auto 10px; }
    .dd-xlsx-tab {
      border: 1px solid var(--border); border-radius: 7px; padding: 5px 10px; background: var(--bg);
      color: var(--text); font-size: 12px; cursor: pointer;
    }
    .dd-xlsx-tab:hover { background: var(--surface-2); }
    .dd-xlsx-tab.is-active { background: var(--accent-soft); border-color: transparent; color: var(--accent); font-weight: 700; }
    .dd-xlsx-table-wrap { max-width: 100%; max-height: calc(88vh - 310px); overflow: auto; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); }
    .dd-xlsx-table { width: max-content; max-width: none; font-size: 12px; }
    .dd-xlsx-table td, .dd-xlsx-table th { min-width: 64px; max-width: 360px; }
    .dd-xlsx-table thead th { position: sticky; top: 0; z-index: 1; background: var(--surface-2); color: var(--muted); text-align: center; font-weight: 600; }
    .dd-xlsx-rowhead { background: var(--surface); color: var(--muted); text-align: right !important; font-variant-numeric: tabular-nums; font-weight: 600; }
    .dd-xlsx-sheet-status { width: 100%; max-width: 920px; margin: 0 auto 8px; color: var(--muted); font-size: 11px; }
    @media (max-width: 720px) {
      .dd-fab { right: 14px; bottom: 14px; padding: 10px 15px; }
      .dd-panel {
        left: 8px; right: 8px; bottom: 66px; width: auto;
        max-height: calc(100vh - 82px); border-radius: 15px;
      }
      .dd-body { padding: 12px 12px 10px; }
      .dd-head { padding: 11px 12px; }
      .dd-foot { padding: 9px 12px 11px; }
      .dd-row { align-items: flex-start; }
      .dd-side { flex: 1 1 100%; justify-content: flex-start; padding-left: 26px; margin-left: 0; }
      .dd-actions { justify-content: flex-start; }
      .dd-share-head { flex-direction: column; gap: 3px; }
      .dd-share-stats { text-align: left; white-space: normal; }
      .dd-grid-2 { grid-template-columns: minmax(0, 1fr); }
      .dd-preview { padding: 0; }
      .dd-preview-dialog { width: 100%; height: 100%; max-height: none; border-radius: 0; border: 0; }
      .dd-preview-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(150px, 36%) minmax(0, 1fr); }
      .dd-preview-side { border-right: 0; border-bottom: 1px solid var(--border); }
      .dd-preview-title { max-width: 60vw; }
      .dd-preview-media { max-height: calc(100vh - 280px); }
      .dd-office-view { padding: 12px; }
      .dd-office-document, .dd-office-slide, .dd-office-sheet { padding: 16px; }
      .dd-xlsx-table-wrap { max-height: calc(100vh - 330px); }
    }
    @media (prefers-reduced-motion: reduce) {
      .dd-root *, .dd-root *::before, .dd-root *::after { animation-duration: .001ms !important; transition-duration: .001ms !important; }
    }
  `;

  const SETTING_DEFAULTS = {
    gopeedEnabled: false,
    gopeedBase: GOPEED_DEFAULT_BASE,
    gopeedToken: '',
    commandShell: 'auto'
  };

  function gmValueGet(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const value = GM_getValue(key, fallback);
        return value === undefined ? fallback : value;
      }
    } catch {
      // ignore
    }
    return fallback;
  }

  function gmValueSet(key, value) {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(key, value);
    } catch {
      // ignore
    }
  }

  function loadSettings() {
    const enabled = gmValueGet('gopeedEnabled', SETTING_DEFAULTS.gopeedEnabled);
    const base = gmValueGet('gopeedBase', SETTING_DEFAULTS.gopeedBase);
    const token = gmValueGet('gopeedToken', SETTING_DEFAULTS.gopeedToken);
    const shell = gmValueGet('commandShell', SETTING_DEFAULTS.commandShell);
    return {
      gopeedEnabled: enabled === true || enabled === 'true',
      gopeedBase: typeof base === 'string' && base.trim() ? base.trim() : SETTING_DEFAULTS.gopeedBase,
      gopeedToken: typeof token === 'string' ? token.trim() : '',
      commandShell: ['auto', 'powershell', 'posix'].includes(shell) ? shell : 'auto'
    };
  }

  function saveSettings() {
    gmValueSet('gopeedEnabled', state.settings.gopeedEnabled);
    gmValueSet('gopeedBase', state.settings.gopeedBase);
    gmValueSet('gopeedToken', state.settings.gopeedToken);
    gmValueSet('commandShell', state.settings.commandShell);
  }

  const state = {
    settings: loadSettings(),
    platform: '',
    link: null,
    shareKey: '',
    panelOpen: false,
    scanAttempted: false,
    scanning: false,
    scanId: 0,
    loaded: false,
    passcode: '',
    nodes: new Map(),
    roots: [],
    fileNodes: [],
    ordered: [],
    context: null,
    title: '',
    scanError: '',
    needPasscode: false,
    warnings: [],
    loginWarning: false,
    loginKnown: false,
    resolving: false,
    pushing: false,
    cancelResolve: false,
    resolveRunId: 0,
    resolvedAt: 0,
    cookieSource: '',
    credentialWarning: '',
    lastLocation: ''
  };

  let ui = null;
  let toastTimer = null;
  const transferredDownloadQueue = [];
  let transferredDownloadActive = false;

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function iconElement(name, className = '') {
    const span = document.createElement('span');
    span.className = 'dd-icon' + (className ? ' ' + className : '');
    span.innerHTML = ICONS[name] || ICONS.file;
    return span;
  }

  function fileTypeIconElement(name, isDir) {
    if (isDir) {
      const icon = iconElement('folder', 'dd-type-icon dd-folder');
      icon.dataset.iconKind = 'folder';
      return icon;
    }
    const kind = getFileIconKind(name);
    const icon = iconElement(ICONS[kind] ? kind : 'file', 'dd-type-icon dd-kind-' + kind);
    icon.dataset.iconKind = kind;
    return icon;
  }

  function createUI() {
    const host = document.createElement('div');
    host.id = 'disk-downloader-root';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    const root = document.createElement('div');
    root.className = 'dd-root';
    root.innerHTML = `
      <button type="button" class="dd-fab" aria-label="打开网盘下载助手" aria-expanded="false">
        ${ICONS.download}
        <span>网盘下载助手</span>
      </button>
      <section class="dd-panel" role="dialog" aria-label="网盘下载助手" hidden>
        <header class="dd-head">
          <div class="dd-brand">
            <span class="dd-logo">${ICONS.download}</span>
            <div class="dd-brand-text">
              <strong>网盘下载助手</strong>
              <small>DiskDownloader v${APP_VERSION}</small>
            </div>
          </div>
          <div class="dd-head-right">
            <span class="dd-platform" data-role="platform">网盘</span>
            <button type="button" class="dd-icon-btn" data-role="close" aria-label="关闭面板" title="关闭">${ICONS.close}</button>
          </div>
        </header>
        <div class="dd-body">
          <div class="dd-share-head">
            <div class="dd-share-title" data-role="share-title">准备读取分享…</div>
            <div class="dd-share-stats" data-role="share-stats"></div>
          </div>
          <div class="dd-passcode" data-role="passcode-row" hidden>
            <label for="dd-passcode-input">提取码</label>
            <input id="dd-passcode-input" data-role="passcode-input" type="text" maxlength="12" autocomplete="off" spellcheck="false" placeholder="请输入提取码">
            <button type="button" class="dd-btn" data-role="passcode-submit">验证并读取</button>
          </div>
          <div class="dd-alert dd-error" data-role="error-box" hidden></div>
          <div class="dd-alert dd-warn" data-role="warn-box" hidden></div>
          <div class="dd-toolbar">
            <button type="button" class="dd-btn" data-role="refresh">${ICONS.refresh}<span>刷新文件</span></button>
            <button type="button" class="dd-btn" data-role="select-all" disabled>全选</button>
            <span class="dd-selection" data-role="selection"></span>
            <button type="button" class="dd-btn dd-primary" data-role="resolve" disabled>解析选中</button>
          </div>
          <div class="dd-progress" data-role="progress" hidden>
            <div class="dd-progress-bar"><span data-role="progress-fill"></span></div>
            <span data-role="progress-label"></span>
          </div>
          <details class="dd-settings" data-role="settings">
            <summary>${ICONS.settings}下载器设置（Gopeed API / 命令格式）</summary>
            <div class="dd-settings-body">
              <label class="dd-switch">
                <input type="checkbox" data-setting="gopeedEnabled">
                <span>
                  <strong>启用 Gopeed API 直接推送</strong>
                  <small>推荐。需在 Gopeed 中启用 TCP 协议；批量发送只支持这种方式。任务会带上 UA、Referer 和 Cookie。</small>
                </span>
              </label>
              <div class="dd-grid-2" data-role="gopeed-fields">
                <label class="dd-field">Gopeed 地址
                  <input type="url" data-setting="gopeedBase" spellcheck="false" autocomplete="off" placeholder="http://127.0.0.1:9999">
                </label>
                <label class="dd-field">API Token（可留空）
                  <input type="password" data-setting="gopeedToken" spellcheck="false" autocomplete="off" placeholder="可选">
                </label>
              </div>
              <label class="dd-field dd-field-inline">命令格式
                <select data-setting="commandShell">
                  <option value="auto">自动</option>
                  <option value="powershell">PowerShell</option>
                  <option value="posix">Bash / zsh</option>
                </select>
              </label>
              <p class="dd-hint" data-role="cookie-hint">下载任务会自动携带 UA、Referer 与 Cookie；不要只把裸直链粘贴到浏览器地址栏或下载器。</p>
              <p class="dd-hint">Gopeed API 默认只允许连接本机（127.0.0.1 / localhost）；任务中会携带 Cookie，请只填写你信任的下载器地址。</p>
              <p class="dd-hint">Gopeed 协议（gopeed://）每次只能创建一个任务；不开启 API 时，可点击每个文件右侧的 Gopeed 按钮。</p>
            </div>
          </details>
          <div class="dd-tree" data-role="tree"></div>
        </div>
        <footer class="dd-foot" data-role="footer" hidden>
          <div class="dd-foot-info">
            <span data-role="resolved-count"></span>
            <span data-role="resolved-time"></span>
            <span data-role="status"></span>
          </div>
          <div class="dd-foot-actions">
            <button type="button" class="dd-btn dd-primary" data-role="browser-download-all" title="用浏览器逐个下载全部已解析文件；如浏览器询问是否允许下载多个文件，请选择允许">全部浏览器下载</button>
            <button type="button" class="dd-btn dd-primary" data-role="send-all">发送全部到 Gopeed</button>
            <button type="button" class="dd-btn" data-role="copy-all-curl">全部 cURL</button>
            <button type="button" class="dd-btn" data-role="copy-all-aria2">全部 aria2c</button>
            <button type="button" class="dd-btn" data-role="copy-all-url">全部 URL</button>
          </div>
        </footer>
      </section>
      <div class="dd-preview" data-role="preview" hidden>
        <section class="dd-preview-dialog" role="dialog" aria-modal="true" aria-label="压缩包在线预览" tabindex="-1">
          <header class="dd-preview-head">
            <div class="dd-preview-heading">
              <span class="dd-preview-format" data-role="preview-format">…</span>
              <div class="dd-preview-title-wrap">
                <strong class="dd-preview-title" data-role="preview-title"></strong>
                <span class="dd-preview-subtitle" data-role="preview-subtitle"></span>
              </div>
            </div>
            <button type="button" class="dd-icon-btn" data-role="preview-close" aria-label="关闭压缩包预览" title="关闭">${ICONS.close}</button>
          </header>
          <div class="dd-preview-body">
            <aside class="dd-preview-side">
              <div class="dd-preview-search-wrap">
                <input type="search" class="dd-preview-search" data-role="preview-search" placeholder="搜索压缩包内文件" aria-label="搜索压缩包内文件" autocomplete="off" spellcheck="false" disabled>
                <span class="dd-preview-count" data-role="preview-count"></span>
              </div>
              <div class="dd-preview-list" data-role="preview-list" role="list">
                <div class="dd-preview-rows" data-role="preview-rows"></div>
              </div>
            </aside>
            <main class="dd-preview-main">
              <div class="dd-preview-file">
                <div class="dd-preview-file-name" data-role="preview-file-name">压缩包在线预览</div>
                <div class="dd-preview-file-meta" data-role="preview-file-meta"></div>
              </div>
              <div class="dd-preview-view" data-role="preview-view" role="region" aria-label="文件预览区"></div>
            </main>
          </div>
        </section>
      </div>
      <div class="dd-toast" data-role="toast" role="status" aria-live="polite" hidden></div>
    `;
    shadow.append(style, root);
    document.documentElement.appendChild(host);

    const query = (selector) => root.querySelector(selector);
    const api = {
      host,
      shadow,
      root,
      rowRefs: new Map(),
      refs: {
        fab: query('.dd-fab'),
        panel: query('.dd-panel'),
        platform: query('[data-role="platform"]'),
        close: query('[data-role="close"]'),
        shareTitle: query('[data-role="share-title"]'),
        shareStats: query('[data-role="share-stats"]'),
        passcodeRow: query('[data-role="passcode-row"]'),
        passcodeInput: query('[data-role="passcode-input"]'),
        passcodeSubmit: query('[data-role="passcode-submit"]'),
        errorBox: query('[data-role="error-box"]'),
        warnBox: query('[data-role="warn-box"]'),
        refresh: query('[data-role="refresh"]'),
        selectAll: query('[data-role="select-all"]'),
        selection: query('[data-role="selection"]'),
        resolve: query('[data-role="resolve"]'),
        progress: query('[data-role="progress"]'),
        progressFill: query('[data-role="progress-fill"]'),
        progressLabel: query('[data-role="progress-label"]'),
        settings: query('[data-role="settings"]'),
        cookieHint: query('[data-role="cookie-hint"]'),
        tree: query('[data-role="tree"]'),
        footer: query('[data-role="footer"]'),
        resolvedCount: query('[data-role="resolved-count"]'),
        resolvedTime: query('[data-role="resolved-time"]'),
        status: query('[data-role="status"]'),
        browserDownloadAll: query('[data-role="browser-download-all"]'),
        sendAll: query('[data-role="send-all"]'),
        gopeedFields: query('[data-role="gopeed-fields"]'),
        copyAllCurl: query('[data-role="copy-all-curl"]'),
        copyAllAria2: query('[data-role="copy-all-aria2"]'),
        copyAllUrl: query('[data-role="copy-all-url"]'),
        preview: query('[data-role="preview"]'),
        previewDialog: query('.dd-preview-dialog'),
        previewClose: query('[data-role="preview-close"]'),
        previewFormat: query('[data-role="preview-format"]'),
        previewTitle: query('[data-role="preview-title"]'),
        previewSubtitle: query('[data-role="preview-subtitle"]'),
        previewSearch: query('[data-role="preview-search"]'),
        previewCount: query('[data-role="preview-count"]'),
        previewList: query('[data-role="preview-list"]'),
        previewRows: query('[data-role="preview-rows"]'),
        previewFileName: query('[data-role="preview-file-name"]'),
        previewFileMeta: query('[data-role="preview-file-meta"]'),
        previewView: query('[data-role="preview-view"]'),
        toast: query('[data-role="toast"]')
      }
    };
    bindUIEvents(api);
    return api;
  }

  function bindUIEvents(app) {
    const refs = app.refs;
    refs.fab.addEventListener('click', () => openPanel());
    refs.close.addEventListener('click', () => closePanel());
    refs.refresh.addEventListener('click', () => {
      if (!state.scanning && !state.resolving) startScan();
    });
    refs.selectAll.addEventListener('click', toggleSelectAll);
    refs.resolve.addEventListener('click', handleResolveClick);
    refs.passcodeSubmit.addEventListener('click', submitPasscode);
    refs.passcodeInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submitPasscode();
      }
    });
    refs.tree.addEventListener('click', handleTreeClick);
    refs.tree.addEventListener('change', handleTreeChange);
    refs.browserDownloadAll.addEventListener('click', () => downloadAllResolvedInBrowser());
    refs.sendAll.addEventListener('click', () => {
      sendAllResolvedToGopeed().catch((error) => {
        showToast(error && error.message ? error.message : '发送到 Gopeed 失败。', 'err', 6000);
      });
    });
    refs.copyAllCurl.addEventListener('click', copyAllCurl);
    refs.copyAllAria2.addEventListener('click', copyAllAria2);
    refs.copyAllUrl.addEventListener('click', copyAllUrl);
    refs.settings.addEventListener('change', handleSettingsChange);
    refs.previewClose.addEventListener('click', () => closePreview());
    refs.preview.addEventListener('click', (event) => {
      if (event.target === refs.preview) closePreview();
    });
    refs.previewSearch.addEventListener('input', handlePreviewSearch);
    refs.previewList.addEventListener('scroll', schedulePreviewWindowRender);
    refs.previewList.addEventListener('click', handlePreviewListClick);
    app.root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (preview.open) {
        event.preventDefault();
        closePreview();
      } else if (state.panelOpen) {
        event.preventDefault();
        closePanel();
      }
    });
  }

  function showToast(message, type = 'info', duration = 3200, action = null) {
    if (!ui) return;
    const element = ui.refs.toast;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    element.replaceChildren();
    const textNode = document.createElement('span');
    textNode.textContent = String(message || '');
    element.appendChild(textNode);
    if (action && action.label && typeof action.onClick === 'function') {
      const actionButton = document.createElement('button');
      actionButton.type = 'button';
      actionButton.className = 'dd-toast-link';
      actionButton.dataset.role = 'toast-link';
      actionButton.textContent = String(action.label);
      actionButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        action.onClick();
      });
      element.appendChild(actionButton);
    }
    element.className = 'dd-toast' + (type === 'ok' ? ' ok' : type === 'err' ? ' err' : '');
    element.hidden = false;
    const currentText = element.textContent;
    if (Number(duration) > 0) {
      toastTimer = setTimeout(() => {
        if (element.textContent === currentText) {
          element.hidden = true;
          element.className = 'dd-toast';
        }
      }, Math.max(1200, Number(duration) || 3200));
    }
  }

  function setStatus(text) {
    if (!ui) return;
    ui.refs.status.textContent = String(text || '');
  }

  function showProgress({ indeterminate = false, label = '', current = 0, total = 0 } = {}) {
    if (!ui) return;
    const progress = ui.refs.progress;
    progress.hidden = false;
    progress.classList.toggle('indeterminate', Boolean(indeterminate));
    if (indeterminate) {
      ui.refs.progressFill.style.width = '0%';
    } else {
      const percent = total > 0 ? Math.max(0, Math.min(100, Math.round((current / total) * 100))) : 0;
      ui.refs.progressFill.style.width = percent + '%';
    }
    ui.refs.progressLabel.textContent = String(label || '');
  }

  function hideProgress() {
    if (!ui) return;
    ui.refs.progress.hidden = true;
    ui.refs.progress.classList.remove('indeterminate');
    ui.refs.progressFill.style.width = '0%';
    ui.refs.progressLabel.textContent = '';
  }

  function setScanProgress(progress) {
    const files = Number(progress && progress.files) || 0;
    showProgress({
      indeterminate: true,
      label: (progress && progress.message ? progress.message : '正在读取目录') + ' · 已发现 ' + files + ' 个文件'
    });
    if (ui && ui.refs.shareStats) ui.refs.shareStats.textContent = files + ' 个文件（读取中）';
  }

  function setResolveProgress(done, total) {
    showProgress({
      indeterminate: false,
      current: done,
      total,
      label: '正在解析直链 ' + done + ' / ' + total
    });
  }

  function setHostVisible(visible) {
    if (!ui) return;
    // :host { all: initial } 会覆盖浏览器默认的 [hidden] 规则，所以显式控制 display。
    ui.host.style.display = visible ? '' : 'none';
  }

  function openPanel() {
    if (!ui || !state.link) return;
    state.panelOpen = true;
    setHostVisible(true);
    ui.refs.panel.hidden = false;
    ui.refs.fab.setAttribute('aria-expanded', 'true');
    if (!state.loaded && !state.scanning && !state.scanAttempted) startScan();
  }

  function closePanel() {
    if (!ui) return;
    state.panelOpen = false;
    ui.refs.panel.hidden = true;
    ui.refs.fab.setAttribute('aria-expanded', 'false');
  }

  function updateHeader() {
    if (!ui) return;
    const platform = state.platform === 'quark' ? '夸克网盘' : state.platform === 'baidu' ? '百度网盘' : '网盘';
    ui.refs.platform.textContent = platform;
    let title = state.title;
    if (!title) {
      title = state.scanning
        ? (state.platform === 'quark' ? '正在读取夸克分享…' : '正在读取百度分享…')
        : (state.platform === 'quark' ? '夸克网盘分享' : '百度网盘分享');
    }
    ui.refs.shareTitle.textContent = title;
    ui.refs.shareTitle.title = title;
    if (state.loaded) {
      let totalSize = 0;
      for (const rootId of state.roots) {
        const root = state.nodes.get(rootId);
        if (root) totalSize += root.totalSize || 0;
      }
      const folderCount = state.ordered.filter((node) => node.isDir).length;
      ui.refs.shareStats.textContent =
        state.fileNodes.length +
        ' 个文件' +
        (folderCount ? ' · ' + folderCount + ' 个文件夹' : '') +
        ' · ' +
        formatBytes(totalSize);
    } else if (state.scanning) {
      ui.refs.shareStats.textContent = '读取中…';
    } else {
      ui.refs.shareStats.textContent = '';
    }
  }

  function updatePasscodePrompt() {
    if (!ui) return;
    ui.refs.passcodeRow.hidden = !state.needPasscode;
    ui.refs.passcodeInput.disabled = state.scanning;
    ui.refs.passcodeSubmit.disabled = state.scanning;
    if (state.needPasscode && !ui.refs.passcodeInput.value && state.passcode) {
      ui.refs.passcodeInput.value = state.passcode;
    }
  }

  function updateAlerts() {
    if (!ui) return;
    if (state.scanError) {
      ui.refs.errorBox.hidden = false;
      ui.refs.errorBox.textContent = state.scanError;
    } else {
      ui.refs.errorBox.hidden = true;
      ui.refs.errorBox.textContent = '';
    }
    const notices = [];
    if (state.loginWarning) {
      notices.push('页面显示未登录百度网盘。分享直链一般需要登录后刷新页面再解析。');
    }
    if (state.warnings.length) {
      notices.push(...state.warnings.slice(0, 3));
      if (state.warnings.length > 3) notices.push('另有 ' + (state.warnings.length - 3) + ' 条警告。');
    }
    if (state.credentialWarning) notices.push(state.credentialWarning);
    if (notices.length) {
      ui.refs.warnBox.hidden = false;
      ui.refs.warnBox.textContent = notices.join('\n');
    } else {
      ui.refs.warnBox.hidden = true;
      ui.refs.warnBox.textContent = '';
    }
  }

  function refreshCredentialHint() {
    if (!ui) return;
    let text = '下载任务会自动携带 UA、Referer 与 Cookie；不要只把裸直链粘贴到浏览器地址栏或下载器。';
    if (state.cookieSource === 'gm') text += ' 凭据来源：GM_cookie（含浏览器 Cookie）。';
    else if (state.cookieSource === 'document') text += ' 凭据来源：页面可见 Cookie。';
    else if (state.cookieSource === 'none') text += ' 未能读取任何 Cookie。';
    if (state.credentialWarning) text += ' ' + state.credentialWarning;
    ui.refs.cookieHint.textContent = text;
    ui.refs.cookieHint.classList.toggle('dd-warn-text', Boolean(state.credentialWarning));
  }

  function updateGopeedFieldsDisabled() {
    if (!ui || !ui.refs.gopeedFields) return;
    const disabled = !state.settings.gopeedEnabled;
    ui.refs.gopeedFields.querySelectorAll('input').forEach((input) => {
      input.disabled = disabled;
    });
  }

  function loadSettingsIntoUI() {
    if (!ui) return;
    const find = (name) => ui.refs.settings.querySelector('[data-setting="' + name + '"]');
    const enabled = find('gopeedEnabled');
    const base = find('gopeedBase');
    const token = find('gopeedToken');
    const shell = find('commandShell');
    if (enabled) enabled.checked = Boolean(state.settings.gopeedEnabled);
    if (base) base.value = state.settings.gopeedBase || '';
    if (token) token.value = state.settings.gopeedToken || '';
    if (shell) shell.value = state.settings.commandShell || 'auto';
    updateGopeedFieldsDisabled();
    refreshCredentialHint();
  }

  function handleSettingsChange(event) {
    const field = event.target.closest('[data-setting]');
    if (!field) return;
    const key = field.dataset.setting;
    if (key === 'gopeedEnabled') {
      state.settings.gopeedEnabled = Boolean(field.checked);
      updateGopeedFieldsDisabled();
    } else if (key === 'commandShell') {
      state.settings.commandShell = ['auto', 'powershell', 'posix'].includes(field.value) ? field.value : 'auto';
    } else if (key === 'gopeedBase' || key === 'gopeedToken') {
      state.settings[key] = String(field.value || '').trim();
    }
    saveSettings();
    updateFooter();
  }

  function createRow(node) {
    const row = createElement('div', 'dd-row');
    row.dataset.id = node.id;
    row.style.setProperty('--depth', String(node.depth));

    const main = createElement('div', 'dd-main');
    if (node.isDir && node.childrenIds.length) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'dd-chevron';
      toggle.dataset.action = 'toggle';
      toggle.setAttribute('aria-expanded', String(!node.collapsed));
      toggle.setAttribute('aria-label', node.collapsed ? '展开文件夹' : '折叠文件夹');
      toggle.title = node.collapsed ? '展开' : '折叠';
      toggle.innerHTML = node.collapsed ? ICONS.chevronRight : ICONS.chevronDown;
      main.append(toggle);
    } else {
      main.append(createElement('span', 'dd-chevron-spacer'));
    }

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.role = 'select';
    checkbox.setAttribute('aria-label', (node.isDir ? '选择文件夹 ' : '选择文件 ') + node.name);
    main.append(checkbox);

    main.append(fileTypeIconElement(node.name, node.isDir));

    const name = createElement('span', 'dd-name', node.name);
    name.title = node.relPath;
    main.append(name);

    const side = createElement('div', 'dd-side');
    const size = createElement(
      'span',
      'dd-size',
      node.isDir ? (node.leafCount ? formatBytes(node.totalSize) : '空文件夹') : formatBytes(node.size)
    );
    side.append(size);

    const badge = createElement('span', 'dd-badge');
    badge.hidden = true;
    side.append(badge);

    const actions = createElement('div', 'dd-actions');
    side.append(actions);
    row.append(main, side);

    ui.rowRefs.set(node.id, { row, checkbox, badge, actions, size });
    // 压缩包即使还没解析直链，也要先显示“预览”入口。
    updateRowState(node);
    return row;
  }

  function buildRowActions(node) {
    const archiveCandidate = getArchivePreviewCandidate(node.name);
    const definitions = [];
    if (archiveCandidate) {
      definitions.push(['预览', 'preview', 'dd-mini dd-mini-primary', '在线预览压缩包内容（ZIP / RAR / 7z；不支持加密和分卷）']);
    }
    if (node.status === 'resolved' && node.result && node.result.url) {
      definitions.push(
        ['浏览器下载', 'browser-download', 'dd-mini dd-mini-primary', '用浏览器直接下载已解析的直链（自动开始）'],
        ['Gopeed', 'gopeed', 'dd-mini', '把带 UA / Referer / Cookie 的下载任务发送到 Gopeed'],
        ['cURL', 'curl', 'dd-mini', '复制带 UA / Referer / Cookie 的 cURL 命令'],
        ['aria2', 'aria2', 'dd-mini', '复制带请求头的 aria2c 命令'],
        ['URL', 'url', 'dd-mini', '复制直链。百度大文件地址不能粘贴到浏览器地址栏，点击后会改用带请求头的下载']
      );
    }
    return definitions.map(([label, action, className, title]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = className;
      button.dataset.action = action;
      button.textContent = label;
      button.title = title;
      return button;
    });
  }

  function updateRowState(node) {
    if (!ui) return;
    const refs = ui.rowRefs.get(node.id);
    if (!refs) return;
    let text = '';
    let className = 'dd-badge';
    let title = '';
    if (node.status === 'resolved' && node.result) {
      text = '已解析';
      className += ' ok';
      title = node.result.resolvedAt ? '解析于 ' + formatClock(node.result.resolvedAt) : '';
    } else if (node.status === 'error') {
      text = '失败';
      className += ' err';
      title = node.error || '解析失败';
    } else if (node.status === 'resolving') {
      text = '解析中';
      className += ' busy';
    }
    refs.badge.className = className;
    refs.badge.textContent = text;
    refs.badge.title = title;
    refs.badge.hidden = !text;
    if (node.status === 'error') refs.badge.dataset.action = 'error';
    else delete refs.badge.dataset.action;
    refs.actions.replaceChildren(...buildRowActions(node));
  }

  function refreshAllRowStates() {
    if (!ui) return;
    for (const node of state.fileNodes) updateRowState(node);
  }

  function renderEmpty(title, message, spinner = false) {
    ui.rowRefs.clear();
    const box = createElement('div', 'dd-empty');
    if (spinner) box.append(createElement('div', 'dd-spinner'));
    if (title) box.append(createElement('strong', '', title));
    if (message) box.append(createElement('span', '', message));
    ui.refs.tree.replaceChildren(box);
  }

  function renderTree() {
    if (!ui) return;
    if (state.scanning) {
      renderEmpty('正在读取分享目录', '正在获取文件列表，请稍候…', true);
      return;
    }
    if (!state.loaded) {
      if (state.scanError) renderEmpty('暂时没有文件列表', '请根据上方提示处理后点击“刷新文件”。');
      else renderEmpty('', '准备读取分享…');
      return;
    }
    if (!state.fileNodes.length) {
      renderEmpty('空分享', '这个分享里没有可下载的文件。');
      return;
    }
    ui.rowRefs.clear();
    const fragment = document.createDocumentFragment();
    const order = getRenderOrder({ nodes: state.nodes, roots: state.roots });
    for (const item of order) {
      const row = createRow(item.node);
      row.hidden = item.hidden;
      fragment.append(row);
    }
    ui.refs.tree.replaceChildren(fragment);
    syncSelectionUI();
  }

  function refreshVisibility() {
    if (!ui) return;
    const order = getRenderOrder({ nodes: state.nodes, roots: state.roots });
    for (const item of order) {
      const refs = ui.rowRefs.get(item.node.id);
      if (refs) refs.row.hidden = item.hidden;
    }
  }

  function updateControls(totals = null) {
    if (!ui) return;
    const metrics = totals || computeSelectionStates(state.nodes, state.roots);
    const selected = metrics.selectedCount;
    const total = state.fileNodes.length;
    let totalSize = 0;
    for (const rootId of state.roots) {
      const root = state.nodes.get(rootId);
      if (root) totalSize += root.totalSize || 0;
    }
    if (state.loaded) {
      ui.refs.selection.textContent =
        selected + ' 个已选 · ' + formatBytes(metrics.selectedSize) + ' / 共 ' + total + ' 个 · ' + formatBytes(totalSize);
      ui.refs.selectAll.textContent = total > 0 && selected === total ? '取消全选' : '全选';
    } else {
      ui.refs.selection.textContent = state.scanning ? '正在读取目录…' : '';
      ui.refs.selectAll.textContent = '全选';
    }
    ui.refs.refresh.disabled = state.scanning || state.resolving;
    const refreshLabel = ui.refs.refresh.querySelector('span');
    if (refreshLabel) refreshLabel.textContent = state.scanning ? '读取中…' : '刷新文件';
    ui.refs.selectAll.disabled = !state.loaded || total === 0 || state.scanning || state.resolving;

    if (state.resolving) {
      ui.refs.resolve.textContent = state.cancelResolve ? '正在停止…' : '停止解析';
      ui.refs.resolve.classList.add('dd-stop');
      ui.refs.resolve.disabled = Boolean(state.cancelResolve);
      ui.refs.resolve.title = state.cancelResolve ? '正在停止当前解析任务' : '停止当前解析任务';
    } else if (state.scanning) {
      ui.refs.resolve.textContent = '解析选中';
      ui.refs.resolve.classList.remove('dd-stop');
      ui.refs.resolve.disabled = true;
      ui.refs.resolve.title = '';
    } else {
      ui.refs.resolve.textContent = selected > 0 ? '解析选中（' + selected + '）' : '解析选中';
      ui.refs.resolve.classList.remove('dd-stop');
      ui.refs.resolve.disabled = !state.loaded || selected === 0;
      ui.refs.resolve.title = '';
    }
    ui.refs.passcodeInput.disabled = state.scanning;
    ui.refs.passcodeSubmit.disabled = state.scanning;
  }

  function syncSelectionUI() {
    if (!ui) return;
    const totals = computeSelectionStates(state.nodes, state.roots);
    for (const node of state.nodes.values()) {
      const refs = ui.rowRefs.get(node.id);
      if (!refs) continue;
      if (node.isDir) {
        refs.checkbox.checked = node._leafCount > 0 && node._selectedCount === node._leafCount;
        refs.checkbox.indeterminate = node._selectedCount > 0 && node._selectedCount < node._leafCount;
        refs.checkbox.disabled = node._leafCount === 0;
      } else {
        refs.checkbox.checked = Boolean(node.selected);
        refs.checkbox.indeterminate = false;
        refs.checkbox.disabled = false;
      }
    }
    updateControls(totals);
  }

  function toggleSelectAll() {
    if (!state.loaded || state.scanning || state.resolving) return;
    const metrics = computeSelectionStates(state.nodes, state.roots);
    const selectAll = metrics.selectedCount < state.fileNodes.length;
    for (const node of state.fileNodes) node.selected = selectAll;
    syncSelectionUI();
  }

  function updateFooter() {
    if (!ui) return;
    const resolved = state.fileNodes.filter((node) => node.result && node.result.url);
    if (!resolved.length) {
      ui.refs.footer.hidden = true;
      ui.refs.resolvedCount.textContent = '';
      ui.refs.resolvedTime.textContent = '';
      return;
    }
    ui.refs.footer.hidden = false;
    ui.refs.resolvedCount.textContent = '已解析 ' + resolved.length + ' 个文件';
    ui.refs.resolvedTime.textContent = state.resolvedAt ? '最近解析 ' + formatClock(state.resolvedAt) : '';
    ui.refs.browserDownloadAll.disabled = state.pushing;
    ui.refs.sendAll.disabled = state.pushing;
    ui.refs.sendAll.title = state.settings.gopeedEnabled
      ? '通过 Gopeed API 批量创建下载任务'
      : '需要先在“下载器设置”中启用 Gopeed API';
    ui.refs.copyAllCurl.disabled = state.pushing;
    ui.refs.copyAllAria2.disabled = state.pushing;
    ui.refs.copyAllUrl.disabled = state.pushing;
  }

  function resolvedEntry(node) {
    return {
      url: node.result.url,
      name: node.name,
      downloadName: node.downloadName || sanitizeFileName(node.name),
      headers: node.result.headers || {}
    };
  }

  function entryFromNode(node) {
    assignResolvedNames(state.fileNodes);
    return resolvedEntry(node);
  }

  function handleTreeClick(event) {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const row = button.closest('.dd-row');
    const node = row ? state.nodes.get(row.dataset.id) : null;
    if (!node) return;
    const action = button.dataset.action;
    if (action === 'error') {
      if (node.error) showToast(node.error, 'err', 6000);
      return;
    }
    if (action === 'toggle') {
      if (!node.isDir || !node.childrenIds.length) return;
      node.collapsed = !node.collapsed;
      button.setAttribute('aria-expanded', String(!node.collapsed));
      button.setAttribute('aria-label', node.collapsed ? '展开文件夹' : '折叠文件夹');
      button.title = node.collapsed ? '展开' : '折叠';
      button.innerHTML = node.collapsed ? ICONS.chevronRight : ICONS.chevronDown;
      refreshVisibility();
      return;
    }
    if (action === 'preview') {
      openPreviewForNode(node);
      return;
    }
    if (action === 'browser-download') {
      if (!node.result) return;
      assignResolvedNames(state.fileNodes);
      startBrowserDownload(node);
      return;
    }
    if (action === 'gopeed') {
      if (!node.result) return;
      sendNodeToGopeed(node).catch((error) => {
        showToast(error && error.message ? error.message : '发送到 Gopeed 失败。', 'err', 6000);
      });
      return;
    }
    if (!node.result) return;
    if (action === 'curl') {
      const entry = entryFromNode(node);
      copyResolvedText(buildCurlCommand(entry, effectiveShell()), '已复制 cURL 命令');
    } else if (action === 'aria2') {
      const entry = entryFromNode(node);
      copyResolvedText(buildAria2Command(entry, effectiveShell()), '已复制 aria2c 命令');
    } else if (action === 'url') {
      const needsClient = Boolean(node.result.preferGmDownload) || baiduUrlNeedsClientDownload(node.result.url);
      if (needsClient) {
        assignResolvedNames(state.fileNodes);
        startBrowserDownload(node, { quiet: true });
      }
      copyResolvedText(node.result.url, urlCopyHint(node.result.url));
    }
  }

  function handleTreeChange(event) {
    const checkbox = event.target.closest('input[data-role="select"]');
    if (!checkbox) return;
    const row = checkbox.closest('.dd-row');
    const node = row ? state.nodes.get(row.dataset.id) : null;
    if (!node) return;
    if (node.isDir) {
      setFolderSelection(state.nodes, node.id, checkbox.checked);
    } else {
      node.selected = Boolean(checkbox.checked);
    }
    syncSelectionUI();
  }

  async function startScan() {
    if (!ui || !state.link || state.scanning || state.resolving) return;
    const scanId = ++state.scanId;
    const link = state.link;
    state.scanning = true;
    state.scanAttempted = true;
    state.loaded = false;
    state.scanError = '';
    state.needPasscode = false;
    state.warnings = [];
    state.loginWarning = false;
    state.loginKnown = false;
    state.title = '';
    state.context = null;
    state.nodes = new Map();
    state.roots = [];
    state.fileNodes = [];
    state.ordered = [];
    state.resolving = false;
    state.cancelResolve = false;
    state.resolvedAt = 0;
    state.credentialWarning = '';
    ui.rowRefs.clear();

    updateHeader();
    updateAlerts();
    renderTree();
    updatePasscodePrompt();
    updateControls();
    updateFooter();
    setScanProgress({ kind: 'scan', files: 0, folders: 0, message: '正在读取分享目录' });

    try {
      const result = await scanShare(link, state.passcode, (progress) => {
        if (scanId !== state.scanId) return;
        setScanProgress(progress);
      });
      if (scanId !== state.scanId) return;
      state.scanning = false;
      state.loaded = true;
      state.title = result.title || '';
      state.warnings = Array.isArray(result.warnings) ? result.warnings : [];
      state.loginWarning = Boolean(result.loginWarning);
      state.loginKnown = Boolean(result.loginKnown);
      state.context = result.context || null;
      state.nodes = result.nodes;
      state.roots = result.roots;
      state.fileNodes = result.fileNodes;
      state.ordered = result.ordered;
      state.scanError = '';
      state.needPasscode = false;
      hideProgress();
      updateHeader();
      updateAlerts();
      renderTree();
      updatePasscodePrompt();
      updateControls();
      updateFooter();
      refreshCredentialHint();
    } catch (error) {
      if (scanId !== state.scanId) return;
      state.scanning = false;
      state.loaded = false;
      state.scanError = error && error.message ? error.message : '读取分享失败。';
      state.needPasscode = Boolean(error && error.needPasscode);
      state.nodes = new Map();
      state.roots = [];
      state.fileNodes = [];
      state.ordered = [];
      hideProgress();
      updateHeader();
      updateAlerts();
      renderTree();
      updatePasscodePrompt();
      updateControls();
      updateFooter();
      if (state.needPasscode) {
        setTimeout(() => {
          try {
            ui.refs.passcodeInput.focus();
            ui.refs.passcodeInput.select();
          } catch {
            // ignore
          }
        }, 60);
      }
    }
  }

  function submitPasscode() {
    if (state.scanning) return;
    const code = String(ui.refs.passcodeInput.value || '').trim();
    if (!code) {
      showToast('请输入提取码。', 'info');
      ui.refs.passcodeInput.focus();
      return;
    }
    state.passcode = code;
    startScan();
  }

  async function handleResolveClick() {
    if (!ui) return;
    if (state.resolving) {
      state.cancelResolve = true;
      updateControls();
      return;
    }
    if (!state.loaded || state.scanning) return;
    const selected = state.fileNodes.filter((node) => node.selected);
    if (!selected.length) {
      showToast('请先勾选至少一个文件。', 'info');
      return;
    }
    if (selected.length > LIMITS.maxResolveFiles) {
      showToast('一次最多解析 ' + LIMITS.maxResolveFiles + ' 个文件，请分批选择。', 'err', 6000);
      return;
    }
    if (state.platform === 'baidu' && selected.length > LIMITS.baiduShareDirectSoftLimit) {
      showToast('百度分享页通常一次最多取 20 个直链，超出部分可能失败；本次选择 ' + selected.length + ' 个。', 'info', 6000);
    }
    if (!state.context) {
      showToast('缺少分享上下文，请点击“刷新文件”重新读取。', 'err');
      return;
    }

    state.resolving = true;
    state.cancelResolve = false;
    const runId = ++state.resolveRunId;
    const total = selected.length;
    setResolveProgress(0, total);
    updateControls();
    updateFooter();

    let cookieInfo = { header: '', source: 'none' };
    try {
      cookieInfo = await collectCookieHeader(state.platform);
    } catch {
      cookieInfo = { header: '', source: 'none' };
    }
    if (runId !== state.resolveRunId) return;
    state.cookieSource = cookieInfo.source;
    state.credentialWarning = credentialWarningFor(state.platform, cookieInfo.header, state.context);
    if (state.platform === 'baidu' && state.context && !state.context.sekey) {
      state.context.sekey = decodeSekey(getCookieValue(cookieInfo.header, 'BDCLND'));
    }
    refreshCredentialHint();
    updateAlerts();

    const referer = state.platform === 'quark' ? 'https://pan.quark.cn/' : location.href.split('#')[0];
    const headers = buildDownloadHeaders(state.platform, {
      cookie: cookieInfo.header,
      referer,
      userAgent: navigator.userAgent || ''
    });

    const hooks = {
      cancelled: () => state.cancelResolve || runId !== state.resolveRunId,
      rowChanged: (node) => {
        if (runId !== state.resolveRunId) return;
        updateRowState(node);
        updateFooter();
      },
      progress: ({ done, total: all }) => {
        if (runId !== state.resolveRunId) return;
        setResolveProgress(done, all);
      }
    };

    let failure = null;
    try {
      await resolveNodes(state.platform, selected, state.context, headers, hooks);
    } catch (error) {
      failure = error;
    } finally {
      if (runId === state.resolveRunId) {
        const wasCancelled = state.cancelResolve;
        state.resolving = false;
        state.cancelResolve = false;
        state.resolvedAt = Date.now();
        if (state.platform === 'baidu' && state.context && state.context.authenticated) {
          state.loginWarning = false;
        }
        assignResolvedNames(state.fileNodes);
        refreshAllRowStates();
        hideProgress();
        updateControls();
        updateFooter();
        updateAlerts();
        refreshCredentialHint();
        const success = selected.filter((node) => node.result && node.result.url).length;
        const failed = selected.filter((node) => node.status === 'error').length;
        const transferred = state.context && state.context.transferDir
          ? selected.filter((node) => node.result && node.result.preferGmDownload).length
          : 0;
        if (failure) {
          showToast('解析中断：' + failure.message, 'err', 7000);
        } else if (wasCancelled) {
          showToast('已停止。当前已解析 ' + success + ' 个文件。', 'info', 4000);
        } else if (failed) {
          showToast('解析完成：成功 ' + success + ' 个，失败 ' + failed + ' 个。', 'info', 5000);
        } else if (transferred) {
          showToast(
            '解析完成：' + success + ' 个文件。其中 ' + transferred + ' 个已临时转存到“我的网盘” ' +
              state.context.transferDir + '，下载完成后可手动删除。',
            'ok',
            8000
          );
        } else {
          showToast('解析完成：' + success + ' 个文件。', 'ok');
        }
      }
    }
  }

  async function copyAllCurl() {
    const entries = resolvedEntriesForCopy();
    if (!entries.length) {
      showToast('还没有已解析的文件。', 'info');
      return;
    }
    const shell = effectiveShell();
    await copyResolvedText(entries.map((entry) => buildCurlCommand(entry, shell)).join('\n'), '已复制全部 cURL 命令。');
  }

  async function copyAllAria2() {
    const entries = resolvedEntriesForCopy();
    if (!entries.length) {
      showToast('还没有已解析的文件。', 'info');
      return;
    }
    const shell = effectiveShell();
    await copyResolvedText(entries.map((entry) => buildAria2Command(entry, shell)).join('\n'), '已复制全部 aria2c 命令。');
  }

  async function copyAllUrl() {
    const entries = resolvedEntriesForCopy();
    if (!entries.length) {
      showToast('还没有已解析的文件。', 'info');
      return;
    }
    const needsClient = entries.some((entry) => baiduUrlNeedsClientDownload(entry.url));
    await copyResolvedText(
      entries.map((entry) => entry.url).join('\n'),
      needsClient
        ? '已复制全部直链。其中百度大文件地址不能直接粘贴到浏览器地址栏，请对单个文件点 URL、浏览器下载或 Gopeed。'
        : '已复制全部直链。若下载器返回 401/403，请改用浏览器下载或 cURL（会带上请求头）。'
    );
  }

  // ==========================================================================
  // 运行时：压缩包在线预览
  // ==========================================================================

  const PREVIEW_LIMITS = {
    textBytes: 1024 * 1024,
    rarTextSourceBytes: 24 * 1024 * 1024,
    imageBytes: 40 * 1024 * 1024,
    videoBytes: 200 * 1024 * 1024,
    audioBytes: 120 * 1024 * 1024,
    pdfBytes: 80 * 1024 * 1024,
    officeBytes: 60 * 1024 * 1024,
    officePartBytes: 24 * 1024 * 1024,
    officeSheetRows: 2000,
    officeSheetCols: 200,
    officeSlides: 300,
    rangeChunkBytes: 256 * 1024,
    rangeCacheBytes: 48 * 1024 * 1024,
    rangeDirectBytes: 1024 * 1024,
    probeMaxBytes: 512 * 1024,
    rowHeight: 36,
    overscanRows: 6
  };

  class PreviewError extends Error {
    constructor(code, message) {
      super(message);
      this.name = 'PreviewError';
      this.code = code;
    }
  }

  const preview = {
    open: false,
    token: 0,
    entryToken: 0,
    session: null,
    entries: [],
    treeRoot: null,
    treeNodes: new Map(),
    leafNodes: [],
    rows: [],
    expanded: new Set(),
    selectedIndex: -1,
    objectUrls: new Set(),
    renderScheduled: false
  };

  function ensurePreviewPolyfills() {
    if (typeof Uint8Array === 'undefined') return;
    const proto = Uint8Array.prototype;
    try {
      // uint8-util（random-access-archive 的依赖）会直接调用这两个 2025 年才普及的方法。
      // 旧版内核没有它们时补上最小实现，不影响新版浏览器的原生方法。
      if (typeof proto.toHex !== 'function') {
        Object.defineProperty(proto, 'toHex', {
          configurable: true,
          writable: true,
          value: function toHex() {
            const hex = '0123456789abcdef';
            let output = '';
            for (let index = 0; index < this.length; index += 1) {
              const value = this[index];
              output += hex[value >> 4] + hex[value & 15];
            }
            return output;
          }
        });
      }
      if (typeof proto.toBase64 !== 'function') {
        Object.defineProperty(proto, 'toBase64', {
          configurable: true,
          writable: true,
          value: function toBase64() {
            let binary = '';
            const chunk = 0x8000;
            for (let index = 0; index < this.length; index += chunk) {
              binary += String.fromCharCode.apply(null, this.subarray(index, Math.min(this.length, index + chunk)));
            }
            return btoa(binary);
          }
        });
      }
    } catch {
      // 页面可能冻结了内置原型；如果方法确实缺失，预览时会给出浏览器不支持提示。
    }
  }

  function previewSetFormatBadge(format) {
    if (!ui) return;
    ui.refs.previewFormat.textContent = format === '7z' ? '7Z' : format === 'rar' ? 'RAR' : format === 'zip' ? 'ZIP' : '…';
  }

  function previewSetFileHead(name, meta) {
    if (!ui) return;
    ui.refs.previewFileName.textContent = name || '';
    ui.refs.previewFileName.title = name || '';
    ui.refs.previewFileMeta.textContent = meta || '';
  }

  function previewCenterView(children) {
    if (!ui) return;
    const view = ui.refs.previewView;
    view.className = 'dd-preview-view dd-preview-center';
    view.replaceChildren(...children);
  }

  function previewRevokeObjectUrls() {
    if (!preview.objectUrls.size) return;
    for (const url of preview.objectUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    preview.objectUrls.clear();
  }

  function previewDisposeSession(session) {
    if (!session) return;
    if (session.rar && typeof session.rar.dispose === 'function') {
      try {
        session.rar.dispose();
      } catch {
        // ignore
      }
    }
  }

  function previewReleaseSession() {
    const session = preview.session;
    preview.session = null;
    previewDisposeSession(session);
    preview.entries = [];
    preview.treeRoot = null;
    preview.treeNodes.clear();
    preview.leafNodes = [];
    preview.rows = [];
    preview.expanded.clear();
    preview.selectedIndex = -1;
    previewRevokeObjectUrls();
  }

  function previewShowLoading(message) {
    if (!ui) return;
    previewRevokeObjectUrls();
    previewCenterView([createElement('div', 'dd-spinner'), createElement('span', '', message)]);
  }

  function previewShowEmpty(title, message) {
    if (!ui) return;
    previewRevokeObjectUrls();
    const nodes = [];
    if (title) nodes.push(createElement('strong', '', title));
    if (message) nodes.push(createElement('p', '', message));
    previewCenterView(nodes);
  }

  function previewShowEntryFailure(title, message) {
    if (!ui) return;
    previewRevokeObjectUrls();
    previewCenterView([createElement('strong', '', title), createElement('p', '', message)]);
  }

  function describePreviewError(error) {
    const code = String((error && error.code) || '');
    const raw = String((error && error.message) || error || '').trim();
    const lower = raw.toLowerCase();
    if (code === 'RANGE_UNSUPPORTED') {
      return {
        title: '下载地址不支持分段读取',
        message: '该下载地址没有返回 Range 分段数据，因此无法只读取压缩包的一部分。可以正常下载压缩包后在本地解压查看。'
      };
    }
    if (code === 'LINK_EXPIRED') {
      return {
        title: '下载链接不可用',
        message: raw || '下载链接已失效或缺少访问权限，请关闭预览、刷新文件后重新解析。'
      };
    }
    if (code === 'PASSWORD_REQUIRED' || code === 'UNSUPPORTED_ENCRYPTION' || code === 'ENCRYPTED' || /encrypted|password|密码|加密/i.test(raw)) {
      return {
        title: '不支持加密压缩包',
        message: '检测到加密或受密码保护的压缩包。当前版本只支持普通未加密压缩包，不会尝试密码或破解。'
      };
    }
    if (code === 'UNSUPPORTED_MULTIVOLUME' || /multi[- ]?volume|分卷/i.test(raw)) {
      return {
        title: '不支持分卷压缩包',
        message: '检测到分卷压缩包。当前版本不支持直接预览分卷，请先合并为单个普通压缩包。'
      };
    }
    if (code === 'UNSUPPORTED_COMPRESSION' || /unsupported compression|unsupported method|compression method|unknown method/i.test(raw)) {
      return {
        title: '不支持的压缩方式',
        message: '这个压缩包使用了预览组件不支持的压缩算法（例如部分 7z 的 PPMd、BCJ2 等）。当前版本无法在线预览它。'
      };
    }
    if (code === 'UNSUPPORTED_FORMAT' || code === 'FORMAT_MISMATCH') {
      return {
        title: '不支持的压缩包格式',
        message: raw || '当前只能在线预览 ZIP、RAR、7z 格式。'
      };
    }
    if (code === 'TRUNCATED' || code === 'CORRUPT_ARCHIVE' || code === 'INTEGRITY_ERROR' || /corrupt|truncated|checksum|\bcrc\b|invalid zip|invalid rar|bad archive/i.test(raw)) {
      return {
        title: '压缩包不完整或已损坏',
        message: '读取压缩包索引或数据失败。请确认文件没有损坏，并确认下载链接可正常使用。'
      };
    }
    if (code === 'UNSUPPORTED_BROWSER') {
      return {
        title: '当前浏览器无法运行预览组件',
        message: raw || '在线预览需要较新的浏览器并支持 WebAssembly、DecompressionStream 等能力。请更新到最新版 Chrome、Edge 或 Firefox 后重试。'
      };
    }
    if (code === 'UNSUPPORTED_MEDIA') {
      return {
        title: '浏览器无法播放这个媒体文件',
        message: raw || '当前浏览器不支持该视频或音频的容器或编码。'
      };
    }
    if (code === 'OFFICE_PARSE') {
      return {
        title: '无法解析这个文档',
        message: raw || '文件可能已损坏、已加密，或不是当前版本支持的标准 Office 格式。'
      };
    }
    if (code === 'TOO_LARGE') {
      return {
        title: '文件超过预览大小上限',
        message: raw || '这个文件较大，暂不读取内容预览。'
      };
    }
    if (/webassembly|wasm|compileerror/i.test(raw)) {
      return {
        title: '预览组件初始化失败',
        message: '当前页面的安全策略可能禁止了 WebAssembly，或浏览器版本过旧。请更新到最新版 Chrome、Edge 或 Firefox 后重试；如果仍然失败，请反馈页面地址和压缩包类型。'
      };
    }
    if (code === 'NETWORK' || /failed to fetch|network|网络/i.test(raw)) {
      return {
        title: '读取压缩包数据失败',
        message: /@connect|脚本管理器/.test(raw) ? raw : '读取压缩包数据时网络请求失败，请检查网络后重试。'
      };
    }
    return {
      title: '无法预览',
      message: raw || '读取压缩包时发生未知错误。'
    };
  }

  function previewHttpError(status) {
    if (status === 401 || status === 403 || status === 404 || status === 410) {
      return new PreviewError('LINK_EXPIRED', '读取压缩包失败（HTTP ' + status + '）：下载链接可能已过期或缺少权限。请关闭预览，刷新文件后重新解析。');
    }
    return new PreviewError('NETWORK', '读取压缩包失败（HTTP ' + status + '）。');
  }

  function previewParseResponseHeaders(raw) {
    const headers = {};
    if (!raw) return headers;
    if (typeof raw === 'object') {
      for (const [key, value] of Object.entries(raw)) headers[String(key).toLowerCase()] = String(value);
      return headers;
    }
    for (const line of String(raw).split(/\r?\n/)) {
      const index = line.indexOf(':');
      if (index > 0) headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim();
    }
    return headers;
  }

  function previewBinaryRequest(url, headers, start, end, options = {}) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest !== 'function') {
        reject(new PreviewError('NETWORK', '当前脚本管理器不支持 GM_xmlhttpRequest，无法读取压缩包数据。'));
        return;
      }
      let settled = false;
      let requestRef = null;
      let guardAborted = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      const requestHeaders = {};
      for (const [key, value] of Object.entries(headers || {})) {
        if (value !== undefined && value !== null && String(value) !== '') requestHeaders[key] = String(value);
      }
      requestHeaders.Range = 'bytes=' + start + '-' + (end - 1);
      requestHeaders['Accept-Encoding'] = 'identity';
      const maxBytes = Number(options.maxBytes) || 0;
      try {
        requestRef = GM_xmlhttpRequest({
          method: 'GET',
          url,
          headers: requestHeaders,
          responseType: 'arraybuffer',
          timeout: options.timeout ?? 60000,
          onprogress: (event) => {
            if (settled || !maxBytes) return;
            const loaded = event ? Number(event.loaded) : NaN;
            if (Number.isFinite(loaded) && loaded > maxBytes) {
              guardAborted = true;
              finish(reject, new PreviewError('RANGE_UNSUPPORTED', '该下载地址返回了完整文件而不是分段数据。'));
              try {
                if (requestRef && typeof requestRef.abort === 'function') requestRef.abort();
              } catch {
                // ignore
              }
            }
          },
          onload: (response) => {
            if (settled) return;
            if (!response) {
              finish(reject, new PreviewError('NETWORK', '脚本管理器的网络请求失败，请检查网络或 @connect 权限。'));
              return;
            }
            const status = Number(response.status) || 0;
            const payload = response.response;
            let body = null;
            if (payload && typeof payload === 'object' && typeof payload.byteLength === 'number') {
              if (ArrayBuffer.isView(payload)) body = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
              else body = new Uint8Array(payload);
            } else if (typeof payload === 'string') {
              body = new Uint8Array(payload.length);
              for (let index = 0; index < payload.length; index += 1) body[index] = payload.charCodeAt(index) & 255;
            } else if (typeof response.responseText === 'string' && response.responseText) {
              body = new Uint8Array(response.responseText.length);
              for (let index = 0; index < response.responseText.length; index += 1) body[index] = response.responseText.charCodeAt(index) & 255;
            } else {
              body = new Uint8Array(0);
            }
            finish(resolve, {
              status,
              headers: previewParseResponseHeaders(response.responseHeaders),
              body,
              url: response.finalUrl || response.url || url
            });
          },
          onerror: () => finish(reject, new PreviewError('NETWORK', '读取压缩包数据失败：网络请求失败，请检查网络或脚本管理器的 @connect 权限。')),
          ontimeout: () => finish(reject, new PreviewError('NETWORK', '读取压缩包数据超时，请检查网络后重试。')),
          onabort: () => {
            if (guardAborted) finish(reject, new PreviewError('RANGE_UNSUPPORTED', '该下载地址返回了完整文件而不是分段数据。'));
            else finish(reject, new PreviewError('NETWORK', '读取压缩包数据的请求已取消。'));
          }
        });
      } catch (error) {
        finish(reject, new PreviewError('NETWORK', '无法发起读取压缩包的网络请求：' + (error && error.message ? error.message : '未知错误')));
      }
    });
  }

  class PreviewRangeReader {
    constructor(url, headers) {
      this.url = url;
      this.headers = headers || {};
      this.size = 0;
      this.cache = new Map();
      this.cacheBytes = 0;
    }

    async init() {
      const response = await previewBinaryRequest(this.url, this.headers, 0, 1, {
        maxBytes: PREVIEW_LIMITS.probeMaxBytes,
        timeout: 45000
      });
      if (response.status === 206) {
        const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(response.headers['content-range'] || '').trim());
        if (!match) {
          throw new PreviewError('RANGE_UNSUPPORTED', '该下载地址返回的分段数据缺少 Content-Range，无法确定压缩包大小。');
        }
        const total = match[3] === '*' ? 0 : Number(match[3]);
        if (!Number.isFinite(total) || total <= 0) {
          throw new PreviewError('RANGE_UNSUPPORTED', '该下载地址没有返回可用的压缩包大小信息。');
        }
        this.size = total;
        return this;
      }
      if (response.status === 200) {
        throw new PreviewError('RANGE_UNSUPPORTED', '该下载地址没有按 Range 返回分段数据，无法只读取压缩包的一部分。');
      }
      if (response.status === 416) {
        throw new PreviewError('RANGE_UNSUPPORTED', '该下载地址不接受 Range 分段请求，无法只读取压缩包的一部分。');
      }
      throw previewHttpError(response.status);
    }

    async _fetch(start, end) {
      const response = await previewBinaryRequest(this.url, this.headers, start, end, { timeout: 90000 });
      if (response.status === 206) {
        if (response.body.length !== end - start) {
          throw new PreviewError('TRUNCATED', '读取压缩包数据时服务器返回的分段长度不正确。');
        }
        return response.body;
      }
      if (response.status === 200) {
        throw new PreviewError('RANGE_UNSUPPORTED', '该下载地址没有按 Range 返回分段数据，无法只读取压缩包的一部分。');
      }
      throw previewHttpError(response.status);
    }

    _cacheGet(chunkIndex) {
      if (!this.cache.has(chunkIndex)) return null;
      const value = this.cache.get(chunkIndex);
      this.cache.delete(chunkIndex);
      this.cache.set(chunkIndex, value);
      return value;
    }

    _cacheSet(chunkIndex, bytes) {
      if (this.cache.has(chunkIndex)) {
        this.cacheBytes -= this.cache.get(chunkIndex).length;
        this.cache.delete(chunkIndex);
      }
      this.cache.set(chunkIndex, bytes);
      this.cacheBytes += bytes.length;
      while (this.cacheBytes > PREVIEW_LIMITS.rangeCacheBytes && this.cache.size) {
        const oldest = this.cache.keys().next().value;
        const value = this.cache.get(oldest);
        this.cache.delete(oldest);
        this.cacheBytes -= value.length;
      }
    }

    async read(start, end) {
      start = Math.max(0, Math.floor(start));
      end = Math.min(this.size, Math.ceil(end));
      if (end <= start) return new Uint8Array(0);
      if (end - start > PREVIEW_LIMITS.rangeDirectBytes) return this._fetch(start, end);
      const chunkSize = PREVIEW_LIMITS.rangeChunkBytes;
      const first = Math.floor(start / chunkSize);
      const last = Math.floor((end - 1) / chunkSize);
      const parts = [];
      for (let chunkIndex = first; chunkIndex <= last; chunkIndex += 1) {
        let chunk = this._cacheGet(chunkIndex);
        const chunkStart = chunkIndex * chunkSize;
        if (!chunk) {
          chunk = await this._fetch(chunkStart, Math.min(this.size, chunkStart + chunkSize));
          this._cacheSet(chunkIndex, chunk);
        }
        const from = Math.max(start, chunkStart) - chunkStart;
        const to = Math.min(end, chunkStart + chunk.length) - chunkStart;
        if (to > from) parts.push(chunk.subarray(from, to));
      }
      if (parts.length === 1) return parts[0];
      const output = new Uint8Array(end - start);
      let offset = 0;
      for (const part of parts) {
        output.set(part, offset);
        offset += part.length;
      }
      return output;
    }

    stream(start, end) {
      let position = start;
      let cancelled = false;
      const self = this;
      return new ReadableStream({
        async pull(controller) {
          if (cancelled) return;
          if (position >= end) {
            controller.close();
            return;
          }
          const next = Math.min(end, position + PREVIEW_LIMITS.rangeChunkBytes);
          try {
            const chunk = await self.read(position, next);
            if (cancelled) return;
            position = next;
            controller.enqueue(chunk);
            if (position >= end) controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
        cancel() {
          cancelled = true;
        }
      });
    }
  }

  class PreviewRangeBlob {
    constructor(reader, start, end, type = '') {
      this.reader = reader;
      this.start = start;
      this.end = end;
      this.type = type;
    }

    get size() {
      return this.end - this.start;
    }

    slice(start = 0, end = this.size, contentType = this.type) {
      const size = this.size;
      const clamp = (value) => Math.min(Math.max(value < 0 ? size + value : value, 0), size);
      const from = clamp(start);
      const to = clamp(end);
      return new PreviewRangeBlob(this.reader, this.start + from, this.start + Math.max(from, to), contentType || this.type);
    }

    async arrayBuffer() {
      const bytes = await this.reader.read(this.start, this.end);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }

    stream() {
      return this.reader.stream(this.start, this.end);
    }
  }

  async function previewDetectArchiveFormat(reader) {
    const head = await reader.read(0, Math.min(16, reader.size));
    if (head.length >= 4) {
      if (
        (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) ||
        (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x05 && head[3] === 0x06) ||
        (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x07 && head[3] === 0x08)
      ) {
        return 'zip';
      }
      if (head[0] === 0x37 && head[1] === 0x7a && head[2] === 0xbc && head[3] === 0xaf && head[4] === 0x27 && head[5] === 0x1c) {
        return '7z';
      }
      if (head[0] === 0x52 && head[1] === 0x61 && head[2] === 0x72 && head[3] === 0x21 && head[4] === 0x1a && head[5] === 0x07) {
        return 'rar';
      }
    }
    return '';
  }

  function previewRarReader(reader) {
    return {
      getLength: async () => reader.size,
      read: async (offset, size) => reader.read(offset, offset + size)
    };
  }

  function previewEntryIsDirectory(entry) {
    const name = String((entry && entry.name) || '');
    return name.endsWith('/') || name.endsWith('\\');
  }

  async function previewLoadSession(reader, format) {
    const lib = DiskDownloaderPreviewLib;
    if (!lib) {
      throw new PreviewError('UNSUPPORTED_BROWSER', '压缩包预览组件没有正确加载，请刷新页面后重试。');
    }
    const source = new PreviewRangeBlob(reader, 0, reader.size);
    if (format === 'zip' || format === '7z') {
      const archive = await lib.openArchive(source, { format });
      const files = await archive.toArray();
      if (files.some((file) => file.capabilities && file.capabilities.encryption)) {
        throw new PreviewError('ENCRYPTED', '检测到加密压缩包。');
      }
      const entries = files.map((file, index) => {
        const name = recoverPreviewEntryName(file.name);
        return {
          index,
          name,
          size: Number(file.size) || 0,
          isDir: previewEntryIsDirectory(file),
          encrypted: Boolean(file.capabilities && file.capabilities.encryption),
          compression: String((file.capabilities && file.capabilities.compression) || ''),
          native: file
        };
      });
      return { kind: 'random', format, entries, archive, reader };
    }
    if (format === 'rar') {
      // unrarit 的 RAR5 加密标记不完整；用 random-access-archive 的 RAR 头部解析结果
      // 专门核对加密状态，再用 unrarit 的解码器真正读取 RAR 压缩数据。
      const metaArchive = await lib.openArchive(source, { format: 'rar' });
      const metaEntries = await metaArchive.toArray();
      if (metaEntries.some((file) => file.capabilities && file.capabilities.encryption)) {
        throw new PreviewError('ENCRYPTED', '检测到加密 RAR 压缩包。');
      }
      const result = await lib.unrarRaw(previewRarReader(reader));
      if (result.entries.some((entry) => entry.encrypted)) {
        if (result.rar && typeof result.rar.dispose === 'function') {
          try {
            result.rar.dispose();
          } catch {
            // ignore
          }
        }
        throw new PreviewError('ENCRYPTED', '检测到加密 RAR 压缩包。');
      }
      const entries = result.entries.map((entry, index) => ({
        index,
        name: recoverPreviewEntryName(entry.name, entry.nameBytes),
        size: Number(entry.size) || 0,
        isDir: Boolean(entry.isDirectory),
        encrypted: Boolean(entry.encrypted),
        compressedSize: Number(entry.compressedSize) || 0,
        native: entry
      }));
      return { kind: 'rar', format: 'rar', entries, rar: result.rar, archive: metaArchive, reader };
    }
    throw new PreviewError('UNSUPPORTED_FORMAT', '当前只能在线预览 ZIP、RAR、7z 格式。');
  }

  function previewAssertEnvironment() {
    if (typeof DiskDownloaderPreviewLib === 'undefined') {
      throw new PreviewError('UNSUPPORTED_BROWSER', '压缩包预览组件没有正确加载，请刷新页面后重试。');
    }
    if (
      typeof WebAssembly === 'undefined' ||
      typeof ReadableStream === 'undefined' ||
      typeof TransformStream === 'undefined' ||
      typeof DecompressionStream === 'undefined'
    ) {
      throw new PreviewError('UNSUPPORTED_BROWSER', '当前浏览器版本过低，缺少 WebAssembly 或 DecompressionStream。请更新到最新版 Chrome、Edge 或 Firefox 后重试。');
    }
    if (typeof crypto === 'undefined' || !crypto.subtle) {
      throw new PreviewError('UNSUPPORTED_BROWSER', '当前页面环境不支持 WebCrypto，无法安全校验或读取压缩包。请确认页面使用 HTTPS 并使用最新版浏览器。');
    }
  }

  function previewUpdateLoadedHeader(session) {
    if (!ui) return;
    previewSetFormatBadge(session.format);
    const total = session.entries.length;
    const folders = session.entries.filter((entry) => entry.isDir).length;
    const files = total - folders;
    ui.refs.previewSubtitle.textContent = files + ' 个文件' + (folders ? ' · ' + folders + ' 个文件夹' : '');
  }

  function previewSplitPath(name) {
    return String(name ?? '').split(/[\\/]+/).filter(Boolean);
  }

  function previewBuildTree(entries) {
    const root = { id: 'root', type: 'root', path: '', children: [] };
    const nodes = new Map();
    const leafNodes = [];
    const findOrCreateFolder = (parent, segment, path) => {
      const id = 'dir:' + path;
      let node = nodes.get(id);
      if (!node) {
        node = { id, type: 'folder', name: segment, path, children: [], explicitEntry: null };
        nodes.set(id, node);
        parent.children.push(node);
      }
      return node;
    };
    for (const entry of entries) {
      let segments = previewSplitPath(entry.name);
      if (entry.isDir) {
        if (!segments.length) continue;
        let parent = root;
        let path = '';
        for (const segment of segments) {
          path = path ? path + '/' + segment : segment;
          parent = findOrCreateFolder(parent, segment, path);
        }
        parent.explicitEntry = entry;
        continue;
      }
      if (!segments.length) segments = [entry.name || '(未命名文件)'];
      let parent = root;
      let path = '';
      for (let index = 0; index < segments.length - 1; index += 1) {
        path = path ? path + '/' + segments[index] : segments[index];
        parent = findOrCreateFolder(parent, segments[index], path);
      }
      const leafName = segments[segments.length - 1];
      const leafPath = path ? path + '/' + leafName : leafName;
      const leaf = {
        id: 'file:' + entry.index,
        type: 'file',
        name: leafName,
        path: leafPath,
        entry,
        entryIndex: entry.index
      };
      nodes.set(leaf.id, leaf);
      leafNodes.push(leaf);
      parent.children.push(leaf);
    }
    return { root, nodes, leafNodes };
  }

  function previewRebuildRows() {
    const query = String(ui.refs.previewSearch.value || '').trim().toLowerCase();
    const rows = [];
    if (query) {
      // 搜索时显示匹配文件的完整路径，不受当前文件夹折叠状态影响。
      for (const leaf of preview.leafNodes) {
        if (leaf.path.toLowerCase().includes(query)) rows.push({ node: leaf, depth: 0, label: leaf.path });
      }
    } else if (preview.treeRoot) {
      const walk = (parent, depth) => {
        for (const child of parent.children) {
          rows.push({ node: child, depth, label: child.name });
          if (child.type === 'folder' && preview.expanded.has(child.id)) walk(child, depth + 1);
        }
      };
      walk(preview.treeRoot, 0);
    }
    preview.rows = rows;
  }

  function previewUpdateCount() {
    if (!ui) return;
    const total = preview.entries.length;
    if (!total) {
      ui.refs.previewCount.textContent = '';
      return;
    }
    const query = String(ui.refs.previewSearch.value || '').trim();
    ui.refs.previewCount.textContent = query ? '匹配 ' + preview.rows.length + ' / ' + total : '共 ' + total + ' 项';
  }

  function createPreviewRow(descriptor, position) {
    const node = descriptor.node;
    const isFolder = node.type === 'folder';
    const row = document.createElement('button');
    row.type = 'button';
    row.className =
      'dd-preview-row' +
      (isFolder ? ' is-folder' : '') +
      (!isFolder && preview.selectedIndex === node.entryIndex ? ' is-active' : '');
    row.style.top = (position * PREVIEW_LIMITS.rowHeight) + 'px';
    row.style.paddingLeft = (8 + descriptor.depth * 16) + 'px';
    row.dataset.nodeId = node.id;
    row.title = node.path;
    if (isFolder) {
      const expanded = preview.expanded.has(node.id);
      const hasChildren = node.children.length > 0;
      if (!hasChildren) {
        row.disabled = true;
        row.setAttribute('aria-label', node.path + '，空文件夹');
        row.append(createElement('span', 'dd-preview-chevron-spacer'));
        row.append(fileTypeIconElement(descriptor.label, true));
        row.append(createElement('span', 'dd-preview-row-name', descriptor.label));
        row.append(createElement('span', 'dd-preview-row-size', '空文件夹'));
        return row;
      }
      row.setAttribute('aria-expanded', String(expanded));
      row.setAttribute('aria-label', node.path + '，文件夹，' + (expanded ? '已展开，点击折叠' : '已折叠，点击展开'));
      row.append(iconElement(expanded ? 'chevronDown' : 'chevronRight', 'dd-preview-chevron'));
      row.append(fileTypeIconElement(descriptor.label, true));
      row.append(createElement('span', 'dd-preview-row-name', descriptor.label));
      row.append(createElement('span', 'dd-preview-row-size', '文件夹'));
      return row;
    }
    row.dataset.entryIndex = String(node.entryIndex);
    row.setAttribute('aria-label', node.path + '，' + formatBytes(node.entry.size) + '，点击预览');
    row.append(createElement('span', 'dd-preview-chevron-spacer'));
    row.append(fileTypeIconElement(descriptor.label, false));
    row.append(createElement('span', 'dd-preview-row-name', descriptor.label));
    row.append(createElement('span', 'dd-preview-row-size', formatBytes(node.entry.size)));
    return row;
  }

  function previewRenderWindow() {
    if (!ui || !preview.open) return;
    const rows = ui.refs.previewRows;
    const visibleRows = preview.rows;
    if (!visibleRows.length) {
      rows.style.height = 'auto';
      const query = String(ui.refs.previewSearch.value || '').trim();
      const message = query ? '没有匹配的文件' : (preview.entries.length ? '没有可显示的文件' : '压缩包为空');
      rows.replaceChildren(createElement('div', 'dd-preview-list-empty', message));
      return;
    }
    const rowHeight = PREVIEW_LIMITS.rowHeight;
    rows.style.height = (visibleRows.length * rowHeight) + 'px';
    const list = ui.refs.previewList;
    const viewportHeight = list.clientHeight || 500;
    const scrollTop = Math.max(0, list.scrollTop || 0);
    const start = Math.max(0, Math.floor(scrollTop / rowHeight) - PREVIEW_LIMITS.overscanRows);
    const end = Math.min(visibleRows.length, Math.ceil((scrollTop + viewportHeight) / rowHeight) + PREVIEW_LIMITS.overscanRows);
    const fragment = document.createDocumentFragment();
    for (let position = start; position < end; position += 1) {
      fragment.append(createPreviewRow(visibleRows[position], position));
    }
    rows.replaceChildren(fragment);
  }

  function schedulePreviewWindowRender() {
    if (!preview.open || preview.renderScheduled) return;
    preview.renderScheduled = true;
    const run = () => {
      preview.renderScheduled = false;
      previewRenderWindow();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  function handlePreviewSearch() {
    if (!ui || !preview.session) return;
    previewRebuildRows();
    ui.refs.previewList.scrollTop = 0;
    previewUpdateCount();
    previewRenderWindow();
  }

  function handlePreviewListClick(event) {
    const row = event.target && event.target.closest ? event.target.closest('.dd-preview-row') : null;
    if (!row || row.disabled) return;
    const node = preview.treeNodes.get(String(row.dataset.nodeId || ''));
    if (!node) return;
    if (node.type === 'folder') {
      if (!node.children.length) return;
      if (preview.expanded.has(node.id)) preview.expanded.delete(node.id);
      else preview.expanded.add(node.id);
      previewRebuildRows();
      previewRenderWindow();
      return;
    }
    if (node.type === 'file') previewSelectEntry(node.entryIndex);
  }

  function previewCanPlayMime(tag, mime) {
    try {
      const probe = document.createElement(tag);
      if (typeof probe.canPlayType !== 'function') return true;
      return probe.canPlayType(mime) !== '';
    } catch {
      return true;
    }
  }

  const PREVIEW_OFFICE_REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

  function previewOfficeResolvePath(baseDir, target) {
    let cleaned = String(target || '').trim().replace(/\\/g, '/');
    if (!cleaned) return '';
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // 保留原始字面路径
    }
    if (cleaned.startsWith('/')) return cleaned.slice(1).split('/').filter(Boolean).join('/');
    const parts = baseDir ? String(baseDir).split('/').filter(Boolean) : [];
    for (const segment of cleaned.split('/')) {
      if (!segment || segment === '.') continue;
      if (segment === '..') {
        parts.pop();
        continue;
      }
      parts.push(segment);
    }
    return parts.join('/');
  }

  function previewOfficeFindFile(files, path) {
    const wanted = String(path || '').toLowerCase();
    for (const file of files) {
      if (String(file.name || '').toLowerCase() === wanted) return file;
    }
    return null;
  }

  async function previewOfficeReadPart(files, path, label) {
    const file = previewOfficeFindFile(files, path);
    if (!file) return null;
    if (file.size > PREVIEW_LIMITS.officePartBytes) {
      throw new PreviewError('TOO_LARGE', '文档内部的' + (label || path) + '数据过大（' + formatBytes(file.size) + '），当前版本暂不预览。');
    }
    return await file.text();
  }

  function previewOfficeParseXml(text, label) {
    if (!text) return null;
    let doc;
    try {
      doc = new DOMParser().parseFromString(text, 'application/xml');
    } catch {
      throw new PreviewError('OFFICE_PARSE', '无法解析文档中的 ' + label + ' XML。');
    }
    const root = doc && doc.documentElement;
    if (!root || root.localName === 'parsererror' || doc.getElementsByTagName('parsererror').length) {
      throw new PreviewError('OFFICE_PARSE', '无法解析文档中的 ' + label + ' XML，文件可能已损坏。');
    }
    return doc;
  }

  function previewXmlElements(root, localName) {
    if (!root) return [];
    const list = root.getElementsByTagNameNS ? root.getElementsByTagNameNS('*', localName) : root.getElementsByTagName(localName);
    return Array.from(list || []);
  }

  function previewXmlChild(element, localName) {
    if (!element) return null;
    for (const child of Array.from(element.children || [])) {
      if (child.localName === localName) return child;
    }
    return null;
  }

  function previewXmlChildElements(element, localName) {
    if (!element) return [];
    return Array.from(element.children || []).filter((child) => child.localName === localName);
  }

  function previewXmlAttr(element, localName) {
    if (!element) return '';
    for (const attr of Array.from(element.attributes || [])) {
      if (attr.localName === localName) return attr.value;
    }
    return '';
  }

  function previewOfficeRelId(element) {
    if (!element) return '';
    const direct = element.getAttribute('r:id');
    if (direct) return direct;
    const namespaced = element.getAttributeNS && element.getAttributeNS(PREVIEW_OFFICE_REL_NS, 'id');
    if (namespaced) return namespaced;
    for (const attr of Array.from(element.attributes || [])) {
      if (attr.localName === 'id' && attr.prefix) return attr.value;
    }
    return '';
  }

  async function previewOfficeRelationships(files, relsPath, baseDir) {
    const xml = await previewOfficeReadPart(files, relsPath, 'relationships');
    if (!xml) return new Map();
    const doc = previewOfficeParseXml(xml, 'relationships');
    const map = new Map();
    for (const relationship of previewXmlElements(doc, 'Relationship')) {
      if (String(relationship.getAttribute('TargetMode') || '').toLowerCase() === 'external') continue;
      const id = relationship.getAttribute('Id');
      const target = relationship.getAttribute('Target');
      if (id && target) map.set(id, previewOfficeResolvePath(baseDir, target));
    }
    return map;
  }

  async function previewOfficeOpenZip(buffer, kind) {
    let archive;
    try {
      archive = await DiskDownloaderPreviewLib.openArchive(new Blob([buffer]), { format: 'zip' });
    } catch (error) {
      if (error && (error.code === 'PASSWORD_REQUIRED' || error.code === 'UNSUPPORTED_ENCRYPTION' || /encrypted|password|密码/i.test(String(error.message || '')))) {
        throw new PreviewError('ENCRYPTED', '这个 Office 文档已加密或受密码保护，当前版本不支持预览加密文档。');
      }
      throw new PreviewError('OFFICE_PARSE', '无法读取这个' + getPreviewKindLabel(kind) + '文档。文件可能已损坏，或不是受支持的标准格式。');
    }
    try {
      return await archive.toArray();
    } catch {
      throw new PreviewError('OFFICE_PARSE', '无法读取这个' + getPreviewKindLabel(kind) + '文档内部的文件目录。');
    }
  }

  // ==========================================================================
  // Word 文档（.docx）：读取 word/document.xml，显示标题、段落和表格
  // ==========================================================================

  function previewDocxParagraphText(paragraph) {
    let text = '';
    const append = (node) => {
      for (const child of Array.from(node.children || [])) {
        const name = child.localName;
        if (name === 't') text += child.textContent || '';
        else if (name === 'tab') text += '\t';
        else if (name === 'br' || name === 'cr') text += '\n';
        else if (name === 'noBreakHyphen') text += '-';
        else if (
          name === 'del' ||
          name === 'moveFrom' ||
          name === 'instrText' ||
          name === 'delText' ||
          name === 'drawing' ||
          name === 'pict' ||
          name === 'object' ||
          name === 'pPr' ||
          name === 'rPr' ||
          name === 'sdtPr' ||
          name === 'sdtEndPr'
        ) {
          continue;
        } else {
          append(child);
        }
      }
    };
    append(paragraph);
    return text;
  }

  function previewDocxHeadingLevel(paragraph, headingStyles) {
    const pPr = previewXmlChild(paragraph, 'pPr');
    if (!pPr) return 0;
    const pStyle = previewXmlChild(pPr, 'pStyle');
    const styleId = previewXmlAttr(pStyle, 'val');
    if (styleId) {
      if (headingStyles.has(styleId)) return headingStyles.get(styleId);
      const match = /^Heading\s*([1-6])$/i.exec(styleId) || /^标题\s*([1-6])$/.exec(styleId);
      if (match) return Number(match[1]);
    }
    const outline = previewXmlChild(pPr, 'outlineLvl');
    if (outline) {
      const level = Number(previewXmlAttr(outline, 'val'));
      if (Number.isInteger(level) && level >= 0 && level <= 5) return level + 1;
    }
    return 0;
  }

  function previewDocxTableText(cell) {
    const lines = [];
    const visit = (container) => {
      for (const child of Array.from(container.children || [])) {
        if (child.localName === 'p') lines.push(previewDocxParagraphText(child));
        else if (
          child.localName === 'tcPr' ||
          child.localName === 'tblPr' ||
          child.localName === 'trPr' ||
          child.localName === 'sdtPr' ||
          child.localName === 'sectPr'
        ) {
          continue;
        } else if (child.children && child.children.length) {
          visit(child);
        }
      }
    };
    visit(cell);
    return lines.join('\n');
  }

  async function previewRenderDocx(buffer, view, isCurrent) {
    const files = await previewOfficeOpenZip(buffer, 'docx');
    const documentXml = await previewOfficeReadPart(files, 'word/document.xml', 'Word 正文');
    if (!documentXml) throw new PreviewError('OFFICE_PARSE', '这个 .docx 文件缺少 Word 正文（word/document.xml）。');
    const headingStyles = new Map();
    const paragraphStyles = new Map();
    const stylesXml = await previewOfficeReadPart(files, 'word/styles.xml', 'Word 样式');
    if (stylesXml) {
      const stylesDoc = previewOfficeParseXml(stylesXml, 'Word 样式');
      for (const style of previewXmlElements(stylesDoc, 'style')) {
        const type = previewXmlAttr(style, 'type');
        if (type && type !== 'paragraph') continue;
        const styleId = previewXmlAttr(style, 'styleId');
        if (!styleId) continue;
        const name = previewXmlAttr(previewXmlChild(style, 'name'), 'val').trim();
        paragraphStyles.set(styleId, name);
        const match = /^(?:heading|标题)\s*([1-6])$/i.exec(name) || /^Heading\s*([1-6])$/i.exec(styleId);
        if (match) headingStyles.set(styleId, Number(match[1]));
      }
    }
    if (!isCurrent()) return;

    const doc = previewOfficeParseXml(documentXml, 'Word 正文');
    const body = previewXmlElements(doc, 'body')[0];
    if (!body) throw new PreviewError('OFFICE_PARSE', '这个 .docx 文件没有可读取的正文结构。');
    const imageCount = previewXmlElements(doc, 'drawing').length + previewXmlElements(doc, 'pict').length;

    const makeParagraph = (paragraph) => {
      let text = previewDocxParagraphText(paragraph);
      const headingLevel = previewDocxHeadingLevel(paragraph, headingStyles);
      const pPr = previewXmlChild(paragraph, 'pPr');
      const styleId = previewXmlAttr(previewXmlChild(pPr, 'pStyle'), 'val');
      const styleName = paragraphStyles.get(styleId) || '';
      const isListStyle =
        /^List(?:Bullet|Number)/i.test(styleId) ||
        /\blist\s*(?:bullet|number)\b/i.test(styleName) ||
        /项目符号|编号/.test(styleName);
      const isList = Boolean(pPr && previewXmlChild(pPr, 'numPr')) || isListStyle;
      if (!text && !isList) return null;
      if (isList) text = '• ' + text;
      const element = document.createElement(headingLevel ? 'h' + headingLevel : 'p');
      if (isList) element.className = 'dd-office-list';
      element.textContent = text;
      return element;
    };

    const makeTable = (tbl) => {
      const wrapper = createElement('div', 'dd-office-table-wrap');
      const table = document.createElement('table');
      table.className = 'dd-office-table';
      for (const tr of previewXmlChildElements(tbl, 'tr')) {
        const row = document.createElement('tr');
        for (const tc of previewXmlChildElements(tr, 'tc')) {
          const cell = document.createElement('td');
          cell.textContent = previewDocxTableText(tc);
          row.append(cell);
        }
        table.append(row);
      }
      wrapper.append(table);
      return wrapper;
    };

    const blocks = [];
    const visitBlocks = (container) => {
      for (const child of Array.from(container.children || [])) {
        if (child.localName === 'p') {
          const paragraph = makeParagraph(child);
          if (paragraph) blocks.push(paragraph);
        } else if (child.localName === 'tbl') {
          blocks.push(makeTable(child));
        } else if (
          child.localName === 'pPr' ||
          child.localName === 'tblPr' ||
          child.localName === 'tcPr' ||
          child.localName === 'sectPr' ||
          child.localName === 'bookmarkStart' ||
          child.localName === 'bookmarkEnd' ||
          child.localName === 'proofErr'
        ) {
          continue;
        } else if (child.children && child.children.length) {
          visitBlocks(child);
        }
      }
    };
    visitBlocks(body);

    const fragment = document.createDocumentFragment();
    fragment.append(createElement('div', 'dd-preview-note', 'Word 文本预览：显示标题、段落和表格，不还原字体、颜色、图片和分页。'));
    if (imageCount) {
      fragment.append(createElement('div', 'dd-preview-note', '文档包含 ' + imageCount + ' 个图片或图形对象，当前版本只显示文字和表格。'));
    }
    if (blocks.length) {
      const documentElement = createElement('div', 'dd-office-document');
      documentElement.append(...blocks);
      fragment.append(documentElement);
    } else {
      fragment.append(createElement('div', 'dd-preview-note', '（文档没有可显示的文字或表格）'));
    }
    view.className = 'dd-preview-view dd-office-view';
    view.replaceChildren(fragment);
  }

  // ==========================================================================
  // Excel 工作表（.xlsx）：读取工作簿、共享字符串和单元格
  // ==========================================================================

  function previewXlsxColumnNumber(letters) {
    let number = 0;
    for (const ch of String(letters || '').toUpperCase()) {
      const code = ch.charCodeAt(0);
      if (code < 65 || code > 90) break;
      number = number * 26 + (code - 64);
    }
    return number;
  }

  function previewXlsxColumnLetters(number) {
    let n = number;
    let output = '';
    while (n > 0) {
      const remainder = (n - 1) % 26;
      output = String.fromCharCode(65 + remainder) + output;
      n = Math.floor((n - 1) / 26);
    }
    return output;
  }

  function previewXlsxCellRef(ref) {
    const match = /^([A-Z]+)(\d+)$/i.exec(String(ref || ''));
    if (!match) return null;
    return { col: previewXlsxColumnNumber(match[1]), row: Number(match[2]) };
  }

  function previewXlsxIsDateFormat(code) {
    const stripped = String(code || '')
      .replace(/"[^"]*"/g, '')
      .replace(/\\./g, '')
      .replace(/\[[^\]]*\]/g, '');
    return /[ymdhis]/i.test(stripped);
  }

  function previewXlsxFormatSerial(serial, date1904) {
    const value = Number(serial);
    if (!Number.isFinite(value)) return String(serial);
    let epoch;
    if (date1904) epoch = Date.UTC(1904, 0, 1);
    else if (value < 60) epoch = Date.UTC(1899, 11, 31);
    else epoch = Date.UTC(1899, 11, 30);
    const date = new Date(epoch + Math.round(value * 86400000));
    if (Number.isNaN(date.getTime())) return String(serial);
    const pad = (part) => String(part).padStart(2, '0');
    let output = date.getUTCFullYear() + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate());
    const hasTime = Math.abs(value - Math.floor(value)) > 1e-9;
    if (hasTime) output += ' ' + pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes()) + ':' + pad(date.getUTCSeconds());
    return output;
  }

  async function previewXlsxDateFormats(files) {
    const xml = await previewOfficeReadPart(files, 'xl/styles.xml', 'Excel 样式');
    if (!xml) return [];
    const doc = previewOfficeParseXml(xml, 'Excel 样式');
    const customFormats = new Map();
    for (const numFmt of previewXmlElements(doc, 'numFmt')) {
      const id = Number(numFmt.getAttribute('numFmtId'));
      if (Number.isFinite(id)) customFormats.set(id, numFmt.getAttribute('formatCode') || '');
    }
    const xfs = previewXmlElements(doc, 'cellXfs')[0];
    if (!xfs) return [];
    return previewXmlChildElements(xfs, 'xf').map((xf) => {
      const id = Number(xf.getAttribute('numFmtId') || 0);
      if (customFormats.has(id)) return previewXlsxIsDateFormat(customFormats.get(id));
      return (
        (id >= 14 && id <= 22) ||
        (id >= 27 && id <= 36) ||
        (id >= 45 && id <= 47) ||
        (id >= 50 && id <= 58)
      );
    });
  }

  async function previewXlsxSharedStrings(files) {
    const xml = await previewOfficeReadPart(files, 'xl/sharedStrings.xml', 'Excel 共享字符串');
    if (!xml) return [];
    const doc = previewOfficeParseXml(xml, 'Excel 共享字符串');
    return previewXmlElements(doc, 'si').map((item) =>
      previewXmlElements(item, 't')
        .map((node) => node.textContent || '')
        .join('')
    );
  }

  async function previewXlsxWorkbook(files) {
    const xml = await previewOfficeReadPart(files, 'xl/workbook.xml', 'Excel 工作簿');
    if (!xml) throw new PreviewError('OFFICE_PARSE', '这个 .xlsx 文件缺少工作簿信息（xl/workbook.xml）。');
    const doc = previewOfficeParseXml(xml, 'Excel 工作簿');
    const rels = await previewOfficeRelationships(files, 'xl/_rels/workbook.xml.rels', 'xl');
    const workbookPr = previewXmlElements(doc, 'workbookPr')[0];
    const date1904 = Boolean(workbookPr && /^(1|true)$/i.test(workbookPr.getAttribute('date1904') || ''));
    const sheets = [];
    for (const sheet of previewXmlElements(doc, 'sheet')) {
      const name = sheet.getAttribute('name') || '工作表 ' + (sheets.length + 1);
      const relId = previewOfficeRelId(sheet);
      let path = relId && rels.has(relId) ? rels.get(relId) : '';
      if (!path) path = 'xl/worksheets/sheet' + (sheets.length + 1) + '.xml';
      sheets.push({ name, path });
    }
    return { sheets, date1904 };
  }

  function previewXlsxCellValue(cell, sharedStrings, dateFormats, date1904) {
    const type = cell.getAttribute('t') || '';
    const styleIndex = Number(cell.getAttribute('s') || -1);
    const valueNode = previewXmlChild(cell, 'v');
    const raw = valueNode ? valueNode.textContent || '' : '';
    if (type === 'inlineStr') {
      const inline = previewXmlChild(cell, 'is');
      return inline
        ? previewXmlElements(inline, 't')
            .map((node) => node.textContent || '')
            .join('')
        : raw;
    }
    if (type === 's') {
      const index = Number(raw);
      return Number.isInteger(index) && index >= 0 && index < sharedStrings.length ? sharedStrings[index] : '';
    }
    if (type === 'b') return raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : raw;
    if (type === 'e' || type === 'str' || type === 'd') return raw;
    if (raw !== '' && Number.isFinite(Number(raw)) && styleIndex >= 0 && dateFormats[styleIndex]) {
      return previewXlsxFormatSerial(Number(raw), date1904);
    }
    if (!valueNode) {
      const formula = previewXmlChild(cell, 'f');
      if (formula && formula.textContent) return '=' + formula.textContent;
    }
    return raw;
  }

  async function previewXlsxSheetData(files, sheet, sharedStrings, dateFormats, date1904) {
    const xml = await previewOfficeReadPart(files, sheet.path, '工作表“' + sheet.name + '”');
    if (!xml) throw new PreviewError('OFFICE_PARSE', '找不到工作表“' + sheet.name + '”的内容。');
    const doc = previewOfficeParseXml(xml, '工作表“' + sheet.name + '”');
    const sheetData = previewXmlElements(doc, 'sheetData')[0];
    const rows = new Map();
    let maxRow = 0;
    let maxCol = 0;
    let truncated = false;
    if (!sheetData) return { rows, maxRow, maxCol, truncated };
    let rowIndex = 0;
    for (const rowElement of previewXmlChildElements(sheetData, 'row')) {
      rowIndex = Number(rowElement.getAttribute('r')) || rowIndex + 1;
      if (rowIndex > PREVIEW_LIMITS.officeSheetRows) {
        truncated = true;
        continue;
      }
      let colIndex = 0;
      const cells = new Map();
      for (const cellElement of previewXmlChildElements(rowElement, 'c')) {
        const position = previewXlsxCellRef(cellElement.getAttribute('r') || '');
        colIndex = position ? position.col : colIndex + 1;
        if (colIndex > PREVIEW_LIMITS.officeSheetCols) {
          truncated = true;
          continue;
        }
        const value = previewXlsxCellValue(cellElement, sharedStrings, dateFormats, date1904);
        if (value !== '' && value !== null && value !== undefined) {
          cells.set(colIndex, String(value));
          maxCol = Math.max(maxCol, colIndex);
          maxRow = Math.max(maxRow, rowIndex);
        }
      }
      if (cells.size) rows.set(rowIndex, cells);
    }
    return { rows, maxRow, maxCol, truncated };
  }

  function previewXlsxRenderTable(host, status, data) {
    status.textContent = data.truncated
      ? '表格较大，仅显示前 ' + PREVIEW_LIMITS.officeSheetRows + ' 行、前 ' + PREVIEW_LIMITS.officeSheetCols + ' 列内的内容。'
      : '';
    if (!data.rows.size) {
      host.replaceChildren(createElement('div', 'dd-preview-list-empty', '这个工作表没有可显示的数据。'));
      return;
    }
    const wrapper = createElement('div', 'dd-xlsx-table-wrap');
    const table = document.createElement('table');
    table.className = 'dd-xlsx-table';
    const head = document.createElement('thead');
    const headRow = document.createElement('tr');
    headRow.append(createElement('th', 'dd-xlsx-rowhead', ''));
    for (let col = 1; col <= data.maxCol; col += 1) {
      headRow.append(createElement('th', '', previewXlsxColumnLetters(col)));
    }
    head.append(headRow);
    table.append(head);
    const tbody = document.createElement('tbody');
    for (const rowIndex of Array.from(data.rows.keys()).sort((a, b) => a - b)) {
      const tr = document.createElement('tr');
      tr.append(createElement('th', 'dd-xlsx-rowhead', String(rowIndex)));
      const cells = data.rows.get(rowIndex);
      for (let col = 1; col <= data.maxCol; col += 1) {
        tr.append(createElement('td', '', cells.get(col) || ''));
      }
      tbody.append(tr);
    }
    table.append(tbody);
    wrapper.append(table);
    host.replaceChildren(wrapper);
  }

  async function previewRenderXlsx(buffer, view, isCurrent) {
    const files = await previewOfficeOpenZip(buffer, 'xlsx');
    const workbook = await previewXlsxWorkbook(files);
    if (!workbook.sheets.length) throw new PreviewError('OFFICE_PARSE', '这个 .xlsx 文件没有工作表。');
    const sharedStrings = await previewXlsxSharedStrings(files);
    const dateFormats = await previewXlsxDateFormats(files);
    if (!isCurrent()) return;

    view.className = 'dd-preview-view dd-office-view';
    const note = createElement('div', 'dd-preview-note', 'Excel 表格预览：显示工作表中的单元格内容，不还原图表、图片和复杂样式。');
    const tabs = createElement('div', 'dd-xlsx-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Excel 工作表');
    const status = createElement('div', 'dd-xlsx-sheet-status');
    const host = createElement('div', 'dd-office-sheet');
    view.replaceChildren(note, tabs, status, host);

    const cachedSheets = new Map();
    let renderSequence = 0;
    let activeIndex = -1;
    const buttons = workbook.sheets.map((sheet, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'dd-xlsx-tab';
      button.textContent = sheet.name;
      button.setAttribute('role', 'tab');
      button.dataset.sheetIndex = String(index);
      button.addEventListener('click', () => {
        showSheet(index).catch((error) => {
          if (!isCurrent()) return;
          const info = describePreviewError(error);
          previewShowEntryFailure(info.title, info.message);
        });
      });
      tabs.append(button);
      return button;
    });

    async function showSheet(index) {
      if (!isCurrent()) return;
      activeIndex = index;
      renderSequence += 1;
      const sequence = renderSequence;
      buttons.forEach((button, buttonIndex) => {
        const active = buttonIndex === index;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-selected', String(active));
      });
      status.textContent = '';
      host.replaceChildren(createElement('div', 'dd-preview-list-empty', '正在读取工作表“' + workbook.sheets[index].name + '”…'));
      let data = cachedSheets.get(index);
      if (!data) {
        data = await previewXlsxSheetData(files, workbook.sheets[index], sharedStrings, dateFormats, workbook.date1904);
        cachedSheets.set(index, data);
      }
      if (!isCurrent() || sequence !== renderSequence || index !== activeIndex) return;
      previewXlsxRenderTable(host, status, data);
    }

    await showSheet(0);
  }

  // ==========================================================================
  // PowerPoint 演示文稿（.pptx）：按顺序提取每张幻灯片中的文字
  // ==========================================================================

  function previewPptxParagraphText(paragraph) {
    let text = '';
    const append = (node) => {
      for (const child of Array.from(node.children || [])) {
        const name = child.localName;
        if (name === 't') text += child.textContent || '';
        else if (name === 'br') text += '\n';
        else if (name === 'tab') text += '\t';
        else if (name === 'pPr' || name === 'rPr' || name === 'endParaRPr') continue;
        else if (child.children && child.children.length) append(child);
      }
    };
    append(paragraph);
    const pPr = previewXmlChild(paragraph, 'pPr');
    const hasBullet = Boolean(pPr && (previewXmlChild(pPr, 'buChar') || previewXmlChild(pPr, 'buAutoNum')));
    return hasBullet && text ? '• ' + text : text;
  }

  async function previewRenderPptx(buffer, view, isCurrent) {
    const files = await previewOfficeOpenZip(buffer, 'pptx');
    const presentationXml = await previewOfficeReadPart(files, 'ppt/presentation.xml', 'PowerPoint 演示文稿');
    if (!presentationXml) throw new PreviewError('OFFICE_PARSE', '这个 .pptx 文件缺少演示文稿信息（ppt/presentation.xml）。');
    const presentationDoc = previewOfficeParseXml(presentationXml, 'PowerPoint 演示文稿');
    const rels = await previewOfficeRelationships(files, 'ppt/_rels/presentation.xml.rels', 'ppt');
    const slidePaths = [];
    for (const slideId of previewXmlElements(presentationDoc, 'sldId')) {
      const relId = previewOfficeRelId(slideId);
      if (relId && rels.has(relId)) slidePaths.push(rels.get(relId));
    }
    if (!slidePaths.length) throw new PreviewError('OFFICE_PARSE', '这个 .pptx 文件没有找到幻灯片内容。');
    const totalSlides = slidePaths.length;
    const renderPaths = slidePaths.slice(0, PREVIEW_LIMITS.officeSlides);
    const fragment = document.createDocumentFragment();
    fragment.append(createElement('div', 'dd-preview-note', 'PowerPoint 文字预览：按顺序显示每张幻灯片中的文字，不还原图片、图表和动画。'));
    for (let index = 0; index < renderPaths.length; index += 1) {
      const xml = await previewOfficeReadPart(files, renderPaths[index], '第 ' + (index + 1) + ' 张幻灯片');
      if (!isCurrent()) return;
      if (!xml) continue;
      const slideDoc = previewOfficeParseXml(xml, '第 ' + (index + 1) + ' 张幻灯片');
      const slide = createElement('section', 'dd-office-slide');
      slide.append(createElement('div', 'dd-office-slide-title', '幻灯片 ' + (index + 1)));
      let hasText = false;
      for (const paragraph of previewXmlElements(slideDoc, 'p')) {
        const text = previewPptxParagraphText(paragraph);
        if (!text.trim()) continue;
        hasText = true;
        slide.append(createElement('p', '', text));
      }
      if (!hasText) slide.append(createElement('div', 'dd-office-slide-empty', '此页没有可显示的文字。'));
      fragment.append(slide);
    }
    if (totalSlides > renderPaths.length) {
      fragment.append(createElement('div', 'dd-preview-note', '演示文稿共有 ' + totalSlides + ' 张幻灯片，当前仅预览前 ' + renderPaths.length + ' 张。'));
    }
    view.className = 'dd-preview-view dd-office-view';
    view.replaceChildren(fragment);
  }

  async function previewRenderOffice(kind, buffer, isCurrent) {
    const view = ui.refs.previewView;
    try {
      if (kind === 'docx') await previewRenderDocx(buffer, view, isCurrent);
      else if (kind === 'xlsx') await previewRenderXlsx(buffer, view, isCurrent);
      else if (kind === 'pptx') await previewRenderPptx(buffer, view, isCurrent);
      else throw new PreviewError('UNSUPPORTED_FORMAT', '当前版本不支持预览这个 Office 文档类型。');
      if (!isCurrent()) return;
    } catch (error) {
      if (error instanceof PreviewError) throw error;
      throw new PreviewError('OFFICE_PARSE', '无法解析这个' + getPreviewKindLabel(kind) + '文档。文件可能已损坏，或不是受支持的标准格式。');
    }
  }

  async function previewSelectEntry(entryIndex) {
    if (!ui || !preview.open || !preview.session) return;
    const entry = preview.entries[entryIndex];
    if (!entry || entry.isDir) return;
    const session = preview.session;
    const openToken = preview.token;
    const entryToken = ++preview.entryToken;
    preview.selectedIndex = entryIndex;
    previewRenderWindow();
    previewRevokeObjectUrls();
    const kind = getPreviewFileKind(entry.name);
    const mime = getPreviewMime(entry.name);
    previewSetFileHead(entry.name, formatBytes(entry.size) + ' · ' + getPreviewKindLabel(kind) + (kind === 'text' ? '（按文本预览）' : ''));
    const isCurrent = () => preview.open && entryToken === preview.entryToken && openToken === preview.token;
    if (kind === 'unsupported') {
      previewSetFileHead(entry.name, formatBytes(entry.size) + ' · 不支持预览此格式');
      previewShowEntryFailure(
        '不支持预览此格式',
        '当前版本仅支持常见图片、音频、视频、PDF、Word（.docx）、Excel（.xlsx）、PowerPoint（.pptx）和常见文本/代码文件。'
      );
      return;
    }
    previewShowLoading('正在读取文件内容…');
    try {
      previewAssertEnvironment();
      if (entry.encrypted) throw new PreviewError('ENCRYPTED', '这个文件已加密。');
      const view = ui.refs.previewView;
      if (kind === 'text') {
        let bytes;
        let truncated = false;
        if (session.kind === 'rar') {
          if (entry.size > PREVIEW_LIMITS.rarTextSourceBytes) {
            throw new PreviewError(
              'TOO_LARGE',
              '这个文本文件较大（' + formatBytes(entry.size) + '）。RAR 读取文本需要完整解压该文件，当前版本对 RAR 内文本文件的上限是 ' +
                formatBytes(PREVIEW_LIMITS.rarTextSourceBytes) + '。'
            );
          }
          const buffer = await entry.native.arrayBuffer();
          if (!isCurrent()) return;
          bytes = new Uint8Array(buffer);
          truncated = bytes.length > PREVIEW_LIMITS.textBytes;
          if (truncated) bytes = bytes.subarray(0, PREVIEW_LIMITS.textBytes);
        } else {
          const take = Math.min(entry.size, PREVIEW_LIMITS.textBytes);
          const buffer = take > 0 ? await entry.native.slice(0, take).arrayBuffer() : new ArrayBuffer(0);
          if (!isCurrent()) return;
          bytes = new Uint8Array(buffer);
          truncated = entry.size > bytes.length || entry.size > take;
        }
        const text = decodePreviewText(bytes);
        if (!isCurrent()) return;
        view.className = 'dd-preview-view';
        const nodes = [];
        if (truncated) {
          nodes.push(createElement('div', 'dd-preview-note', '文件较大，仅预览前 ' + formatBytes(bytes.length) + '（原大小 ' + formatBytes(entry.size) + '）。'));
        }
        if (text.length) nodes.push(createElement('pre', 'dd-preview-text', text));
        else nodes.push(createElement('div', 'dd-preview-note', '（文件为空）'));
        view.replaceChildren(...nodes);
        return;
      }

      if (kind === 'docx' || kind === 'xlsx' || kind === 'pptx') {
        if (entry.size > PREVIEW_LIMITS.officeBytes) {
          throw new PreviewError(
            'TOO_LARGE',
            '这个' + getPreviewKindLabel(kind) + '文件大小 ' + formatBytes(entry.size) + '，超过了预览上限 ' +
              formatBytes(PREVIEW_LIMITS.officeBytes) + '。当前版本暂不预览。'
          );
        }
        previewShowLoading('正在解析' + getPreviewKindLabel(kind) + '…');
        const buffer = await entry.native.arrayBuffer();
        if (!isCurrent()) return;
        await previewRenderOffice(kind, buffer, isCurrent);
        if (!isCurrent()) return;
        return;
      }

      const mediaLimits = {
        image: PREVIEW_LIMITS.imageBytes,
        video: PREVIEW_LIMITS.videoBytes,
        audio: PREVIEW_LIMITS.audioBytes,
        pdf: PREVIEW_LIMITS.pdfBytes
      };
      const limit = mediaLimits[kind] || 0;
      if (limit && entry.size > limit) {
        throw new PreviewError(
          'TOO_LARGE',
          '这个' + getPreviewKindLabel(kind) + '文件大小 ' + formatBytes(entry.size) + '，超过了预览上限 ' + formatBytes(limit) + '。当前版本暂不预览。'
        );
      }
      if ((kind === 'video' || kind === 'audio') && !previewCanPlayMime(kind, mime)) {
        throw new PreviewError('UNSUPPORTED_MEDIA', '当前浏览器不支持播放这个' + getPreviewKindLabel(kind) + '的容器或编码（' + mime + '）。');
      }
      const buffer = await entry.native.arrayBuffer();
      if (!isCurrent()) return;
      const blob = new Blob([buffer], { type: mime });
      const objectUrl = URL.createObjectURL(blob);
      preview.objectUrls.add(objectUrl);
      view.className = 'dd-preview-view';
      if (kind === 'image') {
        const image = document.createElement('img');
        image.className = 'dd-preview-media';
        image.alt = entry.name;
        image.src = objectUrl;
        image.addEventListener('error', () => {
          if (!isCurrent()) return;
          previewShowEntryFailure('无法显示这张图片', '浏览器无法解码该图片。文件可能不是有效的图片，或使用了当前浏览器不支持的编码。');
        });
        view.replaceChildren(image);
      } else if (kind === 'video') {
        const video = document.createElement('video');
        video.className = 'dd-preview-media';
        video.controls = true;
        video.playsInline = true;
        video.preload = 'metadata';
        video.src = objectUrl;
        video.addEventListener('error', () => {
          if (!isCurrent()) return;
          previewShowEntryFailure('无法播放这个视频', '浏览器无法解码这个视频文件。它可能使用了当前浏览器不支持的容器或编码。');
        });
        view.replaceChildren(video);
      } else if (kind === 'audio') {
        const audio = document.createElement('audio');
        audio.className = 'dd-preview-media';
        audio.controls = true;
        audio.preload = 'metadata';
        audio.src = objectUrl;
        audio.addEventListener('error', () => {
          if (!isCurrent()) return;
          previewShowEntryFailure('无法播放这个音频', '浏览器无法解码这个音频文件。它可能使用了当前浏览器不支持的容器或编码。');
        });
        view.replaceChildren(audio);
      } else if (kind === 'pdf') {
        const actions = createElement('div', 'dd-preview-pdf-actions');
        const link = createElement('a', '', '在新标签页打开 PDF');
        link.href = objectUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        actions.append(link);
        const frame = document.createElement('iframe');
        frame.className = 'dd-preview-pdf';
        frame.title = entry.name;
        frame.src = objectUrl;
        view.replaceChildren(actions, frame);
      } else {
        throw new PreviewError('UNSUPPORTED_FORMAT', '当前版本不支持预览这个文件类型。');
      }
    } catch (error) {
      if (!isCurrent()) return;
      const info = describePreviewError(error);
      previewShowEntryFailure(info.title, info.message);
    }
  }

  async function ensureNodeResolvedForPreview(node) {
    if (node.result && node.result.url) return;
    if (!state.loaded || !state.context) throw new AppError('分享文件还没有读取完成，请先刷新文件后再试。');
    if (state.resolving || state.scanning) throw new AppError('当前有任务正在执行，请稍候再试。');
    let cookieInfo = { header: '', source: 'none' };
    try {
      cookieInfo = await collectCookieHeader(state.platform);
    } catch {
      cookieInfo = { header: '', source: 'none' };
    }
    state.cookieSource = cookieInfo.source;
    state.credentialWarning = credentialWarningFor(state.platform, cookieInfo.header, state.context);
    if (state.platform === 'baidu' && state.context && !state.context.sekey) {
      state.context.sekey = decodeSekey(getCookieValue(cookieInfo.header, 'BDCLND'));
    }
    refreshCredentialHint();
    updateAlerts();
    const referer = state.platform === 'quark' ? 'https://pan.quark.cn/' : location.href.split('#')[0];
    const headers = buildDownloadHeaders(state.platform, {
      cookie: cookieInfo.header,
      referer,
      userAgent: navigator.userAgent || ''
    });
    const hooks = {
      cancelled: () => false,
      rowChanged: (changed) => {
        updateRowState(changed);
        updateFooter();
      },
      progress: () => {}
    };
    let failure = null;
    try {
      await resolveNodes(state.platform, [node], state.context, headers, hooks);
    } catch (error) {
      failure = error;
    }
    if (state.platform === 'baidu' && state.context && state.context.authenticated) {
      state.loginWarning = false;
    }
    state.resolvedAt = Date.now();
    assignResolvedNames(state.fileNodes);
    if (!node.result && node.status !== 'error' && failure) setNodeFailed(node, failure.message);
    updateRowState(node);
    updateControls();
    updateFooter();
    updateAlerts();
    refreshCredentialHint();
    if (failure) throw failure;
    if (!node.result || !node.result.url) throw new AppError(node.error || '未能获取该压缩包的下载链接。');
  }

  async function openPreviewForNode(node) {
    if (!ui || !node) return;
    const candidate = getArchivePreviewCandidate(node.name);
    if (!candidate) {
      showToast('只有 ZIP、RAR、7z 压缩包支持在线预览。', 'info');
      return;
    }
    if (state.scanning || state.resolving) {
      showToast('当前有任务正在执行，请稍候再试。', 'info');
      return;
    }
    ensurePreviewPolyfills();
    preview.token += 1;
    preview.entryToken += 1;
    const token = preview.token;
    previewReleaseSession();
    preview.open = true;
    ui.refs.preview.hidden = false;
    previewSetFormatBadge('');
    ui.refs.previewTitle.textContent = node.name || '压缩包';
    ui.refs.previewTitle.title = node.name || '';
    ui.refs.previewSubtitle.textContent = '在线预览';
    ui.refs.previewSearch.value = '';
    ui.refs.previewSearch.disabled = true;
    ui.refs.previewCount.textContent = '';
    ui.refs.previewList.scrollTop = 0;
    ui.refs.previewRows.replaceChildren();
    ui.refs.previewRows.style.height = '0px';
    previewSetFileHead('压缩包在线预览', '');
    if (candidate === 'split') {
      previewShowFailure(new PreviewError('UNSUPPORTED_MULTIVOLUME', '检测到分卷压缩包。'));
      return;
    }
    try {
      if (!state.loaded || !state.context) throw new AppError('分享文件还没有读取完成，请先刷新文件后再试。');
      previewAssertEnvironment();
      if (!node.result || !node.result.url) {
        previewShowLoading('正在解析压缩包下载链接…');
        await ensureNodeResolvedForPreview(node);
      }
      if (token !== preview.token) return;
      previewShowLoading('正在检查下载地址是否支持分段读取…');
      const reader = new PreviewRangeReader(node.result.url, node.result.headers || {});
      await reader.init();
      if (token !== preview.token) return;
      previewShowLoading('正在识别并读取压缩包目录…');
      const format = await previewDetectArchiveFormat(reader);
      if (token !== preview.token) return;
      if (!format) throw new PreviewError('UNSUPPORTED_FORMAT', '无法识别这个压缩包的格式，当前仅支持 ZIP、RAR、7z。');
      previewSetFormatBadge(format);
      const session = await previewLoadSession(reader, format);
      if (token !== preview.token) {
        previewDisposeSession(session);
        return;
      }
      preview.session = session;
      preview.entries = session.entries;
      const tree = previewBuildTree(session.entries);
      preview.treeRoot = tree.root;
      preview.treeNodes = tree.nodes;
      preview.leafNodes = tree.leafNodes;
      preview.expanded = new Set();
      preview.rows = [];
      preview.selectedIndex = -1;
      ui.refs.previewSearch.disabled = false;
      previewUpdateLoadedHeader(session);
      previewRebuildRows();
      previewUpdateCount();
      previewRenderWindow();
      previewShowEmpty(
        '选择一个文件开始预览',
        '左侧显示压缩包目录。点击文件夹可逐层展开或折叠，点击文件即可查看内容；不支持的格式会直接提示。'
      );
    } catch (error) {
      if (token !== preview.token) return;
      previewShowFailure(error);
    }
  }

  function closePreview() {
    if (!ui) return;
    if (!preview.open && ui.refs.preview.hidden) return;
    preview.open = false;
    preview.token += 1;
    preview.entryToken += 1;
    previewReleaseSession();
    ui.refs.preview.hidden = true;
    ui.refs.previewRows.replaceChildren();
    ui.refs.previewRows.style.height = '0px';
    ui.refs.previewSearch.value = '';
    ui.refs.previewSearch.disabled = true;
    ui.refs.previewCount.textContent = '';
    ui.refs.previewView.className = 'dd-preview-view';
    ui.refs.previewView.replaceChildren();
    ui.refs.previewTitle.textContent = '';
    ui.refs.previewTitle.title = '';
    ui.refs.previewSubtitle.textContent = '';
    ui.refs.previewFormat.textContent = '…';
    previewSetFileHead('压缩包在线预览', '');
    ui.refs.previewList.scrollTop = 0;
  }

  function previewShowFailure(error) {
    const info = describePreviewError(error);
    if (ui) ui.refs.previewSubtitle.textContent = '无法预览';
    previewShowEntryFailure(info.title, info.message);
  }
  // ==========================================================================
  // 页面初始化与 SPA 导航
  // ==========================================================================

  function resetForCurrentPage() {
    if (!ui) return false;
    if (preview.open) closePreview();
    const link = parseShareLink(location.href);
    if (!link) {
      setHostVisible(false);
      state.link = null;
      state.panelOpen = false;
      ui.refs.panel.hidden = true;
      ui.refs.fab.setAttribute('aria-expanded', 'false');
      return false;
    }
    setHostVisible(true);
    state.link = link;
    state.platform = link.platform;
    state.shareKey = shareKey(location.href);
    state.lastLocation = location.href;
    state.passcode = link.passcode || '';
    state.panelOpen = !ui.refs.panel.hidden;
    state.scanAttempted = false;
    state.scanning = false;
    state.scanId += 1;
    state.loaded = false;
    state.scanError = '';
    state.needPasscode = false;
    state.nodes = new Map();
    state.roots = [];
    state.fileNodes = [];
    state.ordered = [];
    state.context = null;
    state.title = '';
    state.warnings = [];
    state.loginWarning = false;
    state.loginKnown = false;
    state.resolving = false;
    state.cancelResolve = false;
    state.resolveRunId += 1;
    state.resolvedAt = 0;
    state.cookieSource = '';
    state.credentialWarning = '';
    ui.rowRefs.clear();
    ui.refs.passcodeInput.value = state.passcode;
    ui.refs.passcodeInput.disabled = false;
    ui.refs.passcodeSubmit.disabled = false;
    setStatus('');
    hideProgress();
    if (state.platform === 'baidu') {
      const pageState = readBaiduPageState();
      state.loginWarning = pageState.loginState === 0;
      state.loginKnown = pageState.loginState !== null;
    }
    updateHeader();
    updateAlerts();
    renderTree();
    updatePasscodePrompt();
    updateControls();
    updateFooter();
    refreshCredentialHint();
    return true;
  }

  function installPageNavigationWatcher() {
    setInterval(() => {
      if (location.href === state.lastLocation) return;
      state.lastLocation = location.href;
      const link = parseShareLink(location.href);
      if (!link) {
        if (preview.open) closePreview();
        setHostVisible(false);
        state.panelOpen = false;
        ui.refs.panel.hidden = true;
        ui.refs.fab.setAttribute('aria-expanded', 'false');
        state.link = null;
        return;
      }
      setHostVisible(true);
      const nextKey = shareKey(location.href);
      if (!state.link || nextKey !== state.shareKey || link.platform !== state.platform) {
        const wasOpen = state.panelOpen;
        resetForCurrentPage();
        if (wasOpen) openPanel();
      } else if (!state.passcode && link.passcode) {
        state.passcode = link.passcode;
        if (ui.refs.passcodeInput && !ui.refs.passcodeInput.value) ui.refs.passcodeInput.value = state.passcode;
      }
    }, 1000);
  }

  function registerMenuCommands() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    try {
      GM_registerMenuCommand('打开网盘下载助手', () => {
        if (!state.link) resetForCurrentPage();
        openPanel();
      });
      GM_registerMenuCommand('打开复制命令格式设置', () => {
        if (!state.link) resetForCurrentPage();
        openPanel();
        if (ui) {
          ui.refs.settings.open = true;
          try {
            ui.refs.settings.scrollIntoView({ block: 'nearest' });
          } catch {
            // ignore
          }
        }
      });
    } catch {
      // ignore
    }
  }

  function boot() {
    try {
      if (window.top !== window.self) return;
    } catch {
      return;
    }
    if (!parseShareLink(location.href)) return;
    if (document.getElementById('disk-downloader-root')) return;
    ensurePreviewPolyfills();
    debugLog('boot', debugManagerInfo());
    ui = createUI();
    state.lastLocation = location.href;
    loadSettingsIntoUI();
    resetForCurrentPage();
    registerMenuCommands();
    installPageNavigationWatcher();
  }

  boot();

})();

// ============================================================================
// THIRD-PARTY NOTICES (embedded for single-file distribution)
// # Third-party notices
//
// `DiskDownloader.user.js` embeds a browser bundle of the libraries below to provide in-browser ZIP / RAR / 7z preview. The bundle was generated from the exact npm versions listed here. The libraries are not loaded from a CDN at runtime.
//
// | Component | Version | License |
// | --- | --- | --- |
// | [random-access-archive](https://github.com/ThaUnknown/random-access-archive) | 0.1.0 | ISC |
// | [unrarit](https://github.com/greggman/unrarit) | 0.0.6 | MIT (wrapper); UnRAR license (RAR decompression) |
// | [fzstd](https://github.com/101arrowz/fzstd) | 0.1.1 | MIT |
// | [lzma1](https://github.com/xseman/lzma1) | 0.8.0 | MIT OR Apache-2.0 |
// | [@noble/ciphers](https://github.com/paulmillr/noble-ciphers) | 2.5.0 | MIT |
// | [@noble/hashes](https://github.com/paulmillr/noble-hashes) | 2.5.1 | MIT |
// | [fast-readable-async-iterator](https://github.com/ThaUnknown/fast-readable-async-iterator) | 2.0.0 | MIT |
// | [uint8-util](https://github.com/ThaUnknown/uint8-util) | 2.3.3 | MIT |
//
// The UnRAR code is included only to read/decompress RAR archives; it is not used to create RAR archives.
//
// Local patch: in the bundled `unrarit` 0.0.6, the `Module.HEAPU8` assignment is replaced with a live getter so compressed RAR entries remain readable after WASM memory growth. The license terms above are unchanged.
//
// ## random-access-archive 0.1.0 — ISC
//
// The upstream repository did not ship a standalone LICENSE file at the time of bundling; the package declares ISC in its `package.json`.
//
// ```text
// ISC License
//
// Copyright (c) ThaUnknown
//
// Permission to use, copy, modify, and/or distribute this software for any purpose
// with or without fee is hereby granted, provided that the above copyright notice
// and this permission notice appear in all copies.
//
// THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
// REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
// AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
// INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
// LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
// OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
// PERFORMANCE OF THIS SOFTWARE.
// ```
//
// ## unrarit 0.0.6 — MIT
//
// ```text
// The MIT License (MIT)
//
// Copyright (c) 2014 Josh Wolfe
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
//
// MIT License
//
// Copyright (c) 2019 Gregg Tavares
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
// ```
//
// ## UnRAR license
//
// Applies to the UnRAR source compiled into unrarit and distributed inside its WebAssembly binary.
//
// ```text
// ******    *****   ******   UnRAR - free utility for RAR archives
//  **   **  **   **  **   **  ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
//  ******   *******  ******    License for use and distribution of
//  **   **  **   **  **   **   ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
//  **   **  **   **  **   **         FREE portable version
//                                    ~~~~~~~~~~~~~~~~~~~~~
//
//       The source code of UnRAR utility is freeware. This means:
//
//    1. All copyrights to RAR and the utility UnRAR are exclusively
//       owned by the author - Alexander Roshal.
//
//    2. UnRAR source code may be used in any software to handle
//       RAR archives without limitations free of charge, but cannot be
//       used to develop RAR (WinRAR) compatible archiver and to
//       re-create RAR compression algorithm, which is proprietary.
//       Distribution of modified UnRAR source code in separate form
//       or as a part of other software is permitted, provided that
//       full text of this paragraph, starting from "UnRAR source code"
//       words, is included in license, or in documentation if license
//       is not available, and in source code comments of resulting package.
//
//    3. The UnRAR utility may be freely distributed. It is allowed
//       to distribute UnRAR inside of other software packages.
//
//    4. THE RAR ARCHIVER AND THE UnRAR UTILITY ARE DISTRIBUTED "AS IS".
//       NO WARRANTY OF ANY KIND IS EXPRESSED OR IMPLIED.  YOU USE AT 
//       YOUR OWN RISK. THE AUTHOR WILL NOT BE LIABLE FOR DATA LOSS, 
//       DAMAGES, LOSS OF PROFITS OR ANY OTHER KIND OF LOSS WHILE USING
//       OR MISUSING THIS SOFTWARE.
//
//    5. Installing and using the UnRAR utility signifies acceptance of
//       these terms and conditions of the license.
//
//    6. If you don't agree with terms of the license you must remove
//       UnRAR files from your storage devices and cease to use the
//       utility.
//
//       Thank you for your interest in RAR and UnRAR.
//
//
//                                             Alexander L. Roshal
// ```
//
// ## fzstd 0.1.1 — MIT
//
// ```text
// MIT License
//
// Copyright (c) 2020 Arjun Barrett
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
// ```
//
// ## lzma1 0.8.0 — MIT OR Apache-2.0
//
// ### MIT
//
// ```text
// MIT License
//
// Copyright (c) Filip Seman and lzma1 contributors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
// ```
//
// ### Apache License 2.0
//
// ```text
// Apache License
//                            Version 2.0, January 2004
//                         http://www.apache.org/licenses/
//
//    TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION
//
//    1. Definitions.
//
//       "License" shall mean the terms and conditions for use, reproduction,
//       and distribution as defined by Sections 1 through 9 of this document.
//
//       "Licensor" shall mean the copyright owner or entity authorized by
//       the copyright owner that is granting the License.
//
//       "Legal Entity" shall mean the union of the acting entity and all
//       other entities that control, are controlled by, or are under common
//       control with that entity. For the purposes of this definition,
//       "control" means (i) the power, direct or indirect, to cause the
//       direction or management of such entity, whether by contract or
//       otherwise, or (ii) ownership of fifty percent (50%) or more of the
//       outstanding shares, or (iii) beneficial ownership of such entity.
//
//       "You" (or "Your") shall mean an individual or Legal Entity
//       exercising permissions granted by this License.
//
//       "Source" form shall mean the preferred form for making modifications,
//       including but not limited to software source code, documentation
//       source, and configuration files.
//
//       "Object" form shall mean any form resulting from mechanical
//       transformation or translation of a Source form, including but
//       not limited to compiled object code, generated documentation,
//       and conversions to other media types.
//
//       "Work" shall mean the work of authorship, whether in Source or
//       Object form, made available under the License, as indicated by a
//       copyright notice that is included in or attached to the work
//       (an example is provided in the Appendix below).
//
//       "Derivative Works" shall mean any work, whether in Source or Object
//       form, that is based on (or derived from) the Work and for which the
//       editorial revisions, annotations, elaborations, or other modifications
//       represent, as a whole, an original work of authorship. For the purposes
//       of this License, Derivative Works shall not include works that remain
//       separable from, or merely link (or bind by name) to the interfaces of,
//       the Work and Derivative Works thereof.
//
//       "Contribution" shall mean any work of authorship, including
//       the original version of the Work and any modifications or additions
//       to that Work or Derivative Works thereof, that is intentionally
//       submitted to Licensor for inclusion in the Work by the copyright owner
//       or by an individual or Legal Entity authorized to submit on behalf of
//       the copyright owner. For the purposes of this definition, "submitted"
//       means any form of electronic, verbal, or written communication sent
//       to the Licensor or its representatives, including but not limited to
//       communication on electronic mailing lists, source code control systems,
//       and issue tracking systems that are managed by, or on behalf of, the
//       Licensor for the purpose of discussing and improving the Work, but
//       excluding communication that is conspicuously marked or otherwise
//       designated in writing by the copyright owner as "Not a Contribution."
//
//       "Contributor" shall mean Licensor and any individual or Legal Entity
//       on behalf of whom a Contribution has been received by Licensor and
//       subsequently incorporated within the Work.
//
//    2. Grant of Copyright License. Subject to the terms and conditions of
//       this License, each Contributor hereby grants to You a perpetual,
//       worldwide, non-exclusive, no-charge, royalty-free, irrevocable
//       copyright license to reproduce, prepare Derivative Works of,
//       publicly display, publicly perform, sublicense, and distribute the
//       Work and such Derivative Works in Source or Object form.
//
//    3. Grant of Patent License. Subject to the terms and conditions of
//       this License, each Contributor hereby grants to You a perpetual,
//       worldwide, non-exclusive, no-charge, royalty-free, irrevocable
//       (except as stated in this section) patent license to make, have made,
//       use, offer to sell, sell, import, and otherwise transfer the Work,
//       where such license applies only to those patent claims licensable
//       by such Contributor that are necessarily infringed by their
//       Contribution(s) alone or by combination of their Contribution(s)
//       with the Work to which such Contribution(s) was submitted. If You
//       institute patent litigation against any entity (including a
//       cross-claim or counterclaim in a lawsuit) alleging that the Work
//       or a Contribution incorporated within the Work constitutes direct
//       or contributory patent infringement, then any patent licenses
//       granted to You under this License for that Work shall terminate
//       as of the date such litigation is filed.
//
//    4. Redistribution. You may reproduce and distribute copies of the
//       Work or Derivative Works thereof in any medium, with or without
//       modifications, and in Source or Object form, provided that You
//       meet the following conditions:
//
//       (a) You must give any other recipients of the Work or
//           Derivative Works a copy of this License; and
//
//       (b) You must cause any modified files to carry prominent notices
//           stating that You changed the files; and
//
//       (c) You must retain, in the Source form of any Derivative Works
//           that You distribute, all copyright, patent, trademark, and
//           attribution notices from the Source form of the Work,
//           excluding those notices that do not pertain to any part of
//           the Derivative Works; and
//
//       (d) If the Work includes a "NOTICE" text file as part of its
//           distribution, then any Derivative Works that You distribute must
//           include a readable copy of the attribution notices contained
//           within such NOTICE file, excluding those notices that do not
//           pertain to any part of the Derivative Works, in at least one
//           of the following places: within a NOTICE text file distributed
//           as part of the Derivative Works; within the Source form or
//           documentation, if provided along with the Derivative Works; or,
//           within a display generated by the Derivative Works, if and
//           wherever such third-party notices normally appear. The contents
//           of the NOTICE file are for informational purposes only and
//           do not modify the License. You may add Your own attribution
//           notices within Derivative Works that You distribute, alongside
//           or as an addendum to the NOTICE text from the Work, provided
//           that such additional attribution notices cannot be construed
//           as modifying the License.
//
//       You may add Your own copyright statement to Your modifications and
//       may provide additional or different license terms and conditions
//       for use, reproduction, or distribution of Your modifications, or
//       for any such Derivative Works as a whole, provided Your use,
//       reproduction, and distribution of the Work otherwise complies with
//       the conditions stated in this License.
//
//    5. Submission of Contributions. Unless You explicitly state otherwise,
//       any Contribution intentionally submitted for inclusion in the Work
//       by You to the Licensor shall be under the terms and conditions of
//       this License, without any additional terms or conditions.
//       Notwithstanding the above, nothing herein shall supersede or modify
//       the terms of any separate license agreement you may have executed
//       with Licensor regarding such Contributions.
//
//    6. Trademarks. This License does not grant permission to use the trade
//       names, trademarks, service marks, or product names of the Licensor,
//       except as required for reasonable and customary use in describing the
//       origin of the Work and reproducing the content of the NOTICE file.
//
//    7. Disclaimer of Warranty. Unless required by applicable law or
//       agreed to in writing, Licensor provides the Work (and each
//       Contributor provides its Contributions) on an "AS IS" BASIS,
//       WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
//       implied, including, without limitation, any warranties or conditions
//       of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
//       PARTICULAR PURPOSE. You are solely responsible for determining the
//       appropriateness of using or redistributing the Work and assume any
//       risks associated with Your exercise of permissions under this License.
//
//    8. Limitation of Liability. In no event and under no legal theory,
//       whether in tort (including negligence), contract, or otherwise,
//       unless required by applicable law (such as deliberate and grossly
//       negligent acts) or agreed to in writing, shall any Contributor be
//       liable to You for damages, including any direct, indirect, special,
//       incidental, or consequential damages of any character arising as a
//       result of this License or out of the use or inability to use the
//       Work (including but not limited to damages for loss of goodwill,
//       work stoppage, computer failure or malfunction, or any and all
//       other commercial damages or losses), even if such Contributor
//       has been advised of the possibility of such damages.
//
//    9. Accepting Warranty or Additional Liability. While redistributing
//       the Work or Derivative Works thereof, You may choose to offer,
//       and charge a fee for, acceptance of support, warranty, indemnity,
//       or other liability obligations and/or rights consistent with this
//       License. However, in accepting such obligations, You may act only
//       on Your own behalf and on Your sole responsibility, not on behalf
//       of any other Contributor, and only if You agree to indemnify,
//       defend, and hold each Contributor harmless for any liability
//       incurred by, or claims asserted against, such Contributor by reason
//       of your accepting any such warranty or additional liability.
//
//    END OF TERMS AND CONDITIONS
//
//    APPENDIX: How to apply the Apache License to your work.
//
//       To apply the Apache License to your work, attach the following
//       boilerplate notice, with the fields enclosed by brackets "[]"
//       replaced with your own identifying information. (Don't include
//       the brackets!)  The text should be enclosed in the appropriate
//       comment syntax for the file format. We also recommend that a
//       file or class name and description of purpose be included on the
//       same "printed page" as the copyright notice for easier
//       identification within third-party archives.
//
//    Copyright 2023 Filip Seman
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//
//        http://www.apache.org/licenses/LICENSE-2.0
//
//    Unless required by applicable law or agreed to in writing, software
//    distributed under the License is distributed on an "AS IS" BASIS,
//    WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
//    See the License for the specific language governing permissions and
//    limitations under the License.
// ```
//
// ## @noble/ciphers 2.5.0 — MIT
//
// ```text
// The MIT License (MIT)
//
// Copyright (c) 2022 Paul Miller (https://paulmillr.com)
// Copyright (c) 2016 Thomas Pornin <pornin@bolet.org>
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the “Software”), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
// ```
//
// ## @noble/hashes 2.5.1 — MIT
//
// ```text
// The MIT License (MIT)
//
// Copyright (c) 2022 Paul Miller (https://paulmillr.com)
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the “Software”), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
// ```
//
// ## fast-readable-async-iterator 2.0.0 — MIT
//
// The upstream repository did not ship a standalone LICENSE file at the time of bundling; the package declares MIT in its `package.json`.
//
// ```text
// MIT License
//
// Copyright (c) ThaUnknown
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
// ```
//
// ## uint8-util 2.3.3 — MIT
//
// The upstream repository did not ship a standalone LICENSE file at the time of bundling; the package declares MIT in its `package.json`.
//
// ```text
// MIT License
//
// Copyright (c) ThaUnknown
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
// ```
//
// ## Test fixture notices
//
// The preview tests include small sample archives copied from the upstream test suites: `simple.7z`, `solid.7z`, `encrypted.7z`, `encrypted.rar` and `zipcrypto.zip` come from [random-access-archive](https://github.com/ThaUnknown/random-access-archive) (ISC), and `stuff.rar` comes from [unrarit](https://github.com/greggman/unrarit) (MIT; test data). They are used only as test fixtures. `demo.zip` and `many.zip` are generated by this project for testing.
