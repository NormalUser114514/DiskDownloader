'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../DiskDownloader.user.js');

test('parseShareLink supports Quark share pages', () => {
  assert.deepEqual(core.parseShareLink('https://pan.quark.cn/s/7c6121a9b681?pwd=y5kg'), {
    platform: 'quark',
    id: '7c6121a9b681',
    pwdId: '7c6121a9b681',
    passcode: 'y5kg'
  });
  assert.deepEqual(core.parseShareLink('https://pan.quark.cn/s/7c6121a9b681?passcode=abcd'), {
    platform: 'quark',
    id: '7c6121a9b681',
    pwdId: '7c6121a9b681',
    passcode: 'abcd'
  });
  assert.equal(core.parseShareLink('https://pan.quark.cn/list'), null);
});

test('parseShareLink supports Baidu short and init links', () => {
  assert.deepEqual(core.parseShareLink('https://pan.baidu.com/s/1Iw8-LsGbLkd3xxQBzhldUw?pwd=9t6v'), {
    platform: 'baidu',
    id: '1Iw8-LsGbLkd3xxQBzhldUw',
    surl: 'Iw8-LsGbLkd3xxQBzhldUw',
    shareCode: '1Iw8-LsGbLkd3xxQBzhldUw',
    passcode: '9t6v'
  });
  assert.deepEqual(core.parseShareLink('https://pan.baidu.com/share/init?surl=deOYwJEliy3Kb2IxYjDCOg'), {
    platform: 'baidu',
    id: '1deOYwJEliy3Kb2IxYjDCOg',
    surl: 'deOYwJEliy3Kb2IxYjDCOg',
    shareCode: '1deOYwJEliy3Kb2IxYjDCOg',
    passcode: ''
  });
  // 文件夹分享链接的路径前缀不一定是 1；例如 /s/5xx... 的 shorturl 是去掉首位后的 xx...
  assert.deepEqual(core.parseShareLink('https://pan.baidu.com/s/5demoShareCode123?pwd=abcd'), {
    platform: 'baidu',
    id: '5demoShareCode123',
    surl: 'demoShareCode123',
    shareCode: '5demoShareCode123',
    passcode: 'abcd'
  });
  assert.equal(core.parseShareLink('https://pan.baidu.com/disk/home'), null);
});

test('shareKey ignores extract codes and URLs point at the same share', () => {
  assert.equal(
    core.shareKey('https://pan.baidu.com/s/1Iw8-LsGbLkd3xxQBzhldUw?pwd=9t6v'),
    core.shareKey('https://pan.baidu.com/share/init?surl=Iw8-LsGbLkd3xxQBzhldUw&pwd=9t6v')
  );
  assert.equal(
    core.shareKey('https://pan.quark.cn/s/7c6121a9b681?pwd=y5kg'),
    core.shareKey('https://pan.quark.cn/s/7c6121a9b681')
  );
});

test('buildQuarkTokenBody always includes support flag', () => {
  assert.deepEqual(core.buildQuarkTokenBody('abc', '9999'), {
    pwd_id: 'abc',
    passcode: '9999',
    support_visit_limit_private_share: true
  });
});

test('Quark URLs carry the expected API parameters', () => {
  const now = 1700000000000;
  const tokenUrl = new URL(core.buildQuarkTokenUrl(now));
  assert.equal(tokenUrl.pathname, '/1/clouddrive/share/sharepage/token');
  assert.equal(tokenUrl.searchParams.get('pr'), 'ucpro');
  assert.equal(tokenUrl.searchParams.get('fr'), 'pc');
  assert.equal(tokenUrl.searchParams.get('__t'), String(now));

  const detailUrl = new URL(core.buildQuarkDetailUrl({
    pwdId: 'pwd',
    stoken: 'st',
    pdirFid: 'folder',
    page: 2,
    pageSize: 100,
    now
  }));
  assert.equal(detailUrl.pathname, '/1/clouddrive/share/sharepage/detail');
  assert.equal(detailUrl.searchParams.get('pwd_id'), 'pwd');
  assert.equal(detailUrl.searchParams.get('stoken'), 'st');
  assert.equal(detailUrl.searchParams.get('pdir_fid'), 'folder');
  assert.equal(detailUrl.searchParams.get('_page'), '2');
  assert.equal(detailUrl.searchParams.get('_size'), '100');

  const downloadUrl = new URL(core.buildQuarkDownloadUrl(now));
  assert.equal(downloadUrl.pathname, '/1/clouddrive/file/download');
  assert.equal(downloadUrl.searchParams.get('entry'), 'ft');
});

test('Quark download body uses fids_token and share context', () => {
  assert.deepEqual(
    core.buildQuarkDownloadBody({
      fids: ['f1', 'f2'],
      fidTokens: ['t1', 't2'],
      pwdId: 'pwd',
      stoken: 'st'
    }),
    {
      fids: ['f1', 'f2'],
      fids_token: ['t1', 't2'],
      pwd_id: 'pwd',
      stoken: 'st'
    }
  );
});

test('Baidu list URLs differ for root and folder calls', () => {
  const root = new URL(core.buildBaiduListUrl({ surl: 'abc', root: true, page: 1 }));
  assert.equal(root.pathname, '/share/list');
  assert.equal(root.searchParams.get('shorturl'), 'abc');
  assert.equal(root.searchParams.get('root'), '1');
  assert.equal(root.searchParams.get('dir'), '/');

  const folder = new URL(core.buildBaiduListUrl({
    shareUk: '123',
    shareId: '456',
    dir: '/资料/子目录',
    page: 3
  }));
  assert.equal(folder.searchParams.get('shorturl'), null);
  assert.equal(folder.searchParams.get('uk'), '123');
  assert.equal(folder.searchParams.get('shareid'), '456');
  assert.equal(folder.searchParams.get('dir'), '/资料/子目录');
  assert.equal(folder.searchParams.get('page'), '3');
  assert.equal(folder.searchParams.get('web'), '1');
});

test('Baidu verify and download builders produce form bodies', () => {
  const verifyBody = new URLSearchParams(core.buildBaiduVerifyBody('ab12'));
  assert.equal(verifyBody.get('pwd'), 'ab12');
  assert.equal(verifyBody.get('vcode'), '');

  const downloadBody = new URLSearchParams(core.buildBaiduDownloadBody({
    shareUk: '123',
    shareId: '456',
    fid: '789',
    sekey: 'key'
  }));
  assert.equal(downloadBody.get('type'), 'dlink');
  assert.equal(downloadBody.get('product'), 'share');
  assert.equal(downloadBody.get('uk'), '123');
  assert.equal(downloadBody.get('primaryid'), '456');
  assert.equal(downloadBody.get('fid_list'), '["789"]');
  assert.deepEqual(JSON.parse(downloadBody.get('extra')), { sekey: 'key' });

  const downloadUrl = new URL(core.buildBaiduDownloadUrl({
    sign: 's',
    timestamp: '1',
    bdstoken: 't',
    logid: 'l',
    jsToken: 'j'
  }));
  assert.equal(downloadUrl.searchParams.get('sign'), 's');
  assert.equal(downloadUrl.searchParams.get('timestamp'), '1');
  assert.equal(downloadUrl.searchParams.get('jsToken'), 'j');
});

test('Baidu large-file fallback builds create, transfer and legacy PCS requests', () => {
  const createUrl = new URL(core.buildBaiduCreateUrl({ bdstoken: 'tok', logid: 'log' }));
  assert.equal(createUrl.pathname, '/api/create');
  assert.equal(createUrl.searchParams.get('a'), 'commit');
  assert.equal(createUrl.searchParams.get('bdstoken'), 'tok');
  assert.equal(createUrl.searchParams.get('logid'), 'log');
  const createBody = new URLSearchParams(core.buildBaiduCreateBody('/DiskDownloader_Temp_1'));
  assert.equal(createBody.get('path'), '/DiskDownloader_Temp_1');
  assert.equal(createBody.get('isdir'), '1');
  assert.equal(createBody.get('block_list'), '[]');

  const transferUrl = new URL(core.buildBaiduTransferUrl({
    shareId: '456',
    shareUk: '123',
    sekey: 'key',
    bdstoken: 'tok',
    logid: 'log'
  }));
  assert.equal(transferUrl.pathname, '/share/transfer');
  assert.equal(transferUrl.searchParams.get('shareid'), '456');
  assert.equal(transferUrl.searchParams.get('from'), '123');
  assert.equal(transferUrl.searchParams.get('sekey'), 'key');
  assert.equal(transferUrl.searchParams.get('ondup'), 'newcopy');
  assert.equal(transferUrl.searchParams.get('async'), '1');
  const transferBody = new URLSearchParams(core.buildBaiduTransferBody({ fid: '789', path: '/DiskDownloader_Temp_1' }));
  assert.equal(transferBody.get('fsidlist'), '["789"]');
  assert.equal(transferBody.get('path'), '/DiskDownloader_Temp_1');

  const pcsUrl = new URL(core.buildBaiduPcsDownloadUrl('/DiskDownloader_Temp_1/视频.mp4'));
  assert.equal(pcsUrl.origin + pcsUrl.pathname, 'https://d.pcs.baidu.com/rest/2.0/pcs/file');
  assert.equal(pcsUrl.searchParams.get('method'), 'download');
  assert.equal(pcsUrl.searchParams.get('app_id'), '250528');
  assert.equal(pcsUrl.searchParams.get('path'), '/DiskDownloader_Temp_1/视频.mp4');
});

test('Baidu tplconfig URL carries 1-prefixed surl', () => {
  const url = new URL(core.buildBaiduTplConfigUrl({ surl: 'abc', bdstoken: 'tok', logid: 'log' }));
  assert.equal(url.pathname, '/share/tplconfig');
  assert.equal(url.searchParams.get('surl'), '1abc');
  assert.equal(url.searchParams.get('fields'), 'sign,timestamp');
  assert.equal(url.searchParams.get('view_mode'), '1');
});

test('Baidu tplconfig URL keeps a non-1 shareCode prefix', () => {
  const url = new URL(core.buildBaiduTplConfigUrl({ surl: 'demoShareCode123', shareCode: '5demoShareCode123' }));
  assert.equal(url.pathname, '/share/tplconfig');
  assert.equal(url.searchParams.get('surl'), '5demoShareCode123');
});

test('parseBaiduDownloadResponse supports list, dlink_list and top-level dlink', () => {
  const listed = core.parseBaiduDownloadResponse({
    errno: 0,
    list: [{ dlink: 'https://d.pcs.baidu.com/file/a?x=1', server_filename: 'a.bin', size: 12 }]
  });
  assert.deepEqual(listed, {
    url: 'https://d.pcs.baidu.com/file/a?x=1',
    name: 'a.bin',
    size: 12
  });

  const listedNew = core.parseBaiduDownloadResponse({
    errno: 0,
    dlink_list: [{ dlink: 'https://d.pcs.baidu.com/file/b', server_filename: 'b.bin' }]
  });
  assert.equal(listedNew.url, 'https://d.pcs.baidu.com/file/b');

  const topLevel = core.parseBaiduDownloadResponse({ errno: 0, dlink: '//d.pcs.baidu.com/file/c' });
  assert.equal(topLevel.url, 'https://d.pcs.baidu.com/file/c');
});

test('Baidu large-file and errno responses become actionable errors', () => {
  assert.throws(
    () => core.parseBaiduDownloadResponse({ errno: 0, list: 'too-large' }),
    (error) => error instanceof core.AppError && error.code === 'too-large' && /保存到网盘/.test(error.message)
  );
  assert.throws(
    () => core.parseBaiduDownloadResponse({ errno: 118, show_msg: '违规操作，无法下载' }),
    (error) => error instanceof core.AppError && error.code === '118' && /下载权限/.test(error.message)
  );
});

test('Quark download response maps rows back to fids', () => {
  const map = core.parseQuarkDownloadResponse({
    code: 0,
    data: [
      { fid: 'f1', download_url: 'https://dl.example/f1', file_name: 'one.bin', size: 1 },
      { fid: 'f2', download_url: '//dl.example/f2', file_name: 'two.bin', size: 2 }
    ]
  });
  assert.equal(map.size, 2);
  assert.equal(map.get('f1').url, 'https://dl.example/f1');
  assert.equal(map.get('f2').url, 'https://dl.example/f2');
  assert.throws(
    () => core.parseQuarkDownloadResponse({ code: 31001, message: 'require login' }),
    (error) => error instanceof core.AppError && error.code === '31001'
  );
});

test('error mapping flags passcode and fatal conditions', () => {
  const needCode = core.makeBaiduError({ errno: 9019 });
  assert.equal(needCode.needPasscode, true);
  const captcha = core.makeBaiduError({ errno: -62 });
  assert.equal(captcha.needPasscode, true);
  assert.equal(captcha.fatal, true);
  const quarkNeed = core.makeQuarkError({ code: 41008 });
  assert.equal(quarkNeed.needPasscode, true);
  const quarkLogin = core.makeQuarkError({ code: 31001 }, 'download');
  assert.equal(quarkLogin.fatal, true);
});

test('cookie helpers strip attributes and de-duplicate names', () => {
  const header = core.cookiesToHeader([
    { name: 'a', value: '1', httpOnly: true },
    { name: 'b', value: '2' },
    { name: 'a', value: '3' }
  ]);
  assert.equal(header, 'a=1; b=2');
  assert.equal(core.getCookieValue(header, 'b'), '2');
  assert.equal(core.getCookieValue(header, 'missing'), '');
  assert.deepEqual(core.cookieHeaderToEntries('a=1; b=two=2'), [
    { name: 'a', value: '1' },
    { name: 'b', value: 'two=2' }
  ]);
  assert.equal(core.mergeCookieHeaders('BAIDUID=1', 'BDUSS=x; BAIDUID=2'), 'BAIDUID=1; BDUSS=x');
  assert.equal(core.ensureBaiduSessionCookie('BAIDUID=1; BDUSS_BFESS=session'), 'BAIDUID=1; BDUSS_BFESS=session; BDUSS=session');
  assert.equal(core.hasRequiredSessionCookie('baidu', 'BDUSS_BFESS=session'), true);
  assert.equal(core.hasRequiredSessionCookie('baidu', 'BAIDUID=1'), false);
});

test('buildDownloadHeaders uses Quark client UA and keeps Cookie/Referer', () => {
  const headers = core.buildDownloadHeaders('quark', {
    cookie: 'a=1',
    referer: 'https://pan.quark.cn/',
    userAgent: 'browser'
  });
  assert.equal(headers['User-Agent'], core.QUARK_CLIENT_UA);
  assert.equal(headers.Referer, 'https://pan.quark.cn/');
  assert.equal(headers.Cookie, 'a=1');

  const baiduHeaders = core.buildDownloadHeaders('baidu', {
    cookie: 'BDUSS=x',
    referer: 'https://pan.baidu.com/s/abc',
    userAgent: 'Mozilla/5.0 Test'
  });
  assert.equal(baiduHeaders['User-Agent'], 'Mozilla/5.0 Test');
  assert.equal(baiduHeaders.Cookie, 'BDUSS=x');
});

test('Baidu sekey is URL-decoded once, with malformed input left intact', () => {
  assert.equal(core.decodeSekey('abc%2Bdef%2Fghi%3D'), 'abc+def/ghi=');
  assert.equal(core.decodeSekey('abc+def/ghi='), 'abc+def/ghi=');
  assert.equal(core.decodeSekey('bad%'), 'bad%');
  assert.equal(core.decodeSekey(''), '');
});

test('Baidu logid is base64 of BAIDUID', () => {
  const header = 'BAIDUID=ABC123:FG=1; BDUSS=x';
  assert.equal(core.buildBaiduLogId(header), Buffer.from('ABC123:FG=1').toString('base64'));
  assert.equal(core.buildBaiduLogId('BDUSS=x'), '');
});

test('file name sanitizing and unique name generation', () => {
  assert.equal(core.sanitizeFileName('a/b:c*?.txt'), 'a_b_c__.txt');
  assert.equal(core.sanitizeFileName('CON.txt'), '_CON.txt');
  assert.equal(core.sanitizeFileName('...'), 'download');
  assert.equal(core.sanitizeFileName('  '), 'download');
  assert.deepEqual(core.makeUniqueNames(['a.txt', 'a.txt', 'A.TXT', 'b']), ['a.txt', 'a (2).txt', 'A (3).TXT', 'b']);
  assert.equal(core.appendCounter('archive.tar.gz', 2), 'archive.tar (2).gz');
});

test('cURL and aria2 commands quote shell content for both shells', () => {
  const entry = {
    url: "https://example.com/a'b?x=1&y=2",
    downloadName: "it's a file.mp4",
    headers: {
      'User-Agent': 'UA Test',
      Referer: 'https://pan.quark.cn/',
      Cookie: "a=1; b=2"
    }
  };
  const posixCurl = core.buildCurlCommand(entry, 'posix');
  assert.match(posixCurl, /^curl /);
  assert.match(posixCurl, /--header 'Cookie: a=1; b=2'/);
  assert.match(posixCurl, /'it'\\''s a file\.mp4'/);

  const powershellCurl = core.buildCurlCommand(entry, 'powershell');
  assert.match(powershellCurl, /^curl\.exe /);
  assert.match(powershellCurl, /'it''s a file\.mp4'/);

  const aria = core.buildAria2Command(entry, 'posix');
  assert.match(aria, /^aria2c /);
  assert.match(aria, /--continue=true/);
  assert.match(aria, /--header='Cookie: a=1; b=2'/);
  assert.match(aria, /--out='it'\\''s a file\.mp4'/);
  assert.equal(core.resolveShell('auto', 'Mozilla/5.0 (Windows NT 10.0)'), 'powershell');
  assert.equal(core.resolveShell('auto', 'Mozilla/5.0 (X11; Linux x86_64)'), 'posix');
});

test('registry builds tree, totals, render order and selection', () => {
  const registry = core.createRegistry();
  const root = registry.add({ fid: 'd1', name: '目录', isDir: true });
  const fileA = registry.add({ fid: 'f1', parentId: 'd1', name: 'A.txt', size: 10 });
  const sub = registry.add({ fid: 'd2', parentId: 'd1', name: '子目录', isDir: true });
  const fileB = registry.add({ fid: 'f2', parentId: 'd2', name: 'B.txt', size: 20 });
  const rootFile = registry.add({ fid: 'f3', name: 'C.txt', size: 5 });
  const tree = registry.finish();

  assert.equal(tree.fileCount, 3);
  assert.equal(tree.totalSize, 35);
  assert.equal(tree.nodes.get('d1').totalSize, 30);
  assert.equal(tree.nodes.get('d1').leafCount, 2);
  assert.equal(tree.nodes.get('d1').relPath, '目录');
  assert.equal(tree.nodes.get('f2').relPath, '目录/子目录/B.txt');

  assert.equal(root.leafCount, 2);
  assert.equal(fileA.leafCount, 1);
  assert.equal(fileB.leafCount, 1);
  assert.equal(rootFile.leafCount, 1);
  assert.equal(sub.leafCount, 1);

  assert.deepEqual(tree.fileNodes.map((node) => node.id), ['f1', 'f2', 'f3']);
  const renderOrder = core.getRenderOrder({ nodes: tree.nodes, roots: tree.roots });
  assert.deepEqual(renderOrder.map((entry) => entry.node.id), ['d1', 'f1', 'd2', 'f2', 'f3']);
  assert.deepEqual(renderOrder.map((entry) => entry.hidden), [false, false, false, true, false]);

  core.setFolderSelection(tree.nodes, 'd1', true);
  assert.deepEqual(core.computeSelection(tree.nodes, tree.roots), { selectedCount: 2, selectedSize: 30 });
  assert.deepEqual(core.getLeafDescendantIds(tree.nodes, 'd1'), ['f1', 'f2']);

  core.setFolderSelection(tree.nodes, 'd1', false);
  fileB.selected = true;
  assert.deepEqual(core.computeSelection(tree.nodes, tree.roots), { selectedCount: 1, selectedSize: 20 });

  const stateTotals = core.computeSelectionStates(tree.nodes, tree.roots);
  assert.deepEqual(stateTotals, { selectedCount: 1, selectedSize: 20 });
  assert.equal(tree.nodes.get('d1')._leafCount, 2);
  assert.equal(tree.nodes.get('d1')._selectedCount, 1);
  assert.equal(tree.nodes.get('d2')._selectedCount, 1);
  assert.equal(tree.nodes.get('f1')._selectedCount, 0);
});

test('registry tolerates duplicate fids and folder flags', () => {
  const registry = core.createRegistry();
  assert.ok(core.isFolderItem({ file_type: 0 }));
  assert.ok(core.isFolderItem({ dir: true }));
  assert.ok(core.isFolderItem({ isdir: '1' }));
  assert.equal(core.isFileItem({ file_type: 1 }), true);
  assert.equal(core.isFileItem({ file_type: 0 }), false);

  const first = registry.add({ fid: 'x', name: 'x', isDir: false });
  const second = registry.add({ fid: 'x', name: 'x-again', isDir: true });
  assert.equal(first, second);
  const tree = registry.finish();
  assert.equal(tree.fileCount, 1);
  assert.equal(tree.roots.length, 1);
});

test('formatBytes produces readable sizes', () => {
  assert.equal(core.formatBytes(0), '0 B');
  assert.equal(core.formatBytes(1024), '1.00 KB');
  assert.equal(core.formatBytes(1024 * 1024 * 15), '15.0 MB');
  assert.equal(core.formatBytes(1024 ** 4 * 2), '2.00 TB');
  assert.equal(core.formatBytes(-1), '未知大小');
});

test('file icon kinds follow archive, executable, document and fallback types', () => {
  assert.equal(core.getFileIconKind('Guitarpro8.1.5 Build 31.zip'), 'archive');
  assert.equal(core.getFileIconKind('setup.part1.rar'), 'archive');
  assert.equal(core.getFileIconKind('guitar-pro-8-setup.exe'), 'executable');
  assert.equal(core.getFileIconKind('manual.docx'), 'document');
  assert.equal(core.getFileIconKind('notes.txt'), 'document');
  assert.equal(core.getFileIconKind('report.xlsx'), 'spreadsheet');
  assert.equal(core.getFileIconKind('slides.pptx'), 'presentation');
  assert.equal(core.getFileIconKind('cover.png'), 'image');
  assert.equal(core.getFileIconKind('clip.mp4'), 'video');
  assert.equal(core.getFileIconKind('song.mp3'), 'audio');
  assert.equal(core.getFileIconKind('src/main.cpp'), 'code');
  assert.equal(core.getFileIconKind('app.py'), 'code');
  assert.equal(core.getFileIconKind('setup.bat'), 'code');
  assert.equal(core.getFileIconKind('build.ps1'), 'code');
  assert.equal(core.getFileIconKind('data/raw.dat'), 'file');
  assert.equal(core.getFileIconKind('README'), 'document');
});

test('archive names recover GB18030 bytes after UTF-8 replacement characters', () => {
  const gbk = Uint8Array.from([71, 117, 105, 116, 97, 114, 80, 114, 111, 176, 178, 215, 176, 203, 181, 195, 247, 46, 116, 120, 116]);
  const garbled = new TextDecoder('utf-8').decode(gbk);
  assert.match(garbled, /\uFFFD/);
  assert.equal(core.decodeArchiveNameBytes(gbk), 'GuitarPro安装说明.txt');
  assert.equal(core.decodeArchiveNameBytes(Buffer.from('docs/hello.txt', 'utf8')), 'docs/hello.txt');
  assert.equal(core.recoverPreviewEntryName(garbled, gbk), 'GuitarPro安装说明.txt');
  assert.equal(core.recoverPreviewEntryName('Crack UZ1', Buffer.from('Crack UZ1')), 'Crack UZ1');
});

test('Gopeed task keeps the download URL and required headers', () => {
  assert.equal(core.normalizeGopeedBase('http://127.0.0.1:9999/api/v1/tasks'), 'http://127.0.0.1:9999');
  assert.equal(core.normalizeGopeedBase('127.0.0.1:9999'), '');
  const task = core.buildGopeedTask({
    url: 'https://d.pcs.baidu.com/rest/2.0/pcs/file?method=download&path=%2Fvideo.mp4',
    name: '视频.mp4',
    headers: {
      'User-Agent': 'pan.baidu.com',
      Referer: 'https://pan.baidu.com/disk/home',
      Cookie: 'BDUSS=bduss-test',
      Empty: ''
    }
  });
  assert.equal(task.req.url.includes('/rest/2.0/pcs/file'), true);
  assert.equal(task.req.extra.method, 'GET');
  assert.equal(task.req.extra.header['User-Agent'], 'pan.baidu.com');
  assert.equal(task.req.extra.header.Referer, 'https://pan.baidu.com/disk/home');
  assert.equal(task.req.extra.header.Cookie, 'BDUSS=bduss-test');
  assert.equal(task.req.extra.header.Empty, undefined);
  assert.equal(task.opts.name, '视频.mp4');
  assert.equal(core.buildGopeedApiUrl('http://127.0.0.1:9999/'), 'http://127.0.0.1:9999/api/v1/tasks');
  assert.match(core.buildGopeedUri(task), /^gopeed:\/\/\/create\?params=/);
  assert.equal(
    core.baiduUrlNeedsClientDownload('https://d.pcs.baidu.com/rest/2.0/pcs/file?method=download&app_id=250528&path=%2Fa'),
    true
  );
  assert.equal(core.baiduUrlNeedsClientDownload('https://d.pcs.baidu.com/file/mock/a'), false);
});

test('Tampermonkey settings URL matches the browser extension ID and scheme', () => {
  const chromeUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/144.0.0.0 Safari/537.36';
  const edgeUa = chromeUa + ' Edg/144.0.0.0';
  assert.equal(
    core.tampermonkeySettingsUrl(chromeUa, ''),
    'chrome-extension://dhdgffkkebhmkfjojejmpbldmpobfkfo/options.html#nav=settings'
  );
  assert.equal(
    core.tampermonkeySettingsUrl(edgeUa, ''),
    'extension://iikmkjmpaadaobahmlepeloendndfphd/options.html#nav=settings'
  );
  assert.equal(
    core.tampermonkeySettingsUrl(edgeUa, 'fcmfnpggmnlmfebfghbfnillijihnkoh'),
    'extension://fcmfnpggmnlmfebfghbfnillijihnkoh/options.html#nav=settings'
  );
  assert.equal(
    core.tampermonkeySettingsUrl(chromeUa, 'not-an-extension-id'),
    'chrome-extension://dhdgffkkebhmkfjojejmpbldmpobfkfo/options.html#nav=settings'
  );
});
