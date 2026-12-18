// plugins/mediashare/plugin.js
//
// Media Share: pick any local media file and show it immediately in the local
// presentation window (the presenter then pushes it to peers, e.g. with the Z
// key). The file is never copied: it is served in place through an opaque
// token URL (/media-share/<token>, handled by revelation/server/media-share.js and
// registered via lib/serverManager.js registerMediaToken/revokeMediaToken).
// A throwaway presentation _mediashare_<random>/presentation.md that points at
// the token URL is written under presentationsDir and deleted on stop / quit.
//
// Hooks / manifest fields:
//   - main-process only (no clientHookJS), priority 90
//   - adds "Presentation > Share Media to Peers..." to the main menu
//   - opens a BrowserWindow on mediashare.html (loaded from the local server)
//   - api (IPC plugin-trigger 'mediashare'): open-window, get-active-shares,
//     pick-and-share, stop-share, stop-all-shares
//   - app 'before-quit': revoke all tokens, delete temp presentation dirs
//   - no config keys, no external services; not in the default plugin list


const { app, dialog, BrowserWindow } = require('electron');
const fs   = require('fs');
const path = require('path');
const crypto = require('crypto');

let AppCtx = null;
let managerWindow = null;

// token → { absolutePath, filename, mediaType, slug, tempDir }
const activeShares = new Map();

function getServerManager() {
  return require(path.join(app.getAppPath(), 'lib', 'serverManager.js')).serverManager;
}

function getPresentationWindow() {
  return require(path.join(app.getAppPath(), 'lib', 'presentationWindow.js')).presentationWindow;
}

function buildTempSlug() {
  return `_mediashare_${crypto.randomBytes(8).toString('hex')}`;
}

function detectMediaType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv'].includes(ext)) return 'video';
  if (['.mp3', '.ogg', '.wav', '.m4a', '.aac', '.opus'].includes(ext)) return 'audio';
  return 'image';
}

function buildPresentationMarkdown(tokenUrl, mediaType, filename) {
  // JSON string syntax is valid YAML double-quoted syntax, so this escapes \, " and control characters.
  const yamlTitle = JSON.stringify(`Media Share: ${filename}`);
  const safeAlt = filename.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let slideContent;
  if (mediaType === 'video') {
    // data-imagefit + data-imagefill mirror what the framework emits for ![fit](video)
    slideContent = `<video src="${tokenUrl}" controls playsinline data-imagefit data-imagefill></video>`;
  } else if (mediaType === 'audio') {
    // Rendered as a <video> element (audio-only files play fine in one) because core's initVideoSync
    // (revelation/js/tweaks.js) mirrors play/pause/seek to peers for <video> only, not <audio>.
    // No autoplay: the sync listeners are wired on deck 'ready', so an autoplay that starts first
    // would never reach the peers. The presenter presses play and peers follow.
    slideContent = `<div style="display:flex;align-items:center;justify-content:center;height:80vh">` +
      `<video src="${tokenUrl}" controls playsinline style="width:80%;height:auto;max-height:100%"></video></div>`;
  } else {
    // data-imagefit mirrors ![fit](image)
    slideContent = `<img src="${tokenUrl}" alt="${safeAlt}" data-imagefit data-imagefill>`;
  }
  return `---
title: ${yamlTitle}
alternatives: hidden
theme: revelation_dark.css
config:
  controls: false
  progress: false
  hash: false
  history: false
  transition: none
  width: 1920
  height: 1080
  margin: 0
---
${slideContent}
`;
}

// A crash or kill skips 'before-quit', leaving _mediashare_<16 hex> folders behind. Tokens live in memory
// only, so at startup nothing can still be using one: remove them all.
function removeStaleTempDirs(presentationsDir) {
  let entries;
  try { entries = fs.readdirSync(presentationsDir, { withFileTypes: true }); } catch (_) { return 0; }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^_mediashare_[0-9a-f]{16}$/.test(entry.name)) continue;
    try {
      fs.rmSync(path.join(presentationsDir, entry.name), { recursive: true, force: true });
      removed += 1;
    } catch (_) {}
  }
  return removed;
}

function openManagerWindow() {
  if (managerWindow && !managerWindow.isDestroyed()) {
    managerWindow.focus();
    return;
  }
  const key  = AppCtx.config.key;
  const port = AppCtx.config.viteServerPort;
  const host = AppCtx.hostURL;
  const url  = `http://${host}:${port}/plugins_${key}/mediashare/mediashare.html`;
  managerWindow = new BrowserWindow({
    width: 500,
    height: 480,
    title: 'Share Media to Peers',
    parent: AppCtx.win || undefined,
    webPreferences: { preload: AppCtx.preload }
  });
  managerWindow.setMenu(null);
  managerWindow.loadURL(url);
  managerWindow.on('closed', () => { managerWindow = null; });
}

function cleanupShare(token, share) {
  try { getServerManager().revokeMediaToken(token); } catch (_) {}
  try {
    if (share.tempDir && fs.existsSync(share.tempDir)) {
      fs.rmSync(share.tempDir, { recursive: true, force: true });
    }
  } catch (_) {}
}

const mediasharePlugin = {
  priority: 90,

  // exposed for tests
  buildPresentationMarkdown,
  removeStaleTempDirs,

  register(AppContext) {
    AppCtx = AppContext;
    AppContext.log('[mediashare] Registered');

    // Add menu item to the Presentation submenu
    const presMenu = AppContext.mainMenuTemplate.find(m => m.label === 'Presentation');
    if (presMenu && Array.isArray(presMenu.submenu)) {
      presMenu.submenu.push(
        { type: 'separator' },
        { label: 'Share Media to Peers...', click: () => openManagerWindow() }
      );
    }

    if (AppContext.config?.presentationsDir) {
      const removed = removeStaleTempDirs(AppContext.config.presentationsDir);
      if (removed) AppContext.log(`[mediashare] Removed ${removed} stale temp share folder(s)`);
    }

    // Revoke all tokens and delete temp dirs on quit
    app.on('before-quit', () => {
      for (const [token, share] of activeShares) {
        cleanupShare(token, share);
      }
      activeShares.clear();
    });
  },

  api: {

    'open-window': async function (_event, _data) {
      openManagerWindow();
      return { success: true };
    },

    'get-active-shares': async function (_event, _data) {
      const shares = [];
      for (const [token, share] of activeShares) {
        shares.push({ token, filename: share.filename, mediaType: share.mediaType });
      }
      return { success: true, shares };
    },

    'pick-and-share': async function (_event, _data) {
      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: 'Select Media File to Share',
        properties: ['openFile'],
        filters: [
          {
            name: 'Media Files',
            extensions: [
              'mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv',
              'mp3', 'ogg', 'wav', 'm4a', 'aac', 'opus',
              'jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'svg'
            ]
          }
        ]
      });
      if (canceled || !filePaths.length) return { success: false, canceled: true };

      // Resolve symlinks and confirm it is a regular file
      let realPath;
      try {
        realPath = fs.realpathSync(filePaths[0]);
        if (!fs.statSync(realPath).isFile()) throw new Error('Not a regular file');
      } catch (err) {
        return { success: false, error: `Cannot read file: ${err.message}` };
      }

      const filename  = path.basename(realPath);
      const mediaType = detectMediaType(realPath);
      const slug      = buildTempSlug();
      const sm        = getServerManager();
      const token     = sm.registerMediaToken(realPath);
      const tokenUrl  = `/media-share/${token}`;

      // Create temp presentation directory and markdown
      const tempDir = path.join(AppCtx.config.presentationsDir, slug);
      try {
        fs.mkdirSync(tempDir, { recursive: true });
        const md = buildPresentationMarkdown(tokenUrl, mediaType, filename);
        fs.writeFileSync(path.join(tempDir, 'presentation.md'), md, 'utf-8');
      } catch (err) {
        sm.revokeMediaToken(token);
        return { success: false, error: `Failed to create temp presentation: ${err.message}` };
      }

      activeShares.set(token, { absolutePath: realPath, filename, mediaType, slug, tempDir });
      AppCtx.log(`[mediashare] Opening "${filename}" locally (token ${token.slice(0, 8)}…)`);

      // Open in the local presentation window — user presses Z to push to peers
      try {
        await getPresentationWindow().openWindow(AppCtx, slug, 'presentation.md', true);
      } catch (err) {
        AppCtx.error(`[mediashare] Failed to open presentation window: ${err.message}`);
      }

      return { success: true, token, filename, mediaType };
    },

    'stop-share': async function (_event, data) {
      const { token } = data || {};
      if (!token || !activeShares.has(token)) {
        return { success: false, error: 'Share not found' };
      }
      const share = activeShares.get(token);
      activeShares.delete(token);
      cleanupShare(token, share);
      AppCtx.log(`[mediashare] Stopped sharing "${share.filename}"`);
      return { success: true };
    },

    'stop-all-shares': async function (_event, _data) {
      for (const [token, share] of activeShares) {
        cleanupShare(token, share);
      }
      activeShares.clear();
      AppCtx.log('[mediashare] All shares stopped');
      return { success: true };
    }

  }
};

module.exports = mediasharePlugin;
