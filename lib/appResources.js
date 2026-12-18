/**
 * appResources.js -- startup-time resource setup that must run before the other lib/ modules load.
 *
 * ensureWritableResources(): packaged builds only matter here (process.resourcesPath). Copies/re-syncs the
 *   bundled revelation and plugins into <userData>/resources when the install dir is read-only (typical on
 *   Linux /opt) or a mirror already exists. configManager.defaultRevelationDir prefers that mirror when it
 *   exists. The mirror re-syncs when the app version OR a content fingerprint of the bundle changes (same-version
 *   rebuilds used to leave stale files, e.g. a 404 on js/transitions.js). User-installed plugins survive: only entries recorded in .sync-state.json as bundled are pruned.
 * ensureAppNodeModulesOnPath(): adds the app's node_modules to NODE_PATH so plugins can require() its packages.
 * installPluginLibRedirect(): packaged builds keep plugins outside app.asar (resources/plugins or
 *   <userData>/resources/plugins) but lib/ inside it, so a plugin's require('../../lib/x') points at a folder
 *   that does not exist. This hooks Module._resolveFilename to remap such requests to <appPath>/lib/x.
 *   resolvePluginLibRequest() is the pure remapping step (unit-tested).
 *
 * Exports: ensureWritableResources, ensureAppNodeModulesOnPath, installPluginLibRedirect,
 * resolvePluginLibRequest. Caller: main.js, right after the
 * single-instance lock and before any lib/ module is required. Uses console.* (silenced unless --enable-debug)
 * because AppContext does not exist yet.
 */

const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const fsExtra = require('fs-extra');
const Module = require('module');
const crypto = require('crypto');

function ensureWritableResources() {
  const userDataDir = app.getPath('userData');
  const userResources = path.join(userDataDir, 'resources');
  const userRevelation = path.join(userResources, 'revelation');
  const userPlugins = path.join(userResources, 'plugins');
  const appRevelation = path.join(process.resourcesPath, 'revelation');
  const appPlugins = path.join(process.resourcesPath, 'plugins');
  const appPkg = path.join(appRevelation, 'package.json');
  const userPkg = path.join(userRevelation, 'package.json');
  const syncStatePath = path.join(userResources, '.sync-state.json');

  // If system folder is not writable (typical on Linux /opt)
  let writable = true;
  try {
    fs.accessSync(process.resourcesPath, fs.constants.W_OK);
    console.log(`System resources path is writable: ${process.resourcesPath}`);
  } catch {
    writable = false;
  }

  const hasUserMirror = fs.existsSync(userRevelation) || fs.existsSync(userPlugins);
  const shouldUseUserResources = !writable || hasUserMirror;
  if (!shouldUseUserResources) return;

  if (!writable) {
    console.log(`System resources path is not writable: ${process.resourcesPath}`);
  } else {
    console.log(`System resources path is writable, but existing user resource mirror found.`);
  }
  console.log(`Using user resources path: ${userResources}`);
  fs.mkdirSync(userResources, { recursive: true });

  try {
    if (!fs.existsSync(userRevelation) && fs.existsSync(appRevelation)) {
      fsExtra.copySync(appRevelation, userRevelation, { overwrite: false });
      console.log('📦 Copied revelation to user resources folder.');
    }
    if (!fs.existsSync(userPlugins) && fs.existsSync(appPlugins)) {
      fsExtra.copySync(appPlugins, userPlugins, { overwrite: false });
      console.log('📦 Copied plugins to user resources folder.');
    }

    if (!fs.existsSync(appPkg)) return;

    const syncState = readJsonSafe(syncStatePath) || {};
    const appVer = String((readJsonSafe(appPkg) || {}).version || '').trim();
    if (!appVer) return;

    let userVer = '0.0.0';
    const userPkgJson = readJsonSafe(userPkg);
    if (userPkgJson && typeof userPkgJson.version === 'string' && userPkgJson.version.trim()) {
      userVer = userPkgJson.version.trim();
    } else if (typeof syncState.revelationVersion === 'string' && syncState.revelationVersion.trim()) {
      userVer = syncState.revelationVersion.trim();
    }

    const runtimeProbeFiles = [
      path.join(userRevelation, 'package.json'),
      // The server and the browser modules it serves (dist/ is built before packaging).
      path.join(userRevelation, 'server', 'main.js'),
      path.join(userRevelation, 'dist', 'vendor', 'importmap.json'),
      path.join(userRevelation, 'node_modules', 'reveal.js-remote', 'server', 'index.js')
    ];
    const missingRuntimeFiles = runtimeProbeFiles.filter((probePath) => !fs.existsSync(probePath));
    const needsRuntimeRepair = missingRuntimeFiles.length > 0;

    // The version string often stays the same across builds, so also compare a fingerprint of the bundled files.
    const fingerprint = fingerprintBundle([appRevelation, appPlugins]);
    const contentChanged = syncState.bundleFingerprint !== fingerprint;

    if (appVer !== userVer || needsRuntimeRepair || contentChanged) {
      if (needsRuntimeRepair) {
        console.log(`🔧 Missing runtime files in user mirror; syncing updates...`);
      } else if (appVer === userVer) {
        console.log(`🔄 Bundled revelation/plugins content changed, syncing updates...`);
      } else {
        console.log(`🔄 Revelation version changed (${userVer} → ${appVer}), syncing updates...`);
      }
      replaceDirectory(appRevelation, userRevelation);
      const bundledEntries = syncBundledPlugins(
        appPlugins,
        userPlugins,
        Array.isArray(syncState.bundledPluginEntries) ? syncState.bundledPluginEntries : []
      );
      writeSyncState(syncStatePath, {
        revelationVersion: appVer,
        bundleFingerprint: fingerprint,
        bundledPluginEntries: bundledEntries,
        syncedAt: new Date().toISOString()
      });
      console.log('✅ User resources updated.');
      return;
    }

    // Keep sync metadata populated for recovery and future stale-plugin pruning.
    const currentBundledEntries = listEntryNames(appPlugins);
    if (
      !Array.isArray(syncState.bundledPluginEntries) ||
      syncState.revelationVersion !== appVer
    ) {
      writeSyncState(syncStatePath, {
        revelationVersion: appVer,
        bundleFingerprint: fingerprint,
        bundledPluginEntries: currentBundledEntries,
        syncedAt: new Date().toISOString()
      });
    }
  } catch (err) {
    console.error(`❌ Failed to sync user resources: ${err.message}`);
    console.error('Continuing startup with available resources.');
  }
}

function ensureAppNodeModulesOnPath() {
  const appNodeModules = path.join(app.getAppPath(), 'node_modules');
  if (!fs.existsSync(appNodeModules)) return;

  const existing = process.env.NODE_PATH
    ? process.env.NODE_PATH.split(path.delimiter).filter(Boolean)
    : [];
  if (existing.includes(appNodeModules)) return;

  process.env.NODE_PATH = [...existing, appNodeModules].join(path.delimiter);
  Module._initPaths();
  console.log(`Added app node_modules to NODE_PATH: ${appNodeModules}`);
}

// Returns the remapped absolute path inside appLibDir when `request` is a relative require made from a file under
// one of pluginRoots that resolves to <pluginRoot>/../lib[/...]; otherwise null.
function resolvePluginLibRequest(request, parentFilename, pluginRoots, appLibDir) {
  // Absolute requests count too: plugins write require(path.join(__dirname, '..', '..', 'lib', 'x')).
  if (typeof request !== 'string' || !(request.startsWith('.') || path.isAbsolute(request)) || !parentFilename) return null;
  const target = path.resolve(path.dirname(parentFilename), request);
  for (const root of pluginRoots) {
    const rootResolved = path.resolve(root);
    const parent = path.resolve(parentFilename);
    if (!parent.startsWith(rootResolved + path.sep)) continue;
    const libDir = path.join(rootResolved, '..', 'lib');
    if (target === libDir || target.startsWith(libDir + path.sep)) {
      return path.join(appLibDir, path.relative(libDir, target));
    }
  }
  return null;
}

function installPluginLibRedirect() {
  if (!app.isPackaged) return;
  const pluginRoots = [
    path.join(process.resourcesPath, 'plugins'),
    path.join(app.getPath('userData'), 'resources', 'plugins')
  ];
  const appLibDir = path.join(app.getAppPath(), 'lib');
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, ...rest) {
    const remapped = resolvePluginLibRequest(request, parent && parent.filename, pluginRoots, appLibDir);
    return original.call(this, remapped || request, parent, ...rest);
  };
}

// Hash of relative path + size + mtime for every file under the given roots (node_modules skipped: it only
// changes with the version, and walking it would slow startup).
function fingerprintBundle(roots) {
  const hash = crypto.createHash('sha1');
  const walk = (root, dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(root, full);
      } else {
        try {
          const st = fs.statSync(full);
          hash.update(`${path.relative(root, full)}:${st.size}:${Math.floor(st.mtimeMs)}\n`);
        } catch {
          // unreadable entry: leave it out of the hash
        }
      }
    }
  };
  for (const root of roots) {
    hash.update(`${path.basename(root)}\n`);
    walk(root, root);
  }
  return hash.digest('hex');
}

function syncBundledPlugins(appPlugins, userPlugins, previousBundledEntries = []) {
  if (!fs.existsSync(appPlugins)) return [];
  fs.mkdirSync(userPlugins, { recursive: true });

  const bundledEntryNames = listEntryNames(appPlugins);
  const previouslyBundled = new Set(previousBundledEntries);
  const currentlyBundled = new Set(bundledEntryNames);

  // Remove entries that used to be bundled but are no longer bundled now.
  for (const name of previouslyBundled) {
    if (currentlyBundled.has(name)) continue;
    const stalePath = path.join(userPlugins, name);
    if (fs.existsSync(stalePath)) {
      fs.rmSync(stalePath, { recursive: true, force: true });
    }
  }

  // Replace every currently bundled plugin entry while preserving user-only entries.
  for (const name of bundledEntryNames) {
    const srcPath = path.join(appPlugins, name);
    const destPath = path.join(userPlugins, name);

    if (fs.existsSync(destPath)) {
      fs.rmSync(destPath, { recursive: true, force: true });
    }
    fsExtra.copySync(srcPath, destPath, { overwrite: true, errorOnExist: false });
  }

  return bundledEntryNames;
}

function replaceDirectory(sourcePath, destPath) {
  if (!fs.existsSync(sourcePath)) return;
  const tmpPath = `${destPath}.tmp-sync-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (fs.existsSync(tmpPath)) {
    fs.rmSync(tmpPath, { recursive: true, force: true });
  }
  fsExtra.copySync(sourcePath, tmpPath, { overwrite: true, errorOnExist: false });
  if (fs.existsSync(destPath)) {
    fs.rmSync(destPath, { recursive: true, force: true });
  }
  fs.renameSync(tmpPath, destPath);
}

function listEntryNames(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  return fs.readdirSync(dirPath, { withFileTypes: true }).map((entry) => entry.name);
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeSyncState(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

module.exports = { ensureWritableResources, ensureAppNodeModulesOnPath, installPluginLibRedirect, resolvePluginLibRequest };
