'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const userscript = fs.readFileSync(path.join(__dirname, '..', 'DiskDownloader.user.js'), 'utf8');
const previewDemoBase64 = fs.readFileSync(path.join(__dirname, 'fixtures', 'preview', 'demo.zip')).toString('base64');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createDom(url, stubScript) {
  const jsdomErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => {
    const message = String(error && error.message ? error.message : error);
    if (message.includes('Could not parse CSS stylesheet')) return;
    jsdomErrors.push(message);
  });
  virtualConsole.on('error', (...args) => {
    jsdomErrors.push(args.map(String).join(' '));
  });
  const dom = new JSDOM('<!doctype html><html><head><meta charset="utf-8"><title>Fixture</title></head><body><main>fixture</main></body></html>', {
    url,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole
  });
  dom.window.Response = globalThis.Response;
  dom.window.TextEncoder = globalThis.TextEncoder;
  dom.window.eval(stubScript);
  dom.window.eval(userscript);
  return { dom, window: dom.window, jsdomErrors };
}

function shadow(window) {
  const host = window.document.getElementById('disk-downloader-root');
  assert.ok(host, 'userscript root should be mounted');
  assert.ok(host.shadowRoot, 'shadow root should exist');
  return host.shadowRoot;
}

function text(window, selector) {
  const element = shadow(window).querySelector(selector);
  return element ? element.textContent.trim() : '';
}

async function waitFor(condition, description, timeout = 5000) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      if (condition()) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(20);
  }
  throw new Error('Timed out waiting for ' + description + (lastError ? ': ' + lastError.message : ''));
}

function findRow(window, predicate) {
  return Array.from(shadow(window).querySelectorAll('.dd-row')).find(predicate);
}

function quarkStub({ downloadErrorCode = 0 } = {}) {
  return `
    (() => {
      window.unsafeWindow = window;
      window.__gmCalls = [];
      window.__clipboard = '';
      window.__settings = {
        gopeedEnabled: true,
        gopeedBase: 'http://127.0.0.1:9999',
        gopeedToken: 'test-token',
        commandShell: 'posix'
      };
      const cookies = [
        { name: '__puus', value: 'puus-test' },
        { name: '__pus', value: 'pus-test' },
        { name: '__kps', value: 'kps-test' }
      ];
      window.GM_getValue = (key, fallback) => (key in window.__settings ? window.__settings[key] : fallback);
      window.GM_setValue = (key, value) => { window.__settings[key] = value; };
      window.GM_setClipboard = (text) => { window.__clipboard = String(text); };
      window.GM_registerMenuCommand = () => {};
      window.__gmDownloads = [];
      window.GM_download = (options) => {
        window.__gmDownloads.push({ url: options.url, name: options.name, headers: options.headers, saveAs: options.saveAs, conflictAction: options.conflictAction });
        return { abort() {} };
      };
      window.GM_cookie = {
        list: (details, callback) => {
          window.__cookieCalls = window.__cookieCalls || [];
          window.__cookieCalls.push(details);
          setTimeout(() => callback(cookies, null), 0);
        }
      };

      const folderA = [
        { fid: 'fileSub1', file_name: 'a.pdf', dir: false, file_type: 1, size: 2048, share_fid_token: 'tok-a' },
        { fid: 'fileSub2', file_name: 'b.pdf', dir: false, file_type: 1, size: 4096, share_fid_token: 'tok-b' }
      ];
      const rootList = [
        { fid: 'folderA', file_name: '文档', dir: true, file_type: 0, size: 0 },
        { fid: 'fileRoot', file_name: 'README.txt', dir: false, file_type: 1, size: 1234, share_fid_token: 'tok-root' }
      ];
      const fileMeta = new Map([
        ['fileSub1', { file_name: 'a.pdf', size: 2048 }],
        ['fileSub2', { file_name: 'b.pdf', size: 4096 }],
        ['fileRoot', { file_name: 'README.txt', size: 1234 }]
      ]);

      window.GM_xmlhttpRequest = (options) => {
        window.__gmCalls.push({
          url: options.url,
          method: options.method,
          headers: options.headers,
          data: options.data
        });
        const url = options.url;
        let status = 200;
        let body;
        if (url.includes('/share/sharepage/token')) {
          body = { code: 0, data: { stoken: 'stoken-test', title: '测试分享 · 夸克' } };
        } else if (url.includes('/share/sharepage/detail')) {
          const parsed = new URL(url);
          const pdir = parsed.searchParams.get('pdir_fid');
          const list = pdir === 'folderA' ? folderA : pdir === '0' ? rootList : [];
          body = { code: 0, data: { list }, metadata: { _total: pdir === 'folderA' ? folderA.length : rootList.length } };
        } else if (url.includes('/file/download')) {
          if (${Number(downloadErrorCode) || 0} !== 0) {
            body = { code: ${Number(downloadErrorCode) || 0}, message: 'require login' };
            setTimeout(() => {
              if (options.onload) {
                options.onload({
                  status,
                  responseText: JSON.stringify(body),
                  responseHeaders: 'content-type: application/json',
                  finalUrl: url
                });
              }
            }, 0);
            return;
          }
          const request = JSON.parse(options.data);
          const data = (request.fids || []).map((fid) => {
            const meta = fileMeta.get(fid) || { file_name: fid, size: 1 };
            return {
              fid,
              file_name: meta.file_name,
              size: meta.size,
              download_url: 'https://dl.quark.cn/mock/' + encodeURIComponent(fid) + '?sign=quark-test'
            };
          });
          body = { code: 0, data };
        } else if (url.includes('127.0.0.1:9999/api/v1/tasks')) {
          body = { code: 0, msg: '', data: 'task-id' };
        } else {
          status = 404;
          body = { error: 'No mock for ' + url };
        }
        setTimeout(() => {
          if (options.onload) {
            options.onload({
              status,
              responseText: JSON.stringify(body),
              responseHeaders: 'content-type: application/json',
              finalUrl: url
            });
          }
        }, 0);
      };
      window.fetch = async (input) => new Response(JSON.stringify({ error: 'Unexpected fetch: ' + String(input) }), {
        status: 500,
        headers: { 'content-type': 'application/json' }
      });
    })();
  `;
}

function baiduStub({ withZip = false } = {}) {
  return `
    (() => {
      window.unsafeWindow = window;
      window.__gmCalls = [];
      window.__fetchCalls = [];
      window.__clipboard = '';
      const withZip = ${withZip ? 'true' : 'false'};
      const previewZipBytes = withZip ? Uint8Array.from(atob('${withZip ? previewDemoBase64 : ''}'), (ch) => ch.charCodeAt(0)) : new Uint8Array(0);
      window.__settings = {
        gopeedEnabled: true,
        gopeedBase: 'http://127.0.0.1:9999',
        gopeedToken: 'test-token',
        commandShell: 'posix'
      };
      const cookies = [
        { name: 'BDUSS', value: 'bduss-test' },
        { name: 'BAIDUID', value: 'BAIDUID123:FG=1' },
        { name: 'STOKEN', value: 'stoken-test' },
        { name: 'BDCLND', value: 'bdclnd-test' }
      ];
      document.cookie = 'BDCLND=bdclnd-test; path=/';
      window.GM_getValue = (key, fallback) => (key in window.__settings ? window.__settings[key] : fallback);
      window.GM_setValue = (key, value) => { window.__settings[key] = value; };
      window.GM_setClipboard = (text) => { window.__clipboard = String(text); };
      window.GM_registerMenuCommand = () => {};
      window.__gmDownloads = [];
      window.GM_download = (options) => {
        window.__gmDownloads.push({ url: options.url, name: options.name, headers: options.headers, saveAs: options.saveAs, conflictAction: options.conflictAction });
        return { abort() {} };
      };
      window.GM_cookie = {
        list: (details, callback) => setTimeout(() => callback(cookies, null), 0)
      };
      window.GM_xmlhttpRequest = (options) => {
        window.__gmCalls.push({
          url: options.url,
          method: options.method,
          headers: options.headers,
          data: options.data
        });
        if (String(options.url).includes('d.pcs.baidu.com/file/mock/')) {
          const range = /^bytes=(\\d+)-(\\d+)$/.exec(String((options.headers || {}).Range || ''));
          if (!range) {
            setTimeout(() => options.onerror && options.onerror(new Error('Range header missing')), 0);
            return { abort() {} };
          }
          const start = Number(range[1]);
          const end = Math.min(Number(range[2]), previewZipBytes.length - 1);
          const slice = previewZipBytes.slice(start, end + 1);
          setTimeout(() => {
            if (options.onload) {
              options.onload({
                status: 206,
                response: slice.buffer,
                responseHeaders: 'content-type: application/zip\\r\\ncontent-length: ' + slice.byteLength +
                  '\\r\\ncontent-range: bytes ' + start + '-' + end + '/' + previewZipBytes.length + '\\r\\naccept-ranges: bytes',
                finalUrl: options.url
              });
            }
          }, 0);
          return { abort() {} };
        }
        let body;
        if (options.url.includes('127.0.0.1:9999/api/v1/tasks')) {
          body = { code: 0, msg: '', data: 'task-id' };
        } else {
          body = { error: 'No GM mock for ' + options.url };
        }
        setTimeout(() => {
          if (options.onload) {
            options.onload({
              status: 200,
              responseText: JSON.stringify(body),
              responseHeaders: 'content-type: application/json',
              finalUrl: options.url
            });
          }
        }, 0);
      };

      const locals = {
        shareid: 456,
        share_uk: '123',
        uk: 1,
        bdstoken: 'bdstoken-test',
        loginstate: 1,
        jsToken: 'js-token-test',
        file_list: []
      };
      const localsElement = document.createElement('script');
      localsElement.id = 'locals-data';
      localsElement.type = 'application/json';
      localsElement.textContent = JSON.stringify(locals);
      document.body.appendChild(localsElement);

      const baiduRootList = [
        { fs_id: '100', server_filename: '视频.mp4', isdir: 0, size: 1048576, path: '/资料/测试目录/视频.mp4', server_mtime: 1700000000 },
        { fs_id: '101', server_filename: 'readme.md', isdir: 0, size: 5000, path: '/资料/测试目录/readme.md', server_mtime: 1700000001 },
        { fs_id: '200', server_filename: '子目录', isdir: 1, size: 0, path: '/资料/测试目录/子目录', server_mtime: 1700000002 }
      ];
      const baiduFolderList = [
        { fs_id: '201', server_filename: '文档.pdf', isdir: 0, size: 2048, path: '/资料/测试目录/子目录/文档.pdf', server_mtime: 1700000003 }
      ];
      const fileNames = new Map([
        ['100', '视频.mp4'],
        ['101', 'readme.md'],
        ['201', '文档.pdf']
      ]);
      const fileSizes = new Map([
        ['100', 1048576],
        ['101', 5000],
        ['201', 2048]
      ]);
      if (withZip) {
        baiduRootList.push({ fs_id: '102', server_filename: 'preview.zip', isdir: 0, size: previewZipBytes.length, path: '/资料/测试目录/preview.zip', server_mtime: 1700000004 });
        fileNames.set('102', 'preview.zip');
        fileSizes.set('102', previewZipBytes.length);
      }

      window.fetch = async (input, init = {}) => {
        const urlText = String(input);
        const parsed = new URL(urlText);
        const method = String(init.method || 'GET').toUpperCase();
        window.__fetchCalls.push({ url: urlText, method, body: init.body || '' });
        const json = (body, status = 200) => new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' }
        });
        if (parsed.pathname === '/share/list') {
          if (parsed.searchParams.get('root') === '1' || parsed.searchParams.get('shorturl')) {
            if (parsed.searchParams.get('shorturl') !== 'testSurl') return json({ errno: 140, show_msg: '链接不存在' });
            return json({ errno: 0, uk: 123, share_id: 456, title: '/资料/测试目录', list: baiduRootList });
          }
          if (parsed.searchParams.get('dir') === '/资料/测试目录/子目录') {
            return json({ errno: 0, uk: 123, share_id: 456, list: baiduFolderList });
          }
          return json({ errno: 0, uk: 123, share_id: 456, list: [] });
        }
        if (parsed.pathname === '/api/gettemplatevariable') {
          return json({
            errno: 0,
            result: {
              bdstoken: 'bdstoken-test',
              sign: 'sign-test',
              timestamp: String(Math.floor(Date.now() / 1000)),
              jsToken: 'js-token-test'
            }
          });
        }
        if (parsed.pathname === '/share/tplconfig') {
          return json({ errno: 0, data: { sign: 'sign-test', timestamp: String(Math.floor(Date.now() / 1000)) } });
        }
        if (parsed.pathname === '/api/sharedownload' && method === 'POST') {
          const form = new URLSearchParams(String(init.body || ''));
          const fids = JSON.parse(form.get('fid_list') || '[]');
          const fid = fids[0];
          return json({
            errno: 0,
            list: [{
              dlink: 'https://d.pcs.baidu.com/file/mock/' + encodeURIComponent(fid) + '?fid=' + encodeURIComponent(fid),
              server_filename: fileNames.get(fid) || fid,
              size: fileSizes.get(fid) || 1
            }]
          });
        }
        return json({ errno: 404, errmsg: 'No fetch mock for ' + parsed.pathname }, 404);
      };
    })();
  `;
}

function passcodeStub() {
  return `
    (() => {
      window.unsafeWindow = window;
      window.__gmCalls = [];
      window.__fetchCalls = [];
      window.__clipboard = '';
      window.__settings = {};
      window.GM_getValue = (key, fallback) => (key in window.__settings ? window.__settings[key] : fallback);
      window.GM_setValue = (key, value) => { window.__settings[key] = value; };
      window.GM_setClipboard = (text) => { window.__clipboard = String(text); };
      window.GM_registerMenuCommand = () => {};
      window.GM_cookie = { list: (details, callback) => setTimeout(() => callback([], null), 0) };
      window.GM_xmlhttpRequest = (options) => setTimeout(() => options.onload && options.onload({ status: 500, responseText: '{}' }), 0);
      const localsElement = document.createElement('script');
      localsElement.id = 'locals-data';
      localsElement.type = 'application/json';
      localsElement.textContent = JSON.stringify({ shareid: 456, share_uk: '123', bdstoken: '', loginstate: 0, jsToken: '', file_list: [] });
      document.body.appendChild(localsElement);
      window.__verified = false;
      window.fetch = async (input, init = {}) => {
        const parsed = new URL(String(input));
        const method = String(init.method || 'GET').toUpperCase();
        const json = (body, status = 200) => new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' }
        });
        window.__fetchCalls.push({ url: String(input), method, body: init.body || '' });
        if (parsed.pathname === '/share/verify' && method === 'POST') {
          const form = new URLSearchParams(String(init.body || ''));
          if (form.get('pwd') === 'abcd') {
            window.__verified = true;
            return json({ errno: 0, randsk: 'randsk-test' });
          }
          return json({ errno: -9 });
        }
        if (parsed.pathname === '/share/list') {
          if (!window.__verified) return json({ errno: 9019 });
          return json({
            errno: 0,
            uk: 123,
            share_id: 456,
            title: '/带提取码的分享',
            list: [{ fs_id: '301', server_filename: 'secret.txt', isdir: 0, size: 99, path: '/带提取码的分享/secret.txt' }]
          });
        }
        return json({ errno: 404 }, 404);
      };
    })();
  `;
}

test('Quark flow: scan, resolve, copy cURL, push Gopeed task', async (t) => {
  const { dom, window, jsdomErrors } = createDom('https://pan.quark.cn/s/quarkdemo?pwd=9999', quarkStub());
  t.after(() => dom.window.close());

  const fab = shadow(window).querySelector('.dd-fab');
  assert.match(fab.textContent, /网盘下载助手/);
  fab.click();

  await waitFor(() => shadow(window).querySelectorAll('.dd-row').length === 4, 'Quark file rows');
  await waitFor(() => text(window, '[data-role="share-stats"]').includes('3 个文件'), 'Quark scan stats');
  assert.equal(text(window, '[data-role="platform"]'), '夸克网盘');
  assert.equal(text(window, '[data-role="share-title"]'), '测试分享 · 夸克');
  assert.deepEqual(
    Array.from(shadow(window).querySelectorAll('.dd-name')).map((item) => item.textContent),
    ['文档', 'a.pdf', 'b.pdf', 'README.txt']
  );
  const quarkRows = Array.from(shadow(window).querySelectorAll('.dd-row'));
  assert.equal(quarkRows.find((row) => row.querySelector('.dd-name')?.textContent === '文档').querySelector('.dd-type-icon')?.dataset.iconKind, 'folder');
  assert.equal(quarkRows.find((row) => row.querySelector('.dd-name')?.textContent === 'README.txt').querySelector('.dd-type-icon')?.dataset.iconKind, 'document');
  assert.equal(quarkRows.find((row) => row.querySelector('.dd-name')?.textContent === 'a.pdf').querySelector('.dd-type-icon')?.dataset.iconKind, 'document');

  shadow(window).querySelector('[data-role="select-all"]').click();
  assert.match(text(window, '[data-role="resolve"]'), /解析选中（3）/);
  shadow(window).querySelector('[data-role="resolve"]').click();

  await waitFor(
    () => shadow(window).querySelectorAll('.dd-badge.ok').length === 3 && !shadow(window).querySelector('[data-role="footer"]').hidden,
    'Quark resolution'
  );
  assert.equal(text(window, '[data-role="resolved-count"]'), '已解析 3 个文件');
  assert.equal(window.__gmCalls.filter((call) => call.url.includes('/file/download')).length, 1);
  const downloadBody = JSON.parse(window.__gmCalls.find((call) => call.url.includes('/file/download')).data);
  assert.deepEqual(downloadBody.fids.sort(), ['fileRoot', 'fileSub1', 'fileSub2'].sort());
  assert.deepEqual(downloadBody.fids_token.sort(), ['tok-a', 'tok-b', 'tok-root'].sort());

  const curlRow = findRow(window, (row) => row.querySelector('[data-action="curl"]'));
  curlRow.querySelector('[data-action="curl"]').click();
  assert.match(window.__clipboard, /^curl /);
  assert.match(window.__clipboard, /Cookie: __puus=puus-test/);
  assert.match(window.__clipboard, /--header 'Referer: https:\/\/pan\.quark\.cn\/'/);
  assert.match(window.__clipboard, /quark-cloud-drive/);

  const gopeedRow = findRow(window, (row) => row.querySelector('[data-action="gopeed"]'));
  gopeedRow.querySelector('[data-action="gopeed"]').click();
  await waitFor(
    () => window.__gmCalls.some((call) => call.url.includes('127.0.0.1:9999/api/v1/tasks')),
    'Gopeed API request'
  );
  const gopeedCall = window.__gmCalls.find((call) => call.url.includes('127.0.0.1:9999/api/v1/tasks'));
  assert.equal(gopeedCall.headers['X-Api-Token'], 'test-token');
  const payload = JSON.parse(gopeedCall.data);
  assert.match(payload.req.extra.header.Cookie, /__puus=puus-test/);
  assert.equal(payload.req.extra.header.Referer, 'https://pan.quark.cn/');
  assert.match(payload.req.extra.header['User-Agent'], /quark-cloud-drive/);
  assert.equal(payload.req.extra.method, 'GET');
  assert.ok(payload.opts.name.endsWith('.pdf') || payload.opts.name.endsWith('.txt'));

  // With the API switched off, the same button should fall back to gopeed://.
  window.__lastAnchorHref = '';
  window.HTMLAnchorElement.prototype.click = function captureAnchor() {
    window.__lastAnchorHref = this.getAttribute('href') || '';
  };
  const settings = shadow(window).querySelector('[data-role="settings"]');
  settings.open = true;
  const toggle = settings.querySelector('[data-setting="gopeedEnabled"]');
  toggle.checked = false;
  toggle.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.__settings.gopeedEnabled, false);
  const gopeedUriRow = findRow(window, (row) => row.querySelector('[data-action="gopeed"]'));
  gopeedUriRow.querySelector('[data-action="gopeed"]').click();
  await waitFor(() => window.__lastAnchorHref.startsWith('gopeed:///create?params='), 'gopeed:// scheme fallback');
  const uriPayload = JSON.parse(
    Buffer.from(decodeURIComponent(window.__lastAnchorHref.slice('gopeed:///create?params='.length)), 'base64').toString('utf8')
  );
  assert.match(uriPayload.req.extra.header.Cookie, /__puus=puus-test/);
  assert.equal(uriPayload.req.extra.header.Referer, 'https://pan.quark.cn/');
  assert.match(uriPayload.req.extra.header['User-Agent'], /quark-cloud-drive/);
  assert.equal(uriPayload.req.url.indexOf('https://dl.quark.cn/mock/'), 0);

  assert.deepEqual(jsdomErrors, []);
});

test('Browser download: resolved row and footer trigger real browser downloads', async (t) => {
  const { dom, window, jsdomErrors } = createDom('https://pan.quark.cn/s/quarkdemo?pwd=9999', quarkStub());
  t.after(() => dom.window.close());
  const root = shadow(window);
  root.querySelector('.dd-fab').click();
  await waitFor(() => root.querySelectorAll('.dd-row').length === 4, 'Quark file rows');
  root.querySelector('[data-role="select-all"]').click();
  root.querySelector('[data-role="resolve"]').click();
  await waitFor(() => root.querySelectorAll('.dd-badge.ok').length === 3, 'Quark resolution');

  const anchors = [];
  window.HTMLAnchorElement.prototype.click = function captureAnchor() {
    anchors.push({
      href: this.getAttribute('href'),
      download: this.getAttribute('download'),
      target: this.getAttribute('target'),
      referrerPolicy: this.referrerPolicy
    });
  };

  const row = findRow(window, (item) => item.querySelector('.dd-name')?.textContent === 'README.txt');
  const button = row.querySelector('[data-action="browser-download"]');
  assert.ok(button, 'resolved row should have a browser download button');
  assert.equal(button.textContent, '浏览器下载');
  button.click();
  assert.equal(anchors.length, 1, 'browser download should click a real page link');
  assert.equal(anchors[0].href, 'https://dl.quark.cn/mock/fileRoot?sign=quark-test');
  assert.equal(anchors[0].download, 'README.txt');
  assert.equal(anchors[0].target, '_blank');
  assert.equal(anchors[0].referrerPolicy, 'strict-origin-when-cross-origin');
  assert.equal(window.__gmDownloads.length, 0, 'GM_download should not swallow the browser download');
  assert.match(text(window, '[data-role="toast"]'), /已交给浏览器下载：README\.txt/);

  const allButton = root.querySelector('[data-role="browser-download-all"]');
  assert.ok(allButton, 'footer browser download button');
  assert.equal(allButton.disabled, false);
  anchors.length = 0;
  allButton.click();
  assert.equal(anchors.length, 3);
  assert.deepEqual(anchors.map((item) => item.download).sort(), ['README.txt', 'a.pdf', 'b.pdf']);
  assert.ok(anchors.every((item) => item.href.startsWith('https://dl.quark.cn/mock/')));
  assert.equal(window.__gmDownloads.length, 0);
  assert.match(text(window, '[data-role="toast"]'), /已发起 3 个浏览器下载/);
  assert.deepEqual(jsdomErrors, []);
});

test('Browser download: falls back to GM_download when the page link cannot start', async (t) => {
  const { dom, window, jsdomErrors } = createDom('https://pan.quark.cn/s/quarkdemo?pwd=9999', quarkStub());
  t.after(() => dom.window.close());
  const root = shadow(window);
  root.querySelector('.dd-fab').click();
  await waitFor(() => root.querySelectorAll('.dd-row').length === 4, 'Quark file rows');
  root.querySelector('[data-role="select-all"]').click();
  root.querySelector('[data-role="resolve"]').click();
  await waitFor(() => root.querySelectorAll('.dd-badge.ok').length === 3, 'Quark resolution');

  window.HTMLAnchorElement.prototype.click = function failAnchor() {
    throw new Error('anchor blocked');
  };
  const row = findRow(window, (item) => item.querySelector('.dd-name')?.textContent === 'README.txt');
  row.querySelector('[data-action="browser-download"]').click();
  assert.equal(window.__gmDownloads.length, 1);
  assert.equal(window.__gmDownloads[0].url, 'https://dl.quark.cn/mock/fileRoot?sign=quark-test');
  assert.equal(window.__gmDownloads[0].name, 'README.txt');
  assert.match(window.__gmDownloads[0].headers.Cookie, /__puus=puus-test/);
  assert.match(text(window, '[data-role="toast"]'), /已改用脚本管理器下载：README\.txt/);
  assert.deepEqual(jsdomErrors, []);
});

test('Quark fatal download error marks the batch failed instead of leaving rows busy', async (t) => {
  const { dom, window, jsdomErrors } = createDom(
    'https://pan.quark.cn/s/quarkdemo?pwd=9999',
    quarkStub({ downloadErrorCode: 31001 })
  );
  t.after(() => dom.window.close());

  shadow(window).querySelector('.dd-fab').click();
  await waitFor(() => shadow(window).querySelectorAll('.dd-row').length === 4, 'Quark file rows');
  shadow(window).querySelector('[data-role="select-all"]').click();
  shadow(window).querySelector('[data-role="resolve"]').click();
  await waitFor(
    () => shadow(window).querySelectorAll('.dd-badge.err').length === 3 && shadow(window).querySelectorAll('.dd-badge.busy').length === 0,
    'failed badges after fatal error'
  );
  assert.equal(text(window, '[data-role="toast"]').includes('解析中断'), true);
  assert.equal(text(window, '[data-role="toast"]').includes('登录'), true);
  assert.equal(shadow(window).querySelectorAll('.dd-badge.ok').length, 0);
  assert.equal(shadow(window).querySelector('[data-role="footer"]').hidden, true);
  assert.deepEqual(jsdomErrors, []);
});

test('Baidu flow: scan folders, resolve files, carry full download headers', async (t) => {
  const { dom, window, jsdomErrors } = createDom('https://pan.baidu.com/s/1testSurl', baiduStub());
  t.after(() => dom.window.close());

  shadow(window).querySelector('.dd-fab').click();
  await waitFor(() => shadow(window).querySelectorAll('.dd-row').length === 4, 'Baidu file rows');
  await waitFor(() => text(window, '[data-role="share-stats"]').includes('3 个文件'), 'Baidu scan stats');
  assert.equal(text(window, '[data-role="platform"]'), '百度网盘');
  assert.equal(text(window, '[data-role="share-title"]'), '测试目录');
  assert.deepEqual(
    Array.from(shadow(window).querySelectorAll('.dd-name')).map((item) => item.textContent),
    ['视频.mp4', 'readme.md', '子目录', '文档.pdf']
  );
  assert.equal(text(window, '[data-role="progress"]'), '');

  shadow(window).querySelector('[data-role="select-all"]').click();
  shadow(window).querySelector('[data-role="resolve"]').click();
  await waitFor(
    () => shadow(window).querySelectorAll('.dd-badge.ok').length === 3 && !shadow(window).querySelector('[data-role="footer"]').hidden,
    'Baidu resolution'
  );
  const downloadCalls = window.__fetchCalls.filter((call) => call.url.includes('/api/sharedownload') && call.method === 'POST');
  assert.equal(downloadCalls.length, 3);
  const downloadUrls = downloadCalls.map((call) => new URL(call.url));
  assert.ok(downloadUrls.every((url) => url.searchParams.get('sign') === 'sign-test'));
  assert.ok(downloadUrls.every((url) => url.searchParams.get('jsToken') === 'js-token-test'));
  const forms = downloadCalls.map((call) => new URLSearchParams(call.body));
  assert.ok(forms.some((form) => form.get('extra') && JSON.parse(form.get('extra')).sekey === 'bdclnd-test'));

  const browserAnchors = [];
  window.HTMLAnchorElement.prototype.click = function captureBrowserDownload() {
    browserAnchors.push({
      href: this.getAttribute('href'),
      download: this.getAttribute('download'),
      referrerPolicy: this.referrerPolicy
    });
  };
  const browserRow = findRow(window, (row) => row.querySelector('[data-action="browser-download"]'));
  browserRow.querySelector('[data-action="browser-download"]').click();
  assert.equal(browserAnchors.length, 1);
  assert.ok(browserAnchors[0].href.startsWith('https://d.pcs.baidu.com/file/mock/'));
  assert.equal(browserAnchors[0].referrerPolicy, 'unsafe-url');
  assert.equal(window.__gmDownloads.length, 0);

  const gopeedRow = findRow(window, (row) => row.querySelector('[data-action="gopeed"]'));
  gopeedRow.querySelector('[data-action="gopeed"]').click();
  await waitFor(
    () => window.__gmCalls.some((call) => call.url.includes('127.0.0.1:9999/api/v1/tasks')),
    'Baidu Gopeed API request'
  );
  const gopeedCall = window.__gmCalls.find((call) => call.url.includes('127.0.0.1:9999/api/v1/tasks'));
  const payload = JSON.parse(gopeedCall.data);
  assert.match(payload.req.extra.header.Cookie, /BDUSS=bduss-test/);
  assert.match(payload.req.extra.header.Referer, /\/s\/1testSurl$/);
  assert.equal(payload.req.extra.header['User-Agent'], window.navigator.userAgent);

  assert.deepEqual(jsdomErrors, []);
});

test('Baidu flow: a ZIP in a non-1-prefixed folder share can be previewed through Range', async (t) => {
  const { dom, window, jsdomErrors } = createDom('https://pan.baidu.com/s/5testSurl', baiduStub({ withZip: true }));
  t.after(() => dom.window.close());

  Object.defineProperty(window, 'crypto', { value: globalThis.crypto, configurable: true });
  window.ReadableStream = globalThis.ReadableStream;
  window.TransformStream = globalThis.TransformStream;
  window.DecompressionStream = globalThis.DecompressionStream;
  if (typeof window.Blob.prototype.stream !== 'function') {
    window.Blob.prototype.stream = function stream() {
      const blob = this;
      return new window.ReadableStream({
        async start(controller) {
          const bytes = new window.Uint8Array(await blob.arrayBuffer());
          for (let offset = 0; offset < bytes.length; offset += 65536) {
            controller.enqueue(bytes.slice(offset, Math.min(bytes.length, offset + 65536)));
          }
          controller.close();
        }
      });
    };
  }
  window.URL.createObjectURL = () => 'blob:baidu-preview';
  window.URL.revokeObjectURL = () => {};

  const root = shadow(window);
  root.querySelector('.dd-fab').click();
  await waitFor(() => root.querySelectorAll('.dd-row').length === 5, 'Baidu new-style share rows');
  assert.match(text(window, '[data-role="share-stats"]'), /4 个文件/);
  const zipRow = findRow(window, (row) => row.querySelector('.dd-name')?.textContent === 'preview.zip');
  assert.ok(zipRow, 'ZIP row should be listed');
  assert.equal(zipRow.querySelector('.dd-type-icon')?.dataset.iconKind, 'archive');
  const previewButton = zipRow.querySelector('[data-action="preview"]');
  assert.ok(previewButton, 'ZIP preview button should be available');
  previewButton.click();

  await waitFor(() => !root.querySelector('[data-role="preview"]').hidden, 'Baidu preview overlay');
  await waitFor(() => root.querySelectorAll('.dd-preview-row').length === 9, 'Baidu ZIP entries listed');
  assert.equal(root.querySelector('[data-role="preview-title"]').textContent, 'preview.zip');
  assert.equal(root.querySelector('[data-role="preview-format"]').textContent, 'ZIP');
  assert.ok(
    window.__fetchCalls.some((call) => call.url.includes('/api/sharedownload') && call.method === 'POST'),
    'Baidu single-file download link should be resolved for preview'
  );
  const rangeCalls = window.__gmCalls.filter((call) => call.url.includes('d.pcs.baidu.com/file/mock/'));
  assert.ok(rangeCalls.length >= 2, 'Baidu preview should read the ZIP through Range requests');
  assert.equal(rangeCalls[0].headers.Range, 'bytes=0-0');

  const docsRow = Array.from(root.querySelectorAll('.dd-preview-row')).find((row) => row.title === 'docs');
  docsRow.click();
  await waitFor(() => Array.from(root.querySelectorAll('.dd-preview-row')).some((row) => row.title === 'docs/hello.txt'), 'ZIP folder expanded');
  Array.from(root.querySelectorAll('.dd-preview-row')).find((row) => row.title === 'docs/hello.txt').click();
  await waitFor(() => root.querySelector('.dd-preview-text')?.textContent === '你好，DiskDownloader!\nLine two.\n', 'Baidu ZIP text preview');
  assert.deepEqual(jsdomErrors, []);
});

test('SPA navigation away hides the host and returning to a share restores it', async (t) => {
  const { dom, window, jsdomErrors } = createDom('https://pan.baidu.com/s/1testSurl', passcodeStub());
  t.after(() => dom.window.close());
  const host = window.document.getElementById('disk-downloader-root');
  assert.notEqual(host.style.display, 'none');

  window.history.pushState({}, '', '/disk/home');
  await waitFor(() => host.style.display === 'none', 'host hidden after leaving share page');
  assert.equal(window.document.getElementById('disk-downloader-root').shadowRoot.querySelector('.dd-panel').hidden, true);

  window.history.pushState({}, '', '/s/1testSurl');
  await waitFor(() => host.style.display !== 'none', 'host restored after returning to share page');
  assert.equal(window.document.getElementById('disk-downloader-root').shadowRoot.querySelector('.dd-fab').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(jsdomErrors, []);
});

test('Baidu passcode flow: prompt, verify, then show files', async (t) => {
  const { dom, window, jsdomErrors } = createDom('https://pan.baidu.com/s/1needspass', passcodeStub());
  t.after(() => dom.window.close());

  shadow(window).querySelector('.dd-fab').click();
  await waitFor(() => !shadow(window).querySelector('[data-role="passcode-row"]').hidden, 'passcode prompt');
  assert.match(text(window, '[data-role="error-box"]'), /提取码|访问令牌|需要提取码/);
  assert.equal(shadow(window).querySelectorAll('.dd-row').length, 0);

  const input = shadow(window).querySelector('[data-role="passcode-input"]');
  input.value = 'abcd';
  shadow(window).querySelector('[data-role="passcode-submit"]').click();
  await waitFor(
    () => shadow(window).querySelectorAll('.dd-row').length === 1 && text(window, '[data-role="share-stats"]').includes('1 个文件'),
    'passcode-protected files'
  );
  assert.equal(text(window, '[data-role="share-title"]'), '带提取码的分享');
  assert.equal(shadow(window).querySelector('[data-role="passcode-row"]').hidden, true);
  assert.ok(window.__fetchCalls.some((call) => call.url.includes('/share/verify') && call.method === 'POST'));
  assert.deepEqual(jsdomErrors, []);
});
