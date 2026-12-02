// isPortAvailable / findAvailablePort must treat a port as taken when another app is listening on it,
// however that app bound it (the macOS Bitfocus Companion conflict on port 8000).
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const { installElectronStub } = require('./helpers/electron-stub');

installElectronStub();

function listen(host) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, host, () => resolve(srv));
  });
}

test('isPortAvailable: a loopback-only listener makes the port unavailable', async () => {
  const { isPortAvailable, findAvailablePort } = require('../lib/serverManager');
  const srv = await listen('127.0.0.1');
  const port = srv.address().port;
  try {
    assert.strictEqual(await isPortAvailable(port), false);
    const result = await findAvailablePort(port, 5);
    assert.ok(result && result.port !== port && result.changed);
  } finally {
    await new Promise((r) => srv.close(r));
  }
  assert.strictEqual(await isPortAvailable(port), true);
});
