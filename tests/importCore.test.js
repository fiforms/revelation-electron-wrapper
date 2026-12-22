// lib/importCore.js: the Electron-free .revel/.zip import pipeline shared by the desktop and the
// Android app, run end to end against real archives (no Electron stub: it must not need one).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeZipFile } = require('../lib/zipWriter');
const importCore = require('../lib/importCore');
const { tmpDir } = require('./helpers/paths');

const quiet = { log() {}, warn() {} };
const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');

function library() {
  const presentationsDir = tmpDir();
  const mediaDir = path.join(presentationsDir, '_media');
  fs.mkdirSync(mediaDir);
  return { presentationsDir, mediaDir };
}

async function makeRevel(entries) {
  const zipPath = path.join(tmpDir(), 'Sunday Deck.revel');
  await writeZipFile(zipPath, (zip) => { for (const [name, content] of entries) zip.append(content, { name }); });
  return zipPath;
}

const deck = '---\ntitle: Sunday\nmedia:\n  bg: { filename: bg.png }\n---\n\n# Hello\n';

test('a .revel import extracts the deck, moves bundled media to the library and drops what is not allowed', async () => {
  const { presentationsDir, mediaDir } = library();
  const zipPath = await makeRevel([
    ['presentation.md', deck],
    ['index.html', '<html>offline wrapper</html>'],
    ['script.js', 'alert(1)'],
    ['_resources/_media/bg.png', 'PNGDATA'],
    ['_resources/_media/bg.png.json', JSON.stringify({ filename: 'bg.png', title: 'Background' })],
    ['manifest.json', JSON.stringify({ files: [{ filename: 'presentation.md', size: Buffer.byteLength(deck), sha1: sha1(deck) }] })]
  ]);
  const destPath = importCore.uniquePresentationDestPath(presentationsDir, 'sunday-deck');
  let asked = false;

  const result = await importCore.extractZipPresentation({
    zipPath, destPath, mediaDir, appVersion: '1.0.0', log: quiet,
    hooks: { confirmValidation: async () => { asked = true; return true; } }
  });

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.slug, 'sunday-deck');
  assert.strictEqual(asked, false, 'a matching manifest needs no confirmation');
  assert.deepStrictEqual(result.validation, { passed: true, checked: 1, errors: [] });
  assert.deepStrictEqual(result.skipped.map((s) => s.name).sort(), ['index.html', 'script.js'],
    'script-capable files are prohibited content');
  assert.deepStrictEqual(fs.readdirSync(destPath).sort(), ['manifest.json', 'presentation.md'],
    '_resources is removed once its media is in the library');
  assert.deepStrictEqual(fs.readdirSync(mediaDir).sort(), ['bg.png', 'bg.png.json']);
  assert.deepStrictEqual(result.media, { missingCount: 0, downloadedCount: 0, largeDownloaded: 0, skipped: false });
});

test('a manifest mismatch asks first, and declining removes the half-imported folder', async () => {
  const { presentationsDir, mediaDir } = library();
  const zipPath = await makeRevel([
    ['presentation.md', deck],
    ['manifest.json', JSON.stringify({ files: [{ filename: 'presentation.md', sha1: sha1('something else') }] })]
  ]);
  const destPath = importCore.uniquePresentationDestPath(presentationsDir, 'deck');
  let seen = null;

  const result = await importCore.extractZipPresentation({
    zipPath, destPath, mediaDir, log: quiet,
    hooks: { confirmValidation: async (errors, checked, context) => { seen = { errors, checked, context }; return false; } }
  });

  assert.deepStrictEqual(result, { success: false, canceled: true, error: 'Import cancelled: validation failed.' });
  assert.strictEqual(seen.context, 'ZIP extraction');
  assert.strictEqual(seen.checked, 1);
  assert.match(seen.errors[0].issue, /SHA1 mismatch/);
  assert.strictEqual(fs.existsSync(destPath), false);
});

test('missing media is not downloaded unless the confirm hook agrees and a downloader is given', async () => {
  const { presentationsDir, mediaDir } = library();
  const remote = '---\nmedia:\n  bg: { filename: far.png, url_direct: "https://example.invalid/far.png" }\n---\n';
  const zipPath = await makeRevel([['presentation.md', remote]]);
  const destPath = importCore.uniquePresentationDestPath(presentationsDir, 'remote');
  let offered = 0;

  const result = await importCore.extractZipPresentation({
    zipPath, destPath, mediaDir, log: quiet,
    hooks: { confirmMediaDownload: async (count) => { offered = count; return false; } }
  });

  assert.strictEqual(offered, 1);
  assert.deepStrictEqual(result.media, { missingCount: 1, downloadedCount: 0, largeDownloaded: 0, skipped: true });
  assert.deepStrictEqual(fs.readdirSync(mediaDir), []);
});

test('downloaded media without a thumbnail maker gets a sidecar that names no thumbnail', async () => {
  const { presentationsDir, mediaDir } = library();
  const folder = path.join(presentationsDir, 'deck');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'presentation.md'),
    '---\nmedia:\n  bg: { filename: far.png, title: Far, url_direct: "https://example.invalid/far.png" }\n---\n');
  const staged = path.join(tmpDir(), 'download.png');

  const result = await importCore.importMissingMedia(folder, mediaDir, {
    confirmMediaDownload: async () => true,
    downloadToTemp: async () => { fs.writeFileSync(staged, Buffer.from([0x89, 0x50, 0x4e, 0x47])); return staged; }
  }, quiet);

  assert.strictEqual(result.downloadedCount, 1);
  const sidecar = JSON.parse(fs.readFileSync(path.join(mediaDir, 'far.png.json'), 'utf8'));
  assert.strictEqual(sidecar.filename, 'far.png');
  assert.strictEqual(sidecar.title, 'Far');
  assert.strictEqual('thumbnail' in sidecar, false);
  assert.strictEqual(fs.existsSync(staged), false, 'the temp download is removed');
});

test('validateZipPath accepts only an existing .zip or .revel file', async () => {
  const zipPath = await makeRevel([['presentation.md', deck]]);
  assert.strictEqual(importCore.validateZipPath(zipPath), path.resolve(zipPath));
  const txt = path.join(tmpDir(), 'notes.txt');
  fs.writeFileSync(txt, 'x');
  assert.throws(() => importCore.validateZipPath(txt), /not a ZIP/);
  assert.throws(() => importCore.validateZipPath(path.join(tmpDir(), 'gone.revel')), /not found/);
});

// A stand-in for another REVELation server: /presentations_k/<slug>/ beside its library /presentations_k/_media/.
function serveFiles(files) {
  const http = require('http');
  const server = http.createServer((req, res) => {
    const body = files[decodeURIComponent(new URL(req.url, 'http://x').pathname)];
    if (body === undefined) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200); res.end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    server, base: `http://127.0.0.1:${server.address().port}`
  })));
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function downloader() {
  const { downloadToFile } = require('../lib/httpUtil');
  const dir = tmpDir();
  let n = 0;
  return async (url) => { const dest = path.join(dir, `d${n++}`); await downloadToFile(url, dest); return dest; };
}

test('importUrlMedia fills the library from the source library first, and asks only for other addresses', async () => {
  const { presentationsDir, mediaDir } = library();
  const destPath = path.join(presentationsDir, 'deck');
  fs.mkdirSync(path.join(destPath, '_resources', '_media'), { recursive: true });
  fs.writeFileSync(path.join(destPath, '_resources', '_media', 'bundled.png'), PNG);
  fs.writeFileSync(path.join(destPath, '_resources', '_media', 'bundled.png.json'), JSON.stringify({ filename: 'bundled.png' }));
  fs.writeFileSync(path.join(destPath, 'presentation.md'), [
    '---', 'media:',
    '  bundled: { filename: bundled.png }',
    '  bg: { filename: bg.png, title: From YAML }',
    '  plain: { filename: plain.png, title: Plain }',
    '  gone: { filename: gone.png }',
    '  far: { filename: far.png, url_direct: "https://example.invalid/far.png" }',
    '---', '', '# Hi', ''
  ].join('\n'));

  const { server, base } = await serveFiles({
    '/presentations_k/_media/bg.png': PNG,
    '/presentations_k/_media/bg.png.json': JSON.stringify({
      filename: 'bg.png', title: 'From library', thumbnail: 'bg.png.thumbnail.webp',
      large_variant: { filename: 'bg.large.png' }
    }),
    '/presentations_k/_media/bg.png.thumbnail.webp': 'RIFF....WEBP',
    '/presentations_k/_media/bg.large.png': PNG,
    // A sidecar for some other file, naming a thumbnail outside its own: neither is trusted.
    '/presentations_k/_media/plain.png': PNG,
    '/presentations_k/_media/plain.png.json': JSON.stringify({ filename: 'other.png', thumbnail: 'x.thumbnail.webp' })
  });
  let asked = null;
  try {
    const result = await importCore.importUrlMedia({
      destPath, mediaDir, log: quiet,
      baseUrl: `${base}/presentations_k/deck/`,
      hooks: { downloadToTemp: downloader(), confirmMediaDownload: async (count) => { asked = count; return false; } }
    });

    assert.deepStrictEqual(result, { missingCount: 4, downloadedCount: 2, largeDownloaded: 1, skipped: true });
    assert.strictEqual(asked, 1, 'only the third-party address needs a yes');
    assert.strictEqual(fs.existsSync(path.join(destPath, '_resources')), false);
    assert.deepStrictEqual(fs.readdirSync(mediaDir).sort(), [
      'bg.large.png', 'bg.png', 'bg.png.json', 'bg.png.thumbnail.webp',
      'bundled.png', 'bundled.png.json', 'plain.png', 'plain.png.json'
    ]);
    const bg = JSON.parse(fs.readFileSync(path.join(mediaDir, 'bg.png.json'), 'utf8'));
    assert.strictEqual(bg.title, 'From library', 'the source sidecar is kept');
    assert.strictEqual(bg.thumbnail, 'bg.png.thumbnail.webp');
    const plain = JSON.parse(fs.readFileSync(path.join(mediaDir, 'plain.png.json'), 'utf8'));
    assert.strictEqual(plain.filename, 'plain.png', 'a mismatched sidecar is rebuilt from the front matter');
    assert.strictEqual(plain.title, 'Plain');
    assert.strictEqual('thumbnail' in plain, false);
  } finally {
    server.close();
  }
});

test('importUrlMedia does not replace media the library already has', async () => {
  const { presentationsDir, mediaDir } = library();
  const destPath = path.join(presentationsDir, 'deck');
  fs.mkdirSync(destPath);
  fs.writeFileSync(path.join(mediaDir, 'bg.png'), 'MINE');
  fs.writeFileSync(path.join(destPath, 'presentation.md'), '---\nmedia:\n  bg: { filename: bg.png }\n---\n');
  let fetched = 0;

  const result = await importCore.importUrlMedia({
    destPath, mediaDir, log: quiet, baseUrl: 'http://127.0.0.1:9/presentations_k/deck/',
    hooks: { downloadToTemp: async () => { fetched += 1; throw new Error('should not download'); } }
  });

  assert.deepStrictEqual(result, { missingCount: 0, downloadedCount: 0, largeDownloaded: 0, skipped: false });
  assert.strictEqual(fetched, 0);
  assert.strictEqual(fs.readFileSync(path.join(mediaDir, 'bg.png'), 'utf8'), 'MINE');
});

// --- Same presentationId: update the copy already in the library -------------------------------

const PID = '0f8fad5b-d9cb-469f-a165-70867728950e';

function existingCopy(presentationsDir, slug, files) {
  const dir = path.join(presentationsDir, slug);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ presentationId: PID, files: [] }));
  return dir;
}

const entry = (filename, content) => ({ filename, size: Buffer.byteLength(content), sha1: sha1(content) });

test('a URL import of a presentation already in the library can update it, downloading only changed files', async () => {
  const { presentationsDir } = library();
  const dir = existingCopy(presentationsDir, 'my-deck', {
    'presentation.md': '# old', 'notes.md': 'same', 'gone.md': 'removed upstream'
  });
  const manifest = { presentationId: PID, files: [entry('presentation.md', '# new'), entry('notes.md', 'same'), { filename: 'manifest.json' }] };
  const requested = [];
  const http = require('http');
  const files = {
    '/p/deck/manifest.json': JSON.stringify(manifest), '/p/deck/presentation.md': '# new', '/p/deck/notes.md': 'same'
  };
  const server = http.createServer((req, res) => {
    requested.push(req.url);
    const body = files[req.url];
    if (body === undefined) { res.writeHead(404); res.end(); return; }
    res.writeHead(200); res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const progress = [];
  let offered = null;
  try {
    const result = await importCore.downloadUrlPresentation({
      url: `http://127.0.0.1:${server.address().port}/p/deck/`, presentationsDir, log: quiet,
      hooks: {
        chooseExisting: async ({ presentationId, matches }) => { offered = { presentationId, matches }; return { slug: 'my-deck' }; },
        onProgress: (p) => progress.push(p)
      }
    });
    assert.deepStrictEqual(offered, { presentationId: PID, matches: ['my-deck'] });
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.slug, 'my-deck', 'the folder keeps its name');
    assert.strictEqual(result.updated, true);
    assert.strictEqual(result.reused, 1);
    assert.ok(!requested.includes('/p/deck/notes.md'), 'an unchanged file is not downloaded');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'presentation.md'), 'utf8'), '# new');
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['manifest.json', 'notes.md', 'presentation.md'],
      'a file gone from the source is gone here too');
    assert.deepStrictEqual(fs.readdirSync(presentationsDir).sort(), ['_media', 'my-deck'], 'no staging folder is left');
    assert.deepStrictEqual(progress.map((p) => [p.phase, p.done, p.total]), [['files', 0, 3], ['files', 1, 3], ['files', 2, 3]]);
  } finally {
    server.close();
  }
});

test('a URL import can still make a separate copy, or be cancelled, when the presentation is already there', async () => {
  const { presentationsDir } = library();
  existingCopy(presentationsDir, 'my-deck', { 'presentation.md': '# old' });
  const { server, base } = await serveFiles({
    '/p/deck/manifest.json': JSON.stringify({ presentationId: PID, files: [entry('presentation.md', '# new')] }),
    '/p/deck/presentation.md': '# new'
  });
  try {
    const canceled = await importCore.downloadUrlPresentation({
      url: `${base}/p/deck/`, presentationsDir, log: quiet, hooks: { chooseExisting: async () => ({ canceled: true }) }
    });
    assert.strictEqual(canceled.canceled, true);
    assert.deepStrictEqual(fs.readdirSync(presentationsDir).sort(), ['_media', 'my-deck']);

    const copy = await importCore.downloadUrlPresentation({
      url: `${base}/p/deck/`, presentationsDir, log: quiet, hooks: { chooseExisting: async () => null }
    });
    assert.strictEqual(copy.success, true);
    assert.notStrictEqual(copy.slug, 'my-deck');
    assert.strictEqual(fs.readFileSync(path.join(presentationsDir, 'my-deck', 'presentation.md'), 'utf8'), '# old');
  } finally {
    server.close();
  }
});

test('a .revel of a presentation already in the library can replace it, keeping its folder name', async () => {
  const { presentationsDir, mediaDir } = library();
  const dir = existingCopy(presentationsDir, 'my-deck', { 'presentation.md': '# old', 'gone.md': 'x' });
  const zipPath = await makeRevel([
    ['presentation.md', '# new'],
    ['manifest.json', JSON.stringify({ presentationId: PID, files: [entry('presentation.md', '# new')] })]
  ]);
  const destPath = importCore.uniquePresentationDestPath(presentationsDir, 'sunday-deck');
  let matches = null;
  const result = await importCore.extractZipPresentation({
    zipPath, destPath, mediaDir, log: quiet,
    hooks: { chooseExisting: async (o) => { matches = o.matches; return { slug: 'my-deck' }; } }
  });
  assert.deepStrictEqual(matches, ['my-deck'], 'the incoming folder itself is not offered');
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.slug, 'my-deck');
  assert.strictEqual(result.updated, true);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['manifest.json', 'presentation.md']);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'presentation.md'), 'utf8'), '# new');
  assert.deepStrictEqual(fs.readdirSync(presentationsDir).sort(), ['_media', 'my-deck']);
});
