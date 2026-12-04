// IPv4 / network-adapter helpers for choosing LAN addresses, on both sides of peering.
//  - Follower: peerHostCandidates(peer) orders the addresses a discovered/paired master might be reached at
//    (an explicit IPv4 host, the source address of its mDNS reply, its advertised A records on a subnet we
//    share, then the rest, the `.local` name last). pickPeerHost(peer) is the first of them. Used by peerPairing and
//    mdnsManager, which try candidates in order and keep the one that proves the master's identity.
//  - Master: guessLANAddress() (sync, ranks local adapters) and detectLANAddress() (async: the source address
//    of the default route, unless that is a VPN/virtual adapter). Used by serverManager for hostLANURL, which
//    goes into pushed presentation URLs, QR codes and phone-remote links.
// Why: hosts advertise every adapter (Docker, VirtualBox, Hyper-V, VPNs) in OS enumeration order, and
// "first non-internal IPv4" regularly picked one other devices cannot reach. A `.local` name is the last
// resort because every connection/asset load re-resolves it, which fails on flaky-multicast networks.
// Gotchas: no packets are sent by detectLANAddress (a UDP connect only consults the routing table).
// `interfaces` arguments default to os.networkInterfaces() and exist so tests can pass fixtures.
const dgram = require('dgram');
const net = require('net');
const os = require('os');

// Adapter names that are almost never the LAN other devices are on: container/VM bridges, VPN tunnels,
// Apple's peer-to-peer links. Matched case-insensitively against os.networkInterfaces() keys.
const VIRTUAL_INTERFACE_RE = new RegExp([
  '^(docker|br-|veth|virbr|vboxnet|vmnet|vnic|tun|tap|utun|wg|tailscale|zt|lxc|lxd|cni|flannel|podman|' +
    'bridge\\d|vmenet|llw|awdl|ipsec|ppp)',
  'vethernet|virtualbox|vmware|hyper-v|tailscale|zerotier|openvpn|wireguard|vpn|loopback|pseudo'
].join('|'), 'i');

function isVirtualInterfaceName(name) {
  return VIRTUAL_INTERFACE_RE.test(String(name || ''));
}

function isLinkLocal(addr) {
  return String(addr).startsWith('169.254.');
}

function isLoopback(addr) {
  return String(addr).startsWith('127.');
}

function isPrivateIPv4(addr) {
  return /^10\./.test(addr) || /^192\.168\./.test(addr) || /^172\.(1[6-9]|2\d|3[01])\./.test(addr);
}

function ipv4ToInt(addr) {
  return addr.split('.').reduce((acc, part) => ((acc << 8) | (Number(part) & 255)) >>> 0, 0);
}

function sameSubnet(addr, localAddr, netmask) {
  if (!net.isIPv4(addr) || !net.isIPv4(localAddr) || !net.isIPv4(netmask)) return false;
  const mask = ipv4ToInt(netmask);
  return (ipv4ToInt(addr) & mask) === (ipv4ToInt(localAddr) & mask);
}

// Flatten os.networkInterfaces() to external IPv4 entries: { name, address, netmask, virtual }.
function localIPv4s(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, entries] of Object.entries(interfaces || {})) {
    for (const entry of entries || []) {
      const v4 = entry && (entry.family === 'IPv4' || entry.family === 4);
      if (!v4 || entry.internal || !net.isIPv4(entry.address)) continue;
      out.push({ name, address: entry.address, netmask: entry.netmask, virtual: isVirtualInterfaceName(name) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Follower side

// `peer` is an mDNS service, a discovered-peer entry, or a pairedPeerCache entry:
// { host, addresses?, refererAddress?, referer?: { address } }.
// An IPv4 `host` is an explicit choice (typed by the user, or the address re-pairing found verified) and
// goes first, unfiltered (it may be a port-forward on 127.0.0.1). A name (`<host>.local`) goes last.
function peerHostCandidates(peer, interfaces = os.networkInterfaces()) {
  const locals = localIPv4s(interfaces);
  const own = new Set(locals.map((l) => l.address));
  const realLocals = locals.filter((l) => !l.virtual && !isLinkLocal(l.address));
  // An address this machine owns (e.g. both sides run Docker on 172.17.0.1) would reach ourselves.
  const usable = (addr) => typeof addr === 'string' && net.isIPv4(addr) && !isLoopback(addr) && !own.has(addr);

  const advertised = (Array.isArray(peer?.addresses) ? peer.addresses : []).filter(usable);
  const onOurLan = (addr) => realLocals.some((l) => sameSubnet(addr, l.address, l.netmask));
  const referer = peer?.refererAddress || peer?.referer?.address;

  const host = typeof peer?.host === 'string' ? peer.host.trim() : '';
  const explicitHost = net.isIPv4(host) ? host : null;

  const ordered = [
    explicitHost,
    usable(referer) ? referer : null,
    ...advertised.filter((addr) => !isLinkLocal(addr) && onOurLan(addr)),
    ...advertised.filter((addr) => !isLinkLocal(addr) && !onOurLan(addr)),
    ...advertised.filter(isLinkLocal),
    explicitHost ? null : host || null
  ];
  return [...new Set(ordered.filter(Boolean))];
}

function pickPeerHost(peer, interfaces) {
  return peerHostCandidates(peer, interfaces)[0] || null;
}

// ---------------------------------------------------------------------------------------------------------
// Master side

// Best local IPv4 without consulting the routing table: real adapters before virtual/VPN ones, private
// (RFC 1918) before other addresses, link-local last; OS order among equals. 'localhost' if none.
function guessLANAddress(interfaces = os.networkInterfaces()) {
  const score = (l) => (l.virtual ? 0 : 4) + (isLinkLocal(l.address) ? 0 : 2) + (isPrivateIPv4(l.address) ? 1 : 0);
  const locals = localIPv4s(interfaces);
  let best = null;
  for (const l of locals) {
    if (!best || score(l) > score(best)) best = l;
  }
  return best ? best.address : 'localhost';
}

// Local address the OS would use for the default route. A UDP connect sends nothing; it only selects a
// route and binds a source address. 192.0.2.1 is TEST-NET-1 (documentation-only), so no real host is named.
function defaultRouteAddress(timeoutMs = 1000) {
  return new Promise((resolve) => {
    let socket;
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.close(); } catch { /* already closed */ }
      resolve(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    try {
      socket = dgram.createSocket('udp4');
      socket.on('error', () => done(null));
      socket.connect(9, '192.0.2.1', (err) => {
        if (err) return done(null);
        try { done(socket.address().address || null); } catch { done(null); }
      });
    } catch {
      done(null);
    }
  });
}

// The default route's source address if it belongs to a real (non-VPN, non-virtual) adapter; otherwise
// guessLANAddress(). A full-tunnel VPN owns the default route, and its address is useless to LAN devices.
async function detectLANAddress(interfaces = os.networkInterfaces(), routeLookup = defaultRouteAddress) {
  const routed = await routeLookup().catch(() => null);
  if (routed) {
    const local = localIPv4s(interfaces).find((l) => l.address === routed);
    if (local && !local.virtual && !isLinkLocal(local.address)) return local.address;
  }
  return guessLANAddress(interfaces);
}

module.exports = {
  isVirtualInterfaceName,
  sameSubnet,
  localIPv4s,
  peerHostCandidates,
  pickPeerHost,
  guessLANAddress,
  detectLANAddress,
  defaultRouteAddress
};
