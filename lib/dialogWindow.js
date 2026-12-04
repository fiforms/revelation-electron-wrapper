// lib/dialogWindow.js -- opens a dialog BrowserWindow that belongs to the window that asked for it.
//
// Exports: openDialogWindow(AppContext, options), parentWindowFor(AppContext, sender).
// Also available to plugins as AppContext.openDialogWindow(options) (set in lib/appContext.js).
// Callers: lib/mediaImport.js (PDF / PowerPoint import window), plugins that open search/import dialogs from
//   the builder (virtualbiblesnapshots, bibletext, hymnary, adventisthymns).
//
// Why: a dialog parented to the main window (AppContext.win) raises the main window when it closes, which
// pushes the builder behind it. A modal dialog also blocks the main window, not the window the user is in.
// So the parent is the sender's window (the builder when the request came from the builder), and the dialog
// is not modal unless the caller asks for it.
//
// options: { event | sender, url | path, width, height, modal = false, title, query }
//   url:   a full URL to load; or
//   path:  a server path such as '/admin/media-import/bulk-pdf.html', joined to the local Vite server URL
//          (lib/serverUrl.js buildServerURL); or
//   plugin + page: a page of a plugin, served at /plugins_<key>/<plugin>/<page>.
//   `query` (object or URLSearchParams) is appended; empty values in an object are skipped.
// Returns the BrowserWindow.

const { BrowserWindow } = require('electron');
const { buildServerURL } = require('./serverUrl');

// The window owning `sender` (an IPC event's webContents); falls back to the focused window, then main.
function parentWindowFor(AppContext, sender) {
  let win = null;
  try {
    win = sender ? BrowserWindow.fromWebContents(sender) : null;
  } catch (_err) {
    win = null;
  }
  if (!win || win.isDestroyed()) win = BrowserWindow.getFocusedWindow();
  if (!win || win.isDestroyed()) win = AppContext?.win || null;
  return win && !win.isDestroyed() ? win : null;
}

function buildDialogURL(AppContext, { url, path: serverPath, plugin, page, query }) {
  let target = url;
  if (!target && plugin) {
    serverPath = `/plugins_${AppContext.config.key}/${encodeURIComponent(plugin)}/${page || ''}`;
  }
  if (!target) {
    const base = buildServerURL(AppContext.hostURL, AppContext.config.viteServerPort, AppContext.config.httpsEnabled);
    target = `${base}${serverPath.startsWith('/') ? '' : '/'}${serverPath}`;
  }
  if (query) {
    const params = query instanceof URLSearchParams ? query : new URLSearchParams(
      Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])
    );
    const qs = params.toString();
    if (qs) target += (target.includes('?') ? '&' : '?') + qs;
  }
  return target;
}

function openDialogWindow(AppContext, options = {}) {
  const { event, sender, width = 800, height = 640, modal = false, title } = options;
  const parent = parentWindowFor(AppContext, sender || event?.sender);
  const win = new BrowserWindow({
    width,
    height,
    parent: parent || undefined,
    modal: !!(modal && parent),
    title,
    webPreferences: { preload: AppContext.preload }
  });
  win.setMenu(null);
  const target = buildDialogURL(AppContext, options);
  AppContext.log?.(`[dialogWindow] Opening ${target}`);
  win.loadURL(target);
  // Hand focus back to the parent explicitly; some window managers otherwise activate the main window.
  if (parent) {
    win.once('closed', () => {
      if (!parent.isDestroyed()) parent.focus();
    });
  }
  return win;
}

module.exports = { openDialogWindow, parentWindowFor, buildDialogURL };
