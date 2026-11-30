// plugins/bibletext/bibles/make-manifest.js: readInfo decodes XML entities once, not twice.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readInfo } = require('../plugins/bibletext/bibles/make-manifest');

test('readInfo does not double-unescape &amp;lt;', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-'));
  const file = path.join(dir, 'x.xml');
  fs.writeFileSync(file, '<INFORMATION><title>A &amp;lt;b&amp;gt; &amp; &lt;c&gt;</title></INFORMATION>');
  assert.strictEqual(readInfo(file).title, 'A &lt;b&gt; & <c>');
  fs.rmSync(dir, { recursive: true });
});
