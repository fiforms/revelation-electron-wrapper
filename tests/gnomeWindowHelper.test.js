// lib/gnomeWindowHelper.js placeWindow: a successful placement is re-applied (Chromium's own fullscreen
// request can land after the first move and send the window to the monitor under the cursor), the window
// title token stays set until the last repeat, and failures are not repeated. A fake `gdbus` on PATH
// stands in for the GNOME Shell extension.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { installElectronStub } = require('./helpers/electron-stub');

installElectronStub();

function setup(reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdbus-fake-'));
  const log = path.join(dir, 'calls.log');
  fs.writeFileSync(path.join(dir, 'gdbus'), `#!/bin/sh\necho "$@" >> "${log}"\necho "${reply}"\n`, { mode: 0o755 });
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
  process.env.XDG_SESSION_TYPE = 'wayland';
  process.env.XDG_CURRENT_DESKTOP = 'GNOME';
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  return { dir, calls };
}

function fakeWindow() {
  const win = new EventEmitter();
  win.titles = [];
  win.isDestroyed = () => false;
  win.setTitle = (t) => win.titles.push(t);
  win.webContents = { getTitle: () => 'Page' };
  return win;
}

test('placeWindow repeats a successful placement and restores the title afterwards', async () => {
  const { dir, calls } = setup("('placed',)");
  const helper = require('../lib/gnomeWindowHelper');
  helper.reassertDelaysMs = [5, 5];
  try {
    const win = fakeWindow();
    const result = await helper.placeWindow(win, { x: 1920, y: 0, width: 1920, height: 1080 }, { fullscreen: true });
    assert.strictEqual(result, 'placed');
    const placeCalls = calls().filter((c) => c.includes('PlaceWindow'));
    assert.strictEqual(placeCalls.length, 3); // first placement + 2 repeats
    assert.ok(placeCalls.every((c) => c === placeCalls[0]), 'repeats use the same token and bounds');
    assert.match(placeCalls[0], /-- revelation-place:[0-9a-f]{32} 1920 0 1920 1080 true/);
    assert.match(win.titles[0], /^revelation-place:/);
    assert.strictEqual(win.titles[win.titles.length - 1], 'Page');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('placeWindow does not repeat when the helper reports no-monitor', async () => {
  const { dir, calls } = setup("('no-monitor',)");
  const helper = require('../lib/gnomeWindowHelper');
  helper.reassertDelaysMs = [5, 5];
  try {
    const result = await helper.placeWindow(fakeWindow(), { x: 0, y: 0, width: 10, height: 10 });
    assert.strictEqual(result, 'no-monitor');
    assert.strictEqual(calls().filter((c) => c.includes('PlaceWindow')).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
