'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { deleteMediaItem } = require('../lib/mediaLibraryCore');
const { tmpDir } = require('./helpers/paths');

test('deleteMediaItem removes the file, its sidecar, thumbnails and high-res variant, and nothing else', () => {
  const mediaDir = tmpDir();
  for (const f of ['a.png', 'a.png.thumbnail.jpg', 'a.png.thumbnail.webp', 'a.large.png', 'b.png', 'b.png.json']) {
    fs.writeFileSync(path.join(mediaDir, f), 'x');
  }
  fs.writeFileSync(path.join(mediaDir, 'a.png.json'), JSON.stringify({ filename: 'a.png', large_variant: { filename: 'a.large.png' } }));

  assert.deepStrictEqual(deleteMediaItem(mediaDir, 'a.png'), { deleted: 5 });
  assert.deepStrictEqual(fs.readdirSync(mediaDir).sort(), ['b.png', 'b.png.json']);
  assert.deepStrictEqual(deleteMediaItem(mediaDir, 'gone.png'), { deleted: 0 });
});

test('deleteMediaItem refuses unsafe names, and ignores an unsafe high-res name in the sidecar', () => {
  const root = tmpDir();
  const mediaDir = path.join(root, '_media');
  fs.mkdirSync(mediaDir);
  fs.writeFileSync(path.join(root, 'outside.md'), 'keep');
  fs.writeFileSync(path.join(mediaDir, 'c.png'), 'x');
  fs.writeFileSync(path.join(mediaDir, 'c.png.json'), JSON.stringify({ large_variant: { filename: '../outside.md' } }));

  assert.throws(() => deleteMediaItem(mediaDir, '../outside.md'));
  assert.deepStrictEqual(deleteMediaItem(mediaDir, 'c.png'), { deleted: 2 });
  assert.ok(fs.existsSync(path.join(root, 'outside.md')));
});
