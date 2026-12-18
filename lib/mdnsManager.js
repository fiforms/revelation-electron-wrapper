// mDNS (bonjour-service) discovery for peering. Browses service type "revelation" when
// config.mdnsBrowse !== false (follower side) and publishes this instance when
// mode === 'network' && mdnsPublish === true (master side; TXT carries instanceId, pairingPort,
// httpsEnabled, pubKeyFingerprint ...). Discovered peers go to AppContext.mdnsPeers and are pushed
// to windows via 'mdns-peers-updated'. A discovered service that matches a paired master is
// re-verified with a follower-signed /peer/challenge before it is accepted as online; each candidate
// address (lanAddress.peerHostCandidates: the reply's source address first) is tried until one proves
// to be that master, and that address is what pairedPeerCache stores.
// Pairing itself is in peerPairing.js; the socket connection is in peerCommandClient.js.
// Driven from main.js (startup, reloadServers, quit). Doc: doc/dev/PEERING.md "Discovery".
const os = require('os');
const { app, BrowserWindow } = require('electron');
const { PEER_PROTOCOL_VERSION, generateChallenge, verifyPeerChallenge, fingerprintPublicKey } = require('./peerAuth');
const { followerRequest, isPairingRevokedError } = require('./peerHttp');
const { peerHostCandidates, pickPeerHost } = require('./lanAddress');

// Per-address timeout while probing candidates; a dead address (another adapter's) never answers.
const CANDIDATE_TIMEOUT_MS = 4000;

const SERVICE_TYPE = 'revelation';

const mdnsManager = {
  bonjour: null,
  service: null,
  browser: null,
  refreshInterval: null,
  peers: new Map(),

  refresh(AppContext) {
    const networkMode = AppContext.config.mode === 'network';
    const browseEnabled = AppContext.config.mdnsBrowse !== false;
    const publishRequested = AppContext.config.mdnsPublish === true;
    const discoveryEnabled = browseEnabled;
    const publishEnabled = networkMode && publishRequested;

    if (!discoveryEnabled && !publishEnabled) {
      this.stop(AppContext);
      return;
    }

    if (!this.ensureBonjour(AppContext)) return;

    if (discoveryEnabled) {
      this.ensureBrowser(AppContext);
    } else {
      if (this.browser) {
        this.browser.removeAllListeners();
        this.browser.stop();
        this.browser = null;
      }
      this.peers.clear();
      this.emitPeers(AppContext);
      if (this.refreshInterval) {
        clearInterval(this.refreshInterval);
        this.refreshInterval = null;
      }
    }

    if (publishEnabled) {
      this.ensureService(AppContext);
    } else if (this.service) {
      this.service.stop();
      this.service = null;
      AppContext.log('mDNS publish stopped (discovery remains active).');
    }
  },

  ensureBonjour(AppContext) {
    let Bonjour;
    try {
      ({ Bonjour } = require('bonjour-service'));
    } catch (err) {
      AppContext.error(`mDNS unavailable (bonjour-service missing): ${err.message}`);
      return false;
    }

    if (!this.bonjour) this.bonjour = new Bonjour();
    return true;
  },

  ensureBrowser(AppContext) {
    if (this.browser) return;
    this.browser = this.bonjour.find({ type: SERVICE_TYPE });
    this.browser.on('up', (service) => this.handleServiceUp(AppContext, service));
    this.browser.on('down', (service) => this.handleServiceDown(AppContext, service));

    if (!this.refreshInterval) {
      this.refreshInterval = setInterval(() => {
        if (this.browser) this.browser.update();
      }, 15000);
    }

    AppContext.log(`mDNS browse started (${SERVICE_TYPE}).`);
  },

  ensureService(AppContext) {
    const instanceId = AppContext.config.mdnsInstanceId;
    const instanceName = AppContext.config.mdnsInstanceName || defaultInstanceName();
    const port = AppContext.config.viteServerPort;
    const pairingPort = AppContext.config.viteServerPort; // same as `port`: /peer/* is served by the local server
    const mode = AppContext.config.mode;
    const host = mdnsHostname();

    const needsRestart = !this.service ||
      this.service.name !== instanceName ||
      this.service.port !== port;

    if (!needsRestart) return;
    if (this.service) {
      this.service.stop();
      this.service = null;
    }

    this.service = this.bonjour.publish({
      name: instanceName,
      type: SERVICE_TYPE,
      host,
      port,
      disableIPv6: true,
      txt: {
        instanceId,
        mode,
        version: app.getVersion(),
        hostname: os.hostname(),
        pairingPort,
        httpsEnabled: AppContext.config.httpsEnabled === true ? 'true' : 'false',
        pubKeyFingerprint: fingerprintPublicKey(AppContext.config.peerRsaPublicKey || '')
      }
    });

    this.service.on('error', (err) => {
      AppContext.error('mDNS publish error:', err.message);
    });

    AppContext.log(`mDNS announce started on ${host}: ${instanceName} (${SERVICE_TYPE})`);
  },

  stop(AppContext, { keepBonjour = false } = {}) {
    if (this.browser) {
      this.browser.removeAllListeners();
      this.browser.stop();
      this.browser = null;
    }
    if (this.service) {
      this.service.stop();
      this.service = null;
    }
    this.peers.clear();
    this.emitPeers(AppContext);

    if (this.refreshInterval) {
      clearInterval(this.refreshInterval);
      this.refreshInterval = null;
    }

    if (this.bonjour && !keepBonjour) {
      this.bonjour.destroy();
      this.bonjour = null;
    }
  },

  handleServiceUp(AppContext, service) {
    const instanceId = service.txt?.instanceId;
    if (instanceId && instanceId === AppContext.config.mdnsInstanceId) return;

    const pairedMaster = instanceId ? findPairedMaster(AppContext, instanceId) : null;
    // A master that must be paired again is only a location hint until then:
    // re-pairing verifies its pinned key, and nothing connects to it meanwhile.
    if (pairedMaster && (pairedMaster.needsRepair || Number(pairedMaster.peerProtocol) !== PEER_PROTOCOL_VERSION)) {
      this.addPeer(AppContext, service, instanceId);
      cachePairedPeer(AppContext, instanceId, service);
      this.emitPeers(AppContext);
      return;
    }
    if (pairedMaster) {
      verifyPairedMaster(AppContext, service, pairedMaster)
        .then((verifiedHost) => {
          if (!verifiedHost) return;
          this.addPeer(AppContext, service, instanceId);
          cachePairedPeer(AppContext, instanceId, service, verifiedHost);
          this.emitPeers(AppContext);
        })
        .catch((err) => {
          AppContext.error(`mDNS peer verification errored for ${instanceId}: ${err.message}`);
        });
      return;
    }

    this.addPeer(AppContext, service, instanceId);
    this.emitPeers(AppContext);
  },

  handleServiceDown(AppContext, service) {
    const instanceId = service.txt?.instanceId;
    const key = instanceId || `${service.name}:${service.host}:${service.port}`;
    if (this.peers.delete(key)) {
      this.emitPeers(AppContext);
    }
    if (instanceId) {
      AppContext.pairedPeerCache?.delete(instanceId);
    }
  },

  addPeer(AppContext, service, instanceId) {
    const key = instanceId || `${service.name}:${service.host}:${service.port}`;
    this.peers.set(key, {
      instanceId: instanceId || null,
      name: service.name,
      host: service.host,
      port: service.port,
      addresses: service.addresses || [],
      refererAddress: service.referer?.address || null,
      txt: service.txt || {}
    });
  },

  emitPeers(AppContext) {
    const peers = Array.from(this.peers.values());
    AppContext.mdnsPeers = peers;
    const windows = BrowserWindow.getAllWindows();
    if (!windows.length) return;
    windows.forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send('mdns-peers-updated', peers);
      }
    });
  }
};

function defaultInstanceName() {
  const username = os.userInfo().username || 'user';
  return `${username}@${os.hostname()}`;
}

function mdnsHostname() {
  const hostname = os.hostname();
  return hostname.endsWith('.local') ? hostname : `${hostname}.local`;
}

function findPairedMaster(AppContext, instanceId) {
  return Array.isArray(AppContext.config.pairedMasters)
    ? AppContext.config.pairedMasters.find((peer) => peer.instanceId === instanceId)
    : null;
}

// `host` is the address verified to reach this master, else the best candidate.
function cachePairedPeer(AppContext, instanceId, service, host = pickPeerHost(service)) {
  if (!AppContext.pairedPeerCache) {
    AppContext.pairedPeerCache = new Map();
  }
  // `host` must be the IP, not service.host (`<name>.local`): peerCommandClient connects to it and
  // rewrites pushed presentation URLs to it, so a .local name here made the follower's presentation
  // window resolve mDNS for every asset (blank window / missing images on flaky-multicast networks).
  AppContext.pairedPeerCache.set(instanceId, {
    host,
    mdnsHost: service.host || null,
    port: service.port,
    addresses: service.addresses || [],
    refererAddress: service.referer?.address || null,
    hostname: service.txt?.hostname || null,
    lastSeen: new Date().toISOString()
  });
}

// Resolves to the address that answered the challenge with the pinned key, or null. Addresses that are
// unreachable or turn out to be some other machine are skipped. "Pairing revoked" is acted on only if no
// address verifies: another Revelation instance reachable at a stray address would also say "not paired".
async function verifyPairedMaster(AppContext, service, pairedMaster) {
  if (!pairedMaster?.peerPublicKey) {
    AppContext.error(
      `mDNS peer verification failed for ${pairedMaster?.instanceId || 'unknown'}: ` +
      'pairing predates the peer keypair split — unpair and pair again.'
    );
    return null;
  }

  const candidates = peerHostCandidates(service);
  const pairingPort = service.port || service.txt?.pairingPort;
  if (!candidates.length || !pairingPort) {
    AppContext.error('mDNS peer verification failed: missing host or port.');
    return null;
  }

  const peerHttpsEnabled = service.txt?.httpsEnabled === 'true';
  const protocol = peerHttpsEnabled ? 'https' : 'http';
  const failures = [];
  let revoked = false;

  for (const host of candidates) {
    const challenge = generateChallenge();
    try {
      const response = await followerRequest(
        AppContext,
        `${protocol}://${host}:${pairingPort}`,
        pairedMaster.instanceId,
        '/peer/challenge',
        'challenge',
        { extra: challenge, body: { challenge }, timeoutMs: CANDIDATE_TIMEOUT_MS }
      );
      if (!response.signature) {
        throw new Error('Missing signature.');
      }
      if (!verifyPeerChallenge(pairedMaster.peerPublicKey, challenge, response.signature)) {
        throw new Error('Challenge verification failed.');
      }
      AppContext.log(`mDNS peer verified: ${pairedMaster.instanceId} (${service.name}) at ${host}`);
      return host;
    } catch (err) {
      if (isPairingRevokedError(err)) revoked = true;
      failures.push(`${host}: ${err.message}`);
    }
  }

  if (revoked) {
    // Required here, not at the top: configManager loads this module, and
    // peerPairing needs configManager fully loaded.
    require('./peerPairing').markMasterNeedsRepair(AppContext, pairedMaster.instanceId, 'revoked');
  }

  AppContext.error(`mDNS peer verification failed for ${pairedMaster.instanceId}: ${failures.join('; ')}`);
  return null;
}

module.exports = { mdnsManager, defaultInstanceName };
