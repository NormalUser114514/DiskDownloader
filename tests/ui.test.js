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
  dom.window.ReadableStream = globalThis.ReadableStream;
  if (!dom.window.Blob) dom.window.Blob = globalThis.Blob;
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

function quarkStub({ downloadErrorCode = 0, legacyGopeedSettings = false } = {}) {
  return `
    (() => {
      window.unsafeWindow = window;
      window.__gmCalls = [];
      window.__clipboard = '';
      window.__settings = {
        commandShell: 'posix'
      };
      if (${legacyGopeedSettings ? 'true' : 'false'}) {
        window.__settings.gopeedEnabled = true;
        window.__settings.gopeedBase = 'http://127.0.0.1:9999';
        window.__settings.gopeedToken = 'test-token';
      }
      const cookies = [
        { name: '__puus', value: 'puus-test' },
        { name: '__pus', value: 'pus-test' },
        { name: '__kps', value: 'kps-test' }
      ];
      window.GM_getValue = (key, fallback) => (key in window.__settings ? window.__settings[key] : fallback);
      window.GM_setValue = (key, value) => { window.__settings[key] = value; };
      window.__deleted = [];
      window.GM_deleteValue = (key) => { window.__deleted.push(key); delete window.__settings[key]; };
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

function baiduStub({ withZip = false, cookieMode = 'full', largeFid = '' } = {}) {
  return `
    (() => {
      window.unsafeWindow = window;
      window.__gmCalls = [];
      window.__fetchCalls = [];
      window.__clipboard = '';
      const withZip = ${withZip ? 'true' : 'false'};
      const cookieMode = ${JSON.stringify(cookieMode)};
      const largeFid = ${JSON.stringify(largeFid)};
      const previewZipBytes = withZip ? Uint8Array.from(atob('${withZip ? previewDemoBase64 : ''}'), (ch) => ch.charCodeAt(0)) : new Uint8Array(0);
      window.__settings = {
        commandShell: 'posix'
      };
      const cookies = cookieMode === 'bfess'
        ? [
            { name: 'BDUSS_BFESS', value: 'bduss-bfess-test' },
            { name: 'BAIDUID', value: 'BAIDUID123:FG=1' },
            { name: 'STOKEN', value: 'stoken-test' },
            { name: 'BDCLND', value: 'bdclnd-test' }
          ]
        : cookieMode === 'none'
          ? [
              { name: 'BAIDUID', value: 'BAIDUID123:FG=1' },
              { name: 'STOKEN', value: 'stoken-test' },
              { name: 'BDCLND', value: 'bdclnd-test' }
            ]
        : [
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
        if (typeof options.onprogress === 'function') {
          setTimeout(() => options.onprogress({ loaded: 1, total: 2 }), 0);
        }
        return { abort() { window.__gmAborted = (window.__gmAborted || 0) + 1; } };
      };
      window.GM_cookie = {
        list: (details, callback) => {
          window.__cookieCalls = window.__cookieCalls || [];
          window.__cookieCalls.push(details || {});
          const query = details || {};
          const visible = cookieMode === 'partitioned' && !query.partitionKey && query.name !== 'BDUSS' && query.name !== 'BDUSS_BFESS'
            ? cookies.filter((cookie) => cookie.name !== 'BDUSS' && cookie.name !== 'BDUSS_BFESS')
            : cookies;
          setTimeout(() => callback(visible, null), 0);
        }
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
        if (String(options.url).includes('/rest/2.0/pcs/file')) {
          const range = /^bytes=(\\d+)-(\\d+)$/.exec(String((options.headers || {}).Range || ''));
          const total = 8192;
          const start = range ? Number(range[1]) : 0;
          const end = range ? Math.min(Number(range[2]), total - 1) : total - 1;
          const slice = new Uint8Array(end - start + 1);
          const status = range ? 206 : 200;
          const headers = 'content-type: application/octet-stream\\r\\ncontent-length: ' + slice.byteLength +
            (range ? '\\r\\ncontent-range: bytes ' + start + '-' + end + '/' + total : '');
          setTimeout(() => {
            let body = slice.buffer;
            if (options.responseType === 'stream' && typeof ReadableStream === 'function') {
              body = new ReadableStream({
                start(controller) {
                  controller.enqueue(slice);
                  controller.close();
                }
              });
            } else if (options.responseType === 'blob') {
              body = new Blob([slice], { type: 'application/octet-stream' });
            }
            const response = {
              status,
              response: body,
              responseHeaders: headers,
              finalUrl: options.url
            };
            if (options.onloadstart) {
              options.onloadstart({
                status: 0,
                readyState: 1,
                response: body,
                responseHeaders: '',
                finalUrl: options.url
              });
            }
            if (options.onload) options.onload(response);
          }, 0);
          return { abort() { options.aborted = true; } };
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
          if (largeFid && String(fid) === String(largeFid)) {
            return json({ errno: 0, list: 'ENCRYPTED_TEST_LIST_STRING' });
          }
          return json({
            errno: 0,
            list: [{
              dlink: 'https://d.pcs.baidu.com/file/mock/' + encodeURIComponent(fid) + '?fid=' + encodeURIComponent(fid),
              server_filename: fileNames.get(fid) || fid,
              size: fileSizes.get(fid) || 1
            }]
          });
        }
        if (parsed.pathname === '/api/create' && method === 'POST') {
          const form = new URLSearchParams(String(init.body || ''));
          window.__transferDir = form.get('path');
          return json({ errno: 0 });
        }
        if (parsed.pathname === '/share/transfer' && method === 'POST') {
          const form = new URLSearchParams(String(init.body || ''));
          const fids = JSON.parse(form.get('fsidlist') || '[]');
          const dest = form.get('path');
          window.__transferParams = Object.fromEntries(parsed.searchParams);
          window.__transferBody = { fsidlist: form.get('fsidlist'), path: dest };
          return json({
            errno: 0,
            info: fids.map((fid) => ({
              from_fs_id: fid,
              to_fs_id: '9001',
              to: dest.replace(/\\/+$/, '') + '/' + (fileNames.get(fid) || fid)
            }))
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

test('Quark flow: scan, resolve and copy cURL', async (t) => {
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

  assert.deepEqual(jsdomErrors, []);
});

test('Gopeed API push sends the resolved URL with download headers', async (t) => {
  const { dom, window, jsdomErrors } = createDom(
    'https://pan.quark.cn/s/quarkdemo?pwd=9999',
    quarkStub({ legacyGopeedSettings: true })
  );
  t.after(() => dom.window.close());
  const root = shadow(window);
  assert.equal(window.__settings.gopeedEnabled, true);
  assert.ok(root.querySelector('[data-setting="gopeedEnabled"]'));
  assert.ok(root.querySelector('[data-setting="gopeedBase"]'));
  assert.ok(root.querySelector('[data-role="send-all"]'));
  assert.match(root.querySelector('[data-role="settings"] summary').textContent, /Gopeed API/);

  root.querySelector('.dd-fab').click();
  await waitFor(() => root.querySelectorAll('.dd-row').length === 4, 'Quark file rows');
  root.querySelector('[data-role="select-all"]').click();
  root.querySelector('[data-role="resolve"]').click();
  await waitFor(() => root.querySelectorAll('.dd-badge.ok').length === 3, 'Quark resolution');
  const row = findRow(window, (item) => item.querySelector('.dd-name')?.textContent === 'README.txt');
  assert.ok(row.querySelector('[data-action="gopeed"]'), 'resolved row should have a Gopeed button');
  row.querySelector('[data-action="gopeed"]').click();
  await waitFor(
    () => window.__gmCalls.some((call) => String(call.url).includes('127.0.0.1:9999/api/v1/tasks')),
    'Gopeed task push'
  );
  const push = window.__gmCalls.find((call) => String(call.url).includes('127.0.0.1:9999/api/v1/tasks'));
  assert.equal(push.method, 'POST');
  assert.equal(push.headers['X-Api-Token'], 'test-token');
  const task = JSON.parse(push.data);
  assert.equal(task.req.url, 'https://dl.quark.cn/mock/fileRoot?sign=quark-test');
  assert.equal(task.req.extra.header.Cookie.includes('__puus=puus-test'), true);
  assert.ok(task.req.extra.header['User-Agent']);
  assert.equal(task.opts.name, 'README.txt');
  await waitFor(() => /已发送到 Gopeed：README\.txt/.test(text(window, '[data-role="toast"]')), 'Gopeed success toast');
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

  assert.deepEqual(jsdomErrors, []);
});

test('Baidu flow: a size-limited file falls back to temporary transfer and a personal PCS link', async (t) => {
  const { dom, window, jsdomErrors } = createDom('https://pan.baidu.com/s/1testSurl', baiduStub({ largeFid: '100' }));
  t.after(() => dom.window.close());
  const root = shadow(window);
  root.querySelector('.dd-fab').click();
  await waitFor(() => root.querySelectorAll('.dd-row').length === 4, 'Baidu file rows');
  root.querySelector('[data-role="select-all"]').click();
  root.querySelector('[data-role="resolve"]').click();
  await waitFor(
    () => root.querySelectorAll('.dd-badge.ok').length === 3 && !root.querySelector('[data-role="footer"]').hidden,
    'Baidu resolution with transfer fallback'
  );

  const createCall = window.__fetchCalls.find((call) => call.url.includes('/api/create') && call.method === 'POST');
  assert.ok(createCall, 'temporary directory should be created');
  const createUrl = new URL(createCall.url, 'https://pan.baidu.com');
  assert.equal(createUrl.searchParams.get('a'), 'commit');
  assert.equal(createUrl.searchParams.get('bdstoken'), 'bdstoken-test');
  const createForm = new URLSearchParams(createCall.body);
  const transferDir = createForm.get('path');
  assert.match(transferDir, /^\/DiskDownloader_Temp_\d+$/);
  assert.equal(createForm.get('isdir'), '1');
  assert.equal(createForm.get('block_list'), '[]');

  const transferCall = window.__fetchCalls.find((call) => call.url.includes('/share/transfer') && call.method === 'POST');
  assert.ok(transferCall, 'large file should be transferred into the user netdisk');
  const transferUrl = new URL(transferCall.url, 'https://pan.baidu.com');
  assert.equal(transferUrl.searchParams.get('shareid'), '456');
  assert.equal(transferUrl.searchParams.get('from'), '123');
  assert.equal(transferUrl.searchParams.get('sekey'), 'bdclnd-test');
  assert.equal(transferUrl.searchParams.get('ondup'), 'newcopy');
  assert.equal(transferUrl.searchParams.get('async'), '1');
  assert.equal(transferUrl.searchParams.get('bdstoken'), 'bdstoken-test');
  const transferForm = new URLSearchParams(transferCall.body);
  assert.equal(transferForm.get('fsidlist'), '["100"]');
  assert.equal(transferForm.get('path'), transferDir);
  assert.match(text(window, '[data-role="toast"]'), /已临时转存到“我的网盘”/);

  window.__anchorClicks = 0;
  window.HTMLAnchorElement.prototype.click = function captureAnchor() {
    window.__anchorClicks += 1;
  };
  window.URL.createObjectURL = (blob) => 'blob:https://pan.baidu.com/transfer-' + blob.size;
  window.URL.revokeObjectURL = () => {};
  const transferredRow = findRow(window, (row) => row.querySelector('.dd-name')?.textContent === '视频.mp4');
  transferredRow.querySelector('[data-action="browser-download"]').click();
  assert.equal(window.__gmDownloads.length, 0, 'transferred files should not open the bare PCS URL through GM_download');
  await waitFor(
    () => window.__gmCalls.filter((call) => String(call.url).includes('/rest/2.0/pcs/file')).length >= 1,
    'header-aware stream download for the transferred file'
  );
  const pcsCalls = window.__gmCalls.filter((call) => String(call.url).includes('/rest/2.0/pcs/file'));
  const downloadUrl = new URL(pcsCalls[0].url);
  assert.equal(downloadUrl.origin + downloadUrl.pathname, 'https://d.pcs.baidu.com/rest/2.0/pcs/file');
  assert.equal(downloadUrl.searchParams.get('method'), 'download');
  assert.equal(downloadUrl.searchParams.get('app_id'), '250528');
  assert.equal(downloadUrl.searchParams.get('path'), transferDir + '/视频.mp4');
  assert.equal(pcsCalls[0].headers['User-Agent'], 'pan.baidu.com');
  assert.equal(pcsCalls[0].headers.Referer, 'https://pan.baidu.com/disk/home');
  assert.equal(pcsCalls[0].headers.Cookie, undefined, 'the transferred download should use the browser cookie store');
  assert.equal(pcsCalls[0].headers.Range, undefined);
  await waitFor(() => window.__anchorClicks === 1, 'browser save after streamed transfer download');
  assert.match(text(window, '[data-role="toast"]'), /已交给浏览器下载：视频\.mp4/);

  transferredRow.querySelector('[data-action="url"]').click();
  await waitFor(() => /d\.pcs\.baidu\.com\/rest\/2\.0\/pcs\/file/.test(window.__clipboard), 'copied PCS URL');
  await waitFor(
    () => window.__gmCalls.filter((call) => String(call.url).includes('/rest/2.0/pcs/file')).length >= 2,
    'URL action starts the same header-aware download'
  );
  assert.match(window.__clipboard, /d\.pcs\.baidu\.com\/rest\/2\.0\/pcs\/file/);

  const curlRow = findRow(window, (row) => row.querySelector('.dd-name')?.textContent === '视频.mp4');
  curlRow.querySelector('[data-action="curl"]').click();
  assert.match(window.__clipboard, /User-Agent: pan\.baidu\.com/);
  assert.match(window.__clipboard, /Cookie: .*BDUSS=bduss-test/);
  assert.match(window.__clipboard, /d\.pcs\.baidu\.com\/rest\/2\.0\/pcs\/file/);
  assert.deepEqual(jsdomErrors, []);
});

test('Baidu flow: a transferred file is streamed and saved by the browser', async (t) => {
  const { dom, window, jsdomErrors } = createDom('https://pan.baidu.com/s/1testSurl', baiduStub({ largeFid: '100' }));
  t.after(() => dom.window.close());
  const root = shadow(window);
  root.querySelector('.dd-fab').click();
  await waitFor(() => root.querySelectorAll('.dd-row').length === 4, 'Baidu file rows');
  root.querySelector('[data-role="select-all"]').click();
  root.querySelector('[data-role="resolve"]').click();
  await waitFor(
    () => root.querySelectorAll('.dd-badge.ok').length === 3 && !root.querySelector('[data-role="footer"]').hidden,
    'Baidu resolution before streamed download'
  );

  const anchors = [];
  window.HTMLAnchorElement.prototype.click = function captureSavedFile() {
    anchors.push({ href: this.href, download: this.getAttribute('download') });
  };
  const created = [];
  const revoked = [];
  window.URL.createObjectURL = (blob) => {
    const token = 'blob:https://pan.baidu.com/' + created.length + '-' + blob.size;
    created.push(blob);
    return token;
  };
  window.URL.revokeObjectURL = (url) => revoked.push(url);
  window.__blobRequests = [];
  window.GM_xmlhttpRequest = (options) => {
    window.__blobRequests.push(options);
    return { abort() { options.aborted = true; } };
  };
  window.GM_download = (options) => {
    window.__gmDownloads.push(options);
    return { abort() { window.__gmAborted = (window.__gmAborted || 0) + 1; } };
  };

  const makeStream = (bytes) => new window.ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    }
  });

  const row = findRow(window, (item) => item.querySelector('.dd-name')?.textContent === '视频.mp4');
  row.querySelector('[data-action="browser-download"]').click();
  assert.equal(window.__gmDownloads.length, 0, 'transferred files should not wait on GM_download');
  assert.equal(anchors.length, 0, 'the file must not be saved before the stream finishes');

  await waitFor(() => window.__blobRequests.length === 1, 'stream download for the transferred file');
  const request = window.__blobRequests[0];
  const requestUrl = new URL(request.url);
  assert.equal(request.method, 'GET');
  assert.equal(request.responseType, 'stream');
  assert.equal(request.anonymous, false);
  assert.equal(request.headers.Cookie, undefined);
  assert.equal(request.headers['User-Agent'], 'pan.baidu.com');
  assert.equal(request.headers.Referer, 'https://pan.baidu.com/disk/home');
  assert.equal(request.headers.Range, undefined);
  assert.equal(requestUrl.searchParams.get('method'), 'download');
  assert.equal(requestUrl.searchParams.get('path').endsWith('/视频.mp4'), true);
  assert.match(text(window, '[data-role="toast"]'), /正在拉取已转存的文件：视频\.mp4/);

  request.onprogress({ loaded: 4096, total: 8192 });
  assert.match(text(window, '[data-role="toast"]'), /正在拉取文件：视频\.mp4 50%/);
  request.onloadstart({
    status: 0,
    readyState: 1,
    response: makeStream(new Uint8Array(8192)),
    responseHeaders: '',
    finalUrl: request.url
  });
  await waitFor(() => anchors.length === 1, 'browser save after the stream completes');
  assert.equal(anchors[0].href, 'blob:https://pan.baidu.com/0-8192');
  assert.equal(anchors[0].download, '视频.mp4');
  assert.match(text(window, '[data-role="toast"]'), /已交给浏览器下载：视频\.mp4/);

  const bad = findRow(window, (item) => item.querySelector('.dd-name')?.textContent === '视频.mp4');
  window.__blobRequests.length = 0;
  anchors.length = 0;
  bad.querySelector('[data-action="browser-download"]').click();
  await waitFor(() => window.__blobRequests.length === 1, 'second queued stream request');
  window.__blobRequests[0].onloadstart({
    status: 403,
    response: makeStream(new Uint8Array([100, 101, 110, 105, 101, 100])),
    responseHeaders: 'content-type: text/html',
    finalUrl: window.__blobRequests[0].url
  });
  await waitFor(
    () => /没有返回文件内容|HTTP 403/.test(text(window, '[data-role="toast"]')),
    'HTML error rejection'
  );
  assert.equal(anchors.length, 0, 'an HTML error page must not be saved as the file');
  assert.deepEqual(jsdomErrors, []);
});

test('Baidu flow: a transferred file writes to the chosen local file while streaming', async (t) => {
  const { dom, window, jsdomErrors } = createDom('https://pan.baidu.com/s/1testSurl', baiduStub({ largeFid: '100' }));
  t.after(() => dom.window.close());
  const root = shadow(window);
  root.querySelector('.dd-fab').click();
  await waitFor(() => root.querySelectorAll('.dd-row').length === 4, 'Baidu file rows');
  root.querySelector('[data-role="select-all"]').click();
  root.querySelector('[data-role="resolve"]').click();
  await waitFor(
    () => root.querySelectorAll('.dd-badge.ok').length === 3 && !root.querySelector('[data-role="footer"]').hidden,
    'Baidu resolution before local file write'
  );

  const writes = [];
  window.showSaveFilePicker = async (options) => {
    window.__savePicker = options;
    return {
      name: options.suggestedName,
      createWritable: async () => ({
        write: async (chunk) => {
          writes.push(chunk && (chunk.byteLength || chunk.size) || 0);
        },
        close: async () => { window.__saveClosed = true; },
        abort: async () => { window.__saveAborted = true; }
      })
    };
  };
  window.__blobRequests = [];
  window.GM_xmlhttpRequest = (options) => {
    window.__blobRequests.push(options);
    return { abort() { options.aborted = true; } };
  };

  const row = findRow(window, (item) => item.querySelector('.dd-name')?.textContent === '视频.mp4');
  row.querySelector('[data-action="browser-download"]').click();
  assert.equal(window.__savePicker && window.__savePicker.suggestedName, '视频.mp4');
  await waitFor(() => window.__blobRequests.length === 1, 'stream download after choosing a save path');
  window.__blobRequests[0].onloadstart({
    status: 0,
    readyState: 1,
    response: new window.ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(8192));
        controller.close();
      }
    }),
    responseHeaders: '',
    finalUrl: window.__blobRequests[0].url
  });
  await waitFor(() => window.__saveClosed === true, 'local file closed after stream write');
  assert.equal(writes.reduce((sum, size) => sum + size, 0), 8192);
  assert.equal(window.__saveAborted, undefined);
  assert.match(text(window, '[data-role="toast"]'), /已保存到本地：视频\.mp4/);
  assert.deepEqual(jsdomErrors, []);
});

test('Baidu flow: not_whitelisted GM_download error offers a Tampermonkey settings link', async (t) => {
  const { dom, window, jsdomErrors } = createDom('https://pan.quark.cn/s/quarkdemo?pwd=9999', quarkStub());
  t.after(() => dom.window.close());
  const root = shadow(window);
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/144.0.0.0 Safari/537.36 Edg/144.0.0.0'
  });
  root.querySelector('.dd-fab').click();
  await waitFor(() => root.querySelectorAll('.dd-row').length === 4, 'Quark file rows');
  root.querySelector('[data-role="select-all"]').click();
  root.querySelector('[data-role="resolve"]').click();
  await waitFor(
    () => root.querySelectorAll('.dd-badge.ok').length === 3 && !root.querySelector('[data-role="footer"]').hidden,
    'Quark resolution before download error'
  );

  const opened = [];
  window.GM_openInTab = (url, options) => {
    opened.push({ url, options });
    return { close() {} };
  };
  const failDownload = (options) => {
    window.__gmDownloadAttempt = options;
    setTimeout(() => options.onerror && options.onerror({ error: 'not_whitelisted' }), 0);
    return { abort() {} };
  };
  const succeedDownload = (options) => {
    window.__gmDownloadAttempt = options;
    setTimeout(() => options.onprogress && options.onprogress({ loaded: 1, total: 2 }), 0);
    return { abort() {} };
  };
  window.HTMLAnchorElement.prototype.click = function failAnchor() {
    throw new Error('anchor blocked');
  };
  window.GM_download = failDownload;
  const row = findRow(window, (item) => item.querySelector('.dd-name')?.textContent === 'README.txt');
  row.querySelector('[data-action="browser-download"]').click();
  await waitFor(
    () => text(window, '[data-role="toast"]').includes('Whitelisted File Extensions'),
    'whitelist guidance toast'
  );

  const toast = root.querySelector('[data-role="toast"]');
  assert.equal(toast.hidden, false);
  assert.match(toast.textContent, /脚本管理器不允许下载这个文件扩展名/);
  assert.match(toast.textContent, /通用 → 配置模式/);
  assert.match(toast.textContent, /新手.*高级/);
  assert.match(toast.textContent, /下载 BETA → Whitelisted File Extensions/);
  assert.match(toast.textContent, /新增一项 \.exe/);
  const link = toast.querySelector('[data-role="toast-link"]');
  assert.ok(link, 'toast should include an action link');
  assert.equal(link.tagName, 'BUTTON');
  assert.match(link.textContent, /打开篡改猴下载设置/);
  link.click();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].url, 'extension://iikmkjmpaadaobahmlepeloendndfphd/options.html#nav=settings');
  assert.equal(opened[0].options && opened[0].options.active, true);
  await sleep(1400);
  assert.equal(toast.hidden, false, 'the guidance should remain visible while the user changes settings');
  assert.ok(toast.querySelector('[data-role="toast-link"]'));

  window.GM_download = succeedDownload;
  row.querySelector('[data-action="browser-download"]').click();
  await waitFor(
    () => !text(window, '[data-role="toast"]').includes('Whitelisted File Extensions'),
    'new toast replaces whitelist guidance'
  );
  assert.equal(root.querySelector('[data-role="toast-link"]'), null);
  assert.match(text(window, '[data-role="toast"]'), /已改用脚本管理器下载：README\.txt/);
  assert.deepEqual(jsdomErrors, []);
});

test('Baidu flow: reads partitioned or BFESS login cookies before warning about BDUSS', async (t) => {
  for (const cookieMode of ['partitioned', 'bfess']) {
    const { dom, window, jsdomErrors } = createDom('https://pan.baidu.com/s/1testSurl', baiduStub({ cookieMode }));
    t.after(() => dom.window.close());

    shadow(window).querySelector('.dd-fab').click();
    await waitFor(() => shadow(window).querySelectorAll('.dd-row').length === 4, 'Baidu file rows for ' + cookieMode);
    shadow(window).querySelector('[data-role="select-all"]').click();
    shadow(window).querySelector('[data-role="resolve"]').click();
    await waitFor(
      () => shadow(window).querySelectorAll('.dd-badge.ok').length === 3 && !shadow(window).querySelector('[data-role="footer"]').hidden,
      'Baidu resolution for ' + cookieMode
    );
    assert.equal(text(window, '[data-role="warn-box"]').includes('未读取到百度的关键 Cookie'), false);
    const curlRow = findRow(window, (row) => row.querySelector('[data-action="curl"]'));
    curlRow.querySelector('[data-action="curl"]').click();
    await waitFor(() => /BDUSS=/.test(window.__clipboard), 'Baidu curl cookie for ' + cookieMode);
    assert.deepEqual(jsdomErrors, []);
  }
});

test('Baidu flow: without readable HttpOnly cookies, a logged-in page still explains and transfers large files', async (t) => {
  const { dom, window, jsdomErrors } = createDom(
    'https://pan.baidu.com/s/1testSurl',
    baiduStub({ cookieMode: 'none', largeFid: '100' })
  );
  t.after(() => dom.window.close());
  const root = shadow(window);
  root.querySelector('.dd-fab').click();
  await waitFor(() => root.querySelectorAll('.dd-row').length === 4, 'Baidu file rows without HttpOnly cookies');
  root.querySelector('[data-role="select-all"]').click();
  root.querySelector('[data-role="resolve"]').click();
  await waitFor(
    () => root.querySelectorAll('.dd-badge.ok').length === 3 && !root.querySelector('[data-role="footer"]').hidden,
    'Baidu resolution without readable HttpOnly cookies'
  );
  const notices = text(window, '[data-role="warn-box"]');
  assert.match(notices, /未能读取 HttpOnly 的 BDUSS/);
  assert.match(notices, /浏览器解析和大文件转存会沿用当前登录态/);
  assert.equal(notices.includes('未读取到百度的关键 Cookie'), false);
  assert.ok(window.__fetchCalls.some((call) => call.url.includes('/share/transfer')));
  assert.match(text(window, '[data-role="toast"]'), /已临时转存到“我的网盘”/);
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
