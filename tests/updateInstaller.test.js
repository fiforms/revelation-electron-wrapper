// Auto-update: which builds can "Update Now" (lib/updateInstaller.js), and the update-available dialog in
// lib/updateChecker.js falling back to "Download" (open the release page) where they can't.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { installElectronStub, electronStub } = require('./helpers/electron-stub');
installElectronStub();

const { getAutoUpdateSupport, startUpdate, RELEASES_PAGE_URL } = require('../lib/updateInstaller');
const { checkForUpdates } = require('../lib/updateChecker');

const RES = path.join(path.sep, 'opt', 'app', 'resources');
const existsOnly = (...names) => (p) => names.some((n) => p === path.join(RES, n));

test('getAutoUpdateSupport: dev runs are never auto-updated', () => {
  const r = getAutoUpdateSupport({ platform: 'win32', isPackaged: false, resourcesPath: RES, env: {}, exists: () => true });
  assert.deepStrictEqual(r, { supported: false, reason: 'not-packaged' });
});

test('getAutoUpdateSupport: macOS falls back to Download (ad-hoc signed builds cannot use Squirrel.Mac)', () => {
  const r = getAutoUpdateSupport({ platform: 'darwin', isPackaged: true, resourcesPath: RES, env: {}, exists: () => true });
  assert.strictEqual(r.supported, false);
  assert.strictEqual(r.reason, 'macos-unsigned');
});

test('getAutoUpdateSupport: Windows needs app-update.yml (written only when build.publish is set)', () => {
  const base = { platform: 'win32', isPackaged: true, resourcesPath: RES, env: {} };
  assert.strictEqual(getAutoUpdateSupport({ ...base, exists: existsOnly('app-update.yml') }).supported, true);
  assert.strictEqual(getAutoUpdateSupport({ ...base, exists: () => false }).reason, 'no-update-config');
});

test('getAutoUpdateSupport: Linux needs package-type (deb/rpm) or an AppImage', () => {
  const base = { platform: 'linux', isPackaged: true, resourcesPath: RES };
  assert.strictEqual(getAutoUpdateSupport({ ...base, env: {}, exists: existsOnly('app-update.yml', 'package-type') }).supported, true);
  assert.strictEqual(getAutoUpdateSupport({ ...base, env: { APPIMAGE: '/x.AppImage' }, exists: existsOnly('app-update.yml') }).supported, true);
  assert.strictEqual(getAutoUpdateSupport({ ...base, env: {}, exists: existsOnly('app-update.yml') }).reason, 'unknown-linux-package');
});

test('getAutoUpdateSupport: other platforms are unsupported', () => {
  const r = getAutoUpdateSupport({ platform: 'freebsd', isPackaged: true, resourcesPath: RES, env: {}, exists: () => true });
  assert.strictEqual(r.supported, false);
});

function fakeContext() {
  const logs = [];
  return {
    config: { updateCheckEnabled: true },
    win: { isDestroyed: () => false, setProgressBar() {}, webContents: { send() {} } },
    translate: (s) => s,
    log: (...a) => logs.push(a.join(' ')),
    error: (...a) => logs.push(a.join(' ')),
    logs
  };
}

test('update dialog: an unsupported build offers Download and opens the release page', async () => {
  const realFetch = global.fetch;
  const opened = [];
  let shownButtons = null;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ tag_name: 'v999.0.0', html_url: 'https://github.com/fiforms/revelation-electron-wrapper/releases/tag/v999.0.0' })
  });
  electronStub.dialog.showMessageBox = async (_win, opts) => { shownButtons = opts.buttons; return { response: 0 }; };
  electronStub.shell.openExternal = async (url) => { opened.push(url); };
  try {
    const result = await checkForUpdates(fakeContext(), { force: true });
    assert.strictEqual(result.status, 'update-available');
    assert.strictEqual(shownButtons[0], 'Download'); // the test runs unpackaged, so no Update Now
    assert.deepStrictEqual(opened, ['https://github.com/fiforms/revelation-electron-wrapper/releases/tag/v999.0.0']);
  } finally {
    global.fetch = realFetch;
    delete electronStub.dialog.showMessageBox;
    delete electronStub.shell.openExternal;
  }
});

test('startUpdate: on an unsupported build it opens the release page instead of loading electron-updater', async () => {
  const opened = [];
  electronStub.shell.openExternal = async (url) => { opened.push(url); };
  try {
    const result = await startUpdate(fakeContext(), { version: '999.0.0' });
    assert.strictEqual(result.status, 'unsupported');
    assert.deepStrictEqual(opened, [RELEASES_PAGE_URL]);
    assert.strictEqual(require.cache[require.resolve('electron-updater')], undefined);
  } finally {
    delete electronStub.shell.openExternal;
  }
});
