// lib/zipWriter.js: the archiver wrapper behind .revel export, the presentation ZIP export
// (glob with dot/skip) and the slide-image ZIP export (directory). Reads results back with unzipper.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const unzipper = require('unzipper');
const { writeZipFile, newZipArchive } = require('../lib/zipWriter');
const { tmpDir } = require('./helpers/paths');

async function readZip(zipPath) {
  const dir = await unzipper.Open.file(zipPath);
  const out = {};
  for (const f of dir.files) if (f.type === 'File') out[f.path] = (await f.buffer()).toString('utf8');
  return out;
}

test('writeZipFile packs appended strings/buffers and files, with correct names and content', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'on-disk.txt'), 'from disk');
  const out = path.join(dir, 'a.zip');
  await writeZipFile(out, (zip) => {
    zip.append('hello', { name: 'str.txt' });
    zip.append(Buffer.from('buf'), { name: 'sub/buf.bin' });
    zip.file(path.join(dir, 'on-disk.txt'), { name: 'renamed.txt' });
  });
  assert.deepStrictEqual(await readZip(out), { 'str.txt': 'hello', 'sub/buf.bin': 'buf', 'renamed.txt': 'from disk' });
});

test('writeZipFile directory(dir, false) puts contents at the archive root (slide-image export)', async () => {
  const dir = tmpDir();
  const src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(src, 'slide-1.png'), 'p1');
  fs.writeFileSync(path.join(src, 'nested', 'slide-2.png'), 'p2');
  const out = path.join(dir, 'd.zip');
  await writeZipFile(out, (zip) => { zip.directory(src, false); });
  assert.deepStrictEqual(await readZip(out), { 'slide-1.png': 'p1', 'nested/slide-2.png': 'p2' });
});

test('writeZipFile glob keeps dotfiles and honors skip (presentation export)', async () => {
  const dir = tmpDir();
  const src = path.join(dir, 'pres');
  fs.mkdirSync(path.join(src, '_media', '.thumbs'), { recursive: true });
  fs.mkdirSync(path.join(src, '.sync-conflicts'), { recursive: true });
  fs.writeFileSync(path.join(src, 'presentation.md'), '# hi');
  fs.writeFileSync(path.join(src, '.hidden'), 'dot');
  fs.writeFileSync(path.join(src, '_media', 'a.png'), 'img');
  fs.writeFileSync(path.join(src, '_media', '.thumbs', 't.png'), 'thumb');
  fs.writeFileSync(path.join(src, '.sync-conflicts', 'old.md'), 'old');
  const out = path.join(dir, 'g.zip');
  await writeZipFile(out, (zip) => {
    zip.glob('**/*', { cwd: src, dot: true, skip: ['**/.thumbs', '.sync-conflicts'] });
  });
  assert.deepStrictEqual(await readZip(out), { 'presentation.md': '# hi', '.hidden': 'dot', '_media/a.png': 'img' });
});

test('writeZipFile skips a missing file (archiver only warns) and rejects when populate throws', async () => {
  const dir = tmpDir();
  const out = path.join(dir, 'm.zip');
  await writeZipFile(out, (zip) => {
    zip.append('ok', { name: 'ok.txt' });
    zip.file(path.join(dir, 'nope.txt'), { name: 'x' });
  });
  assert.deepStrictEqual(await readZip(out), { 'ok.txt': 'ok' });
  await assert.rejects(writeZipFile(path.join(dir, 'p.zip'), () => { throw new Error('boom'); }), /boom/);
});

test('writeZipFile output is a real compressed zip that other tools can read', async () => {
  const dir = tmpDir();
  const out = path.join(dir, 'c.zip');
  await writeZipFile(out, (zip) => { zip.append('a'.repeat(10000), { name: 'big.txt' }); });
  assert.ok(fs.statSync(out).size < 1000, 'level-9 deflate shrinks repetitive data');
  assert.strictEqual((await readZip(out))['big.txt'].length, 10000);
});

test('newZipArchive returns a streaming archive usable without a file (in-memory fixtures)', async () => {
  const zip = await newZipArchive({});
  const chunks = [];
  const done = new Promise((res, rej) => { zip.on('data', (c) => chunks.push(c)); zip.on('end', res); zip.on('error', rej); });
  zip.append('x', { name: 'x.txt' });
  zip.finalize();
  await done;
  assert.strictEqual(Buffer.concat(chunks).subarray(0, 2).toString(), 'PK');
});
