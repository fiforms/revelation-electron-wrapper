// plugins/bibletext Bible downloads: the USFM converter (usfm.js), the downloader (bibleDownloader.js) against a
// loopback server (manifest + hashes, hostile names, the NET zip), loading from two folders (localbiblemanager.js)
// and the first-run state (lib/firstRunBibles.js). No network; nothing here opens a window.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { newZipArchive } = require('../lib/zipWriter');
const { installElectronStub } = require('./helpers/electron-stub');

installElectronStub();

// localbiblemanager.js logs emoji progress lines. Left on, they intermittently trip the node:test runner's stdout
// parsing ("Unable to deserialize cloned data"), so keep them out of this test process.
console.log = () => {};

const { BOOKS, DEUTEROCANON, bookForUsfm, parseUsfmBook, buildZefaniaXml } = require('../plugins/bibletext/usfm');
const { SCHEMA_VERSION, runsToText, strongKey } = require('../plugins/bibletext/bibleSchema');
const { readUsfmZip } = require('../plugins/bibletext/usfmSource');
const bibleCache = require('../plugins/bibletext/bibleCache');
const readCache = (file) => bibleCache.readText(file);
const downloader = require('../plugins/bibletext/bibleDownloader');
const ebibleCatalog = require('../plugins/bibletext/ebibleCatalog');
const localBibles = require('../plugins/bibletext/localbiblemanager');
const firstRunBibles = require('../lib/firstRunBibles');

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `revelation-${prefix}-`));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ---------------------------------------------------------------- usfm.js

test('parseUsfmBook keeps the words of plain eBible USFM and drops notes and headings', () => {
  const usfm = [
    '\\id GEN  ', '\\h Genesis', '\\mt1 Genesis', '\\c 1', '\\s1 The Creation',
    '\\p', '\\v 1  \\w In|strong="H8064"\\w* \\w the|strong="H1254"\\w* beginning \\f + \\fr 1:1 \\ft A note.\\f*God created.',
    '\\v 2  \\nd \\+w Lord|strong="H3068"\\+w*\\nd* said, “\\qt  Let there be light\\qt**.”',
    '\\c 2', '\\q1', '\\v 1 Done.'
  ].join('\n');
  const { chapters } = parseUsfmBook(usfm, 'Genesis');
  assert.deepStrictEqual(chapters, [
    ['In the beginning God created.', 'LORD said, “Let there be light.”'],
    ['Done.']
  ]);
});

test('parseUsfmBook handles word-aligned unfoldingWord USFM', () => {
  const usfm = [
    '\\id GEN EN_ULT', '\\c 1', '\\p',
    '\\v 1 \\zaln-s |x-strong="b:H7225" x-lemma="x" x-occurrence="1" x-occurrences="1" x-content="y"\\*\\w In|x-occurrence="1" x-occurrences="1"\\w*',
    '\\w the|x-occurrence="1" x-occurrences="3"\\w*\\zaln-e\\*',
    '\\zaln-s |x-strong="H0430"\\*\\w God|x-occurrence="1" x-occurrences="1"\\w*\\zaln-e\\*.'
  ].join('\n');
  assert.deepStrictEqual(parseUsfmBook(usfm, 'Genesis').chapters, [['In the God.']]);
});

test('a psalm title is verse 0 of its chapter, kept apart from verse 1 and without a period added', () => {
  const usfm = '\\id PSA\n\\c 1\n\\d A psalm of David\n\\q1 \\v 1 Lord, how many foes.\n\\c 2\n\\d For the choir.\n\\q1 \\v 1 Answer me.\n\\c 3\n\\q1 \\v 1 No title.';
  const { chapters, nums, flow } = parseUsfmBook(usfm, 'Psalms');
  assert.deepStrictEqual(chapters, [['A psalm of David', 'Lord, how many foes.'], ['For the choir.', 'Answer me.'], ['No title.']]);
  assert.deepStrictEqual(nums, [[0, 1], [0, 1], null]);
  assert.deepStrictEqual(flow[0], [[1, 'q1']], 'the poetry line belongs to verse 1, not the title');
});

test('verse ranges, gaps and any order keep their own numbers; nothing is padded', () => {
  const usfm = '\\id MAT\n\\c 1\n\\v 1 One.\n\\v 2-3 Two and three.\n\\v 5 Five.\n\\c 2\n\\v 1 a\n\\v 2 b\n\\c 3\n\\v 2 Two first.\n\\v 1 One second.';
  const { chapters, nums } = parseUsfmBook(usfm, 'Matthew');
  assert.deepStrictEqual(chapters, [['One.', 'Two and three.', 'Five.'], ['a', 'b'], ['Two first.', 'One second.']]);
  assert.deepStrictEqual(nums, [[1, [2, 3], 5], null, [2, 1]]);
});

test('a chapter that goes backwards or jumps absurdly far is refused', () => {
  assert.throws(() => parseUsfmBook('\\id GEN\n\\c 1\n\\v 1 a\n\\c 2\n\\v 1 b\n\\c 2\n\\v 1 c', 'Genesis'), /chapter 2 out of sequence/);
  assert.throws(() => parseUsfmBook('\\id GEN\n\\v 1 a', 'Genesis'), /no chapters/);
});

test('quote spacing left by markers is tidied and a stray asterisk is dropped', () => {
  const usfm = '\\id MAT\n\\c 1\n\\v 1 He said, ‘\\qt  Man lives\\qt* \\qt  by bread\\qt*’ and ” left *.';
  assert.deepStrictEqual(parseUsfmBook(usfm, 'Matthew').chapters, [['He said, ‘Man lives by bread’ and” left.']]);
});

test('bookForUsfm reads the \\id line, ignoring front matter and unknown codes', () => {
  assert.strictEqual(bookForUsfm('﻿\\id JHN  \n\\h John').name, 'John');
  assert.strictEqual(bookForUsfm('\\id PSA').name, 'Psalms');
  assert.strictEqual(bookForUsfm('\\id FRT'), null);
  assert.strictEqual(BOOKS.length, 66);
  assert.strictEqual(BOOKS[39].name, 'Matthew');
});

test('buildZefaniaXml output loads through localbiblemanager', async () => {
  const dir = tmp('zef');
  const xml = buildZefaniaXml({
    title: 'Test <Bible>', creator: 'c', description: 'd', publisher: 'p', date: '2026-01-01',
    identifier: 'tst', source: 's', language: 'ENG', rights: 'r & r'
  }, [{ num: 1, name: 'Genesis', chapters: [['In the beginning.', 'Then "light".']] }]);
  assert.strictEqual(xml.verseCount, 2);
  fs.writeFileSync(path.join(dir, 'T.xml'), xml.xml);
  await localBibles.loadBibles(dir);
  assert.strictEqual(localBibles.biblelist.length, 1);
  const bible = readCache(path.join(dir, 'T.json.gz'));
  assert.strictEqual(bible.name, 'Test <Bible>');
  assert.strictEqual(bible.info.identifier, 'tst');
  assert.deepStrictEqual(bible.books[0].chapters, [['In the beginning.', 'Then "light".']]);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ------------------------------------------------- loadBibles, two folders

test('loadBibles reads several folders, skips a missing one and lets the first duplicate id win', async () => {
  const bundled = tmp('bundled');
  const user = tmp('user');
  const make = (id, text) => buildZefaniaXml({
    title: id, creator: '', description: '', publisher: '', date: '2026-01-01', identifier: id, source: '', language: 'ENG', rights: ''
  }, [{ num: 1, name: 'Genesis', chapters: [[text]] }]).xml;
  fs.writeFileSync(path.join(bundled, 'KJV.xml'), make('kjv', 'bundled kjv'));
  fs.writeFileSync(path.join(user, 'NET.xml'), make('net', 'net text'));
  fs.writeFileSync(path.join(user, 'KJV2.xml'), make('kjv', 'duplicate kjv'));
  await localBibles.loadBibles([bundled, path.join(user, 'does-not-exist'), user], { cacheDir: user });
  const ids = localBibles.biblelist.map((b) => b.info.identifier).sort();
  assert.deepStrictEqual(ids, ['kjv', 'net']);
  const kjv = readCache(localBibles.biblelist.find((b) => b.info.identifier === 'kjv').path);
  assert.strictEqual(kjv.books[0].chapters[0][0], 'bundled kjv');
  fs.rmSync(bundled, { recursive: true, force: true });
  fs.rmSync(user, { recursive: true, force: true });
});

test('loadBibles puts the cache in cacheDir when the Bible folder is read-only', async (t) => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return t.skip('root can write anywhere');
  if (process.platform === 'win32') return t.skip('POSIX permissions');
  const bundled = tmp('ro');
  const cache = tmp('cache');
  fs.writeFileSync(path.join(bundled, 'K.xml'), buildZefaniaXml({
    title: 'k', creator: '', description: '', publisher: '', date: '2026-01-01', identifier: 'k', source: '', language: 'ENG', rights: ''
  }, [{ num: 1, name: 'Genesis', chapters: [['x']] }]).xml);
  fs.chmodSync(bundled, 0o555);
  try {
    await localBibles.loadBibles(bundled, { cacheDir: cache });
    assert.strictEqual(localBibles.biblelist.length, 1);
    assert.ok(fs.existsSync(path.join(cache, 'K.json.gz')), 'cache written to cacheDir');
    assert.ok(!fs.existsSync(path.join(bundled, 'K.json.gz')), 'nothing written to the read-only folder');
  } finally {
    fs.chmodSync(bundled, 0o755);
    fs.rmSync(bundled, { recursive: true, force: true });
    fs.rmSync(cache, { recursive: true, force: true });
  }
});

// ------------------------------------------------------- bibleDownloader

let server;
let base;
const files = new Map(); // url path -> Buffer
let manifestBody = '{}';

test.before(async () => {
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/manifest.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(manifestBody);
    }
    if (files.has(p)) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(files.get(p));
    }
    res.writeHead(404);
    res.end('missing');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

async function zipBuffer(entries) {
  const archive = await newZipArchive({});
  return new Promise((resolve, reject) => {
    const chunks = [];
    archive.on('data', (c) => chunks.push(c));
    archive.on('end', () => resolve(Buffer.concat(chunks)));
    archive.on('error', reject);
    for (const [name, content] of Object.entries(entries)) archive.append(content, { name });
    archive.finalize();
  });
}

const tinyUsfm = (code, i) => `\\id ${code}\n\\h X\n\\c 1\n\\p\n\\v 1 \\w Verse|strong="H1"\\w* of book ${i}.\n\\v 2 Second.`;

test('installNet keeps the USFM zip as NET.usfm.zip and the app builds and loads its cache', async () => {
  const entries = { 'copr.htm': '<html></html>', 'sub/ignored.usfm': tinyUsfm('GEN', 0) };
  BOOKS.forEach((b, i) => { entries[`${String(i + 2).padStart(2, '0')}-${b.code}engnet.usfm`] = tinyUsfm(b.code, i); });
  entries['A0-FRTengnet.usfm'] = '\\id FRT\n\\h Front';
  files.set('/engnet_usfm.zip', await zipBuffer(entries));

  const dest = tmp('net');
  const phases = [];
  const result = await downloader.installNet({
    destDir: dest, url: `${base}/engnet_usfm.zip`, httpsOnly: false, minVerses: 132, onProgress: (p) => phases.push(p.phase)
  });
  assert.strictEqual(result.verseCount, 132);
  assert.ok(phases.includes('downloading') && phases.includes('converting'));
  assert.deepStrictEqual(fs.readdirSync(dest).sort(), ['NET.info.json', 'NET.usfm.zip']);
  assert.strictEqual(downloader.getStatus(dest).net.installed, true);

  await localBibles.loadBibles(dest);
  assert.strictEqual(path.basename(localBibles.biblelist[0].path), 'NET.usfm.json.gz');
  const net = readCache(localBibles.biblelist[0].path);
  assert.strictEqual(net.schemaVersion, SCHEMA_VERSION);
  assert.strictEqual(net.info.identifier, 'net');
  assert.match(net.info.rights, /\(NET\)/);
  assert.strictEqual(net.books.length, 66);
  assert.strictEqual(net.books[0].chapters[0][0], 'Verse of book 0.');
  assert.strictEqual(net.books[0].runs, undefined, 'word data is not in the text cache');
  assert.strictEqual(net.books[0].hasRuns, true);
  const runs = bibleCache.readRuns(localBibles.biblelist[0].path, 1);
  assert.deepStrictEqual(runs[0][0], [{ w: 'Verse', s: 'H1' }, ' of book 0.']);
  assert.strictEqual(runs[0][1], null);
  assert.strictEqual(localBibles.getChapter('net', 'Genesis', 1).verses[0].runs, undefined, 'runs only when asked for');
  assert.deepStrictEqual(localBibles.getChapter('net', 'Genesis', 1, { runs: true }).verses[0].runs, runs[0][0]);
  assert.deepStrictEqual(localBibles.getChapter('net', 'Genesis', 1).flow, [{ verse: 1, kind: 'p', offset: 0 }]);
  assert.strictEqual(net.books[65].name, 'Revelation');
  fs.rmSync(dest, { recursive: true, force: true });
});

test('installNet rejects an incomplete or wrong download and writes nothing', async () => {
  const dest = tmp('net-bad');
  files.set('/short.zip', await zipBuffer({ '02-GENengnet.usfm': tinyUsfm('GEN', 0) }));
  await assert.rejects(downloader.installNet({ destDir: dest, url: `${base}/short.zip`, httpsOnly: false }), /1 of 66 books/);
  files.set('/notzip.zip', Buffer.from('<html>not a zip</html>'));
  await assert.rejects(downloader.installNet({ destDir: dest, url: `${base}/notzip.zip`, httpsOnly: false }));
  files.set('/empty.zip', await zipBuffer({ 'readme.txt': 'hi' }));
  await assert.rejects(downloader.installNet({ destDir: dest, url: `${base}/empty.zip`, httpsOnly: false }), /not the expected USFM zip/);
  assert.deepStrictEqual(fs.readdirSync(dest), []);
  fs.rmSync(dest, { recursive: true, force: true });
});

// ------------------------------------------------------- firstRunBibles

test('first-run offers Bible downloads only when the Bible Text plugin is enabled', () => {
  const on = firstRunBibles.getState({ config: { plugins: ['bibletext'] }, error() {}, log() {} });
  assert.strictEqual(on.available, true);
  assert.strictEqual(typeof on.net.installed, 'boolean');
  assert.strictEqual(typeof on.collection.installed, 'boolean');
  assert.deepStrictEqual(firstRunBibles.getState({ config: { plugins: ['addmedia'] } }), { available: false });
  assert.deepStrictEqual(firstRunBibles.getState({ config: {} }), { available: false });
});

// ------------------------------------------------------- language groups

const bibleGroups = require('../plugins/bibletext/bibleGroups');
const { buildManifest } = require('../plugins/bibletext/bibles/make-manifest');
const zlib = require('zlib');

test('groupForLanguage: ISO-3 and BCP-47, ancient vs modern Hebrew and Greek', () => {
  const g = bibleGroups.groupForLanguage;
  assert.deepStrictEqual(['ENG', 'en-GB', 'en_US', 'eng', ' en '].map(g), Array(5).fill('english'));
  assert.deepStrictEqual(['SPA', 'es-ES', 'es-419'].map(g), Array(3).fill('spanish'));
  assert.deepStrictEqual(['GRC', 'HEB', 'lat'].map(g), Array(3).fill('ancient'));
  assert.deepStrictEqual(['he-IL', 'el', 'FRE', 'ja-JP', '', undefined].map(g), Array(6).fill('other'));
});

test('group labels and order: known first, unknown ones title-cased after', () => {
  assert.strictEqual(bibleGroups.labelForGroup('ancient'), 'Ancient Languages');
  assert.strictEqual(bibleGroups.labelForGroup('portuguese'), 'Portuguese');
  assert.strictEqual(bibleGroups.labelForGroup('study-bibles'), 'Study bibles');
  assert.deepStrictEqual(bibleGroups.orderGroups(['other', 'zulu', 'english', 'ancient', 'afrikaans', 'spanish', 'english']),
    ['english', 'spanish', 'ancient', 'other', 'afrikaans', 'zulu']);
  assert.deepStrictEqual(bibleGroups.defaultGroups('es'), ['spanish', 'english']);
  assert.deepStrictEqual(bibleGroups.defaultGroups('es-MX'), ['spanish', 'english']);
  assert.deepStrictEqual(bibleGroups.defaultGroups('en'), ['english']);
  assert.deepStrictEqual(bibleGroups.defaultGroups(undefined), ['english']);
});

const bibleXml = (title, language, identifier = title.toLowerCase().replace(/\W+/g, '')) => buildZefaniaXml({
  title, creator: '', description: '', publisher: '', date: '2026-01-01', identifier, source: '', language, rights: ''
}, [{ num: 1, name: 'Genesis', chapters: [['x']] }]).xml;

test('make-manifest lists title, language, size and group, prefers .gz, and honors groups.json', () => {
  const dir = tmp('manifest');
  fs.writeFileSync(path.join(dir, 'KJV.xml'), bibleXml('King James & Co', 'ENG', 'KJV'));
  fs.writeFileSync(path.join(dir, 'KJV.xml.gz'), zlib.gzipSync(bibleXml('King James & Co', 'ENG', 'KJV')));
  fs.writeFileSync(path.join(dir, 'OSHB.xml'), bibleXml('Hebrew Bible', 'HEB'));
  fs.writeFileSync(path.join(dir, 'OTB_he-IL.xml'), bibleXml('Modern Hebrew', 'he-IL'));
  fs.writeFileSync(path.join(dir, 'OTB_pt-BR.xml'), bibleXml('Portuguese', 'pt-BR'));
  fs.writeFileSync(path.join(dir, 'RV.xml'), bibleXml('Reina', 'SPA'));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignored');
  fs.writeFileSync(path.join(dir, 'groups.json'), JSON.stringify({ 'OTB_pt-BR': 'portuguese' }));

  const manifest = buildManifest(dir);
  const byName = Object.fromEntries(manifest.files.map((f) => [f.name, f]));
  assert.deepStrictEqual(Object.keys(byName).sort(), ['KJV.xml.gz', 'OSHB.xml', 'OTB_he-IL.xml', 'OTB_pt-BR.xml', 'RV.xml']);
  assert.strictEqual(byName['KJV.xml.gz'].title, 'King James & Co');
  assert.strictEqual(byName['KJV.xml.gz'].group, 'english');
  assert.strictEqual(byName['KJV.xml.gz'].sha256, sha256(fs.readFileSync(path.join(dir, 'KJV.xml.gz'))));
  assert.strictEqual(byName['KJV.xml.gz'].size, fs.statSync(path.join(dir, 'KJV.xml.gz')).size);
  assert.strictEqual(byName['OSHB.xml'].group, 'ancient');
  assert.strictEqual(byName['OTB_he-IL.xml'].group, 'other');
  assert.strictEqual(byName['OTB_pt-BR.xml'].group, 'portuguese');
  assert.strictEqual(byName['RV.xml'].group, 'spanish');
  assert.strictEqual(buildManifest(tmp('empty')), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

function groupedManifest(entries) {
  manifestBody = JSON.stringify({
    files: entries.map(([name, group, title, size]) => {
      const body = Buffer.from(`<bible>${name}</bible>`);
      files.set(`/${name}`, body);
      return { name, sha256: sha256(body), size, title, ...(group ? { group } : {}) };
    })
  });
}

// ------------------------------------------------------- copyright dialog API

test('get-local-translation-info returns the module\'s own copyright block, trimmed, and only known non-empty fields', async () => {
  const plugin = require('../plugins/bibletext/plugin.js');
  const dir = tmp('info');
  fs.writeFileSync(path.join(dir, 'T.xml'), buildZefaniaXml({
    title: 'Test Bible', creator: 'A <b>Person</b>', description: '', publisher: 'Pub & Co', contributors: '',
    date: '2026-01-01', identifier: 'tst', source: 'https://example.org/tst', language: 'ENG',
    rights: 'CC BY-SA 4.0 - https://creativecommons.org/licenses/by-sa/4.0/'
  }, [{ num: 1, name: 'Genesis', chapters: [['x']] }]).xml);
  await localBibles.loadBibles(dir);

  const res = await plugin.api['get-local-translation-info']({}, { translation: 'TST.local' });
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.name, 'Test Bible');
  assert.strictEqual(res.info.rights, 'CC BY-SA 4.0 - https://creativecommons.org/licenses/by-sa/4.0/');
  assert.strictEqual(res.info.creator, 'A <b>Person</b>', 'text is returned as is; the reader shows it with textContent');
  assert.strictEqual(res.info.publisher, 'Pub & Co');
  assert.ok(!('description' in res.info) && !('contributors' in res.info), 'empty fields are left out');
  assert.ok(!('coverage' in res.info) && !('format' in res.info), 'only the known fields');

  assert.strictEqual((await plugin.api['get-local-translation-info']({}, { translation: 'nope.local' })).success, false);
  assert.strictEqual((await plugin.api['get-local-translation-info']({}, {})).success, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ------------------------------------------------------- Install XML Bible Module, and reloading the list

const { electronStub } = require('./helpers/electron-stub');

const moduleXml = (title, identifier, text = 'In the beginning.') => bibleXml(title, 'ENG', identifier).replace('<VERS vnumber="1">x</VERS>', `<VERS vnumber="1">${text}</VERS>`);

test('installBibleFile checks a module, copies it, and replaces a file of the same name', async () => {
  const src = tmp('pick');
  const dest = tmp('mine');
  fs.writeFileSync(path.join(src, 'My Bible.xml'), moduleXml('My Bible', 'mine'));
  fs.writeFileSync(path.join(src, 'Zipped.xml.gz'), zlib.gzipSync(moduleXml('Zipped Bible', 'zipped')));

  const a = await downloader.installBibleFile({ srcPath: path.join(src, 'My Bible.xml'), destDir: dest });
  assert.deepStrictEqual([a.name, a.identifier, a.books, a.verses], ['My Bible', 'mine', 1, 1]);
  const b = await downloader.installBibleFile({ srcPath: path.join(src, 'Zipped.xml.gz'), destDir: dest });
  assert.strictEqual(b.identifier, 'zipped');
  assert.deepStrictEqual(fs.readdirSync(dest).sort(), ['My Bible.xml', 'Zipped.xml.gz'], 'no .part or probe files left behind');

  // The same file name again is an update: it replaces the old file and drops the stale cache.
  fs.writeFileSync(path.join(dest, 'My Bible.json'), '{"stale":true}');
  fs.writeFileSync(path.join(src, 'My Bible.xml'), moduleXml('My Bible', 'mine', 'Updated text.'));
  await downloader.installBibleFile({ srcPath: path.join(src, 'My Bible.xml'), destDir: dest, existing: [{ identifier: 'mine', base: 'My Bible' }] });
  assert.match(fs.readFileSync(path.join(dest, 'My Bible.xml'), 'utf8'), /Updated text\./);
  assert.ok(!fs.existsSync(path.join(dest, 'My Bible.json')));
  fs.rmSync(src, { recursive: true, force: true });
  fs.rmSync(dest, { recursive: true, force: true });
});

test('installBibleFile refuses non-Bibles, empty Bibles, bad extensions, bad gzip and a clashing identifier, leaving nothing behind', async () => {
  const src = tmp('pick2');
  const dest = tmp('mine2');
  const write = (name, content) => { fs.writeFileSync(path.join(src, name), content); return path.join(src, name); };
  const cases = [
    [write('notes.txt', 'hello'), /ending in \.xml/],
    [write('page.xml', '<html><body>Not a Bible</body></html>'), /not a Bible module/],
    [write('garbage.xml', 'this is not xml at all'), /not a Bible module/],
    [write('empty.xml', bibleXml('Empty', 'ENG', 'emptybible').replace(/<BIBLEBOOK[\s\S]*<\/BIBLEBOOK>/, '')), /no Bible text|not a Bible module/],
    [write('bad.xml.gz', 'not gzip'), /not a valid \.gz/]
  ];
  for (const [file, message] of cases) {
    await assert.rejects(downloader.installBibleFile({ srcPath: file, destDir: dest }), message, file);
  }
  await assert.rejects(downloader.installBibleFile({ srcPath: src, destDir: dest }), /ending in \.xml|not a file/i, 'a folder');

  const clash = write('Other Name.xml', moduleXml('Dup', 'kjv'));
  await assert.rejects(
    downloader.installBibleFile({ srcPath: clash, destDir: dest, existing: [{ identifier: 'KJV', base: 'SF_2009-01-23_ENG_KJV_(KING JAMES VERSION)' }] }),
    /identifier "kjv" is already installed/);
  assert.deepStrictEqual(fs.readdirSync(dest), [], 'nothing was copied');

  // An odd file name is cleaned, never used to leave the folder.
  // (Windows cannot create a file name with < or >, so that part is POSIX-only.)
  const odd = write(process.platform === 'win32' ? '..weird name.xml' : '..weird<name>.xml', moduleXml('Odd', 'odd'));
  const done = await downloader.installBibleFile({ srcPath: odd, destDir: dest });
  assert.strictEqual(path.dirname(done.file), dest);
  assert.ok(!/[<>]/.test(path.basename(done.file)) && !path.basename(done.file).startsWith('.'), path.basename(done.file));
  fs.rmSync(src, { recursive: true, force: true });
  fs.rmSync(dest, { recursive: true, force: true });
});

test('install-bible-file: cancelled dialog does nothing; a picked file is installed and shows up in the list at once', async () => {
  const plugin = require('../plugins/bibletext/plugin.js');
  const ctx = {
    log() {}, error() {}, translate: (s) => s, config: { pluginFolder: '/nonexistent', language: 'en' },
    plugins: { bibletext: { config: {}, getCfg: () => ({ bibleAPI: 'none', esvApiKey: '' }) } }
  };
  plugin.register(ctx);
  const userBibles = path.join(electronStub.app.getPath('userData'), 'bibles');
  fs.rmSync(userBibles, { recursive: true, force: true });

  electronStub.dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  assert.deepStrictEqual(await plugin.api['install-bible-file']({}), { success: false, canceled: true });

  const src = tmp('pick3');
  fs.writeFileSync(path.join(src, 'Picked.xml'), moduleXml('Picked Bible', 'picked'));
  electronStub.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(src, 'Picked.xml')] });
  const res = await plugin.api['install-bible-file']({});
  assert.strictEqual(res.success, true, JSON.stringify(res));
  assert.deepStrictEqual([res.name, res.identifier, res.books], ['Picked Bible', 'picked', 1]);
  assert.ok(fs.existsSync(path.join(userBibles, 'Picked.xml')));
  assert.ok(fs.existsSync(path.join(userBibles, 'Picked.json.gz')), 'the .json cache was built without a restart');
  const list = await plugin.api['get-local-translations']();
  assert.ok(list.translations.some((t) => t.id === 'PICKED.local'), 'the reader sees it immediately');

  // The same translation under a different file name is refused, and the list stays as it was.
  fs.writeFileSync(path.join(src, 'Copy.xml'), moduleXml('Picked Bible again', 'picked'));
  electronStub.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(src, 'Copy.xml')] });
  const dup = await plugin.api['install-bible-file']({});
  assert.strictEqual(dup.success, false);
  assert.match(dup.error, /already installed/);
  assert.ok(!fs.existsSync(path.join(userBibles, 'Copy.xml')));
  fs.rmSync(src, { recursive: true, force: true });
});

test('a failed or partial first-run download still reloads the live Bible list', async () => {
  const handlers = {};
  firstRunBibles.register({ handle: (name, fn) => { handlers[name] = fn; } }, null);
  let reloads = 0;
  const ctx = {
    log() {}, error() {}, config: { plugins: ['bibletext'] },
    plugins: { bibletext: { reloadBibles: async () => { reloads++; } } }
  };
  firstRunBibles.register({ handle: (name, fn) => { handlers[name] = (event, payload) => fn(event, payload); } }, ctx);
  const event = { sender: { isDestroyed: () => true, send() {} } };
  const res = await handlers['first-run:install-bibles'](event, { id: 'not-a-real-download' });
  assert.strictEqual(res.success, false);
  assert.match(res.error, /Unknown Bible download/);
  assert.strictEqual(reloads, 1, 'reloaded even though the download failed');

  // Plugin disabled: nothing is offered and nothing is reloaded.
  const off = { ...ctx, config: { plugins: [] } };
  firstRunBibles.register({ handle: (name, fn) => { handlers[name] = (e, p) => fn(e, p); } }, off);
  assert.strictEqual((await handlers['first-run:install-bibles'](event, { id: 'net' })).success, false);
  assert.strictEqual(reloads, 1);
});

// ---------------------------------------------------------------- source adapters and the versioned cache

test('parseUsfmBook returns \\w attributes as runs whose text equals the plain verse', () => {
  const usfm = '\\id GEN\n\\c 1\n\\v 1 \\w In|strong="H8064"\\w* the \\w beginning|lemma="x" x-morph="N"\\w*, \\nd \\+w Lord|strong="H3068"\\+w*\\nd* said \\w a|gloss="g"\\w*.\n\\v 2 Plain.';
  const { chapters, runs } = parseUsfmBook(usfm, 'Genesis');
  assert.deepStrictEqual(chapters, [['In the beginning, LORD said a.', 'Plain.']]);
  assert.deepStrictEqual(runs[0][0], [
    { w: 'In', s: 'H8064' }, ' the ', { w: 'beginning', l: 'x', m: 'N' }, ', ', { w: 'LORD', s: 'H3068' }, ' said a.'
  ]);
  assert.strictEqual(runs[0][1], null);
  assert.strictEqual(runsToText(runs[0][0]), chapters[0][0]);
  assert.strictEqual(parseUsfmBook('\\id GEN\n\\c 1\n\\v 1 No tags.', 'Genesis').runs, null);
});

test('readUsfmZip reads a zip of USFM books, with sidecar or file-name metadata, and refuses a zip without books', async () => {
  const dir = tmp('usfmzip');
  const zip = path.join(dir, 'My Bible.usfm.zip');
  fs.writeFileSync(zip, await zipBuffer({
    '41-MATeng.usfm': '\\id MAT\n\\c 1\n\\v 1 Matthew.', '02-GENeng.usfm': '\\id GEN\n\\c 1\n\\v 1 Genesis.',
    '70-TOBeng.usfm': '\\id TOB\n\\c 1\n\\v 1 Tobit.', 'readme.txt': 'x'
  }));
  const bible = await readUsfmZip(zip);
  assert.deepStrictEqual(bible.books.map((b) => [b.num, b.name]), [[1, 'Genesis'], [40, 'Matthew'], [67, 'Tobit']]);
  assert.strictEqual(bible.info.identifier, 'my_bible');
  assert.strictEqual((await readUsfmZip(zip, { deuterocanon: false })).books.length, 2);

  fs.writeFileSync(path.join(dir, 'My Bible.info.json'), JSON.stringify({ title: 'Mine', identifier: 'MINE', language: 'FRA' }));
  const named = await readUsfmZip(zip);
  assert.deepStrictEqual([named.name, named.info.identifier, named.info.language], ['Mine', 'mine', 'FRA']);

  const empty = path.join(dir, 'empty.usfm.zip');
  fs.writeFileSync(empty, await zipBuffer({ 'a.usfm': '\\id FRT\n\\h Front' }));
  await assert.rejects(readUsfmZip(empty), /no recognizable Bible books/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a cache without the current schemaVersion is rebuilt from the source on the next load', async () => {
  const dir = tmp('schema');
  fs.writeFileSync(path.join(dir, 'Old.xml'), moduleXml('Old', 'oldmod'));
  await localBibles.loadBibles(dir);
  const cache = localBibles.biblelist[0].path;
  assert.strictEqual(path.basename(cache), 'Old.json.gz');
  const fresh = readCache(cache);
  assert.strictEqual(fresh.schemaVersion, SCHEMA_VERSION);
  const gz = (obj) => require('zlib').gzipSync(JSON.stringify(obj));
  const future = new Date(Date.now() + 60000);
  const plant = (obj) => { fs.writeFileSync(cache, gz(obj)); fs.utimesSync(cache, future, future); };

  // An older app's cache: same content, no schemaVersion, and newer than the source so only the version can trigger a rebuild.
  const { schemaVersion, ...old } = fresh;
  plant({ ...old, name: 'STALE' });
  await localBibles.loadBibles(dir);
  assert.strictEqual(readCache(cache).schemaVersion, SCHEMA_VERSION);
  assert.notStrictEqual(localBibles.biblelist[0].name, 'STALE');

  // A current cache that is newer than its source is left alone.
  plant({ ...fresh, name: 'KEPT' });
  await localBibles.loadBibles(dir);
  assert.strictEqual(localBibles.biblelist[0].name, 'KEPT');

  // A corrupt cache is rebuilt.
  fs.writeFileSync(cache, 'not gzip');
  fs.utimesSync(cache, future, future);
  await localBibles.loadBibles(dir);
  assert.strictEqual(localBibles.biblelist.length, 1);
  assert.strictEqual(readCache(cache).schemaVersion, SCHEMA_VERSION);

  // The uncompressed cache of older app versions is removed once the new one is written.
  fs.writeFileSync(path.join(dir, 'Old.json'), '{"stale":true}');
  fs.rmSync(cache);
  await localBibles.loadBibles(dir);
  assert.ok(!fs.existsSync(path.join(dir, 'Old.json')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the cache is gzipped text plus one runs file per tagged book, and chapter calls reuse the parsed text', async () => {
  const dir = tmp('cachesplit');
  fs.writeFileSync(path.join(dir, 'Tag.usfm.zip'), await zipBuffer({
    '02-GENeng.usfm': '\\id GEN\n\\c 1\n\\p\n\\v 1 \\w In|strong="H1"\\w* it.\n\\q1\n\\v 2 Two\n\\q2 lines.',
    '41-MATeng.usfm': '\\id MAT\n\\c 1\n\\v 1 Plain.'
  }));
  await localBibles.loadBibles(dir);
  const cache = localBibles.biblelist[0].path;
  assert.strictEqual(require('zlib').gunzipSync(fs.readFileSync(cache))[0], 0x7b, 'gzipped JSON');
  assert.deepStrictEqual(fs.readdirSync(bibleCache.runsDirFor(cache)), ['1.json.gz'], 'only the tagged book has a runs file');
  const text = readCache(cache);
  assert.deepStrictEqual(text.books.map((b) => [b.name, !!b.hasRuns, !!b.flow]), [['Genesis', true, true], ['Matthew', false, false]]);
  assert.deepStrictEqual(text.books[0].flow, [[[0, 'p'], [1, 'q1'], [1, 'q2', 4]]]);
  const ch = localBibles.getChapter('tag', 'Genesis', 1);
  assert.deepStrictEqual(ch.flow, [{ verse: 1, kind: 'p', offset: 0 }, { verse: 2, kind: 'q1', offset: 0 }, { verse: 2, kind: 'q2', offset: 4 }]);
  assert.strictEqual(ch.verses[1].text, 'Two lines.');
  // Second call is served from memory: it still works after the file is gone.
  fs.rmSync(cache);
  assert.strictEqual(localBibles.getChapter('tag', 'Genesis', 1).verses[0].text, 'In it.');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('paragraph markers, ¶ and parenthesis spacing: plain text stays clean and paragraph breaks are recorded', () => {
  const usfm = [
    '\\id PSA', '\\c 1', '\\d A psalm', '\\q1', '\\v 1 Blessed is the man', '\\q2 that walketh', '\\b', '\\q1',
    '\\v 2 But (\\add his\\add*) delight, ¶ and more.', '\\p', '\\v 3 Tree.', '\\c 2', '\\m', '\\v 1 Hi.', '\\p'
  ].join('\n');
  const { chapters, flow } = parseUsfmBook(usfm, 'Psalms');
  assert.deepStrictEqual(chapters, [['A psalm', 'Blessed is the man that walketh', 'But (his) delight, and more.', 'Tree.'], ['Hi.']]);
  assert.deepStrictEqual(flow, [[[1, 'q1'], [1, 'q2', 19], [2, 'b'], [2, 'q1'], [3, 'p']], [[0, 'm']]]);
  assert.strictEqual(parseUsfmBook('\\id GEN\n\\c 1\n\\v 1 No breaks.', 'Genesis').flow, null);
  // \b is no longer swallowed as a heading, and character markers that merely start with the same letters are untouched.
  assert.deepStrictEqual(parseUsfmBook('\\id GEN\n\\c 1\n\\v 1 \\bd bold\\bd* \\qt quote\\qt* \\pn Name\\pn* \\mt1 x', 'Genesis').flow, null);
});

test('installNet replaces an older NET.xml install, and installBibleFile keeps a picked USFM zip as <name>.usfm.zip', async () => {
  const dest = tmp('net-legacy');
  fs.writeFileSync(path.join(dest, 'NET.xml'), moduleXml('Old NET', 'net'));
  fs.writeFileSync(path.join(dest, 'NET.json'), '{}');
  assert.strictEqual(downloader.getStatus(dest).net.installed, true);
  const entries = {};
  BOOKS.forEach((b, i) => { entries[`${b.code}.usfm`] = tinyUsfm(b.code, i); });
  files.set('/net2.zip', await zipBuffer(entries));
  await downloader.installNet({ destDir: dest, url: `${base}/net2.zip`, httpsOnly: false, minVerses: 132 });
  assert.deepStrictEqual(fs.readdirSync(dest).sort(), ['NET.info.json', 'NET.usfm.zip']);

  const src = tmp('pickzip');
  const pick = path.join(src, 'Cool Bible_usfm.zip');
  fs.writeFileSync(pick, await zipBuffer({ 'GEN.usfm': tinyUsfm('GEN', 0) }));
  const result = await downloader.installBibleFile({ srcPath: pick, destDir: dest });
  assert.strictEqual(path.basename(result.file), 'Cool Bible_usfm.usfm.zip');
  assert.deepStrictEqual([result.books, result.verses, result.identifier], [1, 2, 'cool_bible_usfm']);
  await localBibles.loadBibles(dest);
  assert.deepStrictEqual(localBibles.biblelist.map((b) => b.info.identifier).sort(), ['cool_bible_usfm', 'net']);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.rmSync(src, { recursive: true, force: true });
});

test('installKjv keeps eBible\'s KJV as KJV.usfm.zip and removes the superseded Zefania KJV', async () => {
  const dest = tmp('kjv');
  const old = 'SF_2009-01-23_ENG_KJV_(KING JAMES VERSION)';
  fs.writeFileSync(path.join(dest, `${old}.xml.gz`), 'x');
  fs.writeFileSync(path.join(dest, `${old}.json.gz`), 'x');
  const entries = {};
  BOOKS.forEach((b, i) => { entries[`${b.code}.usfm`] = tinyUsfm(b.code, i); });
  files.set('/kjv.zip', await zipBuffer(entries));
  const result = await downloader.installKjv({ destDir: dest, url: `${base}/kjv.zip`, httpsOnly: false, minVerses: 132 });
  assert.strictEqual(result.verseCount, 132);
  assert.deepStrictEqual(fs.readdirSync(dest).sort(), ['KJV.info.json', 'KJV.usfm.zip']);
  await localBibles.loadBibles(dest);
  assert.deepStrictEqual(localBibles.biblelist.map((b) => [b.id, b.info.identifier, b.name]), [['kjv', 'kjv', 'King James Version']]);
  assert.deepStrictEqual(downloader.listBibleBaseNames(dest), ['kjv']);
  assert.ok(localBibles.getInfo('KJV.local'), 'the default translation id KJV.local still resolves');

  fs.rmSync(dest, { recursive: true, force: true });
});

// ---------------------------------------------------------------- verse numbers, headings, chapter references

const numberedZip = async (dir) => {
  const zip = path.join(dir, 'Num.usfm.zip');
  fs.writeFileSync(zip, await zipBuffer({
    '19-PSAeng.usfm': [
      '\\id PSA', '\\c 1', '\\q1', '\\v 1 Blessed is the man.', '\\v 2 Delight.',
      '\\c 2', '\\v 1 Why.',
      '\\c 3', '\\d A Psalm of David, when he fled.', '\\q1', '\\v 1 Lord, how are they increased.', '\\v 2 Many say.'
    ].join('\n'),
    '65-JUDeng.usfm': '\\id JUD\n\\c 1\n\\v 1 Jude, a servant.\n\\v 2 Mercy.\n\\v 3-4 Beloved, and certain men.\n\\v 6 Angels.',
    '40-MATeng.usfm': '\\id MAT\n\\c 1\n\\v 1 One.\n\\v 2 Two.\n\\c 2\n\\v 1 Next.'
  }));
  return zip;
};

test('getChapter and search report real verse numbers: the heading is verse 0, a range carries its end', async () => {
  const dir = tmp('numbers');
  await numberedZip(dir);
  await localBibles.loadBibles(dir);
  const psalm = localBibles.getChapter('num', 'Psalms', 3);
  assert.deepStrictEqual(psalm.verses.map((v) => [v.num, v.text]), [[0, 'A Psalm of David, when he fled.'], [1, 'Lord, how are they increased.'], [2, 'Many say.']]);
  assert.deepStrictEqual(psalm.flow, [{ verse: 1, kind: 'q1', offset: 0 }]);
  assert.deepStrictEqual(localBibles.getChapter('num', 'Psalms', 1).verses.map((v) => v.num), [1, 2], 'a chapter without a heading is unchanged');
  const jude = localBibles.getChapter('num', 'Jude', 1).verses;
  assert.deepStrictEqual(jude.map((v) => [v.num, v.end]), [[1, undefined], [2, undefined], [3, 4], [6, undefined]]);
  const hit = localBibles.searchVerses('num', 'beloved').matches[0];
  assert.deepStrictEqual([hit.verse, hit.verseEnd], [3, 4]);
  assert.strictEqual(localBibles.searchVerses('num', 'when he fled').matches[0].verse, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('getVerse: ranges, gaps, whole chapters, one-chapter books and the heading above verse 1', async () => {
  const dir = tmp('getverse');
  await numberedZip(dir);
  await localBibles.loadBibles(dir);
  const nums = (r) => r.verses.map((v) => v.num);

  // A whole chapter: no verse range needed. The heading is not a slide of its own; it comes back as `heading`.
  const whole = localBibles.getVerse('num', 'Psalms 3', { includeHeading: true });
  assert.deepStrictEqual(nums(whole), [1, 2]);
  assert.strictEqual(whole.heading, 'A Psalm of David, when he fled.');
  assert.strictEqual(localBibles.getVerse('num', 'Psalms 3').heading, undefined, 'only when asked for');

  // Verse 1 always brings the heading; later verses never do.
  assert.strictEqual(localBibles.getVerse('num', 'Psalms 3:1', { includeHeading: true }).heading, 'A Psalm of David, when he fled.');
  assert.strictEqual(localBibles.getVerse('num', 'Psalms 3:1-2', { includeHeading: true }).heading, 'A Psalm of David, when he fled.');
  assert.strictEqual(localBibles.getVerse('num', 'Psalms 3:2', { includeHeading: true }).heading, undefined);
  assert.strictEqual(localBibles.getVerse('num', 'Psalms 1:1', { includeHeading: true }).heading, undefined, 'no heading in that chapter');

  // Asking for verse 0 gets the heading as an ordinary entry, and is not repeated.
  const zero = localBibles.getVerse('num', 'Psalms 3:0-1', { includeHeading: true });
  assert.deepStrictEqual(nums(zero), [0, 1]);
  assert.strictEqual(zero.heading, undefined);

  // Ranges and gaps: verse 4 is inside the 3-4 entry, 5 does not exist, nothing is duplicated.
  assert.deepStrictEqual(localBibles.getVerse('num', 'Jude 1:4').verses.map((v) => [v.num, v.end]), [[3, 4]]);
  assert.deepStrictEqual(nums(localBibles.getVerse('num', 'Jude 1:3-6')), [3, 6]);
  assert.deepStrictEqual(nums(localBibles.getVerse('num', 'Jude 1:5')), []);
  assert.deepStrictEqual(nums(localBibles.getVerse('num', 'Jude 1:6,1')), [6, 1], 'comma lists keep the order asked for');

  // "Jude 3" is verse 3 in a one-chapter book; "Matthew 2" would be a chapter that does not exist.
  assert.deepStrictEqual(localBibles.getVerse('num', 'Jude 6').verses.map((v) => v.num), [6]);
  assert.match(localBibles.getVerse('num', 'Matthew 3').error, /out of range/);
  assert.deepStrictEqual(nums(localBibles.getVerse('num', 'Matthew 2')), [1], 'a bare chapter number in a longer book is that chapter');
  assert.deepStrictEqual(nums(localBibles.getVerse('num', 'Matthew 1')), [1, 2]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Zefania modules keep their own vnumber values, and plain 1..n chapters stay plain', async () => {
  const dir = tmp('zefnums');
  const xml = bibleXml('Gappy', 'ENG', 'gappy').replace(/<BIBLEBOOK[\s\S]*<\/BIBLEBOOK>/, `<BIBLEBOOK bnumber="19" bname="Psalms">
    <CHAPTER cnumber="1"><VERS vnumber="0">Title.</VERS><VERS vnumber="1">One.</VERS><VERS vnumber="3">Three.</VERS></CHAPTER>
    <CHAPTER cnumber="2"><VERS vnumber="1">A.</VERS><VERS vnumber="2">B.</VERS></CHAPTER></BIBLEBOOK>`);
  fs.writeFileSync(path.join(dir, 'Gappy.xml'), xml);
  await localBibles.loadBibles(dir);
  const book = readCache(localBibles.biblelist[0].path).books[0];
  assert.deepStrictEqual(book.nums, [[0, 1, 3], null]);
  assert.deepStrictEqual(localBibles.getChapter('gappy', 'Psalms', 1).verses.map((v) => v.num), [0, 1, 3]);
  assert.deepStrictEqual(localBibles.getVerse('gappy', 'Psalms 1:3').verses.map((v) => v.text), ['Three.']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('fetch-passage: a bare chapter works, and a psalm title sits on a line above verse 1 in the same slide (unless switched off)', async () => {
  const plugin = require('../plugins/bibletext/plugin.js');
  const ctx = {
    log() {}, error() {}, translate: (s) => s, config: { pluginFolder: '/nonexistent', language: 'en' },
    plugins: { bibletext: { config: {}, getCfg: () => ({ bibleAPI: 'none', esvApiKey: '' }) } }
  };
  plugin.register(ctx);
  const userBibles = path.join(electronStub.app.getPath('userData'), 'bibles');
  fs.rmSync(userBibles, { recursive: true, force: true });
  fs.mkdirSync(userBibles, { recursive: true });
  await numberedZip(userBibles);
  await plugin.reloadBibles();
  const fetchMd = (params) => plugin.api['fetch-passage']({}, { translation: 'NUM.local', referenceSlidePosition: 'none', includeAttribution: false, ...params });

  const whole = await fetchMd({ osis: 'Psalms 3' });
  assert.ok(whole.success, JSON.stringify(whole));
  const slides = whole.markdown.split('\n\n---\n\n').map((x) => x.replace(/\n\n\*\*\*\n\n$/, ''));
  assert.deepStrictEqual(slides, [
    '*A Psalm of David, when he fled.*  \nLord, how are they increased.  \n_Psalms 3:1_',
    'Many say.  \n_Psalms 3:2_'
  ]);

  const one = await fetchMd({ osis: 'Psalms 3:1' });
  assert.match(one.markdown, /^\*A Psalm of David, when he fled\.\*  \nLord, how are they increased\./);
  const later = await fetchMd({ osis: 'Psalms 3:2' });
  assert.ok(!later.markdown.includes('A Psalm of David'));
  const off = await fetchMd({ osis: 'Psalms 3', includeHeading: false });
  assert.ok(!off.markdown.includes('A Psalm of David'));

  // Asking for verse 0 itself: a slide of its own, referenced without a verse number. A range shows as 3-4.
  const zero = await fetchMd({ osis: 'Psalms 3:0' });
  assert.strictEqual(zero.markdown.split('\n\n***')[0], 'A Psalm of David, when he fled.  \n_Psalms 3_');
  const range = await fetchMd({ osis: 'Jude 1:3-4' });
  assert.match(range.markdown, /_Jude 1:3-4_/);

  // The reference slide and the live-verse reference use the same labels.
  const withRef = await fetchMd({ osis: 'Psalms 3', referenceSlidePosition: 'end' });
  assert.match(withRef.markdown, /### Psalms 3:1-2/);
  assert.strictEqual(plugin.verseRefLabel('Psalms', 3, 0), 'Psalms 3');
  fs.rmSync(userBibles, { recursive: true, force: true });
});

// ---------------------------------------------------------------- quirks seen in eBible's real sources

test('parseUsfmBook tolerates what real sources do: a repeated empty chapter marker, skipped chapters, stray WLC tags', () => {
  // eBible's Greek LXX Psalms: "\\c 2" twice, the first one empty (and its poetry marker still lands on the first verse).
  const dup = parseUsfmBook('\\id PSA\n\\c 1\n\\v 1 a\n\\c 2\n\\q1\n\\c 2\n\\q1\n\\v 1 b\n\\c 3\n\\v 1 c', 'Psalms');
  assert.deepStrictEqual(dup.chapters, [['a'], ['b'], ['c']]);
  assert.ok(dup.notes.some((n) => /repeated/.test(n)));

  // A chapter the source skips forward over stays positional, as an empty chapter; going backwards is still refused.
  const skip = parseUsfmBook('\\id ESG\n\\c 1\n\\v 1 a\n\\c 4\n\\v 1 d', 'Esther');
  assert.deepStrictEqual(skip.chapters, [['a'], [], [], ['d']]);
  assert.strictEqual(skip.notes.filter((n) => /missing/.test(n)).length, 2);
  assert.throws(() => parseUsfmBook('\\id GEN\n\\c 1\n\\v 1 a\n\\c 2\n\\v 1 b\n\\c 1\n\\v 1 c', 'Genesis'), /out of sequence/);
  assert.throws(() => parseUsfmBook('\\id GEN\n\\c 1\n\\v 1 a\n\\c 900\n\\v 1 b', 'Genesis'), /out of sequence/);

  // Tags eBible's Hebrew left in the text of a few verses.
  const heb = parseUsfmBook('\\id LEV\n\\c 1\n\\v 1 \\w כֹּל|strong="H3605"\\w*־\'l s="H1512"\'גָּח\'seg type="x-large"\'וֹ\'seg\'ן\'/l\' end', 'Leviticus');
  assert.deepStrictEqual(heb.chapters, [['כֹּל־גָּחוֹן end']]);
});

test('usfmSource reads the extra Septuagint books, a repository archive with one wrapper folder, and says what it skips', async () => {
  const dir = tmp('sources');
  const zip = path.join(dir, 'Wrapped.usfm.zip');
  fs.writeFileSync(zip, await zipBuffer({
    'en_ult/01-GEN.usfm': '\\id GEN\n\\c 1\n\\v 1 Genesis.',
    'en_ult/70-ESG.usfm': '\\id ESG\n\\c 1\n\\v 1 Greek Esther.',
    'en_ult/71-DAG.usfm': '\\id DAG\n\\c 1\n\\v 1 Greek Daniel.',
    'en_ult/72-PS2.usfm': '\\id PS2\n\\c 1\n\\v 1 Psalm 151.',
    'en_ult/73-2ES.usfm': '\\id 2ES\n\\c 1\n\\v 1 Second Esdras.',
    'en_ult/99-ZZZ.usfm': '\\id ZZZ\n\\c 1\n\\v 1 Unknown book.',
    'en_ult/A0-FRT.usfm': '\\id FRT\n\\h Front',
    'en_ult/deep/02-EXO.usfm': '\\id EXO\n\\c 1\n\\v 1 Too deep.',
    '__MACOSX/en_ult/._01-GEN.usfm': '\\id GEN\n\\c 1\n\\v 1 Resource fork.'
  }));
  const bible = await readUsfmZip(zip);
  assert.deepStrictEqual(bible.books.map((b) => b.name), ['Genesis', 'Esther (Greek)', 'Daniel (Greek)', 'Psalm 151', '2 Esdras']);
  assert.deepStrictEqual(bible.books.map((b) => b.num), [1, 82, 83, 84, 85], 'new codes are numbered after the existing extras');
  assert.strictEqual(bible.books[0].chapters[0][0], 'Genesis.');
  assert.ok(bible.notes.some((n) => /book ZZZ skipped/.test(n)));
  assert.ok(!bible.notes.some((n) => /FRT/.test(n)), 'front matter is not worth a note');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- the eBible catalog and library

const CSV_HEAD = 'languageCode,translationId,languageName,languageNameInEnglish,title,description,Redistributable,Copyright,UpdateDate,OTbooks,NTbooks,DCbooks,downloadable,textDirection';
const csvRow = (o) => [o.lang, o.id, o.native || o.english, o.english, o.title, o.desc || '', o.redist || 'True', o.copy || 'public domain',
  o.updated || '2026-01-01', o.ot ?? 39, o.nt ?? 27, o.dc ?? 0, o.dl || 'True', o.dir || 'ltr'].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',');
const catalogCsv = (rows) => `\uFEFF${CSV_HEAD}\n${rows.map(csvRow).join('\n')}\n`;
const library = [
  { lang: 'eng', id: 'engbsb', english: 'English', title: 'Berean Standard Bible', updated: '2026-10-30' },
  { lang: 'spa', id: 'spaRV1909', english: 'Spanish', title: 'Santa Biblia — Reina Valera 1909', updated: '2026-05-01' },
  { lang: 'swh', id: 'swhx', english: 'Swahili', title: 'Biblia "Takatifu"', copy: 'Copyright © 2019 Some Society', desc: 'A, modern Swahili' },
  { lang: 'heb', id: 'hebrtl', english: 'Hebrew', native: 'עברית', title: 'כתבי הקודש', dir: 'rtl', ot: 39, nt: 0 },
  { lang: 'eng', id: 'engnet', english: 'English', title: 'NET Bible' },
  { lang: 'eng', id: 'nonfree', english: 'English', title: 'Not Redistributable', redist: 'False' },
  { lang: 'eng', id: 'nodl', english: 'English', title: 'Not Downloadable', dl: 'False' },
  { lang: 'eng', id: 'empty', english: 'English', title: 'No Books', ot: 0, nt: 0 },
  { lang: 'eng', id: '../evil', english: 'English', title: 'Hostile id' }
];
const usfmZipFor = (codes, tag = '') => zipBuffer(Object.fromEntries(codes.map((c) => [`${c}.usfm`,
  `\\id ${c}\n\\c 1\n\\p\n\\v 1 \\w First|strong="G1"\\w* verse ${tag}.\n\\v 2 Second.\n\\v 3 Third.\n\\v 4 Fourth.`])));
const TWELVE = BOOKS.slice(0, 12).map((b) => b.code);
// What Door43 serves for a repository ("en_ult"): the latest release's tag, and the archive with one wrapper folder.
const serveDoor43 = async (repo, tag = 'v92') => {
  const entries = { [`${repo}/.github/CONTRIBUTING.md`]: 'ignored' };
  TWELVE.forEach((code, i) => { entries[`${repo}/${String(i + 1).padStart(2, '0')}-${code}.usfm`] = `\\id ${code} EN\n\\c 1\n\\p\n\\v 1 \\zaln-s |x-strong="H1" x-lemma="a" x-morph="He,N" x-content="א"\\*\\w Aligned|x-occurrence="1"\\w*\\zaln-e\\* verse.\n\\v 2 Two.\n\\v 3 Three.\n\\v 4 Four.`; });
  files.set(`/api/v1/repos/unfoldingWord/${repo}/releases/latest`, Buffer.from(JSON.stringify({ tag_name: tag })));
  files.set(`/unfoldingWord/${repo}/archive/${tag}.zip`, await zipBuffer(entries));
};

test('parseCatalog offers only redistributable, downloadable Bibles with books and safe ids, and recommended rows come from it', () => {
  const entries = ebibleCatalog.parseCatalog(catalogCsv(library));
  assert.deepStrictEqual(entries.map((e) => e.id).sort(), ['engbsb', 'hebrtl', 'spaRV1909', 'swhx']);
  const swh = entries.find((e) => e.id === 'swhx');
  assert.deepStrictEqual([swh.title, swh.publicDomain, swh.copyright, swh.languageCode], ['Biblia "Takatifu"', false, 'Copyright © 2019 Some Society', 'swh']);
  assert.strictEqual(entries.find((e) => e.id === 'hebrtl').rtl, true);
  assert.strictEqual(entries.find((e) => e.id === 'engbsb').publicDomain, true);
  assert.deepStrictEqual(entries.map((e) => e.language), ['English', 'Hebrew', 'Spanish', 'Swahili'], 'sorted by language');

  const rec = ebibleCatalog.recommendedList(entries);
  assert.deepStrictEqual(rec.map((r) => [r.id, r.identifier]), [['engbsb', 'bsb'], ['ult', 'ult'], ['ust', 'ust'], ['spaRV1909', 'rv1909'], ['otb-fi', undefined], ['otb-is', undefined], ['otb-nb', undefined]], 'rows missing from the catalog are dropped (Door43 and mirror rows are not in it), order kept');
  assert.strictEqual(rec[0].label, 'Berean Standard Bible (BSB)');

  const info = ebibleCatalog.infoForEntry(rec[3], rec[3]);
  assert.deepStrictEqual([info.identifier, info.aliases, info.ebibleId, info.ebibleUpdated, info.language, info.languageName], ['rv1909', ['bible.sparv'], 'spaRV1909', '2026-05-01', 'spa', 'Spanish']);
  assert.match(info.rights, /^Public domain\. Text from eBible\.org \(https:\/\/ebible\.org\/find\/show\.php\?id=spaRV1909\)/);
  assert.match(ebibleCatalog.infoForEntry(swh, {}).rights, /^Copyright © 2019 Some Society\./);
  assert.strictEqual(ebibleCatalog.infoForEntry(swh, {}).identifier, 'swhx');

  const wlc = ebibleCatalog.RECOMMENDED.find((r) => r.id === 'hboWLC');
  assert.match(ebibleCatalog.infoForEntry({ ...entries[0], id: 'hboWLC', publicDomain: true }, wlc).rights, /Public domain\..*Attribution-ShareAlike 3\.0.*Open Scriptures Hebrew Bible Project/, 'the CC BY-SA credit is kept');
  assert.throws(() => ebibleCatalog.usfmUrl('../evil'), /valid eBible/);
  assert.strictEqual(ebibleCatalog.usfmUrl('engbsb'), 'https://ebible.org/Scriptures/engbsb_usfm.zip');
  // Every recommended row has the fields the page and installer rely on.
  for (const r of ebibleCatalog.RECOMMENDED) {
    assert.ok(r.id && r.label && (r.identifier || r.source === 'cdn') && ebibleCatalog.CATEGORIES.some((x) => x.id === r.category), r.id);
  }
  const identifiers = ebibleCatalog.RECOMMENDED.map((r) => r.identifier).filter(Boolean);
  assert.strictEqual(new Set(identifiers).size, identifiers.length, 'identifiers are unique');
  assert.deepStrictEqual(ebibleCatalog.CATEGORIES.filter((c) => !ebibleCatalog.RECOMMENDED.some((r) => r.category === c.id)), [], 'every category has a Bible');
});

test('loadCatalog caches the catalog, honors its age, refreshes on force, and falls back to the cache when offline', async () => {
  const dir = tmp('catalog');
  const cacheFile = path.join(dir, 'ebible-catalog.json');
  let hits = 0;
  const srv = http.createServer((req, res) => {
    hits++;
    if (req.url === '/ok.csv') { res.writeHead(200); return res.end(catalogCsv(library)); }
    if (req.url === '/html.csv') { res.writeHead(200); return res.end('<html><body>Service unavailable</body></html>'); }
    res.writeHead(500); res.end('down');
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const url = (p) => `http://127.0.0.1:${srv.address().port}${p}`;
  try {
    const first = await ebibleCatalog.loadCatalog({ cacheFile, url: url('/ok.csv'), httpsOnly: false });
    assert.strictEqual(first.entries.length, 4);
    assert.strictEqual(hits, 1);
    await ebibleCatalog.loadCatalog({ cacheFile, url: url('/ok.csv'), httpsOnly: false });
    assert.strictEqual(hits, 1, 'a fresh cache is used without the network');
    await ebibleCatalog.loadCatalog({ cacheFile, url: url('/ok.csv'), httpsOnly: false, force: true });
    assert.strictEqual(hits, 2);
    const offline = await ebibleCatalog.loadCatalog({ cacheFile, url: url('/down.csv'), httpsOnly: false, force: true });
    assert.deepStrictEqual([offline.entries.length, offline.stale], [4, true], 'an older cache beats an error');
    await assert.rejects(ebibleCatalog.loadCatalog({ cacheFile: path.join(dir, 'none.json'), url: url('/down.csv'), httpsOnly: false }));
    await assert.rejects(ebibleCatalog.loadCatalog({ cacheFile: path.join(dir, 'none.json'), url: url('/html.csv'), httpsOnly: false }), /empty or damaged/);
  } finally {
    srv.close();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('installEbible keeps the zip and metadata, replaces what it supersedes, keeps old identifiers working, and refuses unknown ids', async () => {
  const dest = tmp('ebible');
  files.set('/translations.csv', Buffer.from(catalogCsv(library)));
  files.set('/engbsb_usfm.zip', await usfmZipFor(TWELVE, 'bsb'));
  files.set('/swhx_usfm.zip', await usfmZipFor(['GEN', 'EXO', 'LEV', 'NUM', 'MAT'], 'swh'));
  const opts = { destDir: dest, httpsOnly: false, ebible: { catalogUrl: `${base}/translations.csv`, usfmBaseUrl: `${base}/` } };

  // The old Zefania BSB is in the folder; the eBible one replaces it.
  fs.writeFileSync(path.join(dest, 'BSB.xml.gz'), zlib.gzipSync(moduleXml('Old BSB', 'bsb')));
  fs.writeFileSync(path.join(dest, 'BSB.json.gz'), 'cache');
  const res = await downloader.installEbible({ ...opts, translationId: 'engbsb' });
  assert.strictEqual(res.verseCount, 48);
  assert.deepStrictEqual(fs.readdirSync(dest).sort(), ['ebible-catalog.json', 'engbsb.info.json', 'engbsb.usfm.zip']);
  const info = JSON.parse(fs.readFileSync(path.join(dest, 'engbsb.info.json'), 'utf8'));
  assert.deepStrictEqual([info.identifier, info.ebibleId, info.ebibleUpdated, info.supersedes], ['bsb', 'engbsb', '2026-10-30', ['BSB']]);

  await localBibles.loadBibles(dest);
  assert.deepStrictEqual(localBibles.biblelist.map((b) => [b.info.identifier, b.name]), [['bsb', 'Berean Standard Bible (BSB)']]);

  // A Bible outside the recommended set: identifier is its id, the language name is kept for the label.
  await downloader.installEbible({ ...opts, translationId: 'swhx' });
  await localBibles.loadBibles(dest);
  const swh = localBibles.biblelist.find((b) => b.info.identifier === 'swhx');
  assert.deepStrictEqual([swh.name, swh.info.languageName, swh.info.rights.startsWith('Copyright © 2019')], ['Biblia "Takatifu"', 'Swahili', true]);

  // Unknown, not redistributable and hostile ids never reach the network or the disk.
  for (const bad of ['nonfree', 'nodl', 'engnet', '../evil', '', undefined]) {
    await assert.rejects(downloader.installEbible({ ...opts, translationId: bad }), /not in the eBible catalog|valid eBible/, String(bad));
  }
  const kept = () => fs.readdirSync(dest).filter((f) => !/\.usfm\.(?:json\.gz|runs)$/.test(f)).sort(); // not the caches
  assert.deepStrictEqual(kept(), ['ebible-catalog.json', 'engbsb.info.json', 'engbsb.usfm.zip', 'swhx.info.json', 'swhx.usfm.zip']);

  // The library: status per Bible, the recommended rows first, the long tail apart.
  const lib = await downloader.getEbibleLibrary(opts);
  assert.deepStrictEqual(lib.recommended.map((r) => r.id), ['engbsb', 'ult', 'ust', 'spaRV1909', 'otb-fi', 'otb-is', 'otb-nb']);
  assert.deepStrictEqual(lib.entries.map((e) => e.id).sort(), ['hebrtl', 'swhx']);
  assert.deepStrictEqual(lib.status, { engbsb: 'installed', swhx: 'installed' });
  files.set('/translations.csv', Buffer.from(catalogCsv(library.map((r) => (r.id === 'engbsb' ? { ...r, updated: '2027-01-01' } : r)))));
  const newer = await downloader.getEbibleLibrary({ ...opts, ebible: { ...opts.ebible, force: true } });
  assert.strictEqual(newer.status.engbsb, 'outdated', 'a later eBible date means an update is available');
  fs.rmSync(dest, { recursive: true, force: true });
});

test('a replaced Bible keeps answering to its old identifier', async () => {
  const dest = tmp('aliases');
  files.set('/translations.csv', Buffer.from(catalogCsv([{ lang: 'spa', id: 'spaRV1909', english: 'Spanish', title: 'RV 1909' }])));
  files.set('/spaRV1909_usfm.zip', await usfmZipFor(TWELVE));
  await downloader.installEbible({ destDir: dest, translationId: 'spaRV1909', httpsOnly: false, ebible: { catalogUrl: `${base}/translations.csv`, usfmBaseUrl: `${base}/` } });
  await localBibles.loadBibles(dest);
  for (const name of ['rv1909', 'RV1909.local', 'BIBLE.SPARV.local', 'bible.sparv']) {
    assert.ok(localBibles.getInfo(name), name);
  }
  assert.strictEqual(localBibles.getInfo('nothing'), null);
  assert.strictEqual(localBibles.getVerse('BIBLE.SPARV.local', 'Genesis 1:2').verses[0].text, 'Second.');
  fs.rmSync(dest, { recursive: true, force: true });
});

// ---------------------------------------------------------------- word alignment (unfoldingWord) and Door43

const ALIGNED = [
  '\\id GEN EN_ULT', '\\c 1', '\\p',
  '\\v 1 \\zaln-s |x-strong="b:H7225" x-lemma="רֵאשִׁית" x-morph="He,R:Ncfsa" x-occurrence="1" x-content="בְּרֵאשִׁית"\\*\\w In|x-occurrence="1"\\w*',
  '\\w the|x-occurrence="1"\\w*',
  '\\w beginning|x-occurrence="1"\\w*\\zaln-e\\*',
  '\\zaln-s |x-strong="H0853" x-lemma="אֵת" x-morph="He,To" x-content="אֵת"\\*\\zaln-s |x-strong="d:H8064" x-lemma="שָׁמַיִם" x-morph="He,Td:Ncmpa" x-content="הַשָּׁמַיִם"\\*\\w the|x-occurrence="2"\\w*',
  '\\w heavens|x-occurrence="1"\\w*\\zaln-e\\*\\zaln-e\\*, and God.',
  '\\v 2 Plain \\zaln-s |x-strong="H1961"\\*\\w was|x-occurrence="1"\\w*', // left open: a damaged file must not leak into the next verse
  '\\v 3 \\w loose|x-occurrence="1"\\w* words.'
].join('\n');

test('word alignment: an English word carries the Strong\'s number, lemma, morph and original of the source word(s) it translates', () => {
  const { chapters, runs } = parseUsfmBook(ALIGNED, 'Genesis');
  assert.strictEqual(chapters[0][0], 'In the beginning the heavens, and God.');
  const words = runs[0][0].filter((x) => typeof x !== 'string');
  assert.deepStrictEqual(words[0], { w: 'In', s: 'H7225', l: 'רֵאשִׁית', m: 'He,R:Ncfsa', o: 'בְּרֵאשִׁית' }, 'the b: prefix is dropped from the number and kept in the morph');
  assert.deepStrictEqual(words.slice(0, 3).map((x) => x.s), ['H7225', 'H7225', 'H7225'], 'every word of the phrase');
  assert.deepStrictEqual(words[3], { w: 'the', s: 'H0853 H8064', l: 'אֵת שָׁמַיִם', m: 'He,To He,Td:Ncmpa', o: 'אֵת הַשָּׁמַיִם' }, 'nested groups: one value per source word');
  assert.strictEqual(runsToText(runs[0][0]), chapters[0][0]);
  assert.deepStrictEqual(runs[0][1].filter((x) => typeof x !== 'string').map((x) => [x.w, x.s]), [['was', 'H1961']]);
  assert.strictEqual(runs[0][2], null, 'a group left open does not reach the next verse');
});

test('strongKey makes Strong\'s numbers from different sources comparable', () => {
  assert.deepStrictEqual(['G17220', 'G0746', 'G746', 'H0430', 'H430', 'H1254a', 'g2316'].map(strongKey), ['G1722', 'G746', 'G746', 'H430', 'H430', 'H1254a', 'G2316']);
  assert.deepStrictEqual(['', 'junk', 'X123', null].map(strongKey), ['', '', '', '']);
});

test('unfoldingWord ULT installs from the latest Door43 release, keeps its alignment, and replaces the older ULT file', async () => {
  const dest = tmp('door43');
  await serveDoor43('en_ult');
  files.set('/translations.csv', Buffer.from(catalogCsv(library)));
  fs.writeFileSync(path.join(dest, 'ULT.xml.gz'), zlib.gzipSync(moduleXml('Old ULT', 'ult')));
  const opts = { destDir: dest, httpsOnly: false, ebible: { catalogUrl: `${base}/translations.csv`, door43Base: base } };

  const lib = await downloader.getEbibleLibrary(opts);
  assert.ok(lib.recommended.some((r) => r.id === 'ult' && r.source === 'door43'), 'ULT is offered even though eBible does not list it');
  await downloader.installEbible({ ...opts, translationId: 'ult' });
  assert.deepStrictEqual(fs.readdirSync(dest).sort(), ['ebible-catalog.json', 'ult.info.json', 'ult.usfm.zip']);
  const info = JSON.parse(fs.readFileSync(path.join(dest, 'ult.info.json'), 'utf8'));
  assert.deepStrictEqual([info.identifier, info.ebibleId, info.ebibleUpdated, info.supersedes], ['ult', 'ult', 'v92', ['ULT']]);
  assert.match(info.rights, /Attribution-ShareAlike 4\.0.*unfoldingWord/);
  assert.strictEqual((await downloader.getEbibleLibrary(opts)).status.ult, 'installed', 'the page must show an installed Door43 Bible as installed');

  await localBibles.loadBibles(dest);
  assert.deepStrictEqual(localBibles.biblelist.map((b) => b.info.identifier), ['ult']);
  const chapter = localBibles.getChapter('ult', 'Genesis', 1, { runs: true });
  assert.strictEqual(chapter.verses[0].text, 'Aligned verse.');
  assert.deepStrictEqual(chapter.verses[0].runs[0], { w: 'Aligned', s: 'H1', l: 'a', m: 'He,N', o: 'א' });

  // A release tag that is not a plain tag is never put in a URL.
  files.set('/api/v1/repos/unfoldingWord/en_ult/releases/latest', Buffer.from(JSON.stringify({ tag_name: 'v1/../../x' })));
  await assert.rejects(downloader.installEbible({ ...opts, translationId: 'ult' }), /did not name a release/);
  fs.rmSync(dest, { recursive: true, force: true });
});

test('deuterocanonical book codes are found only when asked for', () => {
  assert.strictEqual(DEUTEROCANON.length, 19, '15 first, then Greek Esther and Daniel, Psalm 151 and 2 Esdras');
  assert.strictEqual(DEUTEROCANON[0].num, 67);
  assert.strictEqual(bookForUsfm('\\id SIR'), null, 'the NET installer must never see them');
  assert.strictEqual(bookForUsfm('\\id SIR', { deuterocanon: true }).name, 'Sirach');
  assert.strictEqual(bookForUsfm('\\id GEN', { deuterocanon: true }).num, 1);
});

// ---------------------------------------------------------------- the recommended Bibles: all, by category, by language group

// The three Open Translation Bibles on the mirror, with the hashes its manifest carries.
const serveMirror = (tamper) => {
  const bodies = {};
  for (const [file, id] of [['OTB_fi-FI.xml.gz', 'otb-fi-fi'], ['OTB_is-IS.xml.gz', 'otb-is-is'], ['OTB_nb-NO.xml.gz', 'otb-nb-no']]) {
    bodies[file] = zlib.gzipSync(moduleXml(id, id));
    files.set(`/${file}`, tamper === file ? Buffer.from('tampered') : bodies[file]);
  }
  manifestBody = JSON.stringify({ files: Object.entries(bodies).map(([name, body]) => ({ name, sha256: sha256(body), group: 'other' })) });
};
const serveEverything = async () => {
  files.set('/translations.csv', Buffer.from(catalogCsv(library)));
  files.set('/engbsb_usfm.zip', await usfmZipFor(TWELVE, 'bsb'));
  files.set('/spaRV1909_usfm.zip', await usfmZipFor(TWELVE, 'rv'));
  await serveDoor43('en_ult');
  await serveDoor43('en_ust');
  serveMirror();
  return { catalogUrl: `${base}/translations.csv`, usfmBaseUrl: `${base}/`, door43Base: base, manifestUrl: `${base}/manifest.json` };
};

test('the library groups the recommended Bibles by language category, with installed marks for every kind of row', async () => {
  const dest = tmp('categories');
  const ebibleOpts = await serveEverything();
  const lib = await downloader.getEbibleLibrary({ destDir: dest, httpsOnly: false, ebible: ebibleOpts });
  assert.deepStrictEqual(lib.categories.map((c) => c.id), ['english', 'spanish', 'nordic'], 'only categories that have a Bible here, in display order');
  assert.deepStrictEqual(lib.recommended.filter((r) => r.category === 'nordic').map((r) => r.id), ['otb-fi', 'otb-is', 'otb-nb']);
  assert.deepStrictEqual(lib.status, {});
  fs.writeFileSync(path.join(dest, 'OTB_fi-FI.xml.gz'), 'x');
  assert.strictEqual((await downloader.getEbibleLibrary({ destDir: dest, httpsOnly: false, ebible: ebibleOpts })).status['otb-fi'], 'installed', 'a mirror row is installed when its file is there');
  fs.rmSync(dest, { recursive: true, force: true });
});

test('installRecommended: everything, one category, only what is missing, and one failure never stops the rest', async () => {
  const dest = tmp('recommended');
  const ebibleOpts = await serveEverything();
  const common = { destDir: dest, httpsOnly: false, ebible: ebibleOpts };
  const progress = [];

  // One category: Spanish, nothing else.
  const spanish = await downloader.installRecommended({ ...common, categories: ['spanish'], onProgress: (p) => progress.push({ ...p }) });
  assert.deepStrictEqual([spanish.downloaded, spanish.failed], [['spaRV1909'], []]);
  assert.deepStrictEqual(fs.readdirSync(dest).filter((f) => /usfm\.zip$/.test(f)), ['spaRV1909.usfm.zip']);
  assert.deepStrictEqual(progress.at(-1), { id: progress.at(-1).id, phase: progress.at(-1).phase, received: 1, total: 1, label: '' });

  // Everything else, the mirror's tampered file failing alone.
  serveMirror('OTB_is-IS.xml.gz');
  const progress2 = [];
  const rest = await downloader.installRecommended({ ...common, onProgress: (p) => progress2.push({ ...p }) });
  assert.deepStrictEqual(rest.downloaded.sort(), ['engbsb', 'otb-fi', 'otb-nb', 'ult', 'ust']);
  assert.deepStrictEqual(rest.failed.map((f) => f.name), ['Icelandic: Open Translation Bible']);
  assert.match(rest.failed[0].error, /hash mismatch/);
  assert.ok(!fs.existsSync(path.join(dest, 'OTB_is-IS.xml.gz')) && !fs.existsSync(path.join(dest, 'OTB_is-IS.xml.gz.part')), 'a bad download leaves nothing behind');
  assert.ok(fs.existsSync(path.join(dest, 'OTB_fi-FI.xml.gz')) && fs.existsSync(path.join(dest, 'ult.usfm.zip')));
  assert.deepStrictEqual(progress2.filter((p) => p.total).map((p) => p.total).filter((t, i, a) => a.indexOf(t) === i), [6], 'the total stays the number of Bibles, not reset by each one');
  assert.strictEqual(Math.max(...progress2.map((p) => p.received || 0)), 6);

  // Nothing is downloaded twice: the second run only retries the failure (the mirror is fixed now).
  serveMirror();
  const again = await downloader.installRecommended({ ...common });
  assert.deepStrictEqual(again.downloaded, ['otb-is']);
  assert.deepStrictEqual((await downloader.installRecommended({ ...common })).downloaded, []);

  // Outdated ones are fetched again.
  files.set('/translations.csv', Buffer.from(catalogCsv(library.map((r) => (r.id === 'engbsb' ? { ...r, updated: '2027-01-01' } : r)))));
  const updated = await downloader.installRecommended({ ...common, ebible: { ...ebibleOpts, force: true } });
  assert.deepStrictEqual(updated.downloaded, ['engbsb']);

  // Bad category lists are refused; a library nobody enabled is an error, never a real download.
  await assert.rejects(downloader.installRecommended({ ...common, categories: [] }), /at least one category/);
  await assert.rejects(downloader.installRecommended({ ...common, categories: 'english' }), /list of category ids/);
  await assert.rejects(downloader.installRecommended({ destDir: dest }), /not enabled/);
  fs.rmSync(dest, { recursive: true, force: true });
});

test('first-run language groups are built from the recommended Bibles and remembered once downloaded', async () => {
  const dest = tmp('groups');
  const ebibleOpts = await serveEverything();
  const common = { destDir: dest, httpsOnly: false, ebible: ebibleOpts };

  const groups = await downloader.getCollectionGroups(common);
  assert.deepStrictEqual(groups.map((g) => [g.id, g.count]), [['english', 3], ['spanish', 1], ['other', 3]], 'the three Nordic mirror Bibles fall under Other Languages');
  assert.deepStrictEqual(groups.find((g) => g.id === 'spanish').titles, ['Spanish: Reina-Valera 1909']);

  const bundledToo = await downloader.getCollectionGroups({ ...common, skipNames: ['engbsb'] });
  assert.strictEqual(bundledToo.find((g) => g.id === 'english').count, 2, 'a Bible the app already has is not offered');

  const result = await downloader.installCollection({ ...common, groups: ['spanish'] });
  assert.deepStrictEqual(result.downloaded, ['spaRV1909']);
  assert.ok(!fs.existsSync(path.join(dest, 'engbsb.usfm.zip')));
  const after = await downloader.getCollectionGroups(common);
  assert.deepStrictEqual(after.map((g) => [g.id, g.count, g.installed]), [['english', 3, false], ['spanish', 0, true], ['other', 3, false]]);
  assert.deepStrictEqual(downloader.getStatus(dest).collection.groups, ['spanish'], 'the marker accumulates groups');
  await downloader.installCollection({ ...common, groups: ['english'] });
  assert.deepStrictEqual(downloader.getStatus(dest).collection.groups, ['english', 'spanish']);

  await assert.rejects(downloader.installCollection({ ...common, groups: [] }), /at least one group/);
  await assert.rejects(downloader.installCollection({ ...common, groups: ['../x', 7, null] }), /at least one group/);
  await assert.rejects(downloader.installCollection({ ...common, groups: 'english' }), /list of group ids/);
  fs.rmSync(dest, { recursive: true, force: true });
});

test('install() runs one download at a time and reports failures', async () => {
  const dest = tmp('lock');
  const ebibleOpts = await serveEverything();
  const opts = { destDir: dest, httpsOnly: false, ebible: ebibleOpts, categories: ['spanish'] };
  const first = downloader.install('recommended', opts);
  await assert.rejects(downloader.install('net', opts), /already running/);
  await first;
  assert.strictEqual(downloader.getProgress().phase, 'done');
  assert.strictEqual(downloader.getProgress().running, null);
  await assert.rejects(downloader.install('bogus', opts), /Unknown Bible download/);
  files.delete('/spaRV1909_usfm.zip');
  fs.rmSync(path.join(dest, 'spaRV1909.usfm.zip'));
  fs.rmSync(path.join(dest, 'spaRV1909.info.json'));
  await assert.rejects(downloader.install('recommended', opts), /failed/);
  assert.strictEqual(downloader.getProgress().phase, 'failed');
  fs.rmSync(dest, { recursive: true, force: true });
});

// ---------------------------------------------------------------- managing what is installed: orphans, rebuilding, removing

const usfmBibleZip = (dir, name, text) => zipBuffer({ 'GEN.usfm': `\\id GEN\n\\c 1\n\\v 1 \\w ${text}|strong="H1"\\w* here.\n\\v 2 Two.` }).then((buf) => fs.writeFileSync(path.join(dir, name), buf));

test('removeCaches only ever touches real caches, and keeps the ones it is told to', async () => {
  const dir = tmp('rmcaches');
  await usfmBibleZip(dir, 'A.usfm.zip', 'alpha');
  await usfmBibleZip(dir, 'B.usfm.zip', 'beta');
  await localBibles.loadBibles(dir);
  assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => /json\.gz$|runs$/.test(f)).sort(), ['A.usfm.json.gz', 'A.usfm.runs', 'B.usfm.json.gz', 'B.usfm.runs']);

  // Things that live in this folder and must survive: metadata, the catalog, a marker, a .json.gz that is not a Bible cache,
  // a .runs folder with something else in it.
  fs.writeFileSync(path.join(dir, 'ebible-catalog.json'), '{"entries":[]}');
  fs.writeFileSync(path.join(dir, 'A.info.json'), '{"title":"A"}');
  fs.writeFileSync(path.join(dir, 'collection-installed.json'), '{}');
  fs.writeFileSync(path.join(dir, 'notes.json.gz'), zlib.gzipSync('{"hello":"world"}'));
  fs.writeFileSync(path.join(dir, 'broken.json.gz'), 'not gzip at all');
  fs.mkdirSync(path.join(dir, 'mine.runs'));
  fs.writeFileSync(path.join(dir, 'mine.runs', 'readme.txt'), 'keep me');

  const keepA = new Set([path.join(dir, 'A.usfm.json.gz')]);
  assert.strictEqual(bibleCache.removeCaches(dir, { keep: keepA }), 1, 'only B was removed');
  assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => /json\.gz$|runs$/.test(f)).sort(), ['A.usfm.json.gz', 'A.usfm.runs', 'broken.json.gz', 'mine.runs', 'notes.json.gz']);
  for (const f of ['ebible-catalog.json', 'A.info.json', 'collection-installed.json', 'A.usfm.zip', 'B.usfm.zip']) assert.ok(fs.existsSync(path.join(dir, f)), f);
  assert.ok(fs.existsSync(path.join(dir, 'mine.runs', 'readme.txt')));

  assert.strictEqual(bibleCache.removeCaches(dir), 1, 'no keep list: every real cache goes');
  assert.strictEqual(bibleCache.removeCaches(path.join(dir, 'missing')), 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('loading the Bibles removes the caches of Bibles that are gone, and keeps the rest', async () => {
  const dir = tmp('orphans');
  const cache = tmp('orphans-cache');
  await usfmBibleZip(dir, 'Gone.usfm.zip', 'gone');
  await usfmBibleZip(dir, 'Stay.usfm.zip', 'stay');
  fs.writeFileSync(path.join(dir, 'Old.xml'), moduleXml('Old', 'oldone'));
  await localBibles.loadBibles(dir);
  assert.strictEqual(localBibles.biblelist.length, 3);
  const list = () => fs.readdirSync(dir).filter((f) => /json\.gz$|runs$/.test(f)).sort();
  assert.deepStrictEqual(list(), ['Gone.usfm.json.gz', 'Gone.usfm.runs', 'Old.json.gz', 'Stay.usfm.json.gz', 'Stay.usfm.runs']);

  // The user deletes two Bibles by hand: their caches go on the next load, the others are untouched.
  const stayCache = path.join(dir, 'Stay.usfm.json.gz');
  const before = fs.statSync(stayCache).mtimeMs;
  fs.rmSync(path.join(dir, 'Gone.usfm.zip'));
  fs.rmSync(path.join(dir, 'Old.xml'));
  await localBibles.loadBibles(dir);
  assert.deepStrictEqual(list(), ['Stay.usfm.json.gz', 'Stay.usfm.runs']);
  assert.strictEqual(fs.statSync(stayCache).mtimeMs, before, 'a cache that is still needed is not rebuilt');
  assert.deepStrictEqual(localBibles.biblelist.map((b) => b.base), ['Stay']);

  // A read-only Bible folder keeps its caches in cacheDir: the same rule applies there, and nothing else in it is touched.
  fs.writeFileSync(path.join(cache, 'ebible-catalog.json'), '{}');
  await localBibles.loadBibles([dir], { cacheDir: cache });
  fs.rmSync(path.join(dir, 'Stay.usfm.zip'));
  await localBibles.loadBibles([dir], { cacheDir: cache });
  assert.deepStrictEqual(fs.readdirSync(cache).filter((f) => /json\.gz$|runs$/.test(f)), []);
  assert.ok(fs.existsSync(path.join(cache, 'ebible-catalog.json')));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(cache, { recursive: true, force: true });
});

test('rebuildCaches deletes the caches and builds them again from the sources, which it never touches', async () => {
  const dir = tmp('rebuild');
  await usfmBibleZip(dir, 'R.usfm.zip', 'rebuilt');
  fs.writeFileSync(path.join(dir, 'X.xml'), moduleXml('Ex', 'exx'));
  await localBibles.loadBibles(dir);
  const text = path.join(dir, 'R.usfm.json.gz');
  // Damage a cache in a way the loader would trust (current schema, newer than its source), then rebuild.
  fs.writeFileSync(text, zlib.gzipSync(JSON.stringify({ ...readCache(text), name: 'DAMAGED' })));
  const future = new Date(Date.now() + 60000);
  fs.utimesSync(text, future, future);
  await localBibles.loadBibles(dir);
  assert.strictEqual(localBibles.biblelist.find((b) => b.base === 'R').name, 'DAMAGED');

  const sourceBefore = fs.readFileSync(path.join(dir, 'R.usfm.zip'));
  const removed = await localBibles.rebuildCaches([dir]);
  assert.strictEqual(removed, 2);
  assert.strictEqual(localBibles.biblelist.find((b) => b.base === 'R').name, 'R');
  assert.deepStrictEqual(fs.readFileSync(path.join(dir, 'R.usfm.zip')), sourceBefore);
  assert.ok(fs.existsSync(path.join(dir, 'R.usfm.runs')) && fs.existsSync(path.join(dir, 'X.json.gz')));
  assert.deepStrictEqual(localBibles.biblelist.map((b) => b.base).sort(), ['R', 'X']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('overlapping reloads queue instead of racing each other', async () => {
  const dir = tmp('queue');
  await usfmBibleZip(dir, 'Q.usfm.zip', 'queued');
  await Promise.all([localBibles.loadBibles(dir), localBibles.loadBibles(dir), localBibles.rebuildCaches([dir]), localBibles.loadBibles(dir)]);
  assert.deepStrictEqual(localBibles.biblelist.map((b) => b.base), ['Q']);
  assert.strictEqual(localBibles.getChapter('q', 'Genesis', 1).verses[0].text, 'queued here.', 'the cache a later run swept is not the one in use');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('removeInstalledBible removes a Bible, its metadata and its caches, and refuses anything else', async () => {
  const dir = tmp('remove');
  await usfmBibleZip(dir, 'engx.usfm.zip', 'one');
  fs.writeFileSync(path.join(dir, 'engx.info.json'), JSON.stringify({ title: 'One', identifier: 'engx' }));
  fs.writeFileSync(path.join(dir, 'engx.xml'), moduleXml('Sibling', 'sibling')); // a different Bible that shares the base name
  await usfmBibleZip(dir, 'other.usfm.zip', 'two');
  await localBibles.loadBibles(dir);
  fs.writeFileSync(path.join(dir, 'ebible-catalog.json'), '{}');
  fs.mkdirSync(path.join(dir, 'folder.xml'));
  // Creating a symlink needs a privilege on Windows; without it that case is left out.
  let linked = true;
  try { fs.symlinkSync(path.join(dir, 'other.usfm.zip'), path.join(dir, 'link.usfm.zip')); } catch (e) {
    if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
    linked = false;
  }

  for (const bad of [undefined, null, 42, '', '../engx.usfm.zip', 'sub/engx.usfm.zip', '/etc/passwd', 'ebible-catalog.json', 'engx.info.json', 'engx.json.gz', 'missing.xml', 'folder.xml', ...(linked ? ['link.usfm.zip'] : [])]) {
    assert.throws(() => downloader.removeInstalledBible({ destDir: dir, file: bad }), /not a Bible file|not in your Bibles folder/, String(bad));
  }
  assert.ok(fs.existsSync(path.join(dir, 'engx.usfm.zip')) && (!linked || fs.existsSync(path.join(dir, 'link.usfm.zip'))), 'refusals remove nothing');

  assert.deepStrictEqual(downloader.removeInstalledBible({ destDir: dir, file: 'engx.usfm.zip' }), { removed: 'engx.usfm.zip' });
  const left = fs.readdirSync(dir).filter((f) => !/\.(?:usfm\.json\.gz|usfm\.runs)$/.test(f) || /^other/.test(f)).sort();
  assert.deepStrictEqual(left, ['ebible-catalog.json', 'engx.json.gz', 'engx.xml', 'folder.xml', ...(linked ? ['link.usfm.zip'] : []), 'other.usfm.json.gz', 'other.usfm.runs', 'other.usfm.zip']);
  assert.ok(!fs.existsSync(path.join(dir, 'engx.info.json')) && !fs.existsSync(path.join(dir, 'engx.usfm.json.gz')) && !fs.existsSync(path.join(dir, 'engx.usfm.runs')));
  assert.ok(fs.existsSync(path.join(dir, 'engx.xml')) && fs.existsSync(path.join(dir, 'engx.json.gz')), 'a sibling in another format keeps its source and its own cache');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the Installed Bibles APIs: list (bundled ones are not removable, a skipped duplicate is listed), remove, rebuild', async () => {
  const plugin = require('../plugins/bibletext/plugin.js');
  const pluginFolder = tmp('plugins');
  const bundled = path.join(pluginFolder, 'bibletext', 'bibles');
  fs.mkdirSync(bundled, { recursive: true });
  const ctx = {
    log() {}, error() {}, translate: (s) => s, config: { pluginFolder, language: 'en' },
    plugins: { bibletext: { config: {}, getCfg: () => ({ bibleAPI: 'none', esvApiKey: '' }) } }
  };
  plugin.register(ctx);
  const userBibles = path.join(electronStub.app.getPath('userData'), 'bibles');
  fs.rmSync(userBibles, { recursive: true, force: true });
  fs.mkdirSync(userBibles, { recursive: true });

  fs.writeFileSync(path.join(bundled, 'KJV.xml'), moduleXml('Bundled KJV', 'kjv'));
  await usfmBibleZip(userBibles, 'mine.usfm.zip', 'mine');
  fs.writeFileSync(path.join(userBibles, 'mine.info.json'), JSON.stringify({ title: 'Mine', identifier: 'mine', language: 'swh', languageName: 'Swahili', ebibleId: 'mine' }));
  fs.writeFileSync(path.join(userBibles, 'Dup.xml'), moduleXml('Duplicate of kjv', 'kjv')); // same identifier as the bundled one: skipped by the loader
  await plugin.reloadBibles();

  const list = await plugin.api['get-installed-bibles']();
  assert.ok(list.success);
  const byFile = Object.fromEntries(list.bibles.map((b) => [b.file, b]));
  assert.deepStrictEqual([byFile['KJV.xml'].removable, byFile['KJV.xml'].loaded], [false, true]);
  assert.deepStrictEqual([byFile['mine.usfm.zip'].removable, byFile['mine.usfm.zip'].ebibleId, byFile['mine.usfm.zip'].language, byFile['mine.usfm.zip'].identifier], [true, 'mine', 'Swahili', 'mine']);
  assert.deepStrictEqual([byFile['Dup.xml'].removable, byFile['Dup.xml'].loaded], [true, false], 'a file the loader skipped can still be removed');
  assert.ok(byFile['mine.usfm.zip'].size > 0);

  assert.strictEqual((await plugin.api['remove-bible']({}, { file: 'KJV.xml' })).success, false, 'the bundled Bible is not in the user folder');
  assert.ok(fs.existsSync(path.join(bundled, 'KJV.xml')));
  assert.strictEqual((await plugin.api['remove-bible']({}, { file: '../x.xml' })).success, false);
  assert.strictEqual((await plugin.api['remove-bible']({}, { file: 'Dup.xml' })).success, true);
  assert.strictEqual((await plugin.api['remove-bible']({}, { file: 'mine.usfm.zip' })).success, true);
  const after = (await plugin.api['get-installed-bibles']()).bibles.map((b) => b.file);
  assert.deepStrictEqual(after, ['KJV.xml']);
  assert.ok(!fs.readdirSync(userBibles).some((f) => /^mine/.test(f)), 'source, metadata and caches are all gone');

  const rebuilt = await plugin.api['rebuild-bible-caches']();
  assert.deepStrictEqual([rebuilt.success, rebuilt.bibles], [true, 1]);
  fs.rmSync(userBibles, { recursive: true, force: true });
  fs.rmSync(pluginFolder, { recursive: true, force: true });
});
