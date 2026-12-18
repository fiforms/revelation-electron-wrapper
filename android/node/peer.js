// android/node/peer.js: the phone's identity as a peer master (phase 3 of android/PLAN.md), kept in
// userData/config.json, the file revelation/server/peer-server.js reads on every /peer/* request.
// The master side of the protocol (PIN enrollment, follower keys, the /peer-commands socket, fan-out)
// is peer-server.js itself, unchanged; this module only writes the fields it reads, as the desktop's
// lib/configManager.js does:
//   mdnsPublish        master mode on/off (peer-server refuses everything while off)
//   mdnsInstanceId     16 hex chars, stable per install
//   mdnsInstanceName   the name followers see (default: the device name the app passes in)
//   mdnsPairingPin     6 digits, used once per follower at enrollment
//   peerRsaPublicKey / peerRsaPrivateKey   the peer key pair (RSA-2048, peer-protocol.js)
// The file holds the private key: written atomically with mode 0600 in the app's private storage.
// Paired followers are peer-server's own store, userData/peer-followers.json (read here for display).
// Used by main.js, which also announces nothing itself: the app publishes mDNS with Android's
// NsdManager from what state() returns (TXT fields as lib/mdnsManager.js).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { generateKeyPair, fingerprintPublicKey } = require('./revelation/server/peer-protocol');

// Same as lib/configManager.js generatePairingPin() (which this bundle does not load: it needs Electron).
function generatePairingPin() {
  return String(crypto.randomInt(100000, 1000000));
}

function createPeerSettings({ userDataDir, defaultName = 'REVELation Android' }) {
  const configPath = path.join(userDataDir, 'config.json');
  const followersPath = path.join(userDataDir, 'peer-followers.json');

  function read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function write(config) {
    fs.mkdirSync(userDataDir, { recursive: true });
    const tmp = `${configPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, configPath);
  }

  // Fills in whatever is missing and returns the config (written only when something changed).
  function load() {
    const config = read();
    let changed = false;
    const fill = (key, make) => {
      if (!config[key]) { config[key] = make(); changed = true; }
    };
    fill('mdnsInstanceId', () => crypto.randomBytes(8).toString('hex'));
    fill('mdnsInstanceName', () => String(defaultName).trim().slice(0, 63) || 'REVELation Android');
    fill('mdnsPairingPin', generatePairingPin);
    if (!config.peerRsaPublicKey || !config.peerRsaPrivateKey) {
      const { publicKey, privateKey } = generateKeyPair();
      config.peerRsaPublicKey = publicKey;
      config.peerRsaPrivateKey = privateKey;
      changed = true;
    }
    if (typeof config.mdnsPublish !== 'boolean') { config.mdnsPublish = false; changed = true; }
    if (changed) write(config);
    return config;
  }

  function enabled() {
    return read().mdnsPublish === true;
  }

  // name: optional new display name (1-63 chars, the DNS-SD instance name limit).
  function update({ enabled: on, name } = {}) {
    const config = load();
    if (typeof on === 'boolean') config.mdnsPublish = on;
    const cleanName = typeof name === 'string' ? name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 63) : '';
    if (cleanName) config.mdnsInstanceName = cleanName;
    write(config);
  }

  function newPin() {
    const config = load();
    config.mdnsPairingPin = generatePairingPin();
    write(config);
  }

  function followers() {
    try {
      const list = JSON.parse(fs.readFileSync(followersPath, 'utf8'))?.followers;
      if (!Array.isArray(list)) return [];
      return list.map((f) => ({
        instanceId: String(f.instanceId || ''),
        name: String(f.name || f.instanceId || ''),
        pairedAt: f.pairedAt || null,
        lastSeenAt: f.lastSeenAt || null,
        lastAddress: f.lastAddress || null
      })).filter((f) => f.instanceId);
    } catch {
      return [];
    }
  }

  // What the app shows and announces. No private key.
  function state() {
    const config = load();
    return {
      enabled: config.mdnsPublish === true,
      instanceId: config.mdnsInstanceId,
      name: config.mdnsInstanceName,
      pin: config.mdnsPairingPin,
      fingerprint: fingerprintPublicKey(config.peerRsaPublicKey),
      // Must equal what /peer/public-key reports (followers compare them).
      hostname: os.hostname(),
      followers: followers()
    };
  }

  return { load, enabled, update, newPin, state };
}

module.exports = { createPeerSettings };
