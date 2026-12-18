/**
 * otherEventHandlers.js -- grab-bag of IPC handlers and menu callbacks that have no better home. Required by main.js.
 *
 * IPC (ipcMain.on): open-external-url (http/https/mailto only).
 * IPC (ipcMain.handle): read-clipboard-text/html, show-presentation-folder, delete-presentation, edit-presentation,
 *   get-app-config (config minus private keys + hostURL/hostLANURL/allPluginFolders), save-app-config, reset-key,
 *   list-presentation-images, check-for-updates, open-screens, close-screens, select-presentations-dir,
 *   select-libreoffice-binary, detect-libreoffice, save/get/clear-current-presentation, get-display-list,
 *   get-runtime-info, install/uninstall-gnome-window-helper, get-mdns-peers, get-paired-masters,
 *   get-peer-master-statuses, pair-with-peer, pair-with-peer-ip, unpair-peer, repair-peer, get-paired-followers,
 *   forget-peer-follower, forget-all-peer-followers, send-peer-command, getAvailableThemes, select-macro-file,
 *   open-file-with-editor, save-macros-to-file, load-macros-from-file.
 * Menu callbacks: menu:open-debug-log, clear-debug-log, show-library, show-presentation-list, open-screens,
 *   end-remote-presentation, close-screens, regenerate-readme, generate-theme-thumbnails, install-markdown-test-presentation.
 * Also subscribes to the server's 'peer-followers-changed' messages to notify the UI.
 *
 * SECURITY NOTE: show-presentation-folder, edit-presentation and open-file-with-editor confine slug/relative paths
 * to the presentations folder (lib/pathSafety.js); open-file-with-editor also allow-lists extensions. The macro file
 * handlers (select/save/load) take user-chosen paths from native dialogs, deliberately including external files.
 * save-app-config does Object.assign of arbitrary keys.
 * normalizeZoomFactor here duplicates main.js.
 */

const { shell, dialog, BrowserWindow, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { saveConfig, generateAccessKey, generatePairingPin } = require('./configManager');
const { app } = require('electron');
const { generateDocumentationPresentations } = require('./docsPresentationBuilder');
const { pairWithPeer, repairPeer, unpairPeer, notifyPairingsChanged } = require('./peerPairing');
const { listPairedFollowers, forgetFollowers } = require('./peerFollowers');
const { serverManager } = require('./serverManager');
const { sendPeerCommand, peerCommandClient } = require('./peerCommandClient');
const { presentationWindow } = require('./presentationWindow');
const { generateThemeThumbnails } = require('./themeThumbnailer');
const { checkForUpdates } = require('./updateChecker');
const { installMarkdownTestPresentation } = require('./testPresentationInstaller');
const { buildServerURL } = require('./serverUrl');
const { resolveLibreOfficeBinary } = require('./libreofficeResolver');
const { resolvePresentationDir, resolvePresentationFile, resolveInside } = require('./pathSafety');
const gnomeWindowHelper = require('./gnomeWindowHelper');
const kwinWindowHelper = require('./kwinWindowHelper');
const { parseYamlOrEmpty } = require('./yamlParse');

// Types open-file-with-editor will hand to shell.openPath (macro files and plain text).
const EDITABLE_EXTENSIONS = new Set(['.yaml', '.yml', '.json', '.md', '.txt']);

function normalizeAttribution(item) {
  const candidates = [
    item?.attribution,
    item?.attrib,
    item?.credit,
    item?.creator,
    item?.author,
    item?.copyright
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function normalizeAiFlag(item) {
  const raw = item?.ai ?? item?.ai_generated ?? item?.aigenerated ?? item?.aiGenerated;
  if (raw === true) return true;
  if (typeof raw === 'number') return raw > 0;
  if (typeof raw === 'string') {
    const val = raw.trim().toLowerCase();
    if (!val) return false;
    if (['yes', 'y', 'true', '1', 'ai', 'ai-generated', 'aigenerated', 'generated', 'gen'].includes(val)) {
      return true;
    }
    if (['no', 'n', 'false', '0'].includes(val)) return false;
  }
  return false;
}

function readSidecarMetadata(presDir, filename) {
  const exactMetaPath = path.join(presDir, `${filename}.json`);
  const baseMetaPath = path.join(
    presDir,
    `${path.basename(filename, path.extname(filename))}.json`
  );
  const candidates = [exactMetaPath, baseMetaPath];
  for (const metaPath of candidates) {
    if (!fs.existsSync(metaPath)) continue;
    try {
      return JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    } catch (err) {
      return null;
    }
  }
  return null;
}

function normalizeZoomFactor(value, fallback = 1) {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(3, Math.max(0.5, parsed));
}

const otherEventHandlers = {
    register(ipcMain, AppContext) {

        // Handle opening external URLs
        ipcMain.on('open-external-url', (_event, href) => {
            if (typeof href !== 'string') return;
            let parsed;
            try {
                parsed = new URL(href);
            } catch {
                AppContext.error('[main] Rejected malformed external URL:', href);
                return;
            }
            const allowedProtocols = new Set(['http:', 'https:', 'mailto:']);
            if (!allowedProtocols.has(parsed.protocol)) {
                AppContext.error('[main] Rejected external URL with disallowed scheme:', parsed.protocol);
                return;
            }
            AppContext.log('[main] Opening external URL:', parsed.toString());
            shell.openExternal(parsed.toString()).catch((err) => AppContext.error('[main] Failed to open external URL:', err.message));
        });

        ipcMain.handle('read-clipboard-text', async () => {
          try {
            return (await clipboard.readText()) || '';
          } catch (err) {
            AppContext.error('Failed to read clipboard text:', err.message);
            return '';
          }
        });

        ipcMain.handle('read-clipboard-html', async () => {
          try {
            const items = await clipboard.read();
            for (const item of items) {
              if (item.types.includes('text/html')) {
                const blob = await item.getType('text/html');
                return (await blob.text()) || '';
              }
            }
            return '';
          } catch (err) {
            AppContext.error('Failed to read clipboard HTML:', err.message);
            return '';
          }
        });

        // Show the folder containing the presentation files
        ipcMain.handle('show-presentation-folder', async (_event, slug) => {
          let folder;
          try {
            folder = resolvePresentationDir(AppContext.config.presentationsDir, slug);
          } catch {
            return { success: false, error: 'Invalid presentation slug' };
          }
          if (fs.existsSync(folder)) {
            shell.openPath(folder); // Opens the folder in file browser
            return { success: true };
          } else {
            return { success: false, error: 'Folder not found' };
          }
        });

        ipcMain.handle('delete-presentation', async (_event, slug, mdFile = 'presentation.md') => {
          const presentationsRoot = path.resolve(AppContext.config.presentationsDir);
          const presDir = path.resolve(presentationsRoot, slug || '');
          if (!presDir.startsWith(presentationsRoot + path.sep)) {
            return { success: false, error: 'Invalid presentation path' };
          }
          if (presDir === presentationsRoot) {
            return { success: false, error: 'Invalid presentation folder' };
          }

          const mdPath = path.resolve(presDir, mdFile || 'presentation.md');
          if (!mdPath.startsWith(presDir + path.sep)) {
            return { success: false, error: 'Invalid presentation file' };
          }

          if (!fs.existsSync(mdPath)) {
            return { success: false, error: 'Presentation file not found' };
          }

          const confirmationMessage = `Are you sure you want to delete this entire presentation (${slug}/${mdFile})? This process is irreversable.`;
          const { response } = await dialog.showMessageBox({
            type: 'warning',
            title: 'Delete Presentation',
            message: confirmationMessage,
            buttons: ['Delete', 'Cancel'],
            defaultId: 1,
            cancelId: 1
          });

          if (response !== 0) {
            return { success: false, canceled: true };
          }

          try {
            fs.unlinkSync(mdPath);
            const remainingMarkdown = fs.readdirSync(presDir)
              .filter((entry) => entry.toLowerCase().endsWith('.md'))
              .filter((entry) => fs.statSync(path.join(presDir, entry)).isFile());

            if (!remainingMarkdown.length) {
              fs.rmSync(presDir, { recursive: true, force: true });
              return { success: true, folderDeleted: true };
            }

            return { success: true, folderDeleted: false };
          } catch (err) {
            AppContext.error('Delete presentation failed:', err);
            return { success: false, error: err.message };
          }
        });

        // Handle opening the presentation in the default editor
        ipcMain.handle('edit-presentation', async (_event, slug, mdFile = 'presentation.md') => {
          const filePath = resolvePresentationFile(AppContext.config.presentationsDir, slug, mdFile);
          if (fs.existsSync(filePath)) {
            return shell.openPath(filePath); // Opens in system default editor
          } else {
            throw new Error(`File not found: ${filePath}`);
          }
        });

        ipcMain.handle('get-app-config', () => {
          const safeConfig = { ...AppContext.config };
          delete safeConfig.rsaPrivateKey;
          delete safeConfig.peerRsaPrivateKey;
          return {
            ...safeConfig,
            allPluginFolders: AppContext.allPluginFolders || [],
            hostURL: AppContext.hostURL,
            hostLANURL: AppContext.hostLANURL
          };
        });

        ipcMain.handle('list-presentation-images', async (_event, slug) => {
          if (!slug) return [];
          const safeSlug = path.basename(String(slug));
          const presDir = path.join(AppContext.config.presentationsDir, safeSlug);
          if (!fs.existsSync(presDir)) return [];
          const allowedExts = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg']);
          const entries = fs.readdirSync(presDir, { withFileTypes: true });
          const images = [];
          for (const entry of entries) {
            if (!entry.isFile()) continue;
            const filename = entry.name;
            if (filename.toLowerCase().endsWith('.thumb.jpg')) continue;
            const ext = path.extname(filename).toLowerCase();
            if (!allowedExts.has(ext)) continue;
            const meta = readSidecarMetadata(presDir, filename);
            images.push({
              filename,
              attribution: meta ? normalizeAttribution(meta) : '',
              ai: meta ? normalizeAiFlag(meta) : false
            });
          }
          images.sort((a, b) => a.filename.localeCompare(b.filename));
          return images;
        });

        ipcMain.handle('check-for-updates', async (_event, options = {}) => {
          return checkForUpdates(AppContext, { force: !!options.force });
        });

        ipcMain.handle('save-app-config', (_event, updates) => {
          if (updates?.mdnsPairingPin && typeof updates.mdnsPairingPin === 'string') {
            updates.mdnsPairingPin = updates.mdnsPairingPin.trim();
          }
          const enablingMdns = updates?.mdnsPublish === true;
          const existingPin = AppContext.config.mdnsPairingPin;
          const providedPin = updates?.mdnsPairingPin;
          if (enablingMdns && !providedPin && !existingPin) {
            updates.mdnsPairingPin = generatePairingPin();
          }
          // An explicit port from Settings replaces any remembered preference
          // left behind by a session that had to fall back to another port —
          // otherwise saveConfig would write the stale value back over it.
          if (Object.prototype.hasOwnProperty.call(updates || {}, 'viteServerPort')) {
            delete AppContext.config.configuredViteServerPort;
          }
          if (Object.prototype.hasOwnProperty.call(updates || {}, 'apiServerPort')) {
            delete AppContext.config.configuredApiServerPort;
          }
          if (Object.prototype.hasOwnProperty.call(updates || {}, 'zoomFactor')) {
            updates.zoomFactor = normalizeZoomFactor(updates.zoomFactor, normalizeZoomFactor(AppContext.config.zoomFactor, 1));
          }
          Object.assign(AppContext.config, updates);
          AppContext.config.zoomFactor = normalizeZoomFactor(AppContext.config.zoomFactor, 1);
          saveConfig(AppContext.config);
          if (typeof AppContext.applyZoomFactorToAllWindows === 'function') {
            AppContext.applyZoomFactorToAllWindows(AppContext.config.zoomFactor);
          } else {
            BrowserWindow.getAllWindows().forEach((window) => {
              if (window && !window.isDestroyed()) {
                window.webContents.setZoomFactor(AppContext.config.zoomFactor);
              }
            });
          }
          presentationWindow.refreshGlobalHotkeys?.(AppContext);
          presentationWindow.syncUrlPublishForConfig?.(AppContext);
          if (!presentationWindow.canActivatePersistentScreens?.(AppContext.config)) {
            presentationWindow.deactivateAlwaysOpenScreens?.();
          } else if (presentationWindow.isAlwaysOpenModeActive?.()) {
            presentationWindow.refreshAlwaysOpenPresentationWindowsForConfig?.(AppContext).catch((err) => {
              AppContext.error(`Failed to refresh always-open presentation windows after config save: ${err.message}`);
            });
          }
          return { success: true };
        });

        // Only generates the key. Settings sends it back with save-app-config, and the reloadServers that
        // follows restarts the local server with it (PRESENTATIONS_KEY_OVERRIDE is read at start), so the saved key and
        // the key the server uses change together and discarding Settings changes nothing.
        ipcMain.handle('reset-key', () => generateAccessKey());

        ipcMain.handle('open-screens', async () => {
          const result = await presentationWindow.activateAlwaysOpenScreens(AppContext);
          return result;
        });

        ipcMain.handle('close-screens', async () => {
          presentationWindow.deactivateAlwaysOpenScreens();
          await presentationWindow.forceCloseMainPresentationWindow(AppContext);
          await sendPeerCommand(AppContext, { type: 'close-presentation', payload: {} });
          return { success: true };
        });

        ipcMain.handle('select-presentations-dir', async () => {
          const { dialog } = require('electron');
          const { canceled, filePaths } = await dialog.showOpenDialog({
            title: 'Select Presentations Folder',
            properties: ['openDirectory']
          });

          if (canceled || !filePaths.length) return null;
          return filePaths[0];
        });

        ipcMain.handle('select-libreoffice-binary', async (event) => {
          const parent = BrowserWindow.fromWebContents(event.sender);
          const { canceled, filePaths } = await dialog.showOpenDialog(parent, {
            title: 'Select LibreOffice (soffice)',
            properties: ['openFile'],
            filters: process.platform === 'win32'
              ? [{ name: 'soffice.exe', extensions: ['exe'] }]
              : []
          });
          if (canceled || !filePaths.length) return null;
          // macOS: picking LibreOffice.app means the soffice binary inside the bundle.
          if (/\.app$/i.test(filePaths[0])) {
            return path.join(filePaths[0], 'Contents', 'MacOS', 'soffice');
          }
          return filePaths[0];
        });

        // configuredPath: the (possibly unsaved) value typed in Settings; omitted = use saved config.
        ipcMain.handle('detect-libreoffice', async (_event, configuredPath) => {
          const typed = typeof configuredPath === 'string'
            ? configuredPath.trim()
            : String(AppContext.config.libreofficePath || '').trim();
          const resolved = await resolveLibreOfficeBinary({ config: { libreofficePath: typed } });
          return {
            path: resolved,
            configuredMissing: !!typed && resolved !== typed
          };
        });

        ipcMain.handle('save-current-presentation', async (_event, data) => {
          try {
            const storeFile = path.join(app.getPath('userData'), 'currentPresentation.json');
            fs.writeFileSync(storeFile, JSON.stringify(data, null, 2));
            AppContext.log(`💾 Saved current presentation: ${data.slug}`);
            return { success: true };
          } catch (err) {
            AppContext.error('Failed to save current presentation:', err);
            return { success: false, error: err.message };
          }
        });

        ipcMain.handle('get-current-presentation', async () => {
          try {
            const storeFile = path.join(app.getPath('userData'), 'currentPresentation.json');
            if (fs.existsSync(storeFile)) {
              const data = JSON.parse(fs.readFileSync(storeFile, 'utf-8'));
              return data;
            }
            return null;
          } catch (err) {
            AppContext.error('Failed to load current presentation:', err);
            return null;
          }
        });

        ipcMain.handle('clear-current-presentation', async () => {
          try {
            const storeFile = path.join(app.getPath('userData'), 'currentPresentation.json');
            if (fs.existsSync(storeFile)) fs.unlinkSync(storeFile);
            AppContext.log('🗑️ Cleared current presentation');
            return { success: true };
          } catch (err) {
            AppContext.error('Failed to clear current presentation:', err);
            return { success: false, error: err.message };
          }
        });

        ipcMain.handle('get-display-list', () => {
          const { screen } = require('electron');
          return screen.getAllDisplays().map(d => ({
            ...d,
            fingerprint: `${d.bounds.width}x${d.bounds.height}@${d.bounds.x},${d.bounds.y}`
          }));
        });

        ipcMain.handle('get-runtime-info', async () => {
          const argv = Array.isArray(process.argv) ? process.argv : [];
          const hasOzoneX11 = argv.some((arg, i) =>
            arg === '--ozone-platform=x11' ||
            (arg === '--ozone-platform' && argv[i + 1] === 'x11')
          );
          return {
            sessionType: process.env.XDG_SESSION_TYPE || '',
            platform: process.platform,
            hasOzoneX11,
            gnomeWindowHelper: await gnomeWindowHelper.getStatus(),
            kwinWindowHelper: await kwinWindowHelper.getStatus()
          };
        });

        ipcMain.handle('install-gnome-window-helper', async () => {
          const result = await gnomeWindowHelper.install();
          if (result.success) {
            AppContext.log(`🪟 Installed GNOME window helper extension v${result.installedVersion}${result.needsRelogin ? ' (log out and back in to activate)' : ''}`);
          } else {
            AppContext.error(`Failed to install GNOME window helper: ${result.error}`);
          }
          return result;
        });

        ipcMain.handle('uninstall-gnome-window-helper', async () => {
          const result = await gnomeWindowHelper.uninstall();
          if (result.success) {
            AppContext.log(`🪟 Removed GNOME window helper extension${result.stillRunning ? ' (stops running after logging out)' : ''}`);
          } else {
            AppContext.error(`Failed to remove GNOME window helper: ${result.error}`);
          }
          return result;
        });

        ipcMain.handle('get-mdns-peers', () => {
          return AppContext.mdnsPeers || [];
        });

        ipcMain.handle('get-paired-masters', () => {
          const masters = AppContext.config.pairedMasters || [];
          const cache = AppContext.pairedPeerCache;
          if (!cache || !cache.size) return masters;
          return masters.map((master) => {
            const cached = cache.get(master.instanceId);
            if (!cached) return master;
            return {
              ...master,
              host: cached.host,
              pairingPort: cached.port,
              addresses: cached.addresses,
              hostname: cached.hostname,
              lastSeen: cached.lastSeen
            };
          });
        });

        ipcMain.handle('get-peer-master-statuses', () => {
          return peerCommandClient.getMasterStatuses(AppContext);
        });

        ipcMain.handle('pair-with-peer', async (_event, peer) => {
          const result = await pairWithPeer(AppContext, peer);
          return { success: true, master: result };
        });

        ipcMain.handle('pair-with-peer-ip', async (_event, data) => {
          const host = data?.host?.trim();
          const port = Number.parseInt(data?.port, 10);
          const pairingPin = data?.pairingPin?.toString().trim();
          const natCompatibility = data?.natCompatibility === true;
          if (!host) {
            throw new Error('IP address is required.');
          }
          if (!Number.isFinite(port) || port <= 0) {
            throw new Error('Pairing port is required.');
          }
          const peer = {
            host,
            port,
            hostHint: host,
            pairingPortHint: port,
            pairingPin,
            natCompatibility
          };
          const result = await pairWithPeer(AppContext, peer);
          return { success: true, master: result };
        });

        ipcMain.handle('unpair-peer', async (_event, master) => {
          const result = await unpairPeer(AppContext, master);
          return { success: true, ...result };
        });

        ipcMain.handle('repair-peer', async (_event, data) => {
          const instanceId = String(data?.instanceId || '').trim();
          const pairingPin = data?.pairingPin?.toString().trim();
          const result = await repairPeer(AppContext, { instanceId, pairingPin });
          return { success: true, master: result };
        });

        // Master side: followers that enrolled with this device's PIN.
        ipcMain.handle('get-paired-followers', () => listPairedFollowers());

        ipcMain.handle('forget-peer-follower', async (_event, instanceId) => {
          const id = String(instanceId || '').trim();
          if (!id) throw new Error('Follower instance ID is required.');
          await forgetFollowers(id);
          return { success: true };
        });

        ipcMain.handle('forget-all-peer-followers', async () => {
          await forgetFollowers(null);
          return { success: true };
        });

        // The server process reports enrollments, connections and removals.
        serverManager.onViteMessage((message) => {
          if (message?.type === 'peer-followers-changed') notifyPairingsChanged();
        });

        ipcMain.handle('send-peer-command', async (_event, command) => {
          if (command?.type === 'open-presentation' && command?.payload?.url) {
            await presentationWindow.openAdditionalScreensForPeerUrl(AppContext, command.payload.url);
          } else if (command?.type === 'close-presentation') {
            presentationWindow.syncPublishedScreenDefault?.(AppContext);
            if (presentationWindow.shouldUseAlwaysOpenBehavior?.(AppContext.config)) {
              await presentationWindow.showDefaultOnAdditionalScreens(AppContext);
            } else {
              presentationWindow.closeAdditionalScreens();
            }
          }
          const result = await sendPeerCommand(AppContext, command);
          return { success: true, result };
        });

        ipcMain.handle('getAvailableThemes', async () => {
          const themeDirCandidates = [
            path.join(AppContext.config.revelationDir, 'dist', 'css'),
            path.join(app.getPath('userData'), 'resources', 'revelation', 'dist', 'css'),
            path.join(process.resourcesPath, 'revelation', 'dist', 'css'),
            path.resolve(__dirname, '../revelation/dist/css')
          ];
          const themeDir = themeDirCandidates.find((candidate) => fs.existsSync(candidate));
          if (!themeDir) {
            throw new Error(`Theme directory not found. Checked: ${themeDirCandidates.join(', ')}`);
          }
          const exclude = ['handout.css', 'presentations.css',  'medialibrary.css', 'lowerthirds.css', 'confidencemonitor.css', 'notes-teleprompter.css'];
          const themes = fs.readdirSync(themeDir)
            .filter(file => file.endsWith('.css') && !exclude.includes(file));
          return themes;
        });

        AppContext.callbacks['menu:open-debug-log'] = () => {
          return shell.openPath(AppContext.config.logFile);
        }
        AppContext.callbacks['menu:clear-debug-log'] = () => {
          return AppContext.resetLog();
        }

        AppContext.callbacks['menu:show-library'] = () => {
          const key = AppContext.config.key;
          const baseURL = buildServerURL(AppContext.hostURL, AppContext.config.viteServerPort, AppContext.config.httpsEnabled);
          const url = `${baseURL}/media-library.html?key=${key}`
          AppContext.win.loadURL(url);
        }

        AppContext.callbacks['menu:show-presentation-list'] = () => {
          const key = AppContext.config.key;
          const baseURL = buildServerURL(AppContext.hostURL, AppContext.config.viteServerPort, AppContext.config.httpsEnabled);
          const url = `${baseURL}/presentations.html?key=${key}`
          AppContext.win.loadURL(url);
        }

        AppContext.callbacks['menu:open-screens'] = async () => {
          const result = await presentationWindow.activateAlwaysOpenScreens(AppContext);
          if (!result?.success) {
            AppContext.win?.webContents?.send('show-toast', result?.error || 'Unable to open screens.');
          }
        }

        AppContext.callbacks['menu:end-remote-presentation'] = async () => {
          await sendPeerCommand(AppContext, { type: 'close-presentation', payload: {} });
        }

        AppContext.callbacks['menu:close-screens'] = async () => {
          presentationWindow.deactivateAlwaysOpenScreens();
          await presentationWindow.forceCloseMainPresentationWindow(AppContext);
          await sendPeerCommand(AppContext, { type: 'close-presentation', payload: {} });
        }

        AppContext.callbacks['menu:regenerate-readme'] = async () => {
          try {
            const result = generateDocumentationPresentations({
              presentationsDir: AppContext.config.presentationsDir,
              revelationDir: AppContext.config.revelationDir,
              wrapperRoot: path.resolve(__dirname, '..'),
              pluginsDir: require('./pluginDirector').pluginDirector.resolvePluginFolder(AppContext),
              appVersion: app.getVersion()
            });
            AppContext.log(`📝 Regenerated docs presentation at ${result.readmePresDir} (${result.generatedCount} files)`);

            await dialog.showMessageBox({
              type: 'info',
              title: 'Documentation',
              message: 'Documentation presentation regenerated.',
              detail: result.landingFile
            });
          } catch (err) {
            AppContext.error(`Documentation regeneration failed: ${err.message}`);
            await dialog.showMessageBox({
              type: 'error',
              title: 'Documentation',
              message: 'Failed to regenerate documentation presentation.',
              detail: err.message
            });
          }
        }

        AppContext.callbacks['menu:generate-theme-thumbnails'] = async () => {
          const start = Date.now();
          try {
            AppContext.log('🎨 Generating theme thumbnails...');
            const result = await generateThemeThumbnails(AppContext);
            const elapsed = Math.round((Date.now() - start) / 1000);
            const failures = result.failures || [];
            const summary = failures.length
              ? `Finished with ${failures.length} failure(s) in ${elapsed}s.`
              : `Done in ${elapsed}s.`;
            const details = failures.map((f) => `• ${f.theme}: ${f.error}`).join('\n');

            await dialog.showMessageBox({
              type: failures.length ? 'warning' : 'info',
              title: 'Theme Thumbnails',
              message: `Generated ${result.total} theme thumbnail(s). ${summary}`,
              detail: details ? `\n${details}\n\nOutput: ${result.outputDir}` : `Output: ${result.outputDir}`
            });
          } catch (err) {
            AppContext.error(`Theme thumbnail generation failed: ${err.message}`);
            await dialog.showMessageBox({
              type: 'error',
              title: 'Theme Thumbnails',
              message: 'Theme thumbnail generation failed.',
              detail: err.message
            });
          }
        }

        AppContext.callbacks['menu:install-markdown-test-presentation'] = async () => {
          try {
            const result = installMarkdownTestPresentation({
              presentationsDir: AppContext.config.presentationsDir,
              revelationDir: AppContext.config.revelationDir,
              appVersion: app.getVersion()
            });
            AppContext.log(`🧪 Installed markdown test presentation at ${result.presentationDir} (${result.fixtureCount} fixtures)`);
            await dialog.showMessageBox({
              type: 'info',
              title: 'Markdown Test Presentation',
              message: `Installed ${result.fixtureCount} markdown test fixtures.`,
              detail: result.presentationDir
            });
          } catch (err) {
            AppContext.error(`Markdown test presentation install failed: ${err.message}`);
            await dialog.showMessageBox({
              type: 'error',
              title: 'Markdown Test Presentation',
              message: 'Failed to install markdown test presentation.',
              detail: err.message
            });
          }
        }

        // File selection and editing for external macro files
        ipcMain.handle('select-macro-file', async (event, slug) => {
          const win = BrowserWindow.fromWebContents(event.sender);
          if (!win || win.isDestroyed()) {
            return { success: false, error: 'No window context' };
          }

          try {
            const presentationDir = path.join(AppContext.config.presentationsDir, slug);
            const result = await dialog.showOpenDialog(win, {
              defaultPath: presentationDir,
              filters: [
                { name: 'YAML Files', extensions: ['yaml', 'yml'] },
                { name: 'All Files', extensions: ['*'] }
              ],
              properties: ['openFile']
            });

            if (result.canceled) {
              return { success: false, canceled: true };
            }

            const selectedPath = result.filePaths[0];
            if (!selectedPath) {
              return { success: false, error: 'No file selected' };
            }

            // Check if the file is within the presentation directory
            const isWithinPresDir = selectedPath.startsWith(presentationDir + path.sep) || selectedPath === presentationDir;

            // Return relative path if within presentation dir, absolute path otherwise
            const filename = isWithinPresDir
              ? path.relative(presentationDir, selectedPath).replace(/\\/g, '/')
              : selectedPath;

            return { success: true, filename, isAbsolute: !isWithinPresDir };
          } catch (err) {
            return { success: false, error: err.message };
          }
        });

        ipcMain.handle('open-file-with-editor', async (event, relativePath, slug) => {
          try {
            if (typeof relativePath !== 'string' || !relativePath) {
              return { success: false, error: 'No file specified' };
            }
            let fullPath = relativePath;

            // If slug is provided and path is relative, construct absolute path inside the presentation
            if (slug && !path.isAbsolute(relativePath)) {
              fullPath = resolveInside(resolvePresentationDir(AppContext.config.presentationsDir, slug), relativePath);
            }

            // shell.openPath runs executables; this handler is only for macro/text files.
            if (!EDITABLE_EXTENSIONS.has(path.extname(fullPath).toLowerCase())) {
              return { success: false, error: 'This file type cannot be opened from here' };
            }

            AppContext.log(`[open-file-with-editor] Opening: ${fullPath}`);
            const error = await shell.openPath(fullPath);
            if (error) {
              return { success: false, error };
            }
            return { success: true };
          } catch (err) {
            return { success: false, error: err.message };
          }
        });

        ipcMain.handle('save-macros-to-file', async (event, macrosObject, slug, suggestedFilename = 'macros.yaml') => {
          const win = BrowserWindow.fromWebContents(event.sender);
          if (!win || win.isDestroyed()) {
            return { success: false, error: 'No window context' };
          }

          try {
            const presentationDir = path.join(AppContext.config.presentationsDir, slug);
            const result = await dialog.showSaveDialog(win, {
              defaultPath: path.join(presentationDir, suggestedFilename),
              filters: [
                { name: 'YAML Files', extensions: ['yaml', 'yml'] },
                { name: 'All Files', extensions: ['*'] }
              ]
            });

            if (result.canceled) {
              return { success: false, canceled: true };
            }

            const filePath = result.filePath;
            if (!filePath) {
              return { success: false, error: 'No file path specified' };
            }

            // Convert macros object to YAML format
            const yaml = require('js-yaml');
            const yamlContent = yaml.dump(macrosObject, { lineWidth: -1 });

            // Write the file
            fs.writeFileSync(filePath, yamlContent, 'utf8');

            // Return relative path from presentation directory
            const relativePath = path.relative(presentationDir, filePath).replace(/\\/g, '/');
            return { success: true, filename: relativePath, fullPath: filePath };
          } catch (err) {
            return { success: false, error: err.message };
          }
        });

        ipcMain.handle('load-macros-from-file', async (event, filePath) => {
          try {
            const content = fs.readFileSync(filePath, 'utf8');
            const data = parseYamlOrEmpty(content);

            const result = { success: true };

            // Extract macros (supports both 'macros' key and flat structure for backwards compatibility)
            if (data && typeof data === 'object') {
              if (data.macros && typeof data.macros === 'object') {
                result.macros = data.macros;
              }
              // Extract media
              if (data.media && typeof data.media === 'object') {
                result.media = data.media;
              }
            }

            return result;
          } catch (err) {
            return { success: false, error: err.message };
          }
        });
    }

}

module.exports = {
    otherEventHandlers
};
