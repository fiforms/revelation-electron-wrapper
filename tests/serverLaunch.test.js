// How the wrapper starts the local server (lib/serverManager.js startServers) and how it knows the server is up
// (waitForServer), checked against the real revelation/server/main.js: the script and arguments forked, that the
// server accepts those arguments, and that a running plain server passes the readiness check. The fork itself is
// stubbed (no Electron utility process here); the readiness check runs against a real server in this process.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { installElectronStub, electronStub } = require('./helpers/electron-stub');

installElectronStub();

const REVELATION_DIR = path.resolve(__dirname, '..', 'revelation');

function fakeProcess() {
  const proc = new EventEmitter();
  proc.posted = [];
  proc.postMessage = (m) => proc.posted.push(m);
  proc.kill = () => proc.emit('exit', 0);
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  return proc;
}

async function startWithStub(mode) {
  const { serverManager } = require('../lib/serverManager');
  const forks = [];
  electronStub.utilityProcess.fork = (script, args, options) => {
    const proc = fakeProcess();
    forks.push({ script, args, options, proc });
    return proc;
  };
  // A throwaway revelationDir: startServers writes reveal-remote.js into it, and the fork is stubbed anyway.
  const revelationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-launch-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const AppContext = {
    config: {
      viteServerPort: port, apiServerPort: port + 900, presentationsDir: '/tmp/decks', key: 'k123',
      pluginFolder: '/tmp/plugins', revelationDir, httpsEnabled: false, useRemotePublicServer: false
    },
    log() {}, error() {}
  };
  try {
    await serverManager.startServers(mode, AppContext);
  } finally {
    serverManager.viteProc = null;
    delete electronStub.utilityProcess.fork;
    fs.rmSync(revelationDir, { recursive: true, force: true });
  }
  assert.strictEqual(forks.length, 1);
  return { ...forks[0], revelationDir, port: AppContext.config.viteServerPort };
}

test('startServers forks revelation/server/main.js (not Vite) with the GUI environment', async () => {
  const launch = await startWithStub('localhost');
  assert.strictEqual(launch.script, path.join(launch.revelationDir, 'server', 'main.js'));
  assert.deepStrictEqual(launch.args, ['--port', String(launch.port)]);
  assert.strictEqual(launch.options.cwd, launch.revelationDir);
  const env = launch.options.env;
  assert.strictEqual(env.REVELATION_GUI, 'true');
  assert.strictEqual(env.PRESENTATIONS_DIR_OVERRIDE, '/tmp/decks');
  assert.strictEqual(env.PRESENTATIONS_KEY_OVERRIDE, 'k123');
  assert.strictEqual(env.PLUGINS_DIR_OVERRIDE, '/tmp/plugins');
  assert.ok(env.USER_DATA_DIR);
  assert.ok(!('VITE_HTTPS_CERT' in env), 'no HTTPS unless enabled');
  assert.ok(!/vite/i.test(launch.options.serviceName));
});

test('the forked arguments are what server/main.js understands: localhost by default, every interface in network mode', async () => {
  const { parseArgs } = require(path.join(REVELATION_DIR, 'server', 'main.js'));
  const local = await startWithStub('localhost');
  assert.deepStrictEqual(parseArgs(local.args), { port: local.port, host: 'localhost' });
  const network = await startWithStub('network');
  assert.deepStrictEqual(network.args, ['--host', '--port', String(network.port)]);
  assert.deepStrictEqual(parseArgs(network.args), { port: network.port, host: '0.0.0.0' });
  assert.ok(fs.existsSync(path.join(REVELATION_DIR, 'server', 'main.js')), 'the script the wrapper forks exists');
});

test('waitForServer accepts the real plain server once it serves HTML on /', async () => {
  const { serverManager } = require('../lib/serverManager');
  const { startRevelationServer } = require(path.join(REVELATION_DIR, 'server', 'main.js'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'server-launch-real-'));
  const presentationsDir = path.join(tmp, 'presentations');
  fs.mkdirSync(presentationsDir);
  const realLog = console.log;
  console.log = () => {};
  const server = await startRevelationServer({
    port: 0, host: '127.0.0.1', env: {}, argv: [], parentPort: null,
    presentationsDir, key: 'k123', gui: true, userDataDir: path.join(tmp, 'userData')
  });
  serverManager.viteProc = fakeProcess(); // waitForServer only checks that a process is registered
  try {
    await serverManager.waitForServer(`http://127.0.0.1:${server.port}/`, 5000, 50);
  } finally {
    serverManager.viteProc = null;
    await server.close();
    console.log = realLog;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the userData mirror is re-synced when it lacks the server or its browser modules', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'appResources.js'), 'utf8');
  const probes = src.slice(src.indexOf('runtimeProbeFiles'), src.indexOf('missingRuntimeFiles'));
  assert.match(probes, /'server', 'main\.js'/);
  assert.match(probes, /'dist', 'vendor', 'importmap\.json'/);
  assert.doesNotMatch(probes, /vite/);
});

// The CLI end to end, as a child process with the environment startServers builds (a plain Node child stands in
// for Electron's utility process; process.parentPort is then absent, which the server tolerates).
function spawnServer(args, env) {
  const { spawn } = require('child_process');
  const child = spawn(process.execPath, [path.join(REVELATION_DIR, 'server', 'main.js'), ...args], {
    cwd: REVELATION_DIR, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  return { child, exited, output: () => output };
}

test('server/main.js as a process: serves the wrapper configuration from the environment; a taken port exits non-zero', async () => {
  const net = require('net');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'server-launch-cli-'));
  const presentationsDir = path.join(tmp, 'presentations');
  fs.mkdirSync(path.join(presentationsDir, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(presentationsDir, 'demo', 'presentation.md'), '---\ntitle: CLI Deck\n---\n# x\n');
  const blocker = net.createServer().listen(0, 'localhost'); // the address the server binds without --host
  await new Promise((r) => blocker.once('listening', r));
  const takenPort = blocker.address().port;
  const env = {
    REVELATION_GUI: 'true', PRESENTATIONS_DIR_OVERRIDE: presentationsDir, PRESENTATIONS_KEY_OVERRIDE: 'clikey',
    USER_DATA_DIR: path.join(tmp, 'userData')
  };
  const run = spawnServer(['--port', '0'], env);
  try {
    let port = null;
    for (let i = 0; i < 100 && !port; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
      port = Number(run.output().match(/listening on http:\/\/localhost:(\d+)/)?.[1]) || null;
    }
    assert.ok(port, `server did not report its port:\n${run.output()}`);
    const index = await (await fetch(`http://localhost:${port}/presentations_clikey/index.json`)).json();
    assert.deepStrictEqual(index.map((e) => e.title), ['CLI Deck']);
    assert.strictEqual((await fetch(`http://localhost:${port}/presentations.html`)).status, 200);

    const clash = spawnServer(['--port', String(takenPort)], env);
    const timer = setTimeout(() => clash.child.kill(), 10000);
    const code = await clash.exited;
    clearTimeout(timer);
    assert.notStrictEqual(code, 0, 'a taken port is an error, not a silent move to another port');
    assert.match(clash.output(), /Port in use/);
  } finally {
    run.child.kill();
    await run.exited;
    blocker.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
