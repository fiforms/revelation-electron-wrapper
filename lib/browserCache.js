// browserCache.js -- Chromium HTTP/media cache controls for the Electron windows (Settings -> Folders & Paths).
// Callers: main.js (applyDiskCacheSizeSwitch before app ready, register for the IPC handlers).
// Config: `browserCacheSizeMB` (0 = Chromium's automatic size, today's behaviour; otherwise one of BROWSER_CACHE_SIZES_MB).
// IPC (ipcMain.handle): get-browser-cache-info -> { sizeBytes }, clear-browser-cache -> { success, sizeBytes }.
// Gotchas: the disk-cache-size switch only takes effect at launch, so a changed size needs an app restart. Both
// handlers act on session.defaultSession, which every app window (main, presentation, builder) shares; the cache
// holds the presentations' images and videos served by the local Vite server. `session` is required lazily so
// tests can load this file against the Electron stub.

const BROWSER_CACHE_SIZES_MB = [0, 512, 1024, 2048, 4096, 8192];

// Anything not in the allowed list means "automatic" (0).
function normalizeBrowserCacheSizeMB(value) {
  const mb = Number(value);
  return BROWSER_CACHE_SIZES_MB.includes(mb) ? mb : 0;
}

// Chromium's --disk-cache-size is in bytes; null means leave Chromium's default alone.
function diskCacheSizeBytes(value) {
  const mb = normalizeBrowserCacheSizeMB(value);
  return mb > 0 ? mb * 1024 * 1024 : null;
}

// Must run before app 'ready'.
function applyDiskCacheSizeSwitch(app, config) {
  const bytes = diskCacheSizeBytes(config && config.browserCacheSizeMB);
  if (bytes !== null) app.commandLine.appendSwitch('disk-cache-size', String(bytes));
  return bytes;
}

const browserCache = {
  register(ipcMain, AppContext) {
    ipcMain.handle('get-browser-cache-info', async () => {
      const { session } = require('electron');
      return { sizeBytes: await session.defaultSession.getCacheSize() };
    });

    ipcMain.handle('clear-browser-cache', async () => {
      const { session } = require('electron');
      try {
        await session.defaultSession.clearCache();
        AppContext.log('🧹 Browser cache cleared from Settings.');
        return { success: true, sizeBytes: await session.defaultSession.getCacheSize() };
      } catch (err) {
        AppContext.error(`Failed to clear browser cache: ${err.message}`);
        return { success: false, error: err.message };
      }
    });
  }
};

module.exports = {
  browserCache,
  BROWSER_CACHE_SIZES_MB,
  normalizeBrowserCacheSizeMB,
  diskCacheSizeBytes,
  applyDiskCacheSizeSwitch
};
