'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const core = require('../DiskDownloader.user.js');
const userscript = fs.readFileSync(path.join(__dirname, '..', 'DiskDownloader.user.js'), 'utf8');
const fixtureDir = path.join(__dirname, 'fixtures', 'preview');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createPreviewDom({ sample = 'demo.zip', displayName = sample, rangeMode = 'range' } = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => {
    const message = String(error && error.message ? error.message : error);
    if (!message.includes('Could not parse CSS stylesheet')) errors.push(message);
  });
  virtualConsole.on('error', (...args) => errors.push(args.map(String).join(' ')));
  const dom = new JSDOM('<!doctype html><html><head><meta charset="utf-8"><title>Preview fixture</title></head><body></body></html>', {
    url: 'https://pan.quark.cn/s/previewtest',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole
  });
  const window = dom.window;
  window.unsafeWindow = window;

  // jsdom 没有实现这些浏览器 API；测试时借用 Node 的 Web API。
  Object.defineProperty(window, 'crypto', { value: globalThis.crypto, configurable: true });
  window.Response = globalThis.Response;
  window.TextEncoder = globalThis.TextEncoder;
  window.ReadableStream = globalThis.ReadableStream;
  window.TransformStream = globalThis.TransformStream;
  window.DecompressionStream = globalThis.DecompressionStream;
  window.HTMLMediaElement.prototype.canPlayType = () => 'maybe';
  // jsdom 的 Blob 也缺少 stream()；unrarit 在解压压缩的 RAR 条目时会用它解码内嵌 WASM。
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

  let nextObjectUrl = 0;
  const activeObjectUrls = new Set();
  window.URL.createObjectURL = () => {
    const url = 'blob:preview-' + (++nextObjectUrl);
    activeObjectUrls.add(url);
    return url;
  };
  window.URL.revokeObjectURL = (url) => activeObjectUrls.delete(url);

  const bytes = new window.Uint8Array(fs.readFileSync(path.join(fixtureDir, sample)));
  const calls = {
    api: [],
    range: [],
    activeObjectUrls,
    bytes
  };
  window.__previewCalls = calls;
  const originalInstantiate = window.WebAssembly.instantiate;
  window.WebAssembly.instantiate = async (...args) => {
    const imports = args[1];
    if (imports && imports.env && typeof imports.env.emscripten_resize_heap === 'function') {
      calls.emscriptenResizeHeap = imports.env.emscripten_resize_heap;
    }
    const result = await originalInstantiate.apply(window.WebAssembly, args);
    if (result && result.instance && result.instance.exports && result.instance.exports.memory) {
      calls.wasmMemory = result.instance.exports.memory;
    }
    return result;
  };
  window.__settings = {};
  window.GM_getValue = (key, fallback) => (key in window.__settings ? window.__settings[key] : fallback);
  window.GM_setValue = (key, value) => {
    window.__settings[key] = value;
  };
  window.GM_setClipboard = () => {};
  window.GM_registerMenuCommand = () => {};
  window.GM_cookie = {
    list: (details, callback) => setTimeout(() => callback([{ name: '__puus', value: 'puus-test' }], null), 0)
  };
  window.fetch = async () => new Response('unexpected fetch in preview fixture', { status: 500 });

  const rootList = [{
    fid: 'archiveFid',
    file_name: displayName,
    dir: false,
    file_type: 1,
    size: bytes.byteLength,
    share_fid_token: 'tok-archive'
  }];

  window.GM_xmlhttpRequest = (options) => {
    if (options.responseType === 'arraybuffer') {
      calls.range.push({ url: options.url, headers: options.headers });
      const match = /^bytes=(\d+)-(\d+)$/.exec(String(options.headers.Range || options.headers.range || ''));
      const total = bytes.byteLength;
      setTimeout(() => {
        if (rangeMode === 'ignore') {
          if (options.onload) {
            options.onload({
              status: 200,
              response: bytes.buffer.slice(0),
              responseHeaders: 'content-type: application/octet-stream\r\ncontent-length: ' + total + '\r\naccept-ranges: none',
              finalUrl: options.url
            });
          }
          return;
        }
        if (!match) {
          if (options.onerror) options.onerror(new Error('Range header missing'));
          return;
        }
        const start = Number(match[1]);
        const end = Math.min(Number(match[2]), total - 1);
        const slice = bytes.slice(start, end + 1);
        if (options.onload) {
          options.onload({
            status: 206,
            response: slice.buffer,
            responseHeaders:
              'content-type: application/octet-stream\r\ncontent-length: ' + slice.byteLength +
              '\r\ncontent-range: bytes ' + start + '-' + end + '/' + total + '\r\naccept-ranges: bytes',
            finalUrl: options.url
          });
        }
      }, 0);
      return { abort() {} };
    }

    calls.api.push({ url: options.url, method: options.method, data: options.data, headers: options.headers });
    let body;
    let status = 200;
    try {
      if (options.url.includes('/share/sharepage/token')) {
        body = { code: 0, data: { stoken: 'stoken-test', title: 'preview test' } };
      } else if (options.url.includes('/share/sharepage/detail')) {
        const pdir = new URL(options.url).searchParams.get('pdir_fid');
        const list = pdir === '0' ? rootList : [];
        body = { code: 0, data: { list }, metadata: { _total: list.length } };
      } else if (options.url.includes('/file/download')) {
        const request = JSON.parse(options.data);
        body = {
          code: 0,
          data: (request.fids || []).map((fid) => ({
            fid,
            file_name: displayName,
            size: bytes.byteLength,
            download_url: 'https://dl.quark.cn/mock/' + encodeURIComponent(fid)
          }))
        };
      } else {
        status = 404;
        body = { code: 404, message: 'no preview fixture for ' + options.url };
      }
    } catch (error) {
      status = 500;
      body = { code: 500, message: error.message };
    }
    setTimeout(() => {
      if (options.onload) {
        options.onload({
          status,
          responseText: JSON.stringify(body),
          responseHeaders: 'content-type: application/json',
          finalUrl: options.url
        });
      }
    }, 0);
    return { abort() {} };
  };

  window.eval(userscript);
  return { dom, window, errors, calls };
}

function shadow(window) {
  const host = window.document.getElementById('disk-downloader-root');
  assert.ok(host, 'userscript root should exist');
  assert.ok(host.shadowRoot, 'shadow root should exist');
  return host.shadowRoot;
}

function findRow(window, displayName) {
  return Array.from(shadow(window).querySelectorAll('.dd-row')).find((row) => {
    const name = row.querySelector('.dd-name');
    return name && name.textContent === displayName;
  });
}

function previewRow(window, title) {
  return Array.from(shadow(window).querySelectorAll('.dd-preview-row')).find((row) => row.title === title);
}

async function waitFor(condition, description, timeout = 8000) {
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

async function openPreview(window, displayName) {
  const root = shadow(window);
  root.querySelector('.dd-fab').click();
  await waitFor(() => Boolean(findRow(window, displayName)), 'file row');
  await waitFor(() => Boolean(findRow(window, displayName).querySelector('[data-action="preview"]')), 'preview action');
  findRow(window, displayName).querySelector('[data-action="preview"]').click();
  await waitFor(() => !root.querySelector('[data-role="preview"]').hidden, 'preview overlay');
}

function previewText(window) {
  return shadow(window).querySelector('[data-role="preview-view"]').textContent;
}

async function expandPreviewFolder(window, folderPath) {
  await waitFor(() => Boolean(previewRow(window, folderPath)), 'folder row ' + folderPath);
  const current = previewRow(window, folderPath);
  if (current.getAttribute('aria-expanded') === 'false') {
    current.click();
    await waitFor(
      () => previewRow(window, folderPath) && previewRow(window, folderPath).getAttribute('aria-expanded') === 'true',
      'folder expanded ' + folderPath
    );
  }
  return previewRow(window, folderPath);
}

async function clickPreviewFile(window, fullPath) {
  const parts = fullPath.split('/');
  for (let index = 1; index < parts.length; index += 1) {
    await expandPreviewFolder(window, parts.slice(0, index).join('/'));
  }
  await waitFor(() => Boolean(previewRow(window, fullPath)), 'file row ' + fullPath);
  previewRow(window, fullPath).click();
}

test('preview helpers classify common media, Office documents and unsupported files', () => {
  assert.equal(core.getPreviewFileKind('movie.MP4'), 'video');
  assert.equal(core.getPreviewFileKind('picture.JPG'), 'image');
  assert.equal(core.getPreviewFileKind('song.mp3'), 'audio');
  assert.equal(core.getPreviewFileKind('manual.pdf'), 'pdf');
  assert.equal(core.getPreviewFileKind('manual.docx'), 'docx');
  assert.equal(core.getPreviewFileKind('report.xlsx'), 'xlsx');
  assert.equal(core.getPreviewFileKind('slides.pptx'), 'pptx');
  assert.equal(core.getPreviewFileKind('src/main.cpp'), 'text');
  assert.equal(core.getPreviewFileKind('notes.txt'), 'text');
  assert.equal(core.getPreviewFileKind('data/raw.dat'), 'unsupported');
  assert.equal(core.getPreviewFileKind('legacy.doc'), 'unsupported');
  assert.equal(core.getPreviewFileKind('legacy.xls'), 'unsupported');
  assert.equal(core.getPreviewFileKind('legacy.ppt'), 'unsupported');
  assert.equal(core.getPreviewFileKind('image.svg'), 'text');
  assert.equal(core.getPreviewMime('movie.mp4'), 'video/mp4');
  assert.equal(core.getPreviewMime('picture.jpeg'), 'image/jpeg');
  assert.equal(core.getPreviewMime('raw.dat'), 'application/octet-stream');
  assert.equal(core.getPreviewMime('manual.docx'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');

  assert.equal(core.getArchivePreviewCandidate('archive.ZIP'), 'archive');
  assert.equal(core.getArchivePreviewCandidate('archive.rar'), 'archive');
  assert.equal(core.getArchivePreviewCandidate('archive.7z'), 'archive');
  assert.equal(core.getArchivePreviewCandidate('archive.zip.001'), 'split');
  assert.equal(core.getArchivePreviewCandidate('archive.part1.rar'), 'split');
  assert.equal(core.getArchivePreviewCandidate('archive.r00'), 'split');
  assert.equal(core.getArchivePreviewCandidate('notes.txt'), '');

  assert.equal(core.decodePreviewText(Buffer.from('你好，世界\n', 'utf8')), '你好，世界\n');
  assert.equal(core.decodePreviewText(Buffer.from([0xff, 0xfe, 0x60, 0x4f, 0x7d, 0x59])), '你好');
  assert.equal(core.decodePreviewText(new Uint8Array(0)), '');
});

test('ZIP preview: auto-resolve, tree entries, text, unsupported format, media and search', async (t) => {
  const { dom, window, errors, calls } = createPreviewDom({ sample: 'demo.zip', displayName: 'demo.zip' });
  t.after(() => dom.window.close());
  const root = shadow(window);

  await openPreview(window, 'demo.zip');
  const fileRow = findRow(window, 'demo.zip');
  await waitFor(() => root.querySelectorAll('.dd-preview-row').length === 9, 'ZIP entries listed');

  assert.equal(root.querySelector('[data-role="preview-title"]').textContent, 'demo.zip');
  assert.equal(root.querySelector('[data-role="preview-format"]').textContent, 'ZIP');
  assert.equal(root.querySelector('[data-role="preview-subtitle"]').textContent, '8 个文件 · 1 个文件夹');
  assert.equal(root.querySelector('[data-role="preview-count"]').textContent, '共 9 项');
  assert.deepEqual(
    Array.from(root.querySelectorAll('.dd-preview-row-name')).map((item) => item.textContent),
    ['docs', '资料', 'src', 'data', 'pics', 'movies', 'empty.txt', 'logs', 'folder']
  );
  assert.equal(previewRow(window, 'docs').querySelector('.dd-type-icon')?.dataset.iconKind, 'folder');
  assert.equal(previewRow(window, 'docs').getAttribute('aria-expanded'), 'false');
  assert.equal(previewRow(window, 'docs/hello.txt'), undefined, 'collapsed folder children should not be rendered');
  assert.equal(previewRow(window, 'folder').disabled, true, 'empty folder should be visible but not expandable');
  assert.equal(fileRow.querySelector('[data-action="preview"]').textContent, '预览');
  assert.ok(fileRow.querySelector('[data-action="browser-download"]'), 'opening preview should resolve the archive link');
  assert.ok(calls.api.some((call) => call.url.includes('/file/download')), 'single-file link resolution should be called');
  assert.ok(calls.range.length >= 2, 'Range requests should be issued');
  assert.equal(calls.range[0].headers.Range, 'bytes=0-0');

  await clickPreviewFile(window, 'docs/hello.txt');
  await waitFor(() => root.querySelector('.dd-preview-text')?.textContent === '你好，DiskDownloader!\nLine two.\n', 'Chinese text preview');
  assert.equal(root.querySelector('[data-role="preview-file-name"]').textContent, 'docs/hello.txt');

  await clickPreviewFile(window, '资料/说明.txt');
  await waitFor(() => root.querySelector('.dd-preview-text')?.textContent.includes('中文文件名和内容测试'), 'Chinese path preview');

  await clickPreviewFile(window, 'src/main.cpp');
  await waitFor(() => root.querySelector('.dd-preview-text')?.textContent.includes('#include <iostream>'), 'C++ text preview');
  assert.equal(previewRow(window, 'src/main.cpp').querySelector('.dd-type-icon')?.dataset.iconKind, 'code');

  await clickPreviewFile(window, 'data/raw.dat');
  await waitFor(() => previewText(window).includes('不支持预览此格式'), 'unknown binary format rejected');
  assert.equal(root.querySelector('.dd-preview-text'), null, 'unknown binary format should not be decoded as text');
  assert.match(root.querySelector('[data-role="preview-file-meta"]').textContent, /不支持预览此格式/);

  await clickPreviewFile(window, 'logs/big.txt');
  await waitFor(() => Boolean(root.querySelector('.dd-preview-note')), 'large text truncation notice');
  assert.match(root.querySelector('.dd-preview-note').textContent, /仅预览前/);
  assert.equal(root.querySelector('.dd-preview-text').textContent.length, 1024 * 1024);

  await clickPreviewFile(window, 'pics/pixel.png');
  await waitFor(() => Boolean(root.querySelector('img.dd-preview-media')), 'image element');
  assert.equal(previewRow(window, 'pics/pixel.png').querySelector('.dd-type-icon')?.dataset.iconKind, 'image');
  assert.match(root.querySelector('img.dd-preview-media').getAttribute('src'), /^blob:/);
  assert.equal(root.querySelector('img.dd-preview-media').alt, 'pics/pixel.png');

  await clickPreviewFile(window, 'movies/tiny.mp4');
  await waitFor(() => Boolean(root.querySelector('video.dd-preview-media')), 'video element');
  assert.equal(root.querySelector('video.dd-preview-media').controls, true);
  assert.match(root.querySelector('video.dd-preview-media').getAttribute('src'), /^blob:/);
  assert.equal(calls.activeObjectUrls.size, 1, 'old media object URLs should be revoked when switching files');

  const search = root.querySelector('[data-role="preview-search"]');
  search.value = 'main.cpp';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await waitFor(() => root.querySelectorAll('.dd-preview-row').length === 1, 'search filter');
  assert.equal(previewRow(window, 'src/main.cpp').title, 'src/main.cpp');
  assert.match(root.querySelector('[data-role="preview-count"]').textContent, /匹配 1 \/ 9/);

  search.value = '';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await waitFor(() => Boolean(previewRow(window, 'empty.txt')) && Boolean(previewRow(window, 'docs')), 'search reset');
  assert.equal(root.querySelector('[data-role="preview-count"]').textContent, '共 9 项');
  assert.equal(previewRow(window, 'docs').getAttribute('aria-expanded'), 'true', 'tree expansion state should survive search');

  root.querySelector('[data-role="preview-close"]').click();
  assert.equal(root.querySelector('[data-role="preview"]').hidden, true);
  assert.equal(calls.activeObjectUrls.size, 0, 'all object URLs should be revoked on close');
  assert.equal(root.querySelector('.dd-panel').hidden, false, 'closing preview should keep the main panel open');
  assert.deepEqual(errors, []);
});

test('RAR preview: lists directories and reads a compressed RAR entry through Range', async (t) => {
  const { dom, window, errors, calls } = createPreviewDom({ sample: 'stuff.rar', displayName: 'stuff.rar' });
  t.after(() => dom.window.close());
  const root = shadow(window);

  await openPreview(window, 'stuff.rar');
  await waitFor(() => Boolean(previewRow(window, 'stuff')), 'RAR root folder listed');
  assert.equal(root.querySelector('[data-role="preview-format"]').textContent, 'RAR');
  assert.equal(root.querySelector('[data-role="preview-subtitle"]').textContent, '6 个文件 · 2 个文件夹');
  assert.equal(root.querySelector('[data-role="preview-count"]').textContent, '共 8 项');
  assert.equal(root.querySelectorAll('.dd-preview-row').length, 1, 'RAR root folder should start collapsed');
  assert.equal(previewRow(window, 'stuff/long.txt'), undefined);
  await expandPreviewFolder(window, 'stuff');
  await waitFor(() => Boolean(previewRow(window, 'stuff/birds')), 'nested RAR folder listed');
  assert.equal(previewRow(window, 'stuff/birds').getAttribute('aria-expanded'), 'false');
  assert.equal(previewRow(window, 'stuff/birds/bird.txt'), undefined, 'second-level folder should be collapsed');
  assert.ok(Array.from(root.querySelectorAll('.dd-preview-row-name')).some((item) => item.textContent.includes('ⓤⓝⓘⓒⓞⓓⓔ')));

  await expandPreviewFolder(window, 'stuff/birds');
  await waitFor(() => Boolean(previewRow(window, 'stuff/birds/bird.txt')), 'second-level folder expanded');
  previewRow(window, 'stuff/birds/bird.txt').click();
  await waitFor(() => root.querySelector('.dd-preview-text')?.textContent === 'parrot\n', 'nested RAR file preview');
  previewRow(window, 'stuff/birds').click();
  await waitFor(() => !previewRow(window, 'stuff/birds/bird.txt'), 'folder collapse hides children');
  assert.equal(previewRow(window, 'stuff/cat.txt') !== undefined, true, 'collapsing nested folder should keep sibling files');

  await clickPreviewFile(window, 'stuff/long.txt');
  await waitFor(() => root.querySelector('.dd-preview-text')?.textContent.length === 1601, 'compressed RAR text preview');
  assert.ok(root.querySelector('.dd-preview-text').textContent.startsWith('compress'));

  // 模拟大字典/大文件触发的 WASM 内存增长。修复前，下一次 RAR 解压会因 HEAPU8 指向已 detach 的旧内存而失败。
  previewRow(window, 'stuff/dog.txt').click();
  await waitFor(() => root.querySelector('.dd-preview-text')?.textContent === 'german shepard\n', 'stored RAR sibling preview');
  assert.equal(typeof calls.emscriptenResizeHeap, 'function', 'RAR preview should expose the Emscripten resize hook');
  const oldMemorySize = calls.wasmMemory.buffer.byteLength;
  assert.equal(calls.emscriptenResizeHeap(oldMemorySize + 65536), true, 'WASM memory should grow');
  assert.ok(calls.wasmMemory.buffer.byteLength > oldMemorySize, 'WASM memory buffer should be larger after growth');
  previewRow(window, 'stuff/long.txt').click();
  await waitFor(
    () => root.querySelector('.dd-preview-text')?.textContent.length === 1601,
    'compressed RAR text preview after WASM memory growth'
  );
  assert.ok(root.querySelector('.dd-preview-text').textContent.startsWith('compress'));
  assert.equal(previewText(window).includes('detached'), false);

  root.querySelector('[data-role="preview-close"]').click();
  assert.equal(root.querySelector('[data-role="preview"]').hidden, true);
  findRow(window, 'stuff.rar').querySelector('[data-action="preview"]').click();
  await waitFor(() => Boolean(previewRow(window, 'stuff')), 'RAR preview can be reopened after disposal');
  assert.equal(root.querySelectorAll('.dd-preview-row').length, 1, 'reopened preview should reset folder expansion');
  assert.deepEqual(errors, []);
});

test('7z preview: reads a later entry from a restart-seeking archive', async (t) => {
  const { dom, window, errors } = createPreviewDom({ sample: 'solid_texts.7z', displayName: 'solid_texts.7z' });
  t.after(() => dom.window.close());
  const root = shadow(window);

  await openPreview(window, 'solid_texts.7z');
  await waitFor(() => root.querySelectorAll('.dd-preview-row').length === 2, '7z entries listed');
  assert.equal(root.querySelector('[data-role="preview-format"]').textContent, '7Z');
  assert.equal(root.querySelector('[data-role="preview-subtitle"]').textContent, '2 个文件');
  assert.deepEqual(Array.from(root.querySelectorAll('.dd-preview-row-name')).map((item) => item.textContent), ['a.txt', 'b.txt']);

  previewRow(window, 'b.txt').click();
  await waitFor(() => root.querySelector('.dd-preview-text')?.textContent.startsWith('bravo text from the second solid entry'), '7z solid entry preview');
  assert.ok(root.querySelector('.dd-preview-text').textContent.length > 1000);
  assert.deepEqual(errors, []);
});

test('Office previews: docx, xlsx, pptx and pdf are readable; unsupported formats are rejected', async (t) => {
  const { dom, window, errors, calls } = createPreviewDom({ sample: 'office_samples.zip', displayName: 'office_samples.zip' });
  t.after(() => dom.window.close());
  const root = shadow(window);

  await openPreview(window, 'office_samples.zip');
  await waitFor(() => root.querySelector('[data-role="preview-count"]').textContent === '共 7 项', 'office archive entries loaded');
  assert.deepEqual(
    Array.from(root.querySelectorAll('.dd-preview-row-name')).map((item) => item.textContent),
    ['word', 'excel', 'slides', 'docs', 'legacy', 'data']
  );

  await clickPreviewFile(window, 'word/sample.docx');
  await waitFor(() => Boolean(root.querySelector('.dd-office-document')), 'DOCX rendered');
  const wordDocument = root.querySelector('.dd-office-document');
  assert.match(wordDocument.textContent, /DiskDownloader Word 示例/);
  assert.match(wordDocument.textContent, /这是一个用于测试 \.docx 文本预览的段落。/);
  assert.match(wordDocument.textContent, /第二段：包含 English words and symbols #1。/);
  assert.equal(wordDocument.querySelector('h1')?.textContent, 'DiskDownloader Word 示例');
  assert.equal(wordDocument.querySelector('h2')?.textContent, '二级标题');
  assert.ok(wordDocument.querySelectorAll('p.dd-office-list').length >= 2, 'Word list paragraphs should be marked');
  assert.match(wordDocument.textContent, /• 列表项一/);
  const wordTableRows = Array.from(wordDocument.querySelectorAll('.dd-office-table tr'));
  assert.equal(wordTableRows.length, 3, 'Word table should render all rows');
  assert.match(wordTableRows[1].textContent, /名称/);
  assert.match(wordTableRows[1].textContent, /DiskDownloader/);
  assert.match(wordTableRows[2].textContent, /可预览/);
  assert.match(root.querySelector('[data-role="preview-file-meta"]').textContent, /Word 文档/);

  await clickPreviewFile(window, 'excel/sample.xlsx');
  await waitFor(() => root.querySelectorAll('.dd-xlsx-tab').length === 2 && Boolean(root.querySelector('.dd-xlsx-table tbody')), 'XLSX rendered');
  assert.deepEqual(Array.from(root.querySelectorAll('.dd-xlsx-tab')).map((button) => button.textContent), ['销售数据', '备注']);
  assert.deepEqual(Array.from(root.querySelectorAll('.dd-xlsx-table thead th')).map((cell) => cell.textContent), ['', 'A', 'B', 'C', 'D']);
  const readRows = () =>
    Array.from(root.querySelectorAll('.dd-xlsx-table tbody tr')).map((row) =>
      Array.from(row.children).map((cell) => cell.textContent)
    );
  assert.deepEqual(readRows(), [
    ['1', '名称', '数量', '金额', '日期'],
    ['2', '苹果', '12', '3.5', '2026-12-20'],
    ['3', '香蕉', '5', '2.25', '2026-12-21'],
    ['4', '合计', '17', '53.25', '']
  ]);
  root.querySelectorAll('.dd-xlsx-tab')[1].click();
  await waitFor(() => root.querySelector('.dd-xlsx-tab.is-active')?.textContent === '备注' && readRows().some((row) => row.includes('DiskDownloader Excel 预览测试')), 'XLSX second sheet');
  assert.ok(readRows().some((row) => row.includes('第二张工作表')));
  assert.match(root.querySelector('.dd-office-sheet').textContent, /DiskDownloader Excel 预览测试/);

  await clickPreviewFile(window, 'excel/shared.xlsx');
  await waitFor(
    () =>
      root.querySelector('.dd-xlsx-tab.is-active')?.textContent === '共享字符串' &&
      Array.from(root.querySelectorAll('.dd-xlsx-table tbody tr')).some((row) => row.textContent.includes('张三')),
    'XlsxWriter shared-strings workbook rendered'
  );
  assert.deepEqual(readRows(), [
    ['1', '姓名', '数量', '日期', '公式结果'],
    ['2', '张三', '42', '2026-12-20', '84']
  ]);

  await clickPreviewFile(window, 'slides/sample.pptx');
  await waitFor(() => root.querySelectorAll('.dd-office-slide').length === 2, 'PPTX slides rendered');
  const slideTexts = Array.from(root.querySelectorAll('.dd-office-slide')).map((slide) => slide.textContent);
  assert.match(slideTexts[0], /幻灯片 1/);
  assert.match(slideTexts[0], /DiskDownloader 演示文稿/);
  assert.match(slideTexts[0], /幻灯片文字预览测试/);
  assert.match(slideTexts[1], /幻灯片 2/);
  assert.match(slideTexts[1], /第二页标题/);
  assert.match(slideTexts[1], /第一条要点/);
  assert.match(slideTexts[1], /第二条要点/);

  await clickPreviewFile(window, 'docs/sample.pdf');
  await waitFor(() => Boolean(root.querySelector('iframe.dd-preview-pdf')), 'PDF iframe rendered');
  assert.match(root.querySelector('iframe.dd-preview-pdf').getAttribute('src'), /^blob:/);

  const rangeCallsBeforeUnsupported = calls.range.length;
  await clickPreviewFile(window, 'legacy/old.doc');
  await waitFor(() => previewText(window).includes('不支持预览此格式'), 'legacy .doc rejected');
  assert.equal(root.querySelector('.dd-office-document'), null);
  assert.equal(calls.range.length, rangeCallsBeforeUnsupported, 'unsupported formats should not trigger extra Range reads');

  await clickPreviewFile(window, 'data/unknown.dat');
  await waitFor(() => previewText(window).includes('不支持预览此格式'), 'unknown .dat rejected');
  assert.match(root.querySelector('[data-role="preview-file-meta"]').textContent, /不支持预览此格式/);
  assert.equal(root.querySelector('.dd-preview-text'), null);
  assert.deepEqual(errors, []);
});

test('preview entry list is virtualized and can scroll to every entry', async (t) => {
  const { dom, window, errors } = createPreviewDom({ sample: 'many.zip', displayName: 'many.zip' });
  t.after(() => dom.window.close());
  const root = shadow(window);

  await openPreview(window, 'many.zip');
  await waitFor(() => root.querySelector('[data-role="preview-count"]').textContent === '共 120 项', 'many entries loaded');
  await expandPreviewFolder(window, 'batch');
  await waitFor(() => Boolean(previewRow(window, 'batch/file-000.txt')), 'some rows rendered');
  const initialCount = root.querySelectorAll('.dd-preview-row').length;
  assert.ok(initialCount < 120, 'virtualized list should not render every row at once');
  assert.ok(previewRow(window, 'batch/file-000.txt'));
  assert.equal(previewRow(window, 'batch/file-119.txt'), undefined);

  const list = root.querySelector('[data-role="preview-list"]');
  // 根节点里是 batch 文件夹，展开后共 121 行（1 个文件夹 + 120 个文件）。
  list.scrollTop = 121 * 36 - 500;
  list.dispatchEvent(new window.Event('scroll'));
  await waitFor(() => Boolean(previewRow(window, 'batch/file-119.txt')), 'last entry rendered after scrolling');
  assert.equal(previewRow(window, 'batch/file-000.txt'), undefined);
  assert.deepEqual(errors, []);
});

test('ZIP preview: GBK filenames without UTF-8 flag are shown as Chinese', async (t) => {
  const { dom, window, errors } = createPreviewDom({ sample: 'gbk_names.zip', displayName: 'gbk_names.zip' });
  t.after(() => dom.window.close());
  const root = shadow(window);

  await openPreview(window, 'gbk_names.zip');
  await waitFor(() => Boolean(previewRow(window, 'Guitarpro8.1.5 Build31 (x64)')), 'GBK archive root folder');
  await expandPreviewFolder(window, 'Guitarpro8.1.5 Build31 (x64)');
  await waitFor(
    () => Boolean(previewRow(window, 'Guitarpro8.1.5 Build31 (x64)/GuitarPro安装说明.txt')),
    'GBK Chinese filename decoded'
  );
  assert.equal(
    previewRow(window, 'Guitarpro8.1.5 Build31 (x64)/GuitarPro安装说明.txt').querySelector('.dd-type-icon')?.dataset.iconKind,
    'document'
  );
  assert.equal(
    previewRow(window, 'Guitarpro8.1.5 Build31 (x64)/guitar-pro-8-setup.exe').querySelector('.dd-type-icon')?.dataset.iconKind,
    'executable'
  );
  assert.equal(
    previewRow(window, 'Guitarpro8.1.5 Build31 (x64)/GuitarPro安装说明.txt').textContent.includes('\uFFFD'),
    false
  );
  await clickPreviewFile(window, 'Guitarpro8.1.5 Build31 (x64)/GuitarPro安装说明.txt');
  await waitFor(() => root.querySelector('.dd-preview-text')?.textContent === '安装说明内容\n', 'GBK named text preview');
  assert.equal(root.querySelector('[data-role="preview-file-name"]').textContent, 'Guitarpro8.1.5 Build31 (x64)/GuitarPro安装说明.txt');
  assert.deepEqual(errors, []);
});

test('encrypted, multi-volume and Range-unsupported archives show clear unsupported messages', async () => {
  const cases = [
    { label: 'encrypted RAR', sample: 'encrypted.rar', displayName: 'encrypted.rar', expected: /不支持加密压缩包/ },
    { label: 'encrypted 7z', sample: 'encrypted.7z', displayName: 'encrypted.7z', expected: /不支持加密压缩包/ },
    { label: 'encrypted ZIP', sample: 'zipcrypto.zip', displayName: 'zipcrypto.zip', expected: /不支持加密压缩包/ },
    { label: 'split RAR', sample: 'demo.zip', displayName: 'demo.part1.rar', expected: /不支持分卷压缩包/ },
    { label: 'Range unsupported', sample: 'demo.zip', displayName: 'demo.zip', rangeMode: 'ignore', expected: /不支持分段读取/ }
  ];
  for (const item of cases) {
    const { dom, window, errors } = createPreviewDom(item);
    try {
      await openPreview(window, item.displayName);
      await waitFor(() => item.expected.test(previewText(window)), item.label + ' message');
      assert.ok(shadow(window).querySelector('[data-role="preview"]').hidden === false, item.label + ' overlay should remain usable');
      assert.deepEqual(errors, [], item.label + ' should not produce jsdom errors');
      if (item.label === 'split RAR') {
        assert.equal(window.__previewCalls.range.length, 0, 'split archives should be rejected before any Range request');
      }
    } finally {
      dom.window.close();
    }
  }
});
