// Follower side of master/follower slide sync, plus the master-side fan-out helper.
//  - peerCommandClient: every 10s, for each config.pairedMasters entry, POSTs /peer/socket-info
//    (follower-signed), verifies the master's signature over `token:expiresAt:socketPath`, and
//    opens a socket.io connection to /peer-commands. Incoming 'peer-command' events go to
//    handlePeerCommand (open-presentation, navigate-slide, close-presentation, else the plugin
//    handlers in AppContext.pluginPeerCommandHandlers). Masters flagged needsRepair are skipped.
//  - sendPeerCommand: master side; hands a command to the server process (serverManager.requestVite)
//    which owns the /peer-commands socket server (revelation/server/peer-server.js). Deliberately not HTTP.
// Started/stopped from main.js; sendPeerCommand/getMasterStatuses are used by otherEventHandlers.js
// and plugins/immich. Security: open-presentation only accepts http(s) URLs, and may rewrite the
// URL authority to the master's address (NAT-compat / private-host rewrite).
// Both directions report pushes to lib/peerPushTracker.js (used by the credit_ccli usage log).
const { URL } = require('url');
const path = require('path');
const { PEER_PROTOCOL_VERSION, verifyPeerSocketPayload, buildSocketPayload } = require('./peerAuth');
const { followerRequest, isPairingRevokedError } = require('./peerHttp');
const { markMasterNeedsRepair } = require('./peerPairing');
const { serverManager } = require('./serverManager');
const { presentationWindow } = require('./presentationWindow');
const { noteIncomingPush, noteOutgoingPush, clearOutgoingPush } = require('./peerPushTracker');

const SOCKET_INFO_ENDPOINT = '/peer/socket-info';
const REFRESH_INTERVAL_MS = 10000;

function loadSocketClient(AppContext) {
  try {
    return require('socket.io-client');
  } catch (err) {
    const altPath = path.join(AppContext.config.revelationDir, 'node_modules', 'socket.io-client');
    return require(altPath);
  }
}

function resolveMasterConnection(AppContext, master) {
  if (!master?.instanceId) return null;
  const cache = AppContext.pairedPeerCache || new Map();
  const cached = cache.get(master.instanceId);
  if (cached?.host && cached?.port) {
    return {
      master,
      host: cached.host,
      port: cached.port
    };
  }

  if (master.hostHint && master.pairingPortHint) {
    return {
      master,
      host: master.hostHint,
      port: master.pairingPortHint
    };
  }

  return null;
}

function normalizeHost(host) {
  return String(host || '').trim().toLowerCase();
}

function normalizePort(port, fallback = null) {
  const parsed = Number.parseInt(port, 10);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return fallback;
}

function isPrivateOrLocalHost(hostname) {
  if (!hostname) return false;
  const h = hostname.toLowerCase();
  if (h === 'localhost') return true;
  if (/^127\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  return false;
}

function rewriteUrlAuthority(rawUrl, host, port) {
  const parsed = new URL(rawUrl);
  parsed.hostname = host;
  parsed.port = String(port);
  return parsed.toString();
}

function shouldRewriteForMaster(master, selection, parsedUrl) {
  if (!isPrivateOrLocalHost(parsedUrl.hostname)) return { enabled: false, reason: 'external-url' };
  if (master?.natCompatibility === true) return { enabled: true, reason: 'nat-compat' };
  if (!selection?.host || !selection?.port) return { enabled: false, reason: 'no-endpoint' };

  const targetHost = normalizeHost(selection.host);
  const targetPort = normalizePort(selection.port, null);
  if (!targetHost || !targetPort) return { enabled: false, reason: 'invalid-endpoint' };

  const topHostMismatch = normalizeHost(parsedUrl.hostname) !== targetHost;
  const topPortMismatch = normalizePort(parsedUrl.port, normalizePort(parsedUrl.protocol === 'https:' ? 443 : 80, null)) !== targetPort;
  if (topHostMismatch || topPortMismatch) {
    return { enabled: true, reason: 'top-url-mismatch' };
  }

  const nestedSrc = parsedUrl.searchParams.get('src');
  if (nestedSrc) {
    try {
      const nested = new URL(nestedSrc);
      const nestedHostMismatch = normalizeHost(nested.hostname) !== targetHost;
      const nestedPortMismatch = normalizePort(nested.port, normalizePort(nested.protocol === 'https:' ? 443 : 80, null)) !== targetPort;
      if (nestedHostMismatch || nestedPortMismatch) {
        return { enabled: true, reason: 'nested-src-mismatch' };
      }
    } catch {
      // Ignore malformed nested src URL
    }
  }

  return { enabled: false, reason: 'already-matching' };
}

function maybeRewritePeerPresentationUrl(AppContext, sourceMasterId, url) {
  if (!url || !sourceMasterId) return url;
  const masters = Array.isArray(AppContext?.config?.pairedMasters)
    ? AppContext.config.pairedMasters
    : [];
  const master = masters.find((entry) => entry?.instanceId === sourceMasterId);

  const selection = resolveMasterConnection(AppContext, master);
  if (!selection?.host || !selection?.port) {
    if (master?.natCompatibility) {
      AppContext.error(`NAT compatibility URL rewrite skipped: missing host/port for master ${sourceMasterId}.`);
    }
    return url;
  }

  try {
    const parsed = new URL(url);
    const rewriteDecision = shouldRewriteForMaster(master, selection, parsed);
    if (!rewriteDecision.enabled) return url;

    let rewritten = rewriteUrlAuthority(url, selection.host, selection.port);
    const rewrittenParsed = new URL(rewritten);
    const nestedSrc = rewrittenParsed.searchParams.get('src');
    if (nestedSrc) {
      try {
        const rewrittenSrc = rewriteUrlAuthority(nestedSrc, selection.host, selection.port);
        rewrittenParsed.searchParams.set('src', rewrittenSrc);
        rewritten = rewrittenParsed.toString();
      } catch {
        // Keep rewritten top-level URL even if nested src is malformed.
      }
    }

    if (rewritten !== url) {
      AppContext.log(`Peer URL rewritten for ${sourceMasterId} (${rewriteDecision.reason}): ${url} -> ${rewritten}`);
    }
    return rewritten;
  } catch (err) {
    AppContext.error(`Peer URL rewrite failed for ${sourceMasterId}: ${err.message}`);
    return url;
  }
}

function handlePeerCommand(AppContext, command, sourceMasterId = 'unknown') {
  if (!command || typeof command !== 'object') return;

  AppContext.log(`Received peer command: ${command.type} from master ${sourceMasterId}`);

  const mainWindowPeerControlEnabled = AppContext?.config?.mainWindowOpenOnPeerPush !== false;

  switch (command.type) {
    case 'open-presentation': {
      const { url } = command.payload || {};
      if (!url) {
        AppContext.error('Peer command missing URL.');
        return;
      }
      let peerUrlProtocol;
      try {
        peerUrlProtocol = new URL(url).protocol;
      } catch {
        AppContext.error(`Rejecting peer open-presentation command with malformed URL from ${sourceMasterId}.`);
        return;
      }
      if (peerUrlProtocol !== 'http:' && peerUrlProtocol !== 'https:') {
        AppContext.error(`Rejecting peer open-presentation command with disallowed scheme '${peerUrlProtocol}' from ${sourceMasterId}.`);
        return;
      }
      const resolvedUrl = maybeRewritePeerPresentationUrl(AppContext, sourceMasterId, url);
      // Remember who pushed it (credit_ccli usage log records the pushing master).
      const pairedMaster = (AppContext.config?.pairedMasters || []).find((m) => m?.instanceId === sourceMasterId);
      noteIncomingPush({ masterId: sourceMasterId, masterName: pairedMaster?.name || '', url: resolvedUrl });
      if (mainWindowPeerControlEnabled) {
        presentationWindow.openWindow(AppContext, resolvedUrl, null, true);
      }
      presentationWindow.openAdditionalScreensForPeerUrl(AppContext, resolvedUrl);
      break;
    }
    case 'navigate-slide': {
      if (!mainWindowPeerControlEnabled) break;
      const { h, v } = command.payload || {};
      const safeH = Number.isFinite(Number(h)) ? Number(h) : 0;
      const safeV = Number.isFinite(Number(v)) ? Number(v) : 0;
      if (!presentationWindow.presWindow || presentationWindow.presWindow.isDestroyed()) break;
      presentationWindow.presWindow.webContents
        .executeJavaScript(`window.deck && window.deck.slide(${safeH}, ${safeV})`)
        .catch((err) => AppContext.error(`navigate-slide failed: ${err.message}`));
      break;
    }
    case 'close-presentation': {
      presentationWindow.syncPublishedScreenDefault?.(AppContext);
      if (mainWindowPeerControlEnabled) {
        if (presentationWindow.shouldUseAlwaysOpenBehavior?.(AppContext.config)) {
          presentationWindow.showDefaultOnMainPresentation(AppContext).catch((err) => {
            AppContext.error(`Failed to load main default screen: ${err.message}`);
          });
        } else {
          if (!presentationWindow.presWindow || presentationWindow.presWindow.isDestroyed()) {
            AppContext.log('No presentation window open — ignoring remote close command.');
          } else {
            AppContext.log('Closing presentation window on remote close command.');
            presentationWindow.closeWindow();
          }
        }
      }
      if (presentationWindow.shouldUseAlwaysOpenBehavior?.(AppContext.config)) {
        presentationWindow.showDefaultOnAdditionalScreens(AppContext).catch((err) => {
          AppContext.error(`Failed to load virtual peer default screen: ${err.message}`);
        });
      } else {
        presentationWindow.closeAdditionalScreens();
      }
      break;
    }
    default: {
      // Plugin extension point: plugins call AppContext.pluginPeerCommandHandlers.set(type, fn)
      // in their register() hook to handle custom peer command types without modifying this file.
      // Falls back to a log warning when no plugin claims the command.
      const handler = AppContext.pluginPeerCommandHandlers?.get(command.type);
      if (handler) {
        try {
          handler(command, sourceMasterId);
        } catch (err) {
          AppContext.error(`[peer-command] Plugin handler error for "${command.type}": ${err.message}`);
        }
      } else {
        AppContext.log(`Unhandled peer command: ${command.type}`);
      }
    }
  }
}

const peerCommandClient = {
  connections: new Map(),
  masterWarnings: new Map(),
  toastCooldowns: new Map(),
  masterErrorHosts: new Set(),
  refreshTimer: null,

  start(AppContext) {
    if (this.refreshTimer) return;
    this.refreshTimer = setInterval(() => {
      this.refreshConnection(AppContext).catch((err) => {
        AppContext.error(`Peer command refresh failed: ${err.message}`);
      });
    }, REFRESH_INTERVAL_MS);
    this.refreshConnection(AppContext).catch((err) => {
      AppContext.error(`Peer command refresh failed: ${err.message}`);
    });
  },

  stop() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.disconnectAll();
  },

  disconnectMaster(masterId) {
    const existing = this.connections.get(masterId);
    if (!existing?.socket) return;
    existing.socket.removeAllListeners();
    existing.socket.disconnect();
    this.connections.delete(masterId);
  },

  disconnectAll() {
    for (const masterId of this.connections.keys()) {
      this.disconnectMaster(masterId);
    }
    this.masterWarnings.clear();
    this.toastCooldowns.clear();
    this.masterErrorHosts.clear();
  },

  showToast(AppContext, key, message, cooldownMs = 0) {
    if (!AppContext?.win || AppContext.win.isDestroyed()) return;
    const now = Date.now();
    const lastAt = this.toastCooldowns.get(key) || 0;
    if (cooldownMs > 0 && now - lastAt < cooldownMs) return;
    this.toastCooldowns.set(key, now);
    AppContext.win.webContents.send('show-toast', message);
  },

  clearMasterErrorHost(hostKey) {
    if (!hostKey) return;
    this.masterErrorHosts.delete(hostKey);
  },

  showMasterErrorToastOnce(AppContext, hostKey, message) {
    if (!hostKey) {
      this.showToast(AppContext, `peer-connect-error:${message}`, message, 30000);
      return;
    }
    if (this.masterErrorHosts.has(hostKey)) return;
    this.masterErrorHosts.add(hostKey);
    this.showToast(AppContext, `peer-connect-error:${hostKey}`, message, 0);
  },

  setMasterWarning(AppContext, masterId, key, message) {
    if (!masterId) return;
    const previous = this.masterWarnings.get(masterId);
    if (previous === key) return;
    this.masterWarnings.set(masterId, key);
    AppContext.error(message);
  },

  clearMasterWarning(masterId) {
    if (!masterId) return;
    this.masterWarnings.delete(masterId);
  },

  // The master rejected this device's key: it was forgotten on the master, or
  // it was re-paired from elsewhere with a different key. Retrying cannot fix
  // that, so stop until the user pairs again.
  handleRevokedPairing(AppContext, master) {
    const masterId = master.instanceId;
    this.disconnectMaster(masterId);
    if (markMasterNeedsRepair(AppContext, masterId, 'revoked')) {
      const label = master.name || masterId;
      AppContext.error(`Master ${label} no longer recognizes this device; pairing must be renewed.`);
      this.showToast(
        AppContext,
        `peer-revoked:${masterId}`,
        `Master "${label}" no longer recognizes this device. Pair again in Settings → Peer Pairing.`,
        0
      );
    }
  },

  // Overlapping refreshes (a slow master outlasting the 10 s timer) would open duplicate sockets and
  // toasts, so a call made while one is running just joins it.
  refreshConnection(AppContext) {
    if (!this._refreshing) {
      this._refreshing = this._refreshConnectionOnce(AppContext).finally(() => { this._refreshing = null; });
    }
    return this._refreshing;
  },

  async _refreshConnectionOnce(AppContext) {
    if (AppContext.config.mdnsBrowse === false) {
      this.disconnectAll();
      return;
    }

    const masters = Array.isArray(AppContext.config.pairedMasters)
      ? AppContext.config.pairedMasters
      : [];
    if (!masters.length) {
      this.disconnectAll();
      return;
    }

    const desiredMasterIds = new Set();
    for (const master of masters) {
      if (!master?.instanceId) continue;
      desiredMasterIds.add(master.instanceId);
    }

    for (const masterId of this.connections.keys()) {
      if (!desiredMasterIds.has(masterId)) {
        this.disconnectMaster(masterId);
      }
    }
    for (const masterId of this.masterWarnings.keys()) {
      if (!desiredMasterIds.has(masterId)) {
        this.masterWarnings.delete(masterId);
      }
    }

    const connectTasks = masters.map(async (master) => {
      const masterId = master?.instanceId;

      // Pairings made before protocol v2 relied on the PIN for every
      // connection (and ones from before the keypair split store only the
      // legacy `publicKey`, revelation/doc/SECURITY.md F2). Neither can
      // authenticate now; flag them for re-pairing instead of retrying.
      if (masterId && (!master.peerPublicKey || Number(master.peerProtocol) !== PEER_PROTOCOL_VERSION)) {
        markMasterNeedsRepair(AppContext, masterId, 'outdated');
      }
      if (masterId && master.needsRepair) {
        this.setMasterWarning(
          AppContext,
          masterId,
          `needs-repair:${master.needsRepairReason || ''}`,
          master.needsRepairReason === 'outdated'
            ? `Pairing with master ${master.name || masterId} was made with an older version and must be renewed — pair again.`
            : `Master ${master.name || masterId} no longer recognizes this device — pair again.`
        );
        this.disconnectMaster(masterId);
        return;
      }

      const selection = resolveMasterConnection(AppContext, master);
      if (!masterId || !selection?.host || !selection?.port) {
        this.setMasterWarning(
          AppContext,
          masterId,
          'offline-missing-peer-info',
          `Peer command master ${masterId || 'unknown'} appears to be offline (missing host or port).`
        );
        if (masterId) this.disconnectMaster(masterId);
        return;
      }

      this.clearMasterWarning(masterId);

      const endpointKey = `${selection.host}:${selection.port}:${master.peerPublicKey}`;
      const existing = this.connections.get(masterId);
      if (existing?.endpointKey === endpointKey && existing.socket?.connected) {
        return;
      }

      const hostKey = String(selection.host || '').trim();
      const masterLabel = master.name || masterId || 'master';
      const masterHttpsEnabled = master.httpsEnabled === true;
      const masterProtocol = masterHttpsEnabled ? 'https' : 'http';
      try {
        const socketInfo = await followerRequest(
          AppContext,
          `${masterProtocol}://${selection.host}:${selection.port}`,
          masterId,
          SOCKET_INFO_ENDPOINT,
          'socket-info'
        );
        const { socketUrl, socketPath, token, expiresAt, signature } = socketInfo || {};
        if (!socketUrl || !socketPath || !token || !expiresAt || !signature) {
          throw new Error(`Incomplete socket info from master ${masterId}.`);
        }

        const payload = buildSocketPayload(token, expiresAt, socketPath);
        const ok = verifyPeerSocketPayload(master.peerPublicKey, payload, signature);
        if (!ok) {
          throw new Error(`Socket info signature verification failed for master ${masterId}.`);
        }

        this.disconnectMaster(masterId);
        const { io } = loadSocketClient(AppContext);
        const followerLabel = String(AppContext.config.mdnsInstanceName || '').trim();
        const socket = io(socketUrl, {
          path: socketPath,
          auth: {
            token,
            expiresAt,
            signature,
            instanceId: AppContext.config.mdnsInstanceId,
            instanceName: followerLabel,
            // Courtesy label shown on master side; prefer user-defined name.
            hostname: followerLabel || AppContext.config.mdnsInstanceId || 'unknown'
          },
          reconnection: true,
          reconnectionDelay: 1000,
          reconnectionDelayMax: 5000,
          timeout: 5000
        });

        this.connections.set(masterId, {
          socket,
          endpointKey,
          host: selection.host,
          port: selection.port,
          name: masterLabel,
          instanceId: masterId
        });

        socket.on('connect', () => {
          this.clearMasterErrorHost(hostKey);
          AppContext.log(`Peer command connected to ${socketUrl} (${masterId})`);
          this.showToast(
            AppContext,
            `peer-connected:${masterId}`,
            `Connected to master: ${masterLabel}`,
            5000
          );
        });
        socket.on('disconnect', (reason) => {
          AppContext.log(`Peer command disconnected (${masterId}): ${reason}`);
        });
        socket.on('connect_error', (err) => {
          if (isPairingRevokedError({ code: err?.data?.code })) {
            this.handleRevokedPairing(AppContext, master);
            return;
          }
          AppContext.error(`Peer command connection error (${masterId}): ${err.message}`);
          this.showMasterErrorToastOnce(
            AppContext,
            hostKey,
            `Master connection error (${masterLabel}): ${err.message}`
          );
        });
        socket.on('peer-command', (command) => {
          handlePeerCommand(AppContext, command, masterId);
        });
      } catch (err) {
        if (isPairingRevokedError(err)) {
          this.handleRevokedPairing(AppContext, master);
          return;
        }
        this.showMasterErrorToastOnce(
          AppContext,
          hostKey,
          `Master connection error (${masterLabel}): ${err.message || err}`
        );
        throw err;
      }
    });

    const results = await Promise.allSettled(connectTasks);
    results.forEach((result) => {
      if (result.status === 'rejected') {
        const msg = result.reason?.message || String(result.reason);
        AppContext.error(`Peer command refresh failed: ${msg}`);
      }
    });
  },

  getMasterStatuses(AppContext) {
    const masters = Array.isArray(AppContext?.config?.pairedMasters)
      ? AppContext.config.pairedMasters
      : [];

    const statuses = [];
    const seen = new Set();

    for (const connection of this.connections.values()) {
      if (!connection?.socket?.connected) continue;
      const masterId = String(connection.instanceId || '').trim();
      const key = masterId || `${connection.host || ''}:${connection.port || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      statuses.push({
        instanceId: masterId,
        name: connection.name || '',
        host: connection.host || null,
        port: connection.port || null,
        connected: true
      });
    }

    // Keep paired records visible to callers as disconnected entries if needed.
    for (const master of masters) {
      const masterId = String(master?.instanceId || '').trim();
      if (!masterId || seen.has(masterId)) continue;
      const selection = resolveMasterConnection(AppContext, master) || {};
      statuses.push({
        instanceId: masterId,
        name: master?.name || '',
        host: selection.host || null,
        port: selection.port || null,
        connected: false
      });
    }

    return statuses;
  }
};

// Fan a command out to every connected follower. Goes to the server process
// (which hosts the /peer-commands socket server) over the utility-process
// channel, not HTTP: a loopback HTTP endpoint could be driven by any web page
// open in a browser on this machine.
async function sendPeerCommand(AppContext, command) {
  if (!command?.type) {
    throw new Error('Command type is required.');
  }
  // Remember what this machine pushed (credit_ccli usage log: master-push / virtual-peer roles).
  // Noted before sending: this machine's own virtual peers show the push even if no follower is reachable.
  if (command.type === 'open-presentation' && command.payload?.url) noteOutgoingPush({ url: command.payload.url });
  else if (command.type === 'close-presentation') clearOutgoingPush();
  await serverManager.requestVite({ type: 'peer-command', command });
  return { success: true };
}

module.exports = { peerCommandClient, sendPeerCommand };
