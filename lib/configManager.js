/**
 * configManager.js -- load/save of the app configuration.
 *
 * Files (under app.getPath('userData')): config.json is the "Default" profile and also holds the
 * active-profile pointer (`profile`); named profiles are profiles/<name>.config.json.
 * Exports: loadConfig, saveConfig, saveConfigAsProfile, setActiveProfile, listProfiles, validateProfileName,
 * normalizeAdditionalScreens (the single copy; presentationWindow delegates to it),
 * generateAccessKey, generatePairingPin, configPath, profilesDir.
 * Callers: main.js (loadConfig at load time), otherEventHandlers (save-app-config, reset-key), profileWindow,
 * settingsWindow, updateChecker, pluginDirector, peerPairing, plugins/popplerpdf.
 *
 * loadConfig() also migrates/repairs on every launch (and re-saves): generates the access key, mDNS ids,
 * both RSA keypairs (WordPress vs peer pairing are deliberately separate), repairs equal vite/api ports,
 * normalizes additionalScreens, renames an enabled `math` plugin to `mathjax`, retires the `addmedia` plugin
 * (now core; migrateAddMediaPlugin), and on first launch creates the presentations folder in Documents.
 * saveConfig() strips runtime-only keys and restores configuredViteServerPort/configuredApiServerPort so a
 * temporary port fallback is not persisted (see _buildSaveableObject).
 *
 * The returned object is a fresh copy of the defaults overlaid with the file (mergeWithDefaults); only
 * `globalHotkeys` is merged key by key, every other nested value comes from the file as-is. If parsing fails
 * the catch block returns a copy of the defaults (the key and mDNS ids are the ones generated at module load).
 * Module-load requires serverManager (for default ports), mdnsManager, peerAuth and docsPresentationBuilder.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const crypto = require('crypto');
const { defaultInstanceName } = require('./mdnsManager');
const { generateKeyPair } = require('./peerAuth');
const { copyAgentDocsToPresDir } = require('./docsPresentationBuilder');
const { DEFAULT_VITE_PORT, DEFAULT_API_PORT } = require('./serverManager');
const userResources = path.join(app.getPath('userData'), 'resources');
const defaultRevelationDir = !app.isPackaged ? path.join(__dirname, '..', 'revelation')
  : fs.existsSync(path.join(userResources, 'revelation'))
  ? path.join(userResources, 'revelation')
: path.join(process.resourcesPath, 'revelation');
// Plugins enabled on first run. New plugins installed later must be enabled manually.
const defaultPlugins = ["bibletext","hymnary","virtualbiblesnapshots", "resources", "mediafx", "compactor", "richbuilder", "slidesorter", "mdvalidate", "divideslides"];

// The Add Media plugin moved into core (lib/mediaImport.js). Drop it from the enabled list, and move a
// Poppler path the user typed into its settings to the core keys. Paths inside a popplerpdf plugin folder
// were written by an older popplerpdf build; that entry is left alone, since such a build rewrites it on
// every launch and lib/popplerResolver.js still reads it. Returns true when the config changed.
function migrateAddMediaPlugin(config) {
  let changed = false;
  if (Array.isArray(config.plugins) && config.plugins.includes('addmedia')) {
    config.plugins = config.plugins.filter((name) => name !== 'addmedia');
    changed = true;
  }
  const legacy = config.pluginConfigs?.addmedia;
  if (legacy && typeof legacy === 'object') {
    const fromPopplerPlugin = (value) => /[\\/]popplerpdf[\\/]/.test(String(value || ''));
    let bundled = false;
    for (const key of ['pdftoppmPath', 'pdfinfoPath']) {
      const value = typeof legacy[key] === 'string' ? legacy[key].trim() : '';
      if (!value) continue;
      if (fromPopplerPlugin(value)) {
        bundled = true;
      } else if (!config[key]) {
        config[key] = value;
      }
    }
    if (!bundled) {
      delete config.pluginConfigs.addmedia;
      changed = true;
    }
  }
  return changed;
}

// Both of these are security secrets, so they must come from a CSPRNG — never
// Math.random(), whose internal state is recoverable from observed output.
// See revelation/doc/SECURITY.md (F1).

// The server access key gates /presentations_<key>/, /plugins_<key>/,
// /thumbs_<key>/ and the control API on :8001. 16 lowercase hex chars (64 bits)
// keeps it in the same character class the old base36 keys used, so it stays
// safe to interpolate into folder names, URL paths and regexes.
function generateAccessKey() {
  return crypto.randomBytes(8).toString('hex');
}

// 6-digit mDNS pairing PIN. Brute force is bounded by the 3-attempts-per-60s
// lockout in vite.plugins.js, but the PIN still must not be predictable.
function generatePairingPin() {
  return String(crypto.randomInt(100000, 1000000));
}

const defaultConfig = {
  mode: 'localhost',
  preferredDisplay: 0,
  preferredDisplayId: null,
  zoomFactor: 1,
  browserCacheSizeMB: 0, // Chromium disk cache size; 0 = automatic (see lib/browserCache.js)
  logFile: path.join(app.getPath('userData'), 'debug.log'),
  presentationsDir: null,
  key: generateAccessKey(),
  viteServerPort: DEFAULT_VITE_PORT,
  apiServerPort: DEFAULT_API_PORT,
  apiServerEnabled: true,
  httpsEnabled: false,
  // Addresses of the public relay. These are *not* used by presentations
  // running inside the app unless useRemotePublicServer is turned on — they
  // are the values baked into standalone exports (which have no local server)
  // and the preset offered for off-LAN remote control.
  revealRemotePublicServer: "https://revealremote.fiforms.org/",
  presenterPluginsPublicServer: "https://revealremote.fiforms.org/presenter-plugins-socket",
  // Route this app's own realtime traffic (Reveal Remote + presenter plugins)
  // through the public relay instead of this machine's server. Off by
  // default: local presentations should stay on the LAN. Turn on only when a
  // remote control or viewer cannot reach this network — a phone on cellular,
  // say. See revelation/doc/SECURITY.md (F3).
  useRemotePublicServer: false,
  preferHighBitrate: false,
  autoConvertAv1Media: false,
  ffmpegPath: null,
  // Blank = auto-detect (see lib/libreofficeResolver.js).
  libreofficePath: '',
  // Poppler tools for PDF / PowerPoint import; blank = automatic (lib/popplerResolver.js).
  pdftoppmPath: '',
  pdfinfoPath: '',
  plugins: [...defaultPlugins],
  pluginConfigs: {},
  language: 'en',
  preferredPresentationLanguage: '',
  screenTypeVariant: '',
  mdnsBrowse: true,
  mdnsPublish: false,
  mdnsInstanceName: defaultInstanceName(),
  mdnsInstanceId: crypto.randomBytes(8).toString('hex'),
  mdnsPairingPin: null,
  // WordPress publishing identity. Used only by plugins/wordpress_publish.
  rsaPublicKey: null,
  rsaPrivateKey: null,
  // Peer pairing identity. Deliberately separate from the WordPress keypair so
  // that /peer/challenge — which signs caller-supplied bytes — cannot be used
  // to mint signatures a WordPress site will honour. See revelation/doc/SECURITY.md (F2).
  peerRsaPublicKey: null,
  peerRsaPrivateKey: null,
  pairedMasters: [],
  revelationDir: defaultRevelationDir,
  updateCheckEnabled: true,
  updateCheckLastCheckedAt: null,
  updateCheckIgnoredVersion: null,
  pipEnabled: false,
  pipSide: 'left',
  pipColor: '#00ff00',
  globalHotkeys: {
    pipToggle: '',
    previous: '',
    next: '',
    blank: '',
    up: '',
    down: '',
    left: '',
    right: ''
  },
  additionalScreens: [],
  presentationPublishKey: crypto.randomBytes(8).toString('hex'),
  presentationScreenMode: 'group-control',
  virtualPeersAlwaysOpen: false,
  virtualPeersDefaultMode: 'black',
  virtualPeersDefaultPresentation: '',
  mainWindowMode: 'fullscreen',
  mainWindowOpenOnPeerPush: true,
  mainWindowMuted: false,
  firstRunCompleted: false
};

const configPath = path.join(app.getPath('userData'), 'config.json');
const profilesDir = path.join(app.getPath('userData'), 'profiles');

function getProfileConfigPath(profileName) {
  return path.join(profilesDir, `${profileName}.config.json`);
}

function listProfiles() {
  const profiles = ['Default'];
  if (fs.existsSync(profilesDir)) {
    try {
      const files = fs.readdirSync(profilesDir);
      for (const file of files) {
        if (file.endsWith('.config.json')) {
          const name = file.slice(0, -'.config.json'.length);
          if (name && name !== 'Default') {
            profiles.push(name);
          }
        }
      }
    } catch (err) {
      console.error(`Error reading profiles directory: ${err.message}`);
    }
  }
  return profiles;
}

function validateProfileName(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed || trimmed === 'Default') return false;
  if (trimmed.length > 50) return false;
  return /^[a-zA-Z0-9][a-zA-Z0-9 _-]*$/.test(trimmed);
}

function saveConfigAsProfile(name, config) {
  if (!validateProfileName(name)) throw new Error(`Invalid profile name: "${name}"`);
  fs.mkdirSync(profilesDir, { recursive: true });
  const profilePath = getProfileConfigPath(name.trim());
  const toSave = _buildSaveableObject(config);
  toSave.profile = name.trim();
  fs.writeFileSync(profilePath, JSON.stringify(toSave, null, 2));
}

function setActiveProfile(name) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  let mainConfig = {};
  if (fs.existsSync(configPath)) {
    try { mainConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8')); } catch {}
  }
  if (trimmed && trimmed !== 'Default') {
    mainConfig.profile = trimmed;
  } else {
    delete mainConfig.profile;
  }
  fs.writeFileSync(configPath, JSON.stringify(mainConfig, null, 2));
}

// A copy of the defaults overlaid with the loaded values. Fresh copies, so callers that mutate the result
// (config.plugins.push, config.globalHotkeys.next = ...) never alter defaultConfig; nested `globalHotkeys`
// is merged key by key so a config saved before a hotkey existed still gets its default.
function mergeWithDefaults(loadedConfig) {
  const merged = Object.assign(structuredClone(defaultConfig), loadedConfig);
  const hotkeys = loadedConfig.globalHotkeys;
  merged.globalHotkeys = {
    ...defaultConfig.globalHotkeys,
    ...(hotkeys && typeof hotkeys === 'object' && !Array.isArray(hotkeys) ? hotkeys : {})
  };
  return merged;
}

function loadConfig() {
  // Peek at main config to discover active profile
  let mainConfigRaw = {};
  if (fs.existsSync(configPath)) {
    try { mainConfigRaw = JSON.parse(fs.readFileSync(configPath, 'utf-8')); } catch {}
  }
  const profileName = typeof mainConfigRaw.profile === 'string' && mainConfigRaw.profile.trim() && mainConfigRaw.profile.trim() !== 'Default'
    ? mainConfigRaw.profile.trim()
    : '';

  let targetConfigPath = configPath;
  if (profileName) {
    const profilePath = getProfileConfigPath(profileName);
    if (fs.existsSync(profilePath)) {
      targetConfigPath = profilePath;
    } else {
      console.warn(`Profile "${profileName}" not found at ${profilePath}, clearing profile and falling back to default`);
      delete mainConfigRaw.profile;
      try { fs.writeFileSync(configPath, JSON.stringify(mainConfigRaw, null, 2)); } catch {}
      // fall through to use main configPath
    }
  }

  if (fs.existsSync(targetConfigPath)) {
    try {
      console.log(`Loading config from ${targetConfigPath}${profileName ? ` (profile: ${profileName})` : ''}`);
      const loadedConfig = JSON.parse(fs.readFileSync(targetConfigPath, 'utf-8'));
      // Set profile on loaded config before normalization so saveConfig writes to the right place
      if (profileName) {
        loadedConfig.profile = profileName;
      } else {
        delete loadedConfig.profile;
      }
      if (!loadedConfig.pluginConfigs || typeof loadedConfig.pluginConfigs !== 'object' || Array.isArray(loadedConfig.pluginConfigs)) {
        loadedConfig.pluginConfigs = {};
        saveConfig(loadedConfig);
      }
      // The `math` plugin was renamed `mathjax`; carry the enabled flag over (its old settings
      // are dropped, MathJax 4 has none).
      if (Array.isArray(loadedConfig.plugins) && loadedConfig.plugins.includes('math')) {
        loadedConfig.plugins = [...new Set(loadedConfig.plugins.map((name) => (name === 'math' ? 'mathjax' : name)))];
        delete loadedConfig.pluginConfigs.math;
        saveConfig(loadedConfig);
      }
      if (migrateAddMediaPlugin(loadedConfig)) saveConfig(loadedConfig);
      loadedConfig.presentationsDir = findPresentationsDir(loadedConfig.presentationsDir, loadedConfig.profile);
      if (typeof loadedConfig.mdnsBrowse !== 'boolean') {
        if (typeof loadedConfig.mdnsEnabled === 'boolean') {
          loadedConfig.mdnsBrowse = loadedConfig.mdnsEnabled;
        } else {
          loadedConfig.mdnsBrowse = true;
        }
        saveConfig(loadedConfig);
        console.warn(`Updated config with mdnsBrowse: ${loadedConfig.mdnsBrowse}`);
      }
      if (typeof loadedConfig.mdnsPublish !== 'boolean') {
        if (typeof loadedConfig.mdnsEnabled === 'boolean') {
          loadedConfig.mdnsPublish = loadedConfig.mdnsEnabled;
        } else {
          loadedConfig.mdnsPublish = false;
        }
        saveConfig(loadedConfig);
        console.warn(`Updated config with mdnsPublish: ${loadedConfig.mdnsPublish}`);
      }
      if (Object.prototype.hasOwnProperty.call(loadedConfig, 'mdnsEnabled')) {
        delete loadedConfig.mdnsEnabled;
        saveConfig(loadedConfig);
        console.warn('Removed legacy mdnsEnabled config key');
      }
      // Repair configs poisoned by the old fallback behaviour: when the server could
      // not get its port it took the next free one — often the API server's —
      // and that value was persisted, so every later launch collided too. The
      // symptom is the API server answering the main window with "Not Found".
      // Nothing can start correctly while these two are equal.
      if (
        Number(loadedConfig.apiServerPort) === Number(loadedConfig.viteServerPort) &&
        Number.isFinite(Number(loadedConfig.viteServerPort))
      ) {
        const clashed = loadedConfig.apiServerPort;
        loadedConfig.apiServerPort = DEFAULT_API_PORT;
        saveConfig(loadedConfig);
        console.warn(
          `Local server and API server ports were both ${clashed}; moved API server to ${DEFAULT_API_PORT}`
        );
      }
      if (!loadedConfig.key || typeof loadedConfig.key !== 'string') {
        loadedConfig.key = generateAccessKey();
        saveConfig(loadedConfig);
        console.warn('Generated server access key');
      }
      if (!loadedConfig.mdnsInstanceName) {
        loadedConfig.mdnsInstanceName = defaultInstanceName();
        saveConfig(loadedConfig);
        console.warn(`Updated config with mdnsInstanceName: ${loadedConfig.mdnsInstanceName}`);
      }
      if (!loadedConfig.mdnsInstanceId) {
        loadedConfig.mdnsInstanceId = crypto.randomBytes(8).toString('hex');
        saveConfig(loadedConfig);
        console.warn('Generated mdnsInstanceId');
      }
      if ('mdnsAuthToken' in loadedConfig) { // retired: nothing used it
        delete loadedConfig.mdnsAuthToken;
        saveConfig(loadedConfig);
      }
      if (loadedConfig.mdnsPublish && !loadedConfig.mdnsPairingPin) {
        loadedConfig.mdnsPairingPin = generatePairingPin();
        saveConfig(loadedConfig);
        console.warn(`Generated mdnsPairingPin: ${loadedConfig.mdnsPairingPin}`);
      }
      if (!loadedConfig.rsaPublicKey || !loadedConfig.rsaPrivateKey) {
        const { publicKey, privateKey } = generateKeyPair();
        loadedConfig.rsaPublicKey = publicKey;
        loadedConfig.rsaPrivateKey = privateKey;
        saveConfig(loadedConfig);
        console.warn('Generated RSA keypair for WordPress publishing');
      }
      if (!loadedConfig.peerRsaPublicKey || !loadedConfig.peerRsaPrivateKey) {
        const { publicKey, privateKey } = generateKeyPair();
        loadedConfig.peerRsaPublicKey = publicKey;
        loadedConfig.peerRsaPrivateKey = privateKey;
        saveConfig(loadedConfig);
        console.warn('Generated RSA keypair for peer pairing');
      }
      if (!Array.isArray(loadedConfig.pairedMasters)) {
        loadedConfig.pairedMasters = [];
        saveConfig(loadedConfig);
      }
      loadedConfig.additionalScreens = normalizeAdditionalScreens(loadedConfig.additionalScreens);
      if (!loadedConfig.presentationPublishKey || typeof loadedConfig.presentationPublishKey !== 'string') {
        loadedConfig.presentationPublishKey = crypto.randomBytes(8).toString('hex');
        saveConfig(loadedConfig);
      }
      if (typeof loadedConfig.presentationScreenMode !== 'string' || !['always-open', 'group-control', 'on-demand'].includes(loadedConfig.presentationScreenMode)) {
        if (typeof loadedConfig.virtualPeersAlwaysOpen === 'boolean') {
          loadedConfig.presentationScreenMode = loadedConfig.virtualPeersAlwaysOpen ? 'group-control' : 'on-demand';
        } else {
          loadedConfig.presentationScreenMode = defaultConfig.presentationScreenMode;
        }
        saveConfig(loadedConfig);
      }
      if (typeof loadedConfig.firstRunCompleted !== 'boolean') {
        loadedConfig.firstRunCompleted = true;
        saveConfig(loadedConfig);
      }

      return mergeWithDefaults(loadedConfig);
    } catch {
      console.error(`Error reading config file at ${targetConfigPath}, using default config`);
      const fallback = mergeWithDefaults({});
      fallback.presentationsDir = findPresentationsDir();
      return fallback;
    }
  }
  const config = mergeWithDefaults({});
  config.presentationsDir = findPresentationsDir();
  if (!config.rsaPublicKey || !config.rsaPrivateKey) {
    const { publicKey, privateKey } = generateKeyPair();
    config.rsaPublicKey = publicKey;
    config.rsaPrivateKey = privateKey;
  }
  if (!config.peerRsaPublicKey || !config.peerRsaPrivateKey) {
    const { publicKey, privateKey } = generateKeyPair();
    config.peerRsaPublicKey = publicKey;
    config.peerRsaPrivateKey = privateKey;
  }
  saveConfig(config);
  console.warn(`Config file not found, created default at ${configPath}`);
  return config;
}

// Build the plain object that should be persisted (strips runtime-only keys, normalizes arrays).
function _buildSaveableObject(config) {
  const out = { ...config };
  delete out.mdnsEnabled;
  delete out.runtimeEnableDevTools;
  delete out.runtimeEnableDebug;
  delete out.virtualPeersAlwaysOpen;

  // A server that could not get its configured port falls back to another one
  // for the session and writes the live value into config so URL builders see
  // it. Persist what the user chose, not the fallback — otherwise one transient
  // conflict silently rewrites their settings, and the rewritten value can
  // collide with the other server on the next launch.
  if (Number.isFinite(Number(out.configuredViteServerPort))) {
    out.viteServerPort = Number(out.configuredViteServerPort);
  }
  if (Number.isFinite(Number(out.configuredApiServerPort))) {
    out.apiServerPort = Number(out.configuredApiServerPort);
  }
  delete out.configuredViteServerPort;
  delete out.configuredApiServerPort;
  if (out.revelationDir === defaultRevelationDir) {
    delete out.revelationDir;
  }
  if (Array.isArray(out.pairedMasters)) {
    out.pairedMasters = out.pairedMasters
      .filter((item) => item && item.instanceId)
      .map((item) => ({
        instanceId: item.instanceId,
        name: item.name,
        // The master's peer identity. The legacy `publicKey` field is
        // deliberately not carried forward: it held the master's WordPress key,
        // which is no longer what peer signatures are made with (revelation/doc/SECURITY.md
        // F2). Entries without `peerPublicKey` are detected as stale and the
        // user is asked to pair again.
        peerPublicKey: item.peerPublicKey,
        peerProtocol: item.peerProtocol,
        pairedAt: item.pairedAt,
        hostHint: item.hostHint,
        pairingPortHint: item.pairingPortHint,
        httpsEnabled: item.httpsEnabled === true,
        // No pairingPin: since peer protocol v2 the PIN is used once, at
        // enrollment, and the master recognises this device by its peer key.
        natCompatibility: item.natCompatibility === true,
        ...(item.needsRepair === true
          ? { needsRepair: true, needsRepairReason: item.needsRepairReason || 'revoked' }
          : {})
      }));
  }
  out.additionalScreens = normalizeAdditionalScreens(out.additionalScreens);
  return out;
}

function saveConfig(config) {
  const profileName = typeof config.profile === 'string' && config.profile.trim() && config.profile.trim() !== 'Default'
    ? config.profile.trim()
    : '';

  const toSave = _buildSaveableObject(config);

  if (profileName) {
    // Write settings to the profile file
    fs.mkdirSync(profilesDir, { recursive: true });
    const profilePath = getProfileConfigPath(profileName);
    fs.writeFileSync(profilePath, JSON.stringify(toSave, null, 2));

    // Update only the profile pointer in the main config (preserves Default settings)
    let mainConfig = {};
    if (fs.existsSync(configPath)) {
      try { mainConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8')); } catch {}
    }
    mainConfig.profile = profileName;
    fs.writeFileSync(configPath, JSON.stringify(mainConfig, null, 2));
  } else {
    // No active profile — write everything to main config
    delete toSave.profile;
    fs.writeFileSync(configPath, JSON.stringify(toSave, null, 2));
  }
}

function normalizeAdditionalScreens(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const target = item.target === 'display' ? 'display' : (item.target === 'publish' ? 'publish' : 'window');
      const parsedIndex = Number.parseInt(item.displayIndex, 10);
      const displayIndex = Number.isFinite(parsedIndex) && parsedIndex >= 0 ? parsedIndex : null;
      const displayId = typeof item.displayId === 'string' ? item.displayId.trim() : '';
      const language = typeof item.language === 'string' ? item.language.trim().toLowerCase() : '';
      const variant = typeof item.variant === 'string' ? item.variant.trim().toLowerCase() : '';
      const rawDefaultMode = typeof item.defaultMode === 'string' ? item.defaultMode.trim().toLowerCase() : '';
      const defaultMode = ['black', 'green', 'presentation'].includes(rawDefaultMode) ? rawDefaultMode : '';
      const defaultPresentation = typeof item.defaultPresentation === 'string' ? item.defaultPresentation.trim() : '';
      const muted = item.muted === true;
      if (target === 'display' && displayIndex === null && !displayId) return null;
      return { target, displayIndex, displayId, language, variant, defaultMode, defaultPresentation, muted };
    })
    .filter(Boolean);
}

function findPresentationsDir(customDir = false, profileName = '') {
    const activeProfile = typeof profileName === 'string' && profileName.trim() && profileName.trim() !== 'Default'
      ? profileName.trim()
      : '';

    let presDir = customDir;
    if (presDir && !fs.existsSync(presDir)) {
      console.error(`Presentations directory ${presDir} does not exist. Using Default.`);
      presDir = false;
    }
    if(!presDir) {
      const baseDir = app.getPath('documents');
      const folderName = activeProfile ? `REVELation Presentations (${activeProfile})` : 'REVELation Presentations';
      presDir = path.join(baseDir, folderName);
      if (fs.existsSync(presDir)) {
        console.log(`Found presentations directory at: ${presDir}`);
      }
      else {
        console.log(`No presentations directory configured, creating one at ${presDir}`);
        fs.mkdirSync(presDir, { recursive: true });
        copyAgentDocsToPresDir(presDir, defaultRevelationDir);
      }
    }
    if (!fs.existsSync(path.join(presDir,'_media'))) {
      fs.mkdirSync(path.join(presDir,'_media'), { recursive: true });
      console.log(`📁 Created _media folder inside ${presDir}`);
    }
    return path.join(presDir);
}

module.exports = {
  loadConfig, saveConfig, saveConfigAsProfile, setActiveProfile, listProfiles, validateProfileName, normalizeAdditionalScreens, generateAccessKey, generatePairingPin, configPath, profilesDir, migrateAddMediaPlugin };
