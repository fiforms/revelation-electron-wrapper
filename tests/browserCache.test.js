// lib/browserCache.js: the Settings dropdown values map to Chromium's --disk-cache-size, anything else stays automatic.
const test = require('node:test');
const assert = require('node:assert');
const { installElectronStub } = require('./helpers/electron-stub');

installElectronStub();
const { BROWSER_CACHE_SIZES_MB, normalizeBrowserCacheSizeMB, diskCacheSizeBytes, applyDiskCacheSizeSwitch } = require('../lib/browserCache');

test('normalizeBrowserCacheSizeMB accepts only the dropdown sizes (strings too), else 0', () => {
  for (const mb of BROWSER_CACHE_SIZES_MB) assert.strictEqual(normalizeBrowserCacheSizeMB(String(mb)), mb);
  for (const bad of [undefined, null, '', 'abc', -1, 100, 99999, NaN]) assert.strictEqual(normalizeBrowserCacheSizeMB(bad), 0);
});

test('diskCacheSizeBytes: 0/invalid is null (leave Chromium alone), otherwise MB in bytes', () => {
  assert.strictEqual(diskCacheSizeBytes(0), null);
  assert.strictEqual(diskCacheSizeBytes('nope'), null);
  assert.strictEqual(diskCacheSizeBytes(512), 512 * 1024 * 1024);
  assert.strictEqual(diskCacheSizeBytes('8192'), 8192 * 1024 * 1024);
});

test('applyDiskCacheSizeSwitch appends the switch only for a real size', () => {
  const calls = [];
  const app = { commandLine: { appendSwitch: (...a) => calls.push(a) } };
  assert.strictEqual(applyDiskCacheSizeSwitch(app, { browserCacheSizeMB: 0 }), null);
  assert.strictEqual(applyDiskCacheSizeSwitch(app, {}), null);
  assert.deepStrictEqual(calls, []);
  applyDiskCacheSizeSwitch(app, { browserCacheSizeMB: 1024 });
  assert.deepStrictEqual(calls, [['disk-cache-size', String(1024 * 1024 * 1024)]]);
});
