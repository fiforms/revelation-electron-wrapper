// preload.js -- preload for the MAIN window and every admin-page window that uses
// AppContext.preload (main window, about, create/edit-metadata, export, presentation builder,
// settings, media library, ...).
//
// Exposes `window.electronAPI` through contextBridge. Almost every method is a thin
// ipcRenderer.invoke() wrapper; the channel names are handled in lib/*.js (see lib/otherEventHandlers.js,
// createPresentation.js, exportWindow.js, presentationWindow.js, pluginDirector.js, mediaLibrary.js, mediaImport.js,
// importPresentation.js, openedPresentation.js, profileWindow.js, presentationBuilderWindow.js, main.js).
// Event subscriptions (renderer <- main): mdns-peers-updated, peer-pairings-updated, show-toast,
// lan-ip-changed, plugin-progress, opened-presentation:changed, export-progress, export-status.
// Other behavior: clicking an external http(s) link sends 'open-external-url' (handled in
// otherEventHandlers.js, which allows only http/https/mailto); configureBuilderSpellcheck() installs a
// webFrame spellcheck provider that skips REVELation markdown keywords in the builder.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

const DEFAULT_MARKDOWN_IGNORE_WORDS = [
  'bgtint',
  'rgba',
  'revelation',
  'attrib',
  'autoslide',
  'animate',
  'audio',
  'darkbg',
  'lightbg',
  'darktext',
  'lighttext',
  'shiftright',
  'shiftleft',
  'lowerthird',
  'upperthird',
  'info',
  'background',
  'sticky',
  'fit'
];

function normalizeSpellWord(word) {
  return String(word || '')
    .trim()
    .toLowerCase()
    .replace(/^[^a-z0-9_]+|[^a-z0-9_]+$/g, '');
}

function createIgnoredWordSet(words) {
  const set = new Set();
  for (const word of words || []) {
    const normalized = normalizeSpellWord(word);
    if (normalized) set.add(normalized);
  }
  return set;
}

function shouldIgnoreMarkdownWord(word, ignoredWords) {
  const normalized = normalizeSpellWord(word);
  if (!normalized) return true;
  if (ignoredWords.has(normalized)) return true;
  const colonIndex = normalized.indexOf(':');
  if (colonIndex > 0) {
    const prefix = normalized.slice(0, colonIndex);
    if (ignoredWords.has(prefix)) return true;
  }
  if (/^(?:https?:\/\/|media:)/i.test(String(word || ''))) return true;
  if (/^[0-9]+(?:[.:][0-9]+)*$/.test(normalized)) return true;
  return false;
}

function configureBuilderSpellcheck(options = {}) {
  if (!webFrame?.setSpellCheckProvider || !webFrame?.isWordMisspelled) {
    return false;
  }

  const markdownEditorIds = Array.isArray(options.markdownEditorIds)
    ? options.markdownEditorIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const fallbackMarkdownEditorId = String(options.markdownEditorId || 'slide-editor').trim();
  if (!markdownEditorIds.length && fallbackMarkdownEditorId) {
    markdownEditorIds.push(fallbackMarkdownEditorId);
  }
  const markdownEditorIdSet = new Set(markdownEditorIds);
  const requestedLanguage = String(options.language || '').trim();
  const language =
    requestedLanguage || document?.documentElement?.lang || navigator.language || 'en-US';
  const ignoredWords = createIgnoredWordSet([
    ...DEFAULT_MARKDOWN_IGNORE_WORDS,
    ...(Array.isArray(options.markdownIgnoreWords) ? options.markdownIgnoreWords : [])
  ]);

  webFrame.setSpellCheckProvider(language, {
    spellCheck(words, callback) {
      const activeEditorId = document?.activeElement?.id || '';
      const isMarkdownEditor = markdownEditorIdSet.has(activeEditorId);
      const misspeltWords = [];
      for (const word of words || []) {
        if (isMarkdownEditor && shouldIgnoreMarkdownWord(word, ignoredWords)) continue;
        if (webFrame.isWordMisspelled(word)) {
          misspeltWords.push(word);
        }
      }
      callback(misspeltWords);
    }
  });

  return true;
}

window.addEventListener('DOMContentLoaded', () => {
  document.addEventListener('click', (event) => {
    const anchor = event.target.closest('a[href]');
    if (!anchor) return;

    const href = anchor.getAttribute('href');
    if (!href.startsWith('http')) return;

    try {
      const url = new URL(href);
      const currentHost = window.location.host; // e.g., "localhost:8000"

      if (url.host !== currentHost) {
        // External link — open in system browser
        event.preventDefault();
        ipcRenderer.send('open-external-url', href); 
      }
      // else: allow normal navigation within the app
    } catch (err) {
      console.warn('Invalid URL:', href);
    }
  });
});

contextBridge.exposeInMainWorld('electronAPI', {
  createPresentation: (data) => ipcRenderer.invoke('create-presentation', data),
  editPresentationMetadata: (slug, mdFile) => ipcRenderer.invoke('edit-presentation-metadata', slug, mdFile),
  savePresentationMetadata: (slug, mdFile, data) => ipcRenderer.invoke('save-presentation-metadata', slug, mdFile, data),
  readPresentationStyle: (slug, cssFile) => ipcRenderer.invoke('read-presentation-style', slug, cssFile),
  savePresentationStyle: (slug, cssFile, css) => ipcRenderer.invoke('save-presentation-style', slug, cssFile, css),
  hashAndStoreMedia: async (filePath, metadata) => ipcRenderer.invoke('hash-and-store-media', filePath, metadata),
  getAvailableThemes: () => ipcRenderer.invoke('getAvailableThemes'),
  openPresentation: (slug, mdFile, fullscreen, overrides = {}) => ipcRenderer.invoke('open-presentation', slug, mdFile, fullscreen, overrides),
  closePresentation: () => ipcRenderer.invoke('close-presentation'),
  exportPresentationPDF: (slug, mdFile) => ipcRenderer.invoke('export-presentation-pdf', slug, mdFile),
  exportPresentationPDFRaster: (slug, mdFile, width, height, delay) => ipcRenderer.invoke('export-presentation-pdf-raster', slug, mdFile, width, height, delay),
  exportPresentationPPTX: (slug, mdFile, width, height, delay, options) => ipcRenderer.invoke('export-presentation-pptx', slug, mdFile, width, height, delay, options),
  openHandoutView: (slug, mdFile) => ipcRenderer.invoke('open-handout', slug, mdFile),
  toggleFullScreen: () => ipcRenderer.invoke('toggle-presentation'),
  showPresentationFolder: (slug) => ipcRenderer.invoke('show-presentation-folder', slug),
  editPresentation: (slug, mdFile) => ipcRenderer.invoke('edit-presentation', slug, mdFile),
  showExportWindow: (slug, mdFile) => ipcRenderer.invoke('show-export-window', slug, mdFile),
  exportImages: (slug, mdFile, width, height, delay, thumbnail) => ipcRenderer.invoke('export-presentation-images', slug, mdFile, width, height, delay, thumbnail),
  exportPresentation: (slug, includeMedia, options = {}) => ipcRenderer.invoke('export-presentation', slug, includeMedia, options),
  deletePresentation: (slug, mdFile) => ipcRenderer.invoke('delete-presentation', slug, mdFile),
  selectPresentationsDir: () => ipcRenderer.invoke('select-presentations-dir'),
  selectLibreOfficeBinary: () => ipcRenderer.invoke('select-libreoffice-binary'),
  detectLibreOffice: (configuredPath) => ipcRenderer.invoke('detect-libreoffice', configuredPath),
  getAppConfig: () => ipcRenderer.invoke('get-app-config'),
  saveAppConfig: (updates) => ipcRenderer.invoke('save-app-config', updates),
  resetKey: () => ipcRenderer.invoke('reset-key'),
  getUsedMedia: () => ipcRenderer.invoke('get-used-media'),
  listPresentationImages: (slug) => ipcRenderer.invoke('list-presentation-images', slug),
  deleteMediaItem: (filename) => ipcRenderer.invoke('delete-media-item', filename),
  downloadLargeVariant: (filename) => ipcRenderer.invoke('download-large-variant', filename),
  deleteLargeVariant: (filename) => ipcRenderer.invoke('delete-large-variant', filename),
  convertLargeVariant: (filename) => ipcRenderer.invoke('convert-large-variant', filename),
  reloadServers: () => ipcRenderer.invoke('reload-servers'),
  relaunchApp: () => ipcRenderer.invoke('relaunch-app'),
  getBrowserCacheInfo: () => ipcRenderer.invoke('get-browser-cache-info'),
  clearBrowserCache: () => ipcRenderer.invoke('clear-browser-cache'),
  getDisplayList: () => ipcRenderer.invoke('get-display-list'),
  getRuntimeInfo: () => ipcRenderer.invoke('get-runtime-info'),
  installGnomeWindowHelper: () => ipcRenderer.invoke('install-gnome-window-helper'),
  uninstallGnomeWindowHelper: () => ipcRenderer.invoke('uninstall-gnome-window-helper'),
  getMdnsPeers: () => ipcRenderer.invoke('get-mdns-peers'),
  getPairedMasters: () => ipcRenderer.invoke('get-paired-masters'),
  getPeerMasterStatuses: () => ipcRenderer.invoke('get-peer-master-statuses'),
  pairWithPeer: (peer) => ipcRenderer.invoke('pair-with-peer', peer),
  pairWithPeerByIp: (data) => ipcRenderer.invoke('pair-with-peer-ip', data),
  unpairPeer: (master) => ipcRenderer.invoke('unpair-peer', master),
  repairPeer: (data) => ipcRenderer.invoke('repair-peer', data),
  getPairedFollowers: () => ipcRenderer.invoke('get-paired-followers'),
  forgetPeerFollower: (instanceId) => ipcRenderer.invoke('forget-peer-follower', instanceId),
  forgetAllPeerFollowers: () => ipcRenderer.invoke('forget-all-peer-followers'),
  sendPeerCommand: (command) => ipcRenderer.invoke('send-peer-command', command),
  openScreens: () => ipcRenderer.invoke('open-screens'),
  closeScreens: () => ipcRenderer.invoke('close-screens'),
  onMdnsPeersUpdated: (callback) => ipcRenderer.on('mdns-peers-updated', (_event, peers) => callback(peers)),
  onPeerPairingsUpdated: (callback) => ipcRenderer.on('peer-pairings-updated', () => callback()),
  onShowToast: (callback) => ipcRenderer.on('show-toast', (_event, msg) => callback(msg)),
  onLanIpChanged: (callback) => ipcRenderer.on('lan-ip-changed', (_event, data) => callback(data)),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  getFfmpegInfo: () => ipcRenderer.invoke('get-ffmpeg-info'),
  checkForUpdates: (options = {}) => ipcRenderer.invoke('check-for-updates', options),
  getPluginList: (options = false) => ipcRenderer.invoke('get-plugin-list', options),
  getAllPluginManifests: () => ipcRenderer.invoke('get-all-plugin-manifests'),
  getPluginExportFormats: () => ipcRenderer.invoke('get-plugin-export-formats'),
  openExternalURL: (url) => ipcRenderer.send('open-external-url', url),
  saveCurrentPresentation: (data) => ipcRenderer.invoke('save-current-presentation', data),
  getCurrentPresentation: () => ipcRenderer.invoke('get-current-presentation'),
  clearCurrentPresentation: () => ipcRenderer.invoke('clear-current-presentation'),
  pluginTrigger: (plugin, invoke, data) => ipcRenderer.invoke('plugin-trigger', plugin, invoke, data),
  // Media import (lib/mediaImport.js, lib/pdfImport.js). Each takes one data object.
  mediaImport: {
    types: () => ipcRenderer.invoke('media-import:types'),
    selectFile: (data) => ipcRenderer.invoke('media-import:select-file', data),
    selectImages: (data) => ipcRenderer.invoke('media-import:select-images', data),
    importDropped: (data) => ipcRenderer.invoke('media-import:import-dropped', data),
    unlinkedMedia: (data) => ipcRenderer.invoke('media-import:unlinked-media', data),
    pdfSelect: (data) => ipcRenderer.invoke('media-import:pdf-select', data),
    pdfSelectPptx: (data) => ipcRenderer.invoke('media-import:pdf-select-pptx', data),
    pdfImport: (data) => ipcRenderer.invoke('media-import:pdf-import', data),
    pdfNextFolder: (data) => ipcRenderer.invoke('media-import:pdf-next-folder', data),
    pdfFolderExists: (data) => ipcRenderer.invoke('media-import:pdf-folder-exists', data),
    detectPoppler: (data) => ipcRenderer.invoke('media-import:detect-poppler', data),
    openPdfWindow: (data) => ipcRenderer.invoke('media-import:open-pdf-window', data)
  },
  onPluginProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('plugin-progress', handler);
    return () => ipcRenderer.removeListener('plugin-progress', handler);
  },
  openPresentationBuilder: (slug, mdFile) => ipcRenderer.invoke('open-presentation-builder', slug, mdFile),
  getOpenedPresentation: () => ipcRenderer.invoke('opened-presentation:get'),
  importOpenedPresentation: () => ipcRenderer.invoke('opened-presentation:import'),
  dismissOpenedPresentation: () => ipcRenderer.invoke('opened-presentation:dismiss'),
  onOpenedPresentationChanged: (callback) => {
    const listener = (_event, opened) => callback(opened);
    ipcRenderer.on('opened-presentation:changed', listener);
    return () => ipcRenderer.removeListener('opened-presentation:changed', listener);
  },
  getPresentationVariants: (payload) => ipcRenderer.invoke('get-presentation-variants', payload),
  getPresentationFileContext: (payload) => ipcRenderer.invoke('get-presentation-file-context', payload),
  addPresentationVariant: (payload) => ipcRenderer.invoke('add-presentation-variant', payload),
  copyPresentationMedia: (payload) => ipcRenderer.invoke('copy-presentation-media', payload),
  savePresentationMarkdown: (payload) => ipcRenderer.invoke('save-presentation-markdown', payload),
  forcePresentationReload: (payload) => ipcRenderer.invoke('force-presentation-reload', payload),
  cleanupPresentationTemp: (payload) => ipcRenderer.invoke('cleanup-presentation-temp', payload),
  configureBuilderSpellcheck: (options) => configureBuilderSpellcheck(options),
  getWordSuggestions: (word) => {
    if (!webFrame?.getWordSuggestions) return [];
    return webFrame.getWordSuggestions(String(word || ''));
  },
  importMissingMedia: (slug) => ipcRenderer.invoke('import-missing-media', slug),
  openNewPresentation: () => ipcRenderer.invoke('open-new-presentation'),
  openImportPresentation: () => ipcRenderer.invoke('open-import-presentation'),
  selectImportPresentationZip: () => ipcRenderer.invoke('select-import-presentation-zip'),
  importPresentationZip: (payload = {}) => ipcRenderer.invoke('import-presentation-zip', payload),
  importPresentationFromUrl: (payload) => ipcRenderer.invoke('import-presentation-url', payload),
  onExportProgress: (callback) => {
    const handler = (_event, progress) => callback(progress);
    ipcRenderer.on('export-progress', handler);
    return () => ipcRenderer.removeListener('export-progress', handler);
  },
  onExportStatus: (callback) => {
    const handler = (_event, status) => callback(status);
    ipcRenderer.on('export-status', handler);
    return () => ipcRenderer.removeListener('export-status', handler);
  },
  readClipboardText: () => ipcRenderer.invoke('read-clipboard-text'),
  readClipboardHTML: () => ipcRenderer.invoke('read-clipboard-html'),
  getProfiles: () => ipcRenderer.invoke('get-profiles'),
  switchProfile: (name) => ipcRenderer.invoke('switch-profile', name),
  getPathForFile: (file) => {
    try {
      const { webUtils } = require('electron');
      return webUtils.getPathForFile(file) || '';
    } catch (_e) {
      return '';
    }
  },
  selectMacroFile: (slug) => ipcRenderer.invoke('select-macro-file', slug),
  openFileWithEditor: (filePath, slug) => ipcRenderer.invoke('open-file-with-editor', filePath, slug),
  saveMacrosToFile: (macrosObject, slug, suggestedFilename) => ipcRenderer.invoke('save-macros-to-file', macrosObject, slug, suggestedFilename),
  loadMacrosFromFile: (filePath) => ipcRenderer.invoke('load-macros-from-file', filePath)
});
