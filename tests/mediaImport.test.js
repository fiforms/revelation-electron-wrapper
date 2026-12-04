// Core media import (formerly the Add Media plugin): lib/mediaImport.js, lib/pdfImport.js,
// lib/popplerResolver.js, lib/mediaApiRoutes.js, lib/dialogWindow.js URL building, and the config migration
// that retires the plugin. Nothing here runs Poppler or LibreOffice or opens a window.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { installElectronStub } = require('./helpers/electron-stub');
const { tmpDir } = require('./helpers/paths');

installElectronStub();

const {
  importVisualMedia, importAudioFiles, importDropped, listUnlinkedMedia, slideMarkdownFor, mediaKindOf
} = require('../lib/mediaImport');
const pdfImport = require('../lib/pdfImport');
const { resolvePopplerTools, providedPopplerPaths } = require('../lib/popplerResolver');
const mediaApiRoutes = require('../lib/mediaApiRoutes');
const { buildDialogURL } = require('../lib/dialogWindow');
const { migrateAddMediaPlugin } = require('../lib/configManager');

const quiet = { log() {}, warn() {}, error() {} };

// presentationsDir/demo/presentation.md plus an outside folder of source files.
function fixture() {
  const root = tmpDir();
  const presentationsDir = path.join(root, 'presentations');
  const pres = path.join(presentationsDir, 'demo');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(pres, { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(pres, 'presentation.md'), '---\ntitle: t\n---\n# t\n');
  const AppContext = { ...quiet, config: { presentationsDir } };
  const source = (name, body = 'x') => {
    const p = path.join(outside, name);
    fs.writeFileSync(p, body);
    return p;
  };
  return { root, presentationsDir, pres, outside, AppContext, source, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('unlinked media: <>-wrapped links count as linked; malformed % does not throw; fit tag; nothing written', () => {
  const f = fixture();
  try {
    for (const name of ['my pic.png', 'a.png', 'b.jpg', 'c.mkv', 'd.mov', 'song.mp3', 'notes.txt']) {
      fs.writeFileSync(path.join(f.pres, name), 'x');
    }
    const md = '# t\n\n![](<my pic.png>)\n\n![](100%.png)\n';
    fs.writeFileSync(path.join(f.pres, 'presentation.md'), md);
    const res = listUnlinkedMedia(f.AppContext, { slug: 'demo', mdFile: 'presentation.md', tagType: 'fit' });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.count, 4); // a.png b.jpg c.mkv d.mov; audio and text are not slide media
    assert.match(res.markdown, /!\[fit\]\(a\.png\)/);
    assert.doesNotMatch(res.markdown, /my pic/);
    assert.strictEqual(fs.readFileSync(path.join(f.pres, 'presentation.md'), 'utf8'), md, 'the file is not modified');
  } finally {
    f.cleanup();
  }
});

test('unlinked media: the builder text, when given, decides what is linked (unsaved edits count)', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.pres, 'a.png'), 'x');
    const res = listUnlinkedMedia(f.AppContext, { slug: 'demo', markdown: '![](a.png)' });
    assert.strictEqual(res.count, 0);
  } finally {
    f.cleanup();
  }
});

test('slideMarkdownFor: one table for every placement', () => {
  assert.strictEqual(slideMarkdownFor('normal', 'a.png'), '\n\n![](a.png)\n\n---\n\n');
  assert.match(slideMarkdownFor('fit', 'a.png'), /!\[fit\]\(a\.png\)/);
  assert.match(slideMarkdownFor('fill', 'a.png'), /!\[fill\]\(a\.png\)/);
  assert.match(slideMarkdownFor('background', 'a.png'), /!\[background\]\(a\.png\)/);
  assert.match(slideMarkdownFor('backgroundnoloop', 'a.mp4'), /!\[background:noloop\]\(a\.mp4\)/);
  assert.match(slideMarkdownFor('bogus', 'a.png'), /!\[\]\(a\.png\)/);
});

test('importVisualMedia: up to three files go next to the markdown, unique names, spaces wrapped in <>', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.pres, 'a.png'), 'existing');
    const res = importVisualMedia(f.AppContext, {
      slug: 'demo', tagType: 'fit', filePaths: [f.source('a.png', 'new'), f.source('my pic.jpg')]
    });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.folder, '');
    assert.deepStrictEqual(res.imported.map((i) => i.filename), ['a-1.png', 'my pic.jpg']);
    assert.strictEqual(fs.readFileSync(path.join(f.pres, 'a.png'), 'utf8'), 'existing', 'never overwrites');
    assert.strictEqual(res.imported[1].encoded, '<my pic.jpg>');
    assert.match(res.markdown, /!\[fit\]\(<my pic\.jpg>\)/);
  } finally {
    f.cleanup();
  }
});

test('importVisualMedia: more than three files go into a new image_import_NN folder; files already inside are referenced', () => {
  const f = fixture();
  try {
    fs.mkdirSync(path.join(f.pres, 'image_import_01'));
    fs.mkdirSync(path.join(f.pres, 'pics'));
    fs.writeFileSync(path.join(f.pres, 'pics', 'in.png'), 'x');
    const filePaths = ['1.png', '2.png', '3.png', '4.mp4'].map((n) => f.source(n));
    filePaths.push(path.join(f.pres, 'pics', 'in.png'));
    const res = importVisualMedia(f.AppContext, { slug: 'demo', filePaths });
    assert.strictEqual(res.folder, 'image_import_02');
    assert.ok(fs.existsSync(path.join(f.pres, 'image_import_02', '4.mp4')));
    const inside = res.imported.find((i) => i.filename === 'in.png');
    assert.strictEqual(inside.relPath, 'pics/in.png');
    assert.strictEqual(res.imported.find((i) => i.filename === '4.mp4').kind, 'video');
  } finally {
    f.cleanup();
  }
});

test('importDropped: sorts audio, images and video; uploads keep only a plain basename', () => {
  const f = fixture();
  try {
    const res = importDropped(f.AppContext, {
      slug: 'demo',
      filePaths: [f.source('song.mp3'), f.source('clip.webm'), f.source('readme.txt')],
      uploads: [{ name: '../../evil.png', dataBase64: Buffer.from('png').toString('base64') }]
    });
    assert.strictEqual(res.success, true, res.error);
    assert.deepStrictEqual(res.imported.map((i) => [i.kind, i.filename]), [
      ['audio', 'song.mp3'], ['video', 'clip.webm'], ['image', 'evil.png']
    ]);
    assert.ok(fs.existsSync(path.join(f.pres, 'evil.png')));
    assert.ok(!fs.existsSync(path.join(f.root, 'evil.png')));
    assert.strictEqual(res.imported[0].encoded, 'song.mp3', 'audio macros take the plain path');
  } finally {
    f.cleanup();
  }
});

test('importAudioFiles: a colon in the name is refused (it would break :audio:play:<file>:)', () => {
  const f = fixture();
  try {
    const res = importAudioFiles(f.AppContext, {
      slug: 'demo', uploads: [{ name: 'track:1.mp3', dataBase64: 'eA==' }]
    });
    assert.strictEqual(res.success, false);
    assert.match(res.error, /colon/);
  } finally {
    f.cleanup();
  }
});

test('mediaKindOf: .webm is video; audio and images recognised; other types null', () => {
  assert.strictEqual(mediaKindOf('x.WEBM'), 'video');
  assert.strictEqual(mediaKindOf('x.flac'), 'audio');
  assert.strictEqual(mediaKindOf('x.avif'), 'image');
  assert.strictEqual(mediaKindOf('x.svg'), null);
});

test('imports refuse slugs outside the presentations folder and the read-only opened .revel copy', () => {
  const f = fixture();
  try {
    assert.throws(() => listUnlinkedMedia(f.AppContext, { slug: '../outside' }));
    assert.throws(() => importVisualMedia(f.AppContext, { slug: 'demo', mdFile: '../../x.md', filePaths: [] }));
    fs.mkdirSync(path.join(f.presentationsDir, '_current_open'));
    fs.writeFileSync(path.join(f.presentationsDir, '_current_open', 'presentation.md'), '# t\n');
    assert.throws(() => importVisualMedia(f.AppContext, { slug: '_current_open', filePaths: [f.source('a.png')] }), /read-only/);
    assert.ok(!fs.existsSync(path.join(f.presentationsDir, '_current_open', 'a.png')));
  } finally {
    f.cleanup();
  }
});

test('pdfImport: folder names from the renderer must be plain names', async () => {
  const f = fixture();
  try {
    assert.strictEqual(pdfImport.isValidFolderName('pdf_import_01'), true);
    for (const bad of ['../x', 'a/b', '', '.', 'a b']) assert.strictEqual(pdfImport.isValidFolderName(bad), false, bad);
    assert.deepStrictEqual(pdfImport.pdfFolderExists(f.AppContext, { slug: 'demo', folderName: '../outside' }), { exists: true });
    const res = await pdfImport.importPdfFile(f.AppContext, { slug: 'demo', pdfPath: '/x.pdf', folderName: '../escape' });
    assert.strictEqual(res.success, false);
    assert.match(res.error, /Folder name/);
    assert.ok(!fs.existsSync(path.join(f.presentationsDir, 'escape')));
    assert.deepStrictEqual(pdfImport.nextPdfFolderName(f.AppContext, { slug: 'demo' }), { success: true, folderName: 'pdf_import_01' });
  } finally {
    f.cleanup();
  }
});

test('pdfImport.parsePdfPageSize: pts, inches and mm', () => {
  assert.deepStrictEqual(pdfImport.parsePdfPageSize('Page size:      720 x 540 pts'), { widthPts: 720, heightPts: 540 });
  assert.deepStrictEqual(pdfImport.parsePdfPageSize('Page    1 size: 10 x 7.5 in'), { widthPts: 720, heightPts: 540 });
  assert.strictEqual(Math.round(pdfImport.parsePdfPageSize('Page size: 254 x 190.5 mm').widthPts), 720);
  assert.strictEqual(pdfImport.parsePdfPageSize('nothing'), null);
});

test('popplerResolver: Settings path, then plugin providers, then the legacy addmedia entry', async () => {
  const providers = new Map([['popplerpdf', () => ({ pdftoppmPath: '/bundled/pdftoppm', pdfinfoPath: '/bundled/pdfinfo' })]]);
  const legacy = { addmedia: { pdftoppmPath: '/legacy/pdftoppm', pdfinfoPath: '/legacy/pdfinfo' } };

  let tools = await resolvePopplerTools({ config: { pdftoppmPath: '/mine/pdftoppm', pluginConfigs: legacy }, pdfToolPathProviders: providers });
  assert.deepStrictEqual(tools, { pdftoppmPath: '/mine/pdftoppm', pdfinfoPath: '/bundled/pdfinfo' });

  tools = await resolvePopplerTools({ config: { pluginConfigs: legacy }, pdfToolPathProviders: new Map() });
  assert.deepStrictEqual(tools, { pdftoppmPath: '/legacy/pdftoppm', pdfinfoPath: '/legacy/pdfinfo' });

  const failing = new Map([['broken', () => { throw new Error('boom'); }]]);
  assert.deepStrictEqual(providedPopplerPaths({ ...quiet, config: {}, pdfToolPathProviders: failing }), {});
});

test('config migration: addmedia leaves the plugin list; a typed Poppler path moves to the core keys', () => {
  const typed = { plugins: ['addmedia', 'bibletext'], pluginConfigs: { addmedia: { pdftoppmPath: '/opt/poppler/pdftoppm', pdfinfoPath: '' } } };
  assert.strictEqual(migrateAddMediaPlugin(typed), true);
  assert.deepStrictEqual(typed.plugins, ['bibletext']);
  assert.strictEqual(typed.pdftoppmPath, '/opt/poppler/pdftoppm');
  assert.strictEqual(typed.pluginConfigs.addmedia, undefined);

  // Written by an older popplerpdf build: left for lib/popplerResolver.js, not copied to the core keys.
  const bundled = { plugins: [], pluginConfigs: { addmedia: { pdftoppmPath: 'C:\\app\\plugins\\popplerpdf\\poppler-26\\pdftoppm.exe' } } };
  assert.strictEqual(migrateAddMediaPlugin(bundled), false);
  assert.strictEqual(bundled.pdftoppmPath, undefined);
  assert.ok(bundled.pluginConfigs.addmedia);

  // A path already set in Settings wins.
  const both = { pdftoppmPath: '/settings/pdftoppm', pluginConfigs: { addmedia: { pdftoppmPath: '/old/pdftoppm' } } };
  migrateAddMediaPlugin(both);
  assert.strictEqual(both.pdftoppmPath, '/settings/pdftoppm');

  assert.strictEqual(migrateAddMediaPlugin({ plugins: ['bibletext'], pluginConfigs: {} }), false);
});

test('mediaApiRoutes: /api/media/* and the /api/addmedia/* aliases; deterministic tag; filename confined', async () => {
  const f = fixture();
  try {
    const mediaDir = path.join(f.presentationsDir, '_media');
    fs.mkdirSync(mediaDir);
    const meta = { filename: 'ab12cd34.mp4', original_filename: 'Sunset Beach.mp4', title: 'Sunset', mediatype: 'video', description: '', keywords: 'sea' };
    fs.writeFileSync(path.join(mediaDir, 'ab12cd34.mp4.json'), JSON.stringify(meta));
    const routes = {};
    mediaApiRoutes.register(routes, f.AppContext);
    assert.strictEqual(routes['GET /api/media/search'], routes['GET /api/addmedia/search']);
    assert.strictEqual(routes['GET /api/media/item'], routes['GET /api/addmedia/item']);

    const hits = await routes['GET /api/media/search'](new URLSearchParams('query=SEA'));
    assert.deepStrictEqual(hits.map((h) => h.filename), ['ab12cd34.mp4']);

    assert.strictEqual(mediaApiRoutes.mediaTagFor(meta), 'sunset1234');
    const entry = mediaApiRoutes.mediaFrontMatterEntry(meta);
    assert.ok(!('description' in entry), 'blank optional fields are left out');

    await assert.rejects(routes['GET /api/media/item'](new URLSearchParams('filename=../secret'), {}), (err) => err.status === 400);
    let written = '';
    await routes['GET /api/media/item'](new URLSearchParams('filename=ab12cd34.mp4'), { writeHead() {}, end(b) { written = String(b); } });
    assert.match(written, /^sunset1234:\n/);
  } finally {
    f.cleanup();
  }
});

test('dialogWindow.buildDialogURL: plugin pages and admin paths on the local server; empty query values skipped', () => {
  const ctx = { hostURL: 'localhost', config: { key: 'k1', viteServerPort: 8000, httpsEnabled: false } };
  assert.strictEqual(
    buildDialogURL(ctx, { plugin: 'bibletext', page: 'search.html', query: { slug: 'a b', md: '', returnKey: undefined } }),
    'http://localhost:8000/plugins_k1/bibletext/search.html?slug=a+b'
  );
  assert.strictEqual(
    buildDialogURL(ctx, { path: '/admin/media-import/bulk-pdf.html', query: { slug: 's' } }),
    'http://localhost:8000/admin/media-import/bulk-pdf.html?slug=s'
  );
});
