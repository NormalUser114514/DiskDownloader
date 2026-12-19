// ==UserScript==
// @name         网盘下载助手（DiskDownloader）
// @namespace    disk-downloader
// @version      1.0.0
// @description  在百度网盘 / 夸克网盘分享页解析文件，生成可直接交给 Gopeed、cURL、aria2 的下载任务（自动携带 UA、Referer、Cookie）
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
// @grant        GM_registerMenuCommand
// @grant        GM_cookie
// @connect      pan.baidu.com
// @connect      yun.baidu.com
// @connect      pan.quark.cn
// @connect      drive-pc.quark.cn
// @connect      127.0.0.1
// @connect      localhost
// ==/UserScript==

(function () {
  'use strict';

  // ==========================================================================
  // 常量
  // ==========================================================================

  const APP_NAME = '网盘下载助手';
  const APP_VERSION = '1.0.0';

  // 夸克换链接口要求客户端 UA。
  const QUARK_CLIENT_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
    'quark-cloud-drive/3.20.0 Chrome/112.0.5615.165 Electron/24.1.3.8 Safari/537.36 ' +
    'Channel/pckk_other_ch';

  const QUARK_API_BASE = 'https://drive-pc.quark.cn/1/clouddrive';
  const BAIDU_ORIGIN = 'https://pan.baidu.com';
  const GOPEED_DEFAULT_BASE = 'http://127.0.0.1:9999';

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
    baiduShareDirectSoftLimit: 20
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
      const pathMatch = url.pathname.match(/^\/s\/([A-Za-z0-9_-]+)/);
      if (pathMatch) {
        const raw = pathMatch[1];
        surl = raw.startsWith('1') ? raw.slice(1) : raw;
      } else if (/^\/share\/init\/?$/i.test(url.pathname)) {
        surl = url.searchParams.get('surl') || '';
      }
      if (!surl) return null;
      return {
        platform: 'baidu',
        id: '1' + surl,
        surl,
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

  function buildBaiduTplConfigUrl({ surl, bdstoken = '', logid = '' }) {
    return buildUrl(BAIDU_ORIGIN + '/share/tplconfig', {
      fields: 'sign,timestamp',
      channel: 'chunlei',
      web: '1',
      app_id: '250528',
      clienttype: '0',
      view_mode: '1',
      surl: '1' + String(surl),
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
  // Gopeed / cURL / aria2 导出
  // ==========================================================================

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
    buildDownloadHeaders,
    base64EncodeUtf8,
    buildBaiduLogId,
    normalizeGopeedBase,
    buildGopeedTask,
    buildGopeedUri,
    buildGopeedApiUrl,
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

  function gmCookieList(url) {
    return new Promise((resolve) => {
      let finished = false;
      const finish = (value) => {
        if (finished) return;
        finished = true;
        resolve(Array.isArray(value) ? value : null);
      };
      let cookieApi;
      try {
        cookieApi = typeof GM_cookie !== 'undefined' ? GM_cookie : null;
      } catch {
        cookieApi = null;
      }
      if (!cookieApi || typeof cookieApi.list !== 'function') {
        finish(null);
        return;
      }
      const timer = setTimeout(() => finish(null), 1500);
      const callback = (cookies) => {
        clearTimeout(timer);
        finish(cookies);
      };
      try {
        const maybePromise = cookieApi.list({ url }, callback);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(callback).catch(() => finish(null));
        }
      } catch {
        clearTimeout(timer);
        finish(null);
      }
    });
  }

  async function collectCookieHeader(platform) {
    let cookies = [];
    const urls = platform === 'quark'
      ? ['https://pan.quark.cn/', 'https://drive-pc.quark.cn/']
      : ['https://pan.baidu.com/'];
    for (const url of urls) {
      const list = await gmCookieList(url);
      if (list && list.length) cookies = cookies.concat(list);
    }
    if (cookies.length) {
      return { header: cookiesToHeader(cookies), source: 'gm' };
    }
    try {
      return { header: String(document.cookie || ''), source: 'document' };
    } catch {
      return { header: '', source: 'none' };
    }
  }

  function credentialWarningFor(platform, cookieHeader) {
    if (platform === 'quark' && !getCookieValue(cookieHeader, '__puus')) {
      return '未读取到夸克的关键 Cookie（__puus）。下载直链可能返回 401/403；请使用支持 GM_cookie 的脚本管理器，或在下载器中手动补全 Cookie。';
    }
    if (platform === 'baidu' && !getCookieValue(cookieHeader, 'BDUSS')) {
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
        const parsed = parseBaiduDownloadResponse(response);
        setNodeResolved(node, parsed.url, headers);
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
  // 运行时：复制、Gopeed 推送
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
    setStatus('', false);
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
    @media (prefers-color-scheme: dark) { .dd-type-icon.dd-folder { color: #fbbf24; } }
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
    @media (max-width: 720px) {
      .dd-fab { right: 14px; bottom: 14px; padding: 10px 15px; }
      .dd-panel {
        left: 8px; right: 8px; bottom: 66px; width: auto;
        max-height: calc(100vh - 82px); border-radius: 15px;
      }
      .dd-body { padding: 12px 12px 10px; }
      .dd-head { padding: 11px 12px; }
      .dd-foot { padding: 9px 12px 11px; }
      .dd-grid-2 { grid-template-columns: minmax(0, 1fr); }
      .dd-row { align-items: flex-start; }
      .dd-side { flex: 1 1 100%; justify-content: flex-start; padding-left: 26px; margin-left: 0; }
      .dd-actions { justify-content: flex-start; }
      .dd-share-head { flex-direction: column; gap: 3px; }
      .dd-share-stats { text-align: left; white-space: normal; }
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
    cancelResolve: false,
    resolveRunId: 0,
    pushing: false,
    resolvedAt: 0,
    cookieSource: '',
    credentialWarning: '',
    lastLocation: ''
  };

  let ui = null;
  let toastTimer = null;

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
                  <small>推荐。需在 Gopeed 中启用 TCP 协议；批量发送只支持这种方式。</small>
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
              <p class="dd-hint" data-role="cookie-hint">下载任务会自动携带 UA、Referer 与 Cookie；不要只把裸直链粘贴到下载器。</p>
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
            <button type="button" class="dd-btn dd-primary" data-role="send-all">发送全部到 Gopeed</button>
            <button type="button" class="dd-btn" data-role="copy-all-curl">全部 cURL</button>
            <button type="button" class="dd-btn" data-role="copy-all-aria2">全部 aria2c</button>
            <button type="button" class="dd-btn" data-role="copy-all-url">全部 URL</button>
          </div>
        </footer>
      </section>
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
        gopeedFields: query('[data-role="gopeed-fields"]'),
        cookieHint: query('[data-role="cookie-hint"]'),
        tree: query('[data-role="tree"]'),
        footer: query('[data-role="footer"]'),
        resolvedCount: query('[data-role="resolved-count"]'),
        resolvedTime: query('[data-role="resolved-time"]'),
        status: query('[data-role="status"]'),
        sendAll: query('[data-role="send-all"]'),
        copyAllCurl: query('[data-role="copy-all-curl"]'),
        copyAllAria2: query('[data-role="copy-all-aria2"]'),
        copyAllUrl: query('[data-role="copy-all-url"]'),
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
      if (!state.scanning && !state.resolving && !state.pushing) startScan();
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
    refs.sendAll.addEventListener('click', () => sendAllResolvedToGopeed());
    refs.copyAllCurl.addEventListener('click', copyAllCurl);
    refs.copyAllAria2.addEventListener('click', copyAllAria2);
    refs.copyAllUrl.addEventListener('click', copyAllUrl);
    refs.settings.addEventListener('change', handleSettingsChange);
    app.root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.panelOpen) {
        event.preventDefault();
        closePanel();
      }
    });
  }

  function showToast(message, type = 'info', duration = 3200) {
    if (!ui) return;
    const element = ui.refs.toast;
    if (toastTimer) clearTimeout(toastTimer);
    element.textContent = String(message || '');
    element.className = 'dd-toast' + (type === 'ok' ? ' ok' : type === 'err' ? ' err' : '');
    element.hidden = false;
    const currentText = element.textContent;
    toastTimer = setTimeout(() => {
      if (element.textContent === currentText) {
        element.hidden = true;
        element.className = 'dd-toast';
      }
    }, Math.max(1200, Number(duration) || 3200));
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
    let text = '下载任务会自动携带 UA、Referer 与 Cookie；不要只把裸直链粘贴到下载器。';
    if (state.cookieSource === 'gm') text += ' 凭据来源：GM_cookie（含浏览器 Cookie）。';
    else if (state.cookieSource === 'document') text += ' 凭据来源：页面可见 Cookie。';
    else if (state.cookieSource === 'none') text += ' 未能读取任何 Cookie。';
    if (state.credentialWarning) text += ' ' + state.credentialWarning;
    ui.refs.cookieHint.textContent = text;
    ui.refs.cookieHint.classList.toggle('dd-warn-text', Boolean(state.credentialWarning));
  }

  function updateGopeedFieldsDisabled() {
    if (!ui) return;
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

    const typeIcon = iconElement(node.isDir ? 'folder' : 'file', 'dd-type-icon' + (node.isDir ? ' dd-folder' : ''));
    main.append(typeIcon);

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
    return row;
  }

  function buildRowActions(node) {
    if (node.status !== 'resolved' || !node.result || !node.result.url) return [];
    const definitions = [
      ['Gopeed', 'gopeed', 'dd-mini dd-mini-primary', '发送到 Gopeed：启用 API 时直接推送，否则调用 gopeed:// 协议'],
      ['cURL', 'curl', 'dd-mini', '复制带 UA / Referer / Cookie 的 cURL 命令'],
      ['aria2', 'aria2', 'dd-mini', '复制带请求头的 aria2c 命令'],
      ['URL', 'url', 'dd-mini', '只复制直链。下载器通常还需要 UA / Referer / Cookie；建议优先使用 Gopeed 或 cURL']
    ];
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
    ui.refs.refresh.disabled = state.scanning || state.resolving || state.pushing;
    const refreshLabel = ui.refs.refresh.querySelector('span');
    if (refreshLabel) refreshLabel.textContent = state.scanning ? '读取中…' : '刷新文件';
    ui.refs.selectAll.disabled = !state.loaded || total === 0 || state.scanning || state.resolving || state.pushing;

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
      ui.refs.resolve.disabled = !state.loaded || selected === 0 || state.pushing;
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
    if (!state.loaded || state.scanning || state.resolving || state.pushing) return;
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
    if (action === 'gopeed') {
      if (!node.result) return;
      if (state.pushing) {
        showToast('正在批量发送任务，请稍候。', 'info');
        return;
      }
      sendNodeToGopeed(node);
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
      copyResolvedText(
        node.result.url,
        '已复制直链。若下载器返回 401/403，请改用 Gopeed 或 cURL（它们会带上请求头）。'
      );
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
    if (!ui || !state.link || state.scanning || state.resolving || state.pushing) return;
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
    state.pushing = false;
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
    if (!state.loaded || state.scanning || state.pushing) return;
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
    state.credentialWarning = credentialWarningFor(state.platform, cookieInfo.header);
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
        if (failure) {
          showToast('解析中断：' + failure.message, 'err', 7000);
        } else if (wasCancelled) {
          showToast('已停止。当前已解析 ' + success + ' 个文件。', 'info', 4000);
        } else if (failed) {
          showToast('解析完成：成功 ' + success + ' 个，失败 ' + failed + ' 个。', 'info', 5000);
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
    await copyResolvedText(
      entries.map((entry) => entry.url).join('\n'),
      '已复制全部直链。若下载器返回 401/403，请改用 Gopeed 或 cURL（会带上请求头）。'
    );
  }

  // ==========================================================================
  // 页面初始化与 SPA 导航
  // ==========================================================================

  function resetForCurrentPage() {
    if (!ui) return false;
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
    state.pushing = false;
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
      GM_registerMenuCommand('打开下载器设置', () => {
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
    ui = createUI();
    state.lastLocation = location.href;
    loadSettingsIntoUI();
    resetForCurrentPage();
    registerMenuCommands();
    installPageNavigationWatcher();
  }

  boot();

})();
