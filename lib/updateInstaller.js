// updateInstaller.js -- "Update Now": download and install a new release in place via electron-updater.
// Exports { getAutoUpdateSupport(env?), isAutoUpdateSupported(), startUpdate(AppContext, latest), getState() }.
// Caller: lib/updateChecker.js (the update-available dialog). updateChecker still does the weekly GitHub check
// and the ignore logic; this module only runs once the user picks "Update Now".
//
// Supported: packaged Windows NSIS builds, and Linux .deb/.rpm (or AppImage) builds. electron-builder writes
// resources/app-update.yml (and package-type on Linux) only when package.json build.publish is set.
// NOT supported: macOS. Squirrel.Mac needs a Developer ID signature that matches across versions; our builds are
// ad-hoc signed ("identity": "-"), so macOS keeps the "Download" button that opens the release page.
// Dev runs (!app.isPackaged) are unsupported too.
//
// Flow: autoUpdater.checkForUpdates() (reads latest*.yml from the GitHub release) -> downloadUpdate() with taskbar
// progress -> "Restart Now" / "Install When I Quit". autoInstallOnAppQuit installs a downloaded update on any normal
// quit (electron-updater hooks app 'quit', after our 'before-quit' shutdown). Any failure offers the release page.
// GOTCHA: quitAndInstall() starts the installer BEFORE app.quit(), so a cancelled quit would leave it racing the
// running app. Restart Now is therefore only offered when nothing can veto the quit (no other foreground windows,
// no transcode in progress), and AppContext.forceCloseMain is set first so the main-window close guard allows it.
// electron-updater is required lazily so tests and dev runs never load it.

const fs = require('fs');
const path = require('path');
const { app, dialog, shell, BrowserWindow } = require('electron');
const { foregroundWindows } = require('./backgroundWindows');

const RELEASES_PAGE_URL = 'https://github.com/fiforms/revelation-electron-wrapper/releases/latest';

// 'idle' | 'checking' | 'downloading' | 'downloaded'
let state = 'idle';
let downloadedVersion = null;
let updaterInstance = null;

// Pure decision, injectable for tests. Returns { supported, reason }.
function getAutoUpdateSupport({
  platform = process.platform,
  isPackaged = app.isPackaged,
  resourcesPath = process.resourcesPath,
  env = process.env,
  exists = fs.existsSync
} = {}) {
  if (!isPackaged) return { supported: false, reason: 'not-packaged' };
  if (platform === 'darwin') return { supported: false, reason: 'macos-unsigned' };
  if (platform !== 'win32' && platform !== 'linux') return { supported: false, reason: 'unsupported-platform' };
  if (!resourcesPath || !exists(path.join(resourcesPath, 'app-update.yml'))) {
    return { supported: false, reason: 'no-update-config' };
  }
  if (platform === 'linux' && !env.APPIMAGE && !exists(path.join(resourcesPath, 'package-type'))) {
    // Without package-type electron-updater falls back to its AppImage updater, which fails outside an AppImage.
    return { supported: false, reason: 'unknown-linux-package' };
  }
  return { supported: true, reason: 'ok' };
}

function isAutoUpdateSupported() {
  return getAutoUpdateSupport().supported;
}

function getState() {
  return { state, downloadedVersion };
}

function getUpdater(AppContext) {
  if (updaterInstance) return updaterInstance;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = {
    info: (...args) => AppContext.log('[updater]', ...args),
    warn: (...args) => AppContext.log('[updater] warning:', ...args),
    error: (...args) => AppContext.error('[updater]', ...args),
    debug: () => {}
  };
  // Without a listener, an 'error' event would be thrown; the promises below report errors anyway.
  autoUpdater.on('error', (err) => AppContext.error('[updater] error:', err?.message || err));
  updaterInstance = autoUpdater;
  return autoUpdater;
}

function liveWindow(AppContext) {
  const win = AppContext.win;
  return win && !win.isDestroyed() ? win : null;
}

function setProgress(AppContext, fraction) {
  const win = liveWindow(AppContext);
  if (win) win.setProgressBar(fraction);
}

function toast(AppContext, message) {
  const win = liveWindow(AppContext);
  if (win) win.webContents.send('show-toast', message);
}

function openReleasePage(AppContext, url) {
  shell.openExternal(url || RELEASES_PAGE_URL)
    .catch((err) => AppContext.error('Failed to open update page:', err.message));
}

async function showFailure(AppContext, latest, err) {
  const message = err?.message || String(err);
  AppContext.error('Automatic update failed:', message);
  setProgress(AppContext, -1);
  state = downloadedVersion ? 'downloaded' : 'idle';
  const win = liveWindow(AppContext);
  if (!win) return;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    title: AppContext.translate('Update Failed'),
    message: AppContext.translate('The update could not be downloaded or installed automatically.'),
    detail: message,
    buttons: [AppContext.translate('Open Download Page'), AppContext.translate('Close')],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  });
  if (response === 0) openReleasePage(AppContext, latest?.url);
}

// Is there anything that would cancel a quit (and strand a running installer)?
function quitCanBeVetoed(AppContext) {
  const others = foregroundWindows(BrowserWindow.getAllWindows(), AppContext.win);
  if (others.length > 0) return true;
  try {
    const { mediaLibrary } = require('./mediaLibrary');
    if (mediaLibrary?.isTranscoding?.()) return true;
  } catch {
    // mediaLibrary unavailable: assume nothing is transcoding
  }
  return false;
}

async function promptInstall(AppContext) {
  const win = liveWindow(AppContext);
  if (!win) return { status: 'downloaded', version: downloadedVersion };

  const canRestart = !quitCanBeVetoed(AppContext);
  const buttons = canRestart
    ? [AppContext.translate('Restart Now'), AppContext.translate('Install When I Quit')]
    : [AppContext.translate('OK')];
  const detail = canRestart
    ? AppContext.translate('Restart now to finish updating, or the update will be installed the next time you quit.')
    : AppContext.translate('The update will be installed the next time you quit. Close presentation windows and any running conversion first.');

  const { response } = await dialog.showMessageBox(win, {
    type: 'info',
    title: AppContext.translate('Update Ready'),
    message: `${AppContext.translate('Version')} ${downloadedVersion} ${AppContext.translate('is ready to install.')}`,
    detail,
    buttons,
    defaultId: 0,
    cancelId: canRestart ? 1 : 0,
    noLink: true
  });

  if (canRestart && response === 0 && !quitCanBeVetoed(AppContext)) {
    AppContext.log(`Installing update ${downloadedVersion} and restarting.`);
    AppContext.forceCloseMain = true;
    // Silent install, then relaunch the app.
    getUpdater(AppContext).quitAndInstall(true, true);
    return { status: 'installing', version: downloadedVersion };
  }
  return { status: 'downloaded', version: downloadedVersion };
}

// Entry point for the "Update Now" button. `latest` is updateChecker's { version, url }.
async function startUpdate(AppContext, latest) {
  if (!isAutoUpdateSupported()) {
    openReleasePage(AppContext, latest?.url);
    return { status: 'unsupported' };
  }
  if (state === 'checking' || state === 'downloading') {
    toast(AppContext, AppContext.translate('An update is already downloading.'));
    return { status: state };
  }
  if (state === 'downloaded') {
    return promptInstall(AppContext);
  }

  const updater = getUpdater(AppContext);
  state = 'checking';
  try {
    const result = await updater.checkForUpdates();
    if (!result || !result.isUpdateAvailable) {
      // The GitHub release exists but its latest*.yml is missing or not newer (e.g. uploaded without it).
      throw new Error(AppContext.translate('The release does not include update files for this system yet.'));
    }

    state = 'downloading';
    toast(AppContext, AppContext.translate('Downloading update...'));
    setProgress(AppContext, 0);
    const onProgress = (p) => setProgress(AppContext, Math.max(0, Math.min(1, (p?.percent || 0) / 100)));
    updater.on('download-progress', onProgress);
    try {
      await updater.downloadUpdate();
    } finally {
      updater.removeListener('download-progress', onProgress);
    }

    setProgress(AppContext, -1);
    state = 'downloaded';
    downloadedVersion = result.updateInfo?.version || latest?.version || '';
    AppContext.log(`Update ${downloadedVersion} downloaded.`);
    return promptInstall(AppContext);
  } catch (err) {
    await showFailure(AppContext, latest, err);
    return { status: 'error', error: err?.message || String(err) };
  }
}

module.exports = {
  getAutoUpdateSupport,
  isAutoUpdateSupported,
  startUpdate,
  getState,
  RELEASES_PAGE_URL
};
