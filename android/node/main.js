// android/node/main.js: the Node side of the Android app, run by nodejs-mobile (Node 18) as
// nodejs-project/main.js. android/scripts/prepare-node-project.js copies it into the bundle next to
// the trimmed revelation/ tree.
//
// argv[2]: path of a JSON config file the app writes before each start:
//   { port, host, presentationsDir, userDataDir, pluginsDir, cacheDir, key, controlSocket, sampleDir,
//     appVersion, deviceName }
//   host is where the server listens while master mode is off ('127.0.0.1': this device only). With
//   master mode on (./peer.js, userData/config.json mdnsPublish) it listens on '0.0.0.0', so
//   followers on the LAN can pair and open pushed presentations; access is then as in the desktop's
//   network mode (key in the path; index.json, /admin and /peer/status stay loopback-only).
//
// Starts revelation/server/main.js's startRevelationServer in custom-path GUI mode with
// watch: false (nothing but this app changes the files; the app sends `rebuild-index` after an
// import), and stands in for Electron's parentPort with a control channel:
//   a Unix socket at `controlSocket` in the app's private files dir (mode 0600, so neither
//   pages in the WebView nor other apps can reach it). Messages are JSON, one per line, in both
//   directions: the app sends what Electron's main process would post to the server's
//   parentPort ({type:'rebuild-index'}, peer fan-out commands...), and receives what the
//   server posts back. The server also reports {type:'server-ready', port, key} and
//   {type:'server-error', message}. Import and delete requests are handled by ./import.js.
// Peer master mode (the protocol itself is revelation/server/peer-server.js; these only manage it):
//   {type:'peer-get', requestId}                     -> {type:'peer-state', requestId, ...state}
//   {type:'peer-set', requestId, enabled?, name?}    -> peer-state; restarts the server in this
//                                                       process when the listen address changes
//   {type:'peer-new-pin', requestId}                 -> peer-state
//   state: ./peer.js state() plus `connected` (instance ids with a live /peer-commands socket)
//   and `error` when a change failed. Forget and fan-out go straight to peer-server
//   ({type:'peer-forget-follower', instanceId} / {type:'peer-command', command}).
// Plugins: the bundle's plugins/ folder (browser halves staged by prepare-node-project.js) is the
// server's pluginsDir, served at /plugins_<key>/; writePluginsIndex() turns plugins-android.json into
// the plugins.json pages fetch, with each baseURL under this run's key. (config.pluginsDir is used
// only if the bundle has no plugins.)
// Gotchas: nodejs-mobile can start Node only once per process; the app keeps this running for
// the life of its process. stdout/stderr go to logcat (tag NODEJS-MOBILE).
'use strict';
// Node 18 has File only as buffer.File; undici (cheerio's dependency, used to sanitize SVGs on
// import) expects the Node 20 global. Must run before anything requires cheerio.
globalThis.File ??= require('buffer').File;

const fs = require('fs');
const net = require('net');
const path = require('path');
const { EventEmitter } = require('events');

const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const { startRevelationServer } = require('./revelation/server/main.js');
const { createImportHandler } = require('./import.js');
const { createPeerSettings } = require('./peer.js');
const http = require('http');

// --- control channel (parentPort stand-in) ---------------------------------------------------
const clients = new Set();
const parentPort = new EventEmitter();
parentPort.postMessage = (message) => {
  const line = `${JSON.stringify(message)}\n`;
  for (const socket of clients) socket.write(line);
};

function startControlChannel(socketPath) {
  fs.rmSync(socketPath, { force: true });
  const server = net.createServer((socket) => {
    clients.add(socket);
    socket.setEncoding('utf8');
    let buffered = '';
    socket.on('data', (chunk) => {
      buffered += chunk;
      let newline;
      while ((newline = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (!line) continue;
        try {
          parentPort.emit('message', { data: JSON.parse(line) });
        } catch (err) {
          console.error(`[control] bad message: ${err.message}`);
        }
      }
    });
    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => clients.delete(socket));
  });
  server.listen(socketPath, () => fs.chmodSync(socketPath, 0o600));
  return server;
}

// --- first run: a sample presentation --------------------------------------------------------
function seedSample() {
  fs.mkdirSync(config.presentationsDir, { recursive: true });
  const hasAny = fs.readdirSync(config.presentationsDir).some((name) => !name.startsWith('_') && !name.startsWith('.'));
  if (hasAny || !config.sampleDir || !fs.existsSync(config.sampleDir)) return;
  for (const name of fs.readdirSync(config.sampleDir)) {
    fs.cpSync(path.join(config.sampleDir, name), path.join(config.presentationsDir, name), { recursive: true });
  }
}

function writePluginsIndex() {
  const bundled = path.join(__dirname, 'plugins');
  const template = path.join(bundled, 'plugins-android.json');
  if (!fs.existsSync(template)) return config.pluginsDir;
  const entries = JSON.parse(fs.readFileSync(template, 'utf8'));
  const list = {};
  for (const [name, entry] of Object.entries(entries)) {
    list[name] = { ...entry, baseURL: `/plugins_${config.key}/${name}` };
  }
  fs.writeFileSync(path.join(bundled, 'plugins.json'), JSON.stringify(list, null, 2));
  return bundled;
}

async function main() {
  if (config.controlSocket) startControlChannel(config.controlSocket);
  seedSample();
  // As the desktop does (lib/configManager.js): the shared media library lives here, and without the
  // folder the server writes no _media/index.json, so the media library page fails to load.
  fs.mkdirSync(path.join(config.presentationsDir, '_media'), { recursive: true });
  fs.mkdirSync(config.userDataDir, { recursive: true });
  fs.mkdirSync(config.pluginsDir, { recursive: true });
  const pluginsDir = writePluginsIndex();

  const peer = createPeerSettings({ userDataDir: config.userDataDir, defaultName: config.deviceName });
  peer.load();
  const hostFor = (masterMode) => (masterMode ? '0.0.0.0' : config.host || '127.0.0.1');
  let host = hostFor(peer.enabled());

  const start = async (listenHost) => {
    const started = await startRevelationServer({
      port: config.port,
      host: listenHost,
      env: {},
      argv: [],
      gui: true,
      watch: false,
      parentPort,
      presentationsDir: config.presentationsDir,
      key: config.key,
      pluginsDir,
      userDataDir: config.userDataDir
    });
    console.log(`REVELation server listening on ${listenHost}:${started.port}`);
    return started;
  };
  let server = await start(host);

  const importer = createImportHandler({
    presentationsDir: config.presentationsDir,
    cacheDir: config.cacheDir,
    appVersion: config.appVersion || '',
    post: (message) => parentPort.postMessage(message),
    rebuildIndex: () => server.app.rebuildIndex()
  });
  parentPort.on('message', ({ data }) => importer.handleMessage(data));

  // Live /peer-commands connections, from peer-server's own status route (loopback only).
  const connectedFollowers = () => new Promise((resolve) => {
    if (!peer.enabled()) return resolve([]);
    const req = http.get({ host: '127.0.0.1', port: server.port, path: '/peer/status', timeout: 2000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          const ids = (JSON.parse(body).activeFollowers || []).map((f) => f.instanceId).filter(Boolean);
          resolve([...new Set(ids)]);
        } catch {
          resolve([]);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve([]));
  });

  // One peer request at a time: a restart must not overlap another.
  let peerQueue = Promise.resolve();
  const replyState = async (requestId, error) => {
    parentPort.postMessage({ type: 'peer-state', requestId, ...peer.state(), connected: await connectedFollowers(), ...(error ? { error } : {}) });
  };
  const applyListenHost = async () => {
    const wanted = hostFor(peer.enabled());
    if (wanted === host) return;
    await server.close();
    host = wanted;
    server = await start(host);
  };
  parentPort.on('message', ({ data }) => {
    const handlers = {
      'peer-get': async () => {},
      'peer-set': async () => {
        peer.update({ enabled: data.enabled, name: data.name });
        await applyListenHost();
      },
      'peer-new-pin': async () => peer.newPin()
    };
    const handler = handlers[data?.type];
    if (!handler) return;
    const requestId = data.requestId || null;
    peerQueue = peerQueue.then(async () => {
      let error = null;
      try {
        await handler();
      } catch (err) {
        console.error(`[peer] ${data.type} failed: ${err.stack || err.message}`);
        error = err.message;
        // Never stay without a server: fall back to this device only.
        if (!server || server.httpServer?.listening === false) {
          try { peer.update({ enabled: false }); host = hostFor(false); server = await start(host); } catch (e) { error = `${error}; ${e.message}`; }
        }
      }
      await replyState(requestId, error);
    });
  });

  parentPort.postMessage({ type: 'server-ready', port: server.port, key: config.key });
}

main().catch((err) => {
  console.error(`REVELation server failed: ${err.stack || err.message}`);
  parentPort.postMessage({ type: 'server-error', message: err.message });
});
