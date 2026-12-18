/*
 * Preview update, polling, and bridge synchronization.
 *
 * Sections:
 * - Preview updates
 * - Reveal.js bridge/polling
 * - Preview mode toggles
 *
 * The preview is an <iframe id="preview-frame"> showing the real presentation
 * (/<dir>/<slug>/index.html?p=__builder_temp.md&builderPreview=1&builderPreviewToken=...).
 * Each update saves getFullMarkdown() to the temp file (electronAPI.savePresentationMarkdown
 * with targetFile); the local server then reloads the iframe ('reload-presentations' from
 * revelation/js/server-events.js, handled in revelation/js/presentations.js), so src is only assigned once.
 * The iframe is driven through a postMessage bridge ('revelation-builder-preview-bridge',
 * guarded by a random token, handled inside revelation/js/presentations.js):
 *   builder -> iframe  { type:'builder-command', command: hello | slide | toggleOverview |
 *                        layout | pauseRevealRemote | resumeRevealRemote, payload }
 *   iframe  -> builder { type:'preview-event', event: ready | slidechanged | overview |
 *                        dblclick | keydown | history | revealRemoteReady, payload }
 * window.__builderPreviewDeck is a Reveal-like facade (getIndices, slide, layout...) over
 * that bridge. Peer push/link logic is documented in doc/dev/BUILDER.md.
 */
import {
  trFormat,
  previewFrame,
  previewSlideBtn,
  previewPushBtn,
  previewLinkBtn,
  previewUnpushBtn,
  saveBtn,
  slug,
  mdFile,
  dir,
  tempFile,
  state
} from './context.js';
import { collectPluginPresentationParams } from '/js/plugin-url-params.js';
import { setStatus, addDirtyListener } from './app-state.js';
import { getFullMarkdown } from './document.js';
import { extractFrontMatter, parseFrontMatterText, stringifyFrontMatter } from './markdown.js';
import { selectSlide, setColumnMarkdownColumn, syncPreviewToEditor, goToColumn } from './slides.js';
import { handlePreviewSlideChanged } from './timings.js';
import { undo, redo } from './history.js';

// --- Preview updates ---
let previewTimer = null;
const PREVIEW_BRIDGE = 'revelation-builder-preview-bridge';
let previewAppConfig = null;
let previewAppConfigLoaded = false;
let preserveEditorSelectionUntil = 0;
let previewBridgeToken = '';

// --- Peer push / link state ---
let peerPushActive = false;
let peerLinked = false;
let previewPeerModeEnabled = false;
let peerPushResolve = null;
// Re-link forces a peer reload: before slide sync resumes, the builder asks the server
// (electronAPI.forcePresentationReload) to send a forced `reload-presentations`, which reloads any
// peer holding a pending reload of this deck, on the slide it shows (js/presentations.js). The
// server first flushes its file watcher, so a save made just before is reported ahead of the force.
// After saving, wait this long so the watcher has seen the write before the flush.
const PEER_RELINK_SETTLE_MS = 500;
let peerRelinkWaiting = false;
let _peerSaveFn = null;

function setPeerSaveFn(fn) {
  _peerSaveFn = fn;
}

const previewBridgeDeck = {
  _indices: { h: 0, v: 0 },
  _overview: false,
  _listeners: new Map(),
  on(eventName, callback) {
    if (!eventName || typeof callback !== 'function') return;
    if (!this._listeners.has(eventName)) {
      this._listeners.set(eventName, new Set());
    }
    this._listeners.get(eventName).add(callback);
  },
  emit(eventName, payload = {}) {
    const callbacks = this._listeners.get(eventName);
    if (!callbacks) return;
    callbacks.forEach((cb) => {
      try {
        cb(payload);
      } catch (err) {
        console.warn('Preview bridge listener failed:', err);
      }
    });
  },
  getIndices() {
    return { ...this._indices };
  },
  isOverview() {
    return !!this._overview;
  },
  slide(h = 0, v = 0) {
    sendPreviewCommand('slide', { h, v });
  },
  toggleOverview() {
    sendPreviewCommand('toggleOverview');
  },
  layout() {
    sendPreviewCommand('layout');
  }
};
window.__builderPreviewDeck = previewBridgeDeck;

let previewMessageHandlerBound = false;
const PREVIEW_VIEW_BUTTON_GROUP = 'core-preview-view';
const PREVIEW_VIEW_BUTTON_IDS = {
  slide: 'core-preview-slide'
};

function generatePreviewBridgeToken() {
  if (previewBridgeToken) return previewBridgeToken;
  try {
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    previewBridgeToken = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    previewBridgeToken = `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
  }
  return previewBridgeToken;
}

function inferPreviewLanguage(content) {
  const fileMatch = String(mdFile || '').match(/_([a-z]{2,8}(?:-[a-z0-9]{2,8})?)\.md$/i);
  if (fileMatch) return fileMatch[1].toLowerCase();
  const { frontmatter } = extractFrontMatter(content || '');
  const data = parseFrontMatterText(frontmatter);
  if (data && typeof data === 'object' && data.alternatives && typeof data.alternatives === 'object') {
    const value = data.alternatives[mdFile];
    if (typeof value === 'string' && value.trim()) {
      return value.trim().toLowerCase();
    }
  }
  return '';
}

function buildPreviewTempContent(content, previewLang) {
  const { frontmatter, body } = extractFrontMatter(content || '');
  const data = parseFrontMatterText(frontmatter);
  if (!data || typeof data !== 'object') {
    return content;
  }
  if (previewLang) {
    data.alternatives = { [tempFile]: previewLang };
  }
  delete data.variants;
  return `${stringifyFrontMatter(data)}${body}`;
}

function getPreviewOrigin() {
  const current = new URL(window.location.href);
  return current.origin;
}

async function getPreviewPluginParams() {
  if (!previewAppConfigLoaded) {
    previewAppConfigLoaded = true;
    try {
      previewAppConfig = (await window.electronAPI?.getAppConfig?.()) || null;
    } catch {
      previewAppConfig = null;
    }
  }
  // Recomputed each time: plugins may finish loading after the first preview.
  return collectPluginPresentationParams(previewAppConfig);
}

function applyPluginParams(params, pluginParams) {
  for (const [key, value] of Object.entries(pluginParams || {})) params.set(key, value);
}

function sendPreviewCommand(command, payload = {}) {
  const target = previewFrame?.contentWindow;
  if (!target) return;
  target.postMessage(
    {
      bridge: PREVIEW_BRIDGE,
      type: 'builder-command',
      token: generatePreviewBridgeToken(),
      command,
      payload
    },
    '*'
  );
}

function bindPreviewBridgeListener() {
  if (previewMessageHandlerBound) return;
  previewMessageHandlerBound = true;
  window.addEventListener('message', (event) => {
    if (event.source !== previewFrame?.contentWindow) return;
    const data = event.data || {};
    if (data.bridge !== PREVIEW_BRIDGE || data.type !== 'preview-event') return;
    if (data.token !== generatePreviewBridgeToken()) return;

    const eventName = String(data.event || '');
    const payload = data.payload && typeof data.payload === 'object' ? data.payload : {};
    const indices = payload.indices && typeof payload.indices === 'object'
      ? {
          h: Number.isFinite(Number(payload.indices.h)) ? Number(payload.indices.h) : 0,
          v: Number.isFinite(Number(payload.indices.v)) ? Number(payload.indices.v) : 0
        }
      : null;

    if (indices) {
      previewBridgeDeck._indices = indices;
    }
    if (typeof payload.isOverview === 'boolean') {
      previewBridgeDeck._overview = payload.isOverview;
    }

    if (eventName === 'revealRemoteReady') {
      const multiplexId = String(payload.multiplexId || '').trim();
      if (multiplexId && peerPushResolve) {
        peerPushResolve(multiplexId);
        peerPushResolve = null;
      }
      return;
    }

    if (eventName === 'ready') {
      state.previewReady = true;
      setPreviewMode();
      previewBridgeDeck.emit('ready');
      if (typeof window.__revelationBuilderHostInternalEmit === 'function') {
        window.__revelationBuilderHostInternalEmit('preview:ready', {
          isOverview: previewBridgeDeck.isOverview()
        });
      }
      // A reload lands on the first slide; return to the editor's slide (or the column markdown caret).
      syncPreviewToEditor({ force: true });
      // Re-apply link state after iframe reload — parent is authoritative.
      if (peerPushActive) {
        const cmd = peerLinked ? 'resumeRevealRemote' : 'pauseRevealRemote';
        sendPreviewCommand(cmd);
      }
      return;
    }

    if (eventName === 'slidechanged') {
      handlePreviewSlideChanged(previewBridgeDeck.getIndices());
      if (typeof window.__revelationBuilderHostInternalEmit === 'function') {
        window.__revelationBuilderHostInternalEmit('preview:slidechanged', {
          indices: previewBridgeDeck.getIndices(),
          isOverview: previewBridgeDeck.isOverview()
        });
      }
      const current = previewBridgeDeck.getIndices();
      if (state.previewSyncing) return;
      const selectionLockUntil = Number(state.previewSelectionLockUntil || 0);
      if (selectionLockUntil > Date.now()) {
        const selected = state.selected || { h: 0, v: 0 };
        const matchesEditorSelection = current.h === selected.h && current.v === selected.v;
        if (!matchesEditorSelection) {
          syncPreviewToEditor();
          return;
        }
      }
      if (state.previewExpectedSelection) {
        const expected = state.previewExpectedSelection;
        const expired = Date.now() > Number(expected.expiresAt || 0);
        if (expired) {
          state.previewExpectedSelection = null;
        } else {
          const matchesExpected = current.h === expected.h && current.v === expected.v;
          if (!matchesExpected) {
            syncPreviewToEditor();
            return;
          }
          state.previewSelectionLockUntil = 0;
          state.previewExpectedSelection = null;
        }
      }
      if (state.columnMarkdownMode) {
        if (current.h === state.columnMarkdownColumn) return;
        setColumnMarkdownColumn(current.h, { focusEditor: false, syncPreview: false });
        return;
      }
      // During preview refresh, Reveal can briefly report slide 0/0.
      // Keep editor selection stable and snap preview back to the editor selection.
      if (Date.now() < preserveEditorSelectionUntil) {
        const { h, v } = state.selected;
        if (current.h === 0 && current.v === 0 && (h !== 0 || v !== 0)) {
          syncPreviewToEditor();
          return;
        }
      }
      if (current.h === state.selected.h && current.v === state.selected.v) return;
      selectSlide(current.h, current.v);
      return;
    }

    if (eventName === 'history') {
      if (payload.action === 'redo') redo();
      else undo();
      return;
    }

    if (eventName === 'dblclick') {
      if (typeof window.__revelationBuilderHostInternalEmit === 'function') {
        window.__revelationBuilderHostInternalEmit('preview:dblclick', {
          indices: previewBridgeDeck.getIndices()
        });
      }
      return;
    }

    if (eventName === 'overview') {
      setPreviewMode();
      return;
    }

    if (eventName === 'keydown') {
      const key = String(payload.key || '');
      const { h, v } = state.selected;
      const column = state.stacks[h] || [];
      const maxV = Math.max(column.length - 1, 0);
      const clamp = (val, min, max) => Math.min(Math.max(val, min), max);
      switch (key) {
        case 'ArrowUp':   selectSlide(h, clamp(v - 1, 0, maxV)); break;
        case 'ArrowDown': selectSlide(h, clamp(v + 1, 0, maxV)); break;
        case 'ArrowLeft': goToColumn(h - 1); break;
        case 'ArrowRight': goToColumn(h + 1); break;
      }
    }
  });
}

function cancelPreviewUpdateTimer() {
  if (previewTimer) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
}

function schedulePreviewUpdate(delayMs = 400) {
  if (state.columnMarkdownMode) return;
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    updatePreview().catch((err) => {
      console.error(err);
      setStatus(trFormat('Preview update failed: {message}', { message: err.message }));
    });
  }, delayMs);
}

async function updatePreview({ force = false, silent = false } = {}) {
  if (state.columnMarkdownMode && !force) {
    if (!silent) {
      setStatus(tr('Preview updates are paused in column markdown mode.'));
    }
    return;
  }
  if (!window.electronAPI?.savePresentationMarkdown) return;
  const content = getFullMarkdown();
  const previewLang = inferPreviewLanguage(content);
  const previewContent = buildPreviewTempContent(content, previewLang);
  preserveEditorSelectionUntil = Date.now() + 1500;
  await window.electronAPI.savePresentationMarkdown({
    slug,
    mdFile,
    content: previewContent,
    targetFile: tempFile
  });
  if(previewFrame.src === "") {
    const params = new URLSearchParams();
    params.set('p', tempFile);
    params.set('forceControls', '1');
    params.set('builderPreview', '1');
    params.set('builderPreviewToken', generatePreviewBridgeToken());
    if (previewPeerModeEnabled) {
      params.set('builderPreviewPeer', '1');
    }
    applyPluginParams(params, await getPreviewPluginParams());
    if (previewLang) {
      params.set('lang', previewLang);
    }
    const previewUrl = `${getPreviewOrigin()}/${dir}/${slug}/index.html?${params.toString()}`;
    previewFrame.src = previewUrl;
  }
  if (!silent) {
    setStatus(tr('Preview updated.'));
  }
}

// --- Preview mode toggles ---
// Mark "Preview Slide" active unless a custom preview button (e.g. Rich Editor)
// owns the preview. The overview button is gone; the Slide Sorter tab covers it.
function setPreviewMode() {
  const host = window.RevelationBuilderHost;
  const hasActiveCustomPreviewButton = !!document.querySelector(
    '.builder-extension-preview-button.is-active:not(#preview-slide-btn)'
  );
  // Keep custom preview buttons (e.g. Rich / Slide Sorter) in control.
  if (hasActiveCustomPreviewButton) return;
  if (host && typeof host.setPreviewButtonGroupActive === 'function') {
    host.setPreviewButtonGroupActive(PREVIEW_VIEW_BUTTON_GROUP, PREVIEW_VIEW_BUTTON_IDS.slide);
    return;
  }
  previewSlideBtn.classList.add('is-active');
}

// --- Reveal.js bridge/polling ---
function attachPreviewBridge() {
  bindPreviewBridgeListener();
}

function startPreviewPolling() {
  bindPreviewBridgeListener();
  if (state.previewPoller) clearInterval(state.previewPoller);
  state.previewReady = false;
  previewBridgeDeck._indices = { h: 0, v: 0 };
  previewBridgeDeck._overview = false;
  sendPreviewCommand('hello');
  state.previewPoller = setInterval(() => {
    if (state.previewReady) {
      clearInterval(state.previewPoller);
      state.previewPoller = null;
      return;
    }
    sendPreviewCommand('hello');
  }, 250);
}

// --- Peer push / link UI ---
function updatePeerLinkUI() {
  if (!previewPushBtn || !previewLinkBtn) return;
  previewLinkBtn.style.display = peerPushActive ? '' : 'none';
  if (previewUnpushBtn) previewUnpushBtn.style.display = peerPushActive ? '' : 'none';
  if (peerPushActive && !peerRelinkWaiting) {
    previewLinkBtn.textContent = peerLinked ? '🔗' : '⛓️';
    // Blue like Save while a click would save first.
    const willSave = !peerLinked && !!state.dirty && !!_peerSaveFn;
    previewLinkBtn.classList.toggle('primary', willSave);
    previewLinkBtn.title = peerLinked
      ? tr('Linked to Peers — click to unlink') + '\n' + tr('Toggle again for peer reload (not while media is playing)')
      : willSave
        ? tr('Save and re-link')
        : tr('Unlinked — click to resume peer sync');
  }
}

function getBuilderPresentationUrl(multiplexId) {
  const origin = window.location.origin;
  if (!origin || !dir || !slug || !mdFile) return null;
  const base = `${origin}/${dir}/${slug}/index.html?p=${encodeURIComponent(mdFile)}`;
  return multiplexId ? `${base}&remoteMultiplexId=${encodeURIComponent(multiplexId)}` : base;
}

function waitForMultiplexId(timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      peerPushResolve = null;
      reject(new Error(tr('Timed out waiting for RevealRemote to connect.')));
    }, timeoutMs);
    peerPushResolve = (id) => {
      clearTimeout(timer);
      resolve(id);
    };
  });
}

async function pushToPeers() {
  if (!window.electronAPI?.sendPeerCommand) {
    window.alert(tr('Peer commands are only available in the desktop app.'));
    return;
  }
  if (!dir || !slug || !mdFile) {
    window.alert(tr('Missing presentation metadata.'));
    return;
  }

  try {
    if (!previewPeerModeEnabled) {
      previewPeerModeEnabled = true;
      // Save current content to the temp file first, then reload the iframe
      // directly with builderPreviewPeer=1. We can't use updatePreview() here
      // because its "set src only when src===" guard won't fire after a reset.
      const content = getFullMarkdown();
      const previewLang = inferPreviewLanguage(content);
      const previewContent = buildPreviewTempContent(content, previewLang);
      if (window.electronAPI?.savePresentationMarkdown) {
        await window.electronAPI.savePresentationMarkdown({
          slug, mdFile, content: previewContent, targetFile: tempFile
        });
      }
      const params = new URLSearchParams();
      params.set('p', tempFile);
      params.set('forceControls', '1');
      params.set('builderPreview', '1');
      params.set('builderPreviewToken', generatePreviewBridgeToken());
      params.set('builderPreviewPeer', '1');
      applyPluginParams(params, await getPreviewPluginParams());
      if (previewLang) params.set('lang', previewLang);
      const peerUrl = `${getPreviewOrigin()}/${dir}/${slug}/index.html?${params.toString()}`;
      previewFrame.src = peerUrl;
    }

    setStatus(tr('Connecting to peers…'));
    const multiplexId = await waitForMultiplexId();
    const url = getBuilderPresentationUrl(multiplexId);
    await window.electronAPI.sendPeerCommand({ type: 'open-presentation', payload: { url } });
    peerPushActive = true;
    peerLinked = true;
    updatePeerLinkUI();
    // The iframe pre-pauses multiplex on load; unpause so peers get the current slide.
    sendPreviewCommand('resumeRevealRemote');
    setStatus(tr('Pushed to peers.'));
  } catch (err) {
    previewPeerModeEnabled = false;
    console.error(tr('Failed to push to peers: ') + err.message);
    setStatus(tr('Failed to push to peers: ') + err.message);
  }
}

function unlinkPeers() {
  if (!peerPushActive || !peerLinked) return;
  peerLinked = false;
  updatePeerLinkUI();
  sendPreviewCommand('pauseRevealRemote');
}

async function togglePeerLink() {
  if (!peerPushActive) return;
  if (peerLinked) {
    unlinkPeers();
    return;
  }
  // Blink an hourglass on the link button while we save and reload; disabled so a second
  // click can't re-link early.
  const blinkTimer = setInterval(() => {
    previewLinkBtn.style.opacity = previewLinkBtn.style.opacity === '0.25' ? '' : '0.25';
  }, 400);
  previewLinkBtn.textContent = '⏳';
  peerRelinkWaiting = true;
  previewLinkBtn.disabled = true;
  try {
    if (state.dirty && _peerSaveFn) {
      setStatus(tr('Saving before re-linking…'));
      try {
        await _peerSaveFn();
      } catch (err) {
        console.error('Peer save failed:', err);
        setStatus(tr('Save failed — not re-linking.'));
        return;
      }
      await new Promise((r) => setTimeout(r, PEER_RELINK_SETTLE_MS));
    }
    // Peers still showing old content reload now, before slide sync resumes, so they never
    // move to another slide on stale content.
    try {
      await window.electronAPI?.forcePresentationReload?.({ slug, mdFile });
    } catch (err) {
      console.warn('Peer reload request failed:', err);
    }
  } finally {
    clearInterval(blinkTimer);
    peerRelinkWaiting = false;
    previewLinkBtn.style.opacity = '';
    previewLinkBtn.disabled = false;
    updatePeerLinkUI();
  }
  if (!peerPushActive) return;
  peerLinked = true;
  updatePeerLinkUI();
  sendPreviewCommand('resumeRevealRemote');
}

async function unpushPeers() {
  if (!peerPushActive) return;
  try {
    await window.electronAPI?.sendPeerCommand?.({ type: 'close-presentation', payload: {} });
  } catch (err) {
    console.error('Failed to close peer screens:', err);
    setStatus(tr('Failed to close peer screens: ') + err.message);
  }
  resetPeerPushState();
  setStatus(tr('Peer screens closed.'));
}

function resetPeerPushState() {
  peerPushActive = false;
  peerLinked = false;
  peerPushResolve = null;
  if (previewPeerModeEnabled) {
    previewPeerModeEnabled = false;
    // Rebuild the preview URL without builderPreviewPeer so RevealRemote disconnects.
    getPreviewPluginParams().then((pluginParams) => {
      const content = getFullMarkdown();
      const previewLang = inferPreviewLanguage(content);
      const params = new URLSearchParams();
      params.set('p', tempFile);
      params.set('forceControls', '1');
      params.set('builderPreview', '1');
      params.set('builderPreviewToken', generatePreviewBridgeToken());
      applyPluginParams(params, pluginParams);
      if (previewLang) params.set('lang', previewLang);
      previewFrame.src = `${getPreviewOrigin()}/${dir}/${slug}/index.html?${params.toString()}`;
    }).catch(() => {});
  }
  updatePeerLinkUI();
}

function initPeerPushButtons() {
  addDirtyListener(() => { unlinkPeers(); updatePeerLinkUI(); });
  // setSaveState() toggles saveBtn.disabled on every dirty/clean transition
  // (edit, save, undo back to saved); mirror it on the link button.
  if (saveBtn) {
    new MutationObserver(() => updatePeerLinkUI())
      .observe(saveBtn, { attributes: true, attributeFilter: ['disabled'] });
  }

  if (previewPushBtn) {
    previewPushBtn.addEventListener('click', () => {
      pushToPeers().catch((err) => console.error(err));
    });
  }
  if (previewUnpushBtn) {
    previewUnpushBtn.addEventListener('click', () => {
      unpushPeers().catch((err) => console.error(err));
    });
  }
  if (previewLinkBtn) {
    previewLinkBtn.addEventListener('click', () => {
      togglePeerLink().catch((err) => console.error(err));
    });
  }
}

export {
  schedulePreviewUpdate,
  cancelPreviewUpdateTimer,
  updatePreview,
  startPreviewPolling,
  setPreviewMode,
  PREVIEW_VIEW_BUTTON_GROUP,
  PREVIEW_VIEW_BUTTON_IDS,
  attachPreviewBridge,
  initPeerPushButtons,
  setPeerSaveFn,
  resetPeerPushState
};
