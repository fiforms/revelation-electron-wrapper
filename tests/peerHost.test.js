// Choosing LAN addresses for peering (lib/lanAddress.js), on both sides.
// Follower regression: mdnsManager cached service.host (the `.local` name) in pairedPeerCache; peerCommandClient
// then connected to it and rewrote pushed presentation URLs to it, so the follower's presentation window resolved
// mDNS for every asset (blank window on push, ERR_NAME_NOT_RESOLVED images on flaky-multicast networks).
// Hardening: a master advertises every adapter (Docker, Hyper-V, VPN...) in OS order, so "first IPv4" could be
// unreachable; candidates are now ordered (reply source, same subnet, rest, `.local` last) and the follower keeps
// the one that verifies. Master side: hostLANURL comes from the default route unless that is a VPN/virtual adapter.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { installElectronStub, electronStub } = require('./helpers/electron-stub');

installElectronStub();
electronStub.BrowserWindow.getAllWindows = () => [];

const lan = require('../lib/lanAddress');

const v4 = (address, netmask = '255.255.255.0') => ({ family: 'IPv4', internal: false, address, netmask });
// A follower on 192.168.1.0/24 that also runs Docker.
const FOLLOWER_IFACES = {
  lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1', netmask: '255.0.0.0' }],
  docker0: [v4('172.17.0.1', '255.255.0.0')],
  enp3s0: [v4('192.168.1.10')]
};

test('peerHostCandidates: reply source, then same-subnet, then other, then link-local, .local name last', () => {
  const peer = {
    host: 'church-pc.local',
    referer: { address: '192.168.1.20' },
    addresses: ['172.17.0.1', '10.8.0.2', '169.254.9.9', '192.168.1.21', 'fe80::1']
  };
  // 172.17.0.1 is the follower's own Docker bridge: calling it would reach the follower itself.
  assert.deepStrictEqual(lan.peerHostCandidates(peer, FOLLOWER_IFACES),
    ['192.168.1.20', '192.168.1.21', '10.8.0.2', '169.254.9.9', 'church-pc.local']);
});

test('peerHostCandidates: same subnet as a real adapter beats OS order; a shared Docker subnet does not count', () => {
  const peer = { host: 'm.local', addresses: ['172.17.0.5', '10.8.0.2', '192.168.1.30'] };
  assert.deepStrictEqual(lan.peerHostCandidates(peer, FOLLOWER_IFACES),
    ['192.168.1.30', '172.17.0.5', '10.8.0.2', 'm.local']);
});

test('peerHostCandidates: a reply without A records still yields an IP (the reply source), not just .local', () => {
  assert.strictEqual(lan.pickPeerHost({ host: 'm.local', addresses: [], refererAddress: '192.168.1.40' }, FOLLOWER_IFACES),
    '192.168.1.40');
  assert.strictEqual(lan.pickPeerHost({ host: 'm.local', addresses: [] }, FOLLOWER_IFACES), 'm.local');
  assert.strictEqual(lan.pickPeerHost({}, FOLLOWER_IFACES), null);
});

test('peerHostCandidates: an explicit IPv4 host (typed, or verified before) goes first, even loopback', () => {
  assert.deepStrictEqual(lan.peerHostCandidates({ host: '127.0.0.1' }, FOLLOWER_IFACES), ['127.0.0.1']);
  assert.deepStrictEqual(
    lan.peerHostCandidates({ host: '10.8.0.2', refererAddress: '192.168.1.20', addresses: ['192.168.1.20'] }, FOLLOWER_IFACES),
    ['10.8.0.2', '192.168.1.20']);
  // An IPv6 address with a dotted IPv4 tail is not an IPv4 address.
  assert.deepStrictEqual(lan.peerHostCandidates({ host: 'm.local', addresses: ['::ffff:1.2.3.4'] }, FOLLOWER_IFACES),
    ['m.local']);
});

test('guessLANAddress: real adapters before virtual/VPN ones, link-local last, regardless of OS order', () => {
  assert.strictEqual(lan.guessLANAddress({
    'vEthernet (WSL)': [v4('172.20.16.1', '255.255.240.0')],
    'VirtualBox Host-Only Network': [v4('192.168.56.1')],
    Ethernet: [v4('192.168.1.5')]
  }), '192.168.1.5');
  assert.strictEqual(lan.guessLANAddress({ docker0: [v4('172.17.0.1')], tun0: [v4('10.8.0.2')], wlp2s0: [v4('10.0.0.7')] }),
    '10.0.0.7');
  assert.strictEqual(lan.guessLANAddress({ eth0: [v4('169.254.3.3')], docker0: [v4('172.17.0.1')] }), '169.254.3.3');
  assert.strictEqual(lan.guessLANAddress({ docker0: [v4('172.17.0.1')] }), '172.17.0.1');
  assert.strictEqual(lan.guessLANAddress({ lo: FOLLOWER_IFACES.lo }), 'localhost');
});

test('detectLANAddress: default-route address wins, unless it belongs to a VPN/virtual adapter', async () => {
  const ifaces = { docker0: [v4('172.17.0.1')], tun0: [v4('10.8.0.2')], enp3s0: [v4('192.168.1.10')], eth1: [v4('10.0.5.5')] };
  // The routed adapter beats the ranking (eth1 would otherwise tie with enp3s0 and lose on OS order).
  assert.strictEqual(await lan.detectLANAddress(ifaces, async () => '10.0.5.5'), '10.0.5.5');
  // Full-tunnel VPN owns the default route: fall back to the ranked guess.
  assert.strictEqual(await lan.detectLANAddress(ifaces, async () => '10.8.0.2'), '192.168.1.10');
  // No default route (offline LAN) or a failing lookup.
  assert.strictEqual(await lan.detectLANAddress(ifaces, async () => null), '192.168.1.10');
  assert.strictEqual(await lan.detectLANAddress(ifaces, async () => { throw new Error('x'); }), '192.168.1.10');
});

test('defaultRouteAddress resolves (an IPv4 address or null) without throwing', async () => {
  const addr = await lan.defaultRouteAddress(500);
  assert.ok(addr === null || /^\d+\.\d+\.\d+\.\d+$/.test(addr), String(addr));
});

test('address choice lives only in lanAddress.js', () => {
  for (const file of ['peerPairing.js', 'mdnsManager.js', 'peerHttp.js', 'serverManager.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', file), 'utf8');
    assert.ok(!/function (pickPeerHost|getLANAddress)\b/.test(src), file);
  }
});

test('mdnsManager caches a rediscovered paired master by IP (reply source when no A records), not .local', () => {
  const { mdnsManager } = require('../lib/mdnsManager');
  const AppContext = {
    config: {
      mdnsInstanceId: 'follower-1',
      // needsRepair takes the synchronous path (no challenge request) that still fills the cache.
      pairedMasters: [
        { instanceId: 'master-1', needsRepair: true, peerProtocol: 2 },
        { instanceId: 'master-2', needsRepair: true, peerProtocol: 2 }
      ]
    },
    pairedPeerCache: new Map(),
    log() {}, error() {}
  };
  mdnsManager.handleServiceUp(AppContext, {
    name: 'Master', host: 'church-pc.local', port: 8000,
    addresses: ['192.0.2.77'], referer: { address: '192.0.2.77' },
    txt: { instanceId: 'master-1', hostname: 'church-pc' }
  });
  mdnsManager.handleServiceUp(AppContext, {
    name: 'Master 2', host: 'other-pc.local', port: 8000,
    addresses: [], referer: { address: '192.0.2.88' },
    txt: { instanceId: 'master-2', hostname: 'other-pc' }
  });
  const one = AppContext.pairedPeerCache.get('master-1');
  assert.strictEqual(one.host, '192.0.2.77');
  assert.strictEqual(one.mdnsHost, 'church-pc.local');
  assert.strictEqual(one.port, 8000);
  assert.strictEqual(AppContext.pairedPeerCache.get('master-2').host, '192.0.2.88');
  assert.strictEqual(AppContext.pairedPeerCache.get('master-2').refererAddress, '192.0.2.88');
  // The discovered-peer list carries the reply source through to pairing.
  assert.strictEqual(mdnsManager.peers.get('master-2').refererAddress, '192.0.2.88');
  mdnsManager.peers.clear();
});
