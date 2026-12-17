/**
 * peerPushTracker.js -- remembers recent peer pushes in both directions so a window's URL can be
 * classified as local, pushed by this machine, or pushed to this machine (and by whom).
 *
 * Purpose: the credit_ccli usage log records each song with the role of the window that showed it
 * (local | master-push | virtual-peer | follower). Nothing here affects peering itself.
 * Callers: lib/peerCommandClient.js (noteIncomingPush on `open-presentation` from a master),
 * lib/otherEventHandlers.js (noteOutgoingPush / clearOutgoingPush on `send-peer-command`),
 * plugins/credit_ccli/plugin.js (classifyPresentationUrl).
 * State: module-level, in memory only (a restart forgets it, as it closes the pushed windows).
 * Gotchas: pushes are matched by `remoteMultiplexId`, which survives the follower's host rewrite;
 * the master's own leader window has no multiplex id, so it is matched by path + `p` instead.
 */

const MAX_INCOMING = 50;

const incoming = new Map(); // multiplexId or path key -> { masterId, masterName, at }
let outgoing = null;        // { multiplexId, pathKey, at }

function parseUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    // pip.html wraps the deck: classify the wrapped presentation, not the wrapper.
    if (/\/pip\.html$/i.test(parsed.pathname) && parsed.searchParams.get('src')) {
      return new URL(parsed.searchParams.get('src'));
    }
    return parsed;
  } catch {
    return null;
  }
}

function keysFor(url) {
  const parsed = parseUrl(url);
  if (!parsed) return { multiplexId: '', pathKey: '' };
  return {
    multiplexId: String(parsed.searchParams.get('remoteMultiplexId') || '').trim(),
    pathKey: `${parsed.pathname}?p=${parsed.searchParams.get('p') || ''}`
  };
}

function noteIncomingPush({ masterId = '', masterName = '', url = '', at = Date.now() } = {}) {
  const { multiplexId, pathKey } = keysFor(url);
  const key = multiplexId || pathKey;
  if (!key) return;
  incoming.delete(key);
  incoming.set(key, { masterId: String(masterId || ''), masterName: String(masterName || ''), at });
  while (incoming.size > MAX_INCOMING) incoming.delete(incoming.keys().next().value);
}

function noteOutgoingPush({ url = '', at = Date.now() } = {}) {
  const { multiplexId, pathKey } = keysFor(url);
  if (!multiplexId && !pathKey) return;
  outgoing = { multiplexId, pathKey, at };
}

function clearOutgoingPush() {
  outgoing = null;
}

// Returns { role, pushedBy: { id, name } | null, pushedAt: number | null }.
function classifyPresentationUrl(url) {
  const { multiplexId, pathKey } = keysFor(url);
  const pushedIn = (multiplexId && incoming.get(multiplexId)) || null;
  if (pushedIn) {
    return { role: 'follower', pushedBy: { id: pushedIn.masterId, name: pushedIn.masterName }, pushedAt: pushedIn.at };
  }
  if (outgoing) {
    const sameMultiplex = multiplexId && outgoing.multiplexId && multiplexId === outgoing.multiplexId;
    if (sameMultiplex || (pathKey && pathKey === outgoing.pathKey)) {
      return { role: multiplexId ? 'virtual-peer' : 'master-push', pushedBy: null, pushedAt: outgoing.at };
    }
  }
  if (multiplexId) return { role: 'follower', pushedBy: null, pushedAt: null };
  return { role: 'local', pushedBy: null, pushedAt: null };
}

function resetPeerPushTracker() {
  incoming.clear();
  outgoing = null;
}

module.exports = {
  noteIncomingPush,
  noteOutgoingPush,
  clearOutgoingPush,
  classifyPresentationUrl,
  resetPeerPushTracker
};
