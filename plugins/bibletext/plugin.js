// plugins/bibletext/plugin.js  (main process)
//
// Purpose: search Bible text (local Zefania XML/JSON modules, bible-api.com style
//   online API, optional ESV API) and insert passages as markdown slides; also
//   powers the "Bible Text" reader sidebar and (via shared helpers) bibletext-live.
// Hooks: priority 88, clientHookJS, exposeToBrowser, pluginButtons (Bible Text -> read.html),
//   configTemplate, register(), api{}. Exposes getPassageData/humanRefToOsis/
//   buildCanonicalReference for plugins/bibletext-live.
// Config keys: esvApiKey, bibleAPI ("none" disables online lookups), defaultTranslation.
// IPC (pluginTrigger('bibletext', <name>)): open-bibletext-dialog, get-translations,
//   get-local-translations, get-local-translation-info, get-local-books, read-local-chapter, search-local-verses,
//   fetch-passage (osis, translation, includeAttribution, customAttribution, referenceSlidePosition, includeHeading: a bare
//   chapter is allowed; a chapter heading such as a psalm title goes above verse 1 in the same slide), insert-passage, get-bible-downloads, install-bible-download, install-bible-file,
//   get-download-progress, get-ebible-library, get-installed-bibles, remove-bible, rebuild-bible-caches
//   (the Bible Downloads page, bibles.html, opened by the button at the top right of the reader, read.html). HTTP routes live in api-server.js.
// Network: HTTPS GET <bibleAPI>/data and <bibleAPI>/<ref>?translation=..., and
//   https://api.esv.org/v3/passage/text/ (Authorization: Token <esvApiKey>).
//   Bible downloads (only when the user asks): the eBible.org catalog and USFM zips, Door43's unfoldingWord releases, the
//   pastordaniel.net manifest and the NET USFM, see bibleDownloader.js and ebibleCatalog.js.
// Files: reads plugins/bibletext/bibles/*.xml|.xml.gz|.usfm.zip (sources; the .json files beside them are caches built from them)
//   (the Bibles bundled with the app: just the KJV in a release build) and <userData>/bibles/ (downloads, bibleDownloader.js) via localbiblemanager.js;
//   appends passage markdown to <presentationsDir>/<slug>/<mdFile>.
const { app, BrowserWindow, dialog } = require('electron');
const path = require('path');
const { resolvePresentationDir, resolvePresentationFile } = require(path.join(__dirname, '..', '..', 'lib', 'pathSafety'));
const fs = require('fs');
const { fetchJson } = require(path.join(__dirname, '..', '..', 'lib', 'httpUtil'));
const localBibles = require('./localbiblemanager');
const bibleDownloader = require('./bibleDownloader');

let AppCtx = null;
// Resolves when the local Bible list has been (re)loaded; never rejects. Awaited before the list is read.
let biblesReady = Promise.resolve();

const ISO3_TO_ISO2 = {
  ara: 'ar',
  arb: 'ar',
  ces: 'cs',
  chi: 'zh',
  cmn: 'zh',
  cze: 'cs',
  deu: 'de',
  dut: 'nl',
  ell: 'el',
  eng: 'en',
  fin: 'fi',
  fra: 'fr',
  fre: 'fr',
  ger: 'de',
  gre: 'el',
  heb: 'he',
  hbo: 'he',
  hin: 'hi',
  hun: 'hu',
  ita: 'it',
  jpn: 'ja',
  kor: 'ko',
  lat: 'la',
  nld: 'nl',
  nor: 'no',
  pes: 'fa',
  pol: 'pl',
  por: 'pt',
  ron: 'ro',
  rum: 'ro',
  rus: 'ru',
  spa: 'es',
  swe: 'sv',
  tur: 'tr',
  ukr: 'uk',
  zho: 'zh'
};

const LANGUAGE_NAME_TO_CODE = {
  arabic: 'ar',
  chinese: 'zh',
  dutch: 'nl',
  english: 'en',
  french: 'fr',
  german: 'de',
  greek: 'el',
  hebrew: 'he',
  hindi: 'hi',
  italian: 'it',
  japanese: 'ja',
  korean: 'ko',
  latin: 'la',
  norwegian: 'no',
  polish: 'pl',
  portuguese: 'pt',
  romanian: 'ro',
  russian: 'ru',
  spanish: 'es',
  swedish: 'sv',
  turkish: 'tr',
  ukrainian: 'uk'
};

const LANGUAGE_CODE_TO_NAME = {
  ar: 'Arabic',
  cs: 'Czech',
  de: 'German',
  el: 'Greek',
  en: 'English',
  es: 'Spanish',
  fi: 'Finnish',
  fr: 'French',
  he: 'Hebrew',
  hi: 'Hindi',
  hu: 'Hungarian',
  it: 'Italian',
  ja: 'Japanese',
  ko: 'Korean',
  la: 'Latin',
  nl: 'Dutch',
  no: 'Norwegian',
  pl: 'Polish',
  pt: 'Portuguese',
  ro: 'Romanian',
  ru: 'Russian',
  sv: 'Swedish',
  tr: 'Turkish',
  uk: 'Ukrainian',
  zh: 'Chinese'
};

const SCRIPTURE_FROM_BY_LANG = {
  en: 'Scripture from the',
  es: 'Escritura de la',
  fr: "Ecriture de la",
  pt: 'Escritura da',
  de: 'Schrift aus der',
  it: 'Scrittura dalla'
};

function normalizeLanguageInfo(rawLanguage) {
  const raw = String(rawLanguage || '').trim();
  if (!raw) {
    return { languageCode: 'und', languageLabel: 'Unknown' };
  }

  const lower = raw.toLowerCase();
  let languageCode = '';

  if (/^[a-z]{2}(?:-[a-z0-9]+)?$/.test(lower)) {
    languageCode = lower.slice(0, 2);
  } else if (/^[a-z]{3}$/.test(lower)) {
    languageCode = ISO3_TO_ISO2[lower] || lower;
  } else {
    for (const [name, code] of Object.entries(LANGUAGE_NAME_TO_CODE)) {
      if (lower.includes(name)) {
        languageCode = code;
        break;
      }
    }
  }

  if (!languageCode) languageCode = 'und';
  const languageLabel = LANGUAGE_CODE_TO_NAME[languageCode] || (raw.length <= 3 ? raw.toUpperCase() : raw);
  return { languageCode, languageLabel };
}

function resolveScriptureFromPrefix(preferredLanguageCode = '') {
  const normalized = normalizeLanguageInfo(preferredLanguageCode).languageCode;
  if (normalized && SCRIPTURE_FROM_BY_LANG[normalized]) {
    return SCRIPTURE_FROM_BY_LANG[normalized];
  }

  const appLocalized = typeof AppCtx?.translate === 'function'
    ? String(AppCtx.translate('Scripture from the') || '').trim()
    : '';
  if (appLocalized) return appLocalized;

  return SCRIPTURE_FROM_BY_LANG.en;
}

function stripScriptureFromPrefix(value = '') {
  const raw = String(value || '').trim();
  if (!raw) return raw;

  const prefixes = Object.values(SCRIPTURE_FROM_BY_LANG)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  for (const prefix of prefixes) {
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`^${escapedPrefix}\\s+`, 'i');
    if (rx.test(raw)) {
      return raw.replace(rx, '').trim();
    }
  }
  return raw;
}

// "Psalm 3:1", "Psalm 3:1-2" (a verse that covers a range) or, for verse 0 (a chapter's heading), "Psalm 3".
function verseRefLabel(book, chapter, verse, verseEnd) {
  const v = Number(verse);
  const label = v === 0 ? `${book} ${chapter}`
    : (verseEnd && Number(verseEnd) > v ? `${book} ${chapter}:${v}-${verseEnd}` : `${book} ${chapter}:${v}`);
  return label.trim();
}

function buildCanonicalReference(apiResponse) {
  const fallback = String(apiResponse?.reference || 'Unknown Reference').trim() || 'Unknown Reference';
  const verses = Array.isArray(apiResponse?.verses) ? apiResponse.verses : [];
  if (!verses.length) return fallback;

  const first = verses[0] || {};
  const last = verses[verses.length - 1] || {};

  const book1 = String(first.book_name || '').trim();
  const book2 = String(last.book_name || book1).trim();
  const chap1 = Number(first.chapter);
  const chap2 = Number(last.chapter);
  const verse1 = Number(first.verse);
  const verse2 = Number(last.verseEnd || last.verse);

  if (!book1 || !Number.isFinite(chap1) || !Number.isFinite(verse1)) return fallback;
  if (!Number.isFinite(chap2) || !Number.isFinite(verse2)) return `${book1} ${chap1}:${verse1}`;

  if (book1 === book2 && chap1 === chap2) {
    if (verse1 === 0 && verse2 === 0) return `${book1} ${chap1}`;
    if (verse1 === verse2) return `${book1} ${chap1}:${verse1}`;
    return `${book1} ${chap1}:${verse1}-${verse2}`;
  }
  if (book1 === book2) {
    return `${book1} ${chap1}:${verse1}-${chap2}:${verse2}`;
  }
  return `${book1} ${chap1}:${verse1} - ${book2} ${chap2}:${verse2}`;
}

function parseChapterReference(reference) {
  const raw = String(reference || '').trim().replace(/\s+/g, ' ');
  if (!raw) return { error: 'Reference is required.' };
  const match = raw.match(/^(.+?)\s+(\d+)(?:\s*[:.]\s*\d+(?:\s*[-–]\s*\d+)?)?$/);
  if (!match) {
    return { error: `Could not parse chapter reference "${raw}". Use format like "John 3".` };
  }
  return {
    book: match[1].trim(),
    chapter: Number(match[2])
  };
}

function getLocalTranslationsOnly() {
  const localList = localBibles.biblelist || [];
  const translations = localList.map(b => {
    const lang = normalizeLanguageInfo(b?.info?.language);
    // eBible Bibles come in ~1,000 languages; their metadata carries the language's English name for the label.
    if (b?.info?.languageName) lang.languageLabel = String(b.info.languageName);
    return {
      id: `${b.info.identifier.toUpperCase()}.local`,
      name: `${b.name} [${b.info.identifier.toUpperCase()}.local] (${lang.languageLabel})`,
      language: lang.languageLabel,
      languageCode: lang.languageCode,
      source: 'local'
    };
  });

  translations.sort((a, b) => a.name.localeCompare(b.name));

  const cfg = AppCtx?.plugins?.bibletext?.getCfg ? AppCtx.plugins.bibletext.getCfg() : {};
  let defaultTrans = 'KJV.local';
  if (cfg?.defaultTranslation && String(cfg.defaultTranslation).trim()) {
    defaultTrans = String(cfg.defaultTranslation).trim();
  }
  const idx = translations.findIndex(t => t.id === defaultTrans);
  if (idx > -1) {
    const [preferred] = translations.splice(idx, 1);
    translations.unshift(preferred);
  }

  return translations;
}

// The bundled Bibles (plugin folder) plus the user's downloads (<userData>/bibles); see bibleDownloader.js.
const bundledDir = () => bibleDownloader.bundledBiblesDir(AppCtx.config.pluginFolder);
const userDir = () => bibleDownloader.userBiblesDir(app.getPath('userData'));
const fileSize = (file) => {
  try {
    return fs.statSync(file).size;
  } catch (_err) {
    return 0;
  }
};

// (Re)loads the local Bible list; the promise is kept in biblesReady so readers wait for it.
function reloadBibles() {
  biblesReady = Promise.resolve(localBibles.loadBibles([bundledDir(), userDir()], { cacheDir: userDir() }))
    .catch((err) => AppCtx.error(`[bibletext] Could not load local Bibles: ${err.message}`));
  return biblesReady;
}

const bibleTextPlugin = {
  priority: 88,
  clientHookJS: 'client.js',
  exposeToBrowser: true, // required so client.js loads in the builder (Add Bible Passage content creator)
  pluginButtons: [
      { "title": "Bible Text", "page": "read.html" },
    ],
  configTemplate: [
      { name: 'esvApiKey', type: 'string', secret: true, description: 'ESV API key (from api.esv.org)', default: '' },
      { name: 'bibleAPI', type: 'string', description: 'Bible API URL ("none" to disable)', default: 'https://bible-api.com' },
      { name: 'defaultTranslation', type: 'string', description: 'Default Bible Translation ID (e.g., "KJV.local")', default: 'KJV.local' }
  ],

  register(AppContext) {
    AppCtx = AppContext;
    AppContext.log('[bibletext] Plugin registered.');
    reloadBibles();
  },

  getCfg() {
    const cfg = AppCtx.plugins['bibletext'].config;
    if(!cfg.bibleAPI) {
      cfg.bibleAPI = this.configTemplate.find(c => c.name === 'bibleAPI').default;
    }
    return cfg;
  },

  api: {
    'open-bibletext-dialog': async (_event, params = {}) => {
      const { slug, mdFile } = params;
      const parentWindow = BrowserWindow.getFocusedWindow() || AppCtx.win;
      const win = new BrowserWindow({
        width: 900, height: 680, modal: true, parent: parentWindow,
        webPreferences: { preload: AppCtx.preload }
      });
      win.setMenu(null);
      const key = AppCtx.config.key;
      const query = new URLSearchParams({
        slug: slug || '',
        md: mdFile || '',
        nosidebar: '1'
      });
      if (params.returnKey) query.set('returnKey', params.returnKey);
      const url = `http://${AppCtx.hostURL}:${AppCtx.config.viteServerPort}/plugins_${key}/bibletext/search.html?${query.toString()}`;
      win.loadURL(url);
    },

    'get-translations': async () => {
      await biblesReady;
      const cfg = AppCtx.plugins['bibletext'].getCfg();
      const localList = localBibles.biblelist || [];

      // Step 1 — Convert local bibles to the same format
      const localTranslations = localList.map(b => {
        const lang = normalizeLanguageInfo(b?.info?.language);
        if (b?.info?.languageName) lang.languageLabel = String(b.info.languageName);
        return {
          id: `${b.info.identifier.toUpperCase()}.local`,
          name: `${b.name} [${b.info.identifier.toUpperCase()}.local] (${lang.languageLabel})`,
          language: lang.languageLabel,
          languageCode: lang.languageCode,
          source: 'local'
        };
      });

      // Step 2 — Try online API fetch (non-fatal)
      let onlineTranslations = [];
      if(cfg.bibleAPI && cfg.bibleAPI.toLowerCase() !== 'none') {
        console.log("[bibletext] Fetching online translations from", cfg.bibleAPI);
        
        try {
          const json = await fetchJson(`${cfg.bibleAPI}/data`);
          if (!Array.isArray(json.translations)) throw new Error('Bad format');
          onlineTranslations = json.translations.map(t => {
            const lang = normalizeLanguageInfo(t?.language);
            return {
              id: t.identifier.toUpperCase(),
              name: `${t.name} [${t.identifier.toUpperCase()}] (${lang.languageLabel})`,
              language: lang.languageLabel,
              languageCode: lang.languageCode,
              source: 'online'
            };
          });
        } catch (err) {
          // Non-fatal: the local Bibles still work.
          console.warn("⚠ Online translation fetch failed. Using local only.", err.message);
        }
      }

      // Step 3 — Merge online + local, with stable de-duplication by id
      const mergedTranslations = [...localTranslations, ...onlineTranslations];
      const seenIds = new Set();
      let translations = [];
      for (const item of mergedTranslations) {
        const normalizedId = String(item?.id || '').trim().toUpperCase();
        if (!normalizedId || seenIds.has(normalizedId)) continue;
        seenIds.add(normalizedId);
        translations.push(item);
      }
     
      // Sort alphabetically
      translations.sort((a, b) => a.name.localeCompare(b.name));

      // Add ESV API option if configured
      if (cfg.esvApiKey && cfg.esvApiKey.trim()) {
        translations.unshift({
          id: 'ESV',
          name: 'English Standard Version (api.esv.org)',
          language: 'English',
          languageCode: 'en',
          source: 'online'
        });
      }
    
      // Prioritize Default Translation
      let defaultTrans = 'KJV.local';
      if (cfg.defaultTranslation && cfg.defaultTranslation.trim()) {
        defaultTrans = cfg.defaultTranslation.trim();
      }
      const kjvIndex = translations.findIndex(t => t.id === defaultTrans);
      if (kjvIndex > -1) {
        const [kjv] = translations.splice(kjvIndex, 1);
        translations.unshift(kjv);
      }

      return { success: true, translations };
    },

    'get-local-translations': async () => {
      return { success: true, translations: getLocalTranslationsOnly() };
    },

    // The copyright / provenance block a Bible module carries in its <INFORMATION> (kept as `info` in the .json cache).
    // Only these fields, only non-empty strings; the reader shows them as plain text.
    'get-local-translation-info': async (_event, { translation } = {}) => {
      await biblesReady;
      const found = localBibles.getInfo(String(translation || ''));
      if (!found) return { success: false, error: 'Translation not found.' };
      const info = {};
      for (const key of ['title', 'rights', 'creator', 'publisher', 'contributors', 'source', 'date', 'language', 'identifier', 'description']) {
        const value = found.info && found.info[key];
        if (typeof value === 'string' && value.trim()) info[key] = value.trim();
      }
      return { success: true, name: found.name, info };
    },

    // Bible downloads (bibles.html polls get-download-progress while install-bible-download is awaiting).
    'get-bible-downloads': async () => {
      return {
        success: true,
        status: bibleDownloader.getStatus(userDir()),
        progress: bibleDownloader.getProgress()
      };
    },

    // The Bibles in the user's Bibles folder (and the bundled ones, which cannot be removed), for the Installed Bibles card:
    // { file (the source's name, what remove-bible takes), name, identifier, language, size, removable, ebibleId, loaded }.
    // A source the loader skipped (a second file with an identifier already in use) is listed too, loaded: false, so it can be removed.
    'get-installed-bibles': async () => {
      await biblesReady;
      const mine = path.resolve(userDir());
      const bibles = localBibles.biblelist.map((b) => ({
        file: b.file,
        name: b.name,
        identifier: String(b.info?.identifier || b.id || ''),
        language: String(b.info?.languageName || normalizeLanguageInfo(b.info?.language).languageLabel || ''),
        size: fileSize(path.join(b.dir, b.file)),
        removable: path.resolve(b.dir) === mine,
        ebibleId: String(b.info?.ebibleId || ''),
        loaded: true
      }));
      const known = new Set(localBibles.biblelist.filter((b) => path.resolve(b.dir) === mine).map((b) => b.file));
      let files = [];
      try {
        files = fs.readdirSync(mine).filter((f) => /\.(?:xml(?:\.gz)?|usfm\.zip)$/i.test(f) && !known.has(f));
      } catch (_err) {
        files = [];
      }
      for (const f of files) {
        bibles.push({ file: f, name: f.replace(/\.(?:xml(?:\.gz)?|usfm\.zip)$/i, ''), identifier: '', language: '', size: fileSize(path.join(mine, f)), removable: true, ebibleId: '', loaded: false });
      }
      bibles.sort((a, b) => a.name.localeCompare(b.name));
      return { success: true, bibles };
    },

    // Remove one downloaded Bible (its file, metadata and caches) and reload the list. `file` comes from get-installed-bibles.
    'remove-bible': async (_event, { file } = {}) => {
      if (bibleDownloader.getProgress().running) return { success: false, error: 'A Bible download is running. Try again when it has finished.' };
      try {
        await biblesReady;
        bibleDownloader.removeInstalledBible({ destDir: userDir(), file });
        await reloadBibles();
        return { success: true };
      } catch (err) {
        AppCtx.error(`[bibletext] Removing a Bible failed: ${err.message}`);
        return { success: false, error: err.message };
      }
    },

    // Delete every cache and build them again from the Bibles' source files (a troubleshooting button; nothing is downloaded).
    'rebuild-bible-caches': async () => {
      if (bibleDownloader.getProgress().running) return { success: false, error: 'A Bible download is running. Try again when it has finished.' };
      try {
        await biblesReady;
        biblesReady = Promise.resolve(localBibles.rebuildCaches([bundledDir(), userDir()], { cacheDir: userDir() }))
          .catch((err) => { AppCtx.error(`[bibletext] Rebuilding the caches failed: ${err.message}`); });
        await biblesReady;
        return { success: true, bibles: localBibles.biblelist.length };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    // The eBible library for the Library card: the recommended Bibles first (with English labels, by section), every other
    // Bible eBible lets us offer, and which are installed or outdated. force re-downloads the catalog instead of using the cache.
    'get-ebible-library': async (_event, { force } = {}) => {
      try {
        const library = await bibleDownloader.getEbibleLibrary({ destDir: userDir(), ebible: { force: !!force } });
        return { success: true, ...library };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    // id: "recommended" (categories: language category ids, omitted for all of them), "ebible" (translationId: one Bible from the
    // library) or "net". ("collection" with groups is the first-run setup's.)
    'install-bible-download': async (_event, { id, groups, categories, translationId } = {}) => {
      try {
        await bibleDownloader.install(String(id || ''), {
          destDir: userDir(),
          groups,
          categories,
          translationId,
          ebible: true,
          skipNames: bibleDownloader.listBibleBaseNames(bundledDir()),
          log: (message) => AppCtx.log(`[bibletext] ${message}`)
        });
        return { success: true };
      } catch (err) {
        AppCtx.error(`[bibletext] Bible download "${id}" failed: ${err.message}`);
        return { success: false, error: err.message };
      } finally {
        await reloadBibles(); // also after a partial failure: the files that did arrive should be loaded
      }
    },

    // "Install XML Bible Module": a native file dialog (the path never comes from the page), then the file is checked,
    // copied into the user's Bibles folder and the list is reloaded, which also rebuilds the .json cache.
    'install-bible-file': async (event) => {
      const parent = BrowserWindow.fromWebContents?.(event && event.sender) || BrowserWindow.getFocusedWindow?.() || AppCtx.win;
      const tr = (text) => String(AppCtx.translate ? AppCtx.translate(text) : text);
      const picked = await dialog.showOpenDialog(parent, {
        title: tr('Install XML Bible Module'),
        properties: ['openFile'],
        filters: [
          { name: tr('Bible modules (XML)'), extensions: ['xml', 'gz'] },
          { name: tr('USFM zip'), extensions: ['zip'] }
        ]
      });
      if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { success: false, canceled: true };
      try {
        await biblesReady;
        const result = await bibleDownloader.installBibleFile({
          srcPath: picked.filePaths[0],
          destDir: userDir(),
          existing: localBibles.biblelist.map((b) => ({ identifier: b.info.identifier, base: b.base }))
        });
        await reloadBibles();
        return { success: true, name: result.name, identifier: result.identifier, books: result.books, verses: result.verses };
      } catch (err) {
        AppCtx.error(`[bibletext] Installing a Bible file failed: ${err.message}`);
        return { success: false, error: err.message };
      }
    },

    'get-download-progress': async () => bibleDownloader.getProgress(),

    'get-local-books': async (_event, { translation } = {}) => {
      const selected = String(translation || '').trim();
      if (!selected) {
        return { success: false, error: 'Translation is required.' };
      }
      const normalized = selected.toLowerCase().endsWith('.local')
        ? selected.slice(0, -6)
        : selected;
      const result = localBibles.getBookCatalog(normalized);
      if (result.error) {
        return { success: false, error: result.error };
      }
      return {
        success: true,
        translation: result.translation,
        translationName: result.translationName,
        books: result.books
      };
    },

    'read-local-chapter': async (_event, params = {}) => {
      const selectedTranslation = String(params.translation || '').trim();
      if (!selectedTranslation) {
        return { success: false, error: 'Translation is required.' };
      }

      const normalizedTranslation = selectedTranslation.toLowerCase().endsWith('.local')
        ? selectedTranslation.slice(0, -6)
        : selectedTranslation;

      let book = String(params.book || '').trim();
      let chapter = Number(params.chapter);

      if (params.reference) {
        const parsedRef = parseChapterReference(params.reference);
        if (parsedRef.error) {
          return { success: false, error: parsedRef.error };
        }
        book = parsedRef.book;
        chapter = parsedRef.chapter;
      }

      if (!book) {
        return { success: false, error: 'Book is required.' };
      }
      if (!Number.isInteger(chapter) || chapter < 1) {
        return { success: false, error: 'Chapter must be a positive integer.' };
      }

      const chapterData = localBibles.getChapter(normalizedTranslation, book, chapter);
      if (chapterData.error) {
        return { success: false, error: chapterData.error };
      }

      return {
        success: true,
        chapter: chapterData
      };
    },

    'search-local-verses': async (_event, params = {}) => {
      const selectedTranslation = String(params.translation || '').trim();
      if (!selectedTranslation) {
        return { success: false, error: 'Translation is required.' };
      }

      const normalizedTranslation = selectedTranslation.toLowerCase().endsWith('.local')
        ? selectedTranslation.slice(0, -6)
        : selectedTranslation;
      const query = String(params.query || '').trim();
      const maxResults = Number(params.maxResults);

      const results = localBibles.searchVerses(normalizedTranslation, query, {
        maxResults: Number.isInteger(maxResults) ? maxResults : 200
      });
      if (results.error) {
        return { success: false, error: results.error };
      }

      return {
        success: true,
        results
      };
    },


    'fetch-passage': async (_event, { osis, translation, includeAttribution = true, customAttribution = '', referenceSlidePosition = 'end', translationLanguageCode = '', includeHeading = true }) => {
      try {
        const customAttrib = String(customAttribution || '').trim();
        const referenceSlidePos = ['end', 'beginning', 'none'].includes(String(referenceSlidePosition || '').toLowerCase())
          ? String(referenceSlidePosition || '').toLowerCase()
          : 'end';
        const res = await getPassageData(osis, translation, translationLanguageCode, { includeHeading: includeHeading !== false });
        if (!res.success) return { success: false, error: res.error };
        return { success: true, markdown: formatVersesMarkdown(res.data, includeAttribution, customAttrib, referenceSlidePos, res.scriptureFromPrefix) };
      } catch (err) {
        AppCtx.error('[bibletext] fetch error:', err.message);
        return { success: false, error: err.message };
      }
    },

    'insert-passage': async (_event, { slug, mdFile, markdown }) => {
      const mdPath = resolvePresentationFile(AppCtx.config.presentationsDir, slug, mdFile);
      fs.appendFileSync(mdPath, '\n\n' + markdown + '\n');
      return { success: true };
    }
  }
};

async function fetchESVPassage(osis, apiKey, scriptureFromPrefix = 'Scripture from the') {
  if (!String(apiKey || '').trim()) {
    throw new Error('The ESV needs an API key. Add it in Settings > Plugins > bibletext (esvApiKey).');
  }
  const query = encodeURIComponent(osis);
  const obj = await fetchJson(
    `https://api.esv.org/v3/passage/text/?q=${query}&include-passage-references=true&include-verse-numbers=true&include-footnotes=false&include-headings=false&include-short-copyright=false`,
    { headers: { Authorization: `Token ${String(apiKey).trim()}` }, httpsOnly: true }
  );
  const raw = obj.passages?.[0] || '';
  const ref = obj.canonical || osis;

  // 🔹 Clean and split by verse markers like [16], [17] etc.
  const verseMatches = [...raw.matchAll(/\[(\d+)\]\s*([^[]+)/g)];
  const verses = verseMatches.map(m => ({
    book_name: '', // not provided by ESV
    chapter: '',   // not provided, we can leave blank
    verse: parseInt(m[1]),
    text: m[2].trim()
  }));

  return {
    reference: ref,
    translation_name: 'English Standard Version',
    translation_id: 'esv',
    copyright: `\n\n:ATTRIB:${scriptureFromPrefix} ESV® Bible © 2001 by Crossway`,
    copyrightFull: 'Scripture quotations are from the ESV® Bible (The Holy Bible, English Standard Version®), © 2001 by Crossway, a publishing ministry of Good News Publishers. Used by permission. All rights reserved. The ESV text may not be quoted in any publication made available to the public by a Creative Commons license. The ESV may not be translated into any other language.',
    verses
  };
}

async function fetchPassage(apiBase, osis, trans, scriptureFromPrefix = 'Scripture from the') {
  const base = String(apiBase || '').trim().replace(/\/+$/, '');
  if (!base || base.toLowerCase() === 'none') {
    throw new Error('Online Bible lookups are turned off (bibleAPI). Choose a local translation or set a Bible API URL.');
  }
  const obj = await fetchJson(`${base}/${encodeURIComponent(osis)}?translation=${encodeURIComponent(trans)}`);
  obj.copyright = obj.translation_name ? `\n\n:ATTRIB:${scriptureFromPrefix} ${obj.translation_name} (${(obj.translation_id || '').toUpperCase()})` : '';
  return obj;
}

// Online text and copyright notices come from third parties and go into markdown, so `<` and `>` are
// escaped here. (bibletext-live escapes for its own HTML, so this is not applied in getPassageData.)
const escapeAngle = (value) => String(value ?? '').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Verse text as markdown lines: escaped, [added words] as *italics*, one markdown line break between lines.
function toMarkdownLines(raw) {
  return escapeAngle(raw)
    .replace(/\[/g, '*')             // Bible module italics markers: [text] -> *text*
    .replace(/\]/g, '*')
    .replace(/\r/g, '')               // remove carriage returns
    .split('\n')                      // split into lines
    .map(line => line.trim())         // remove all leading/trailing whitespace
    .filter(line => line.length > 0)  // remove empty lines
    .join('  \n');                    // Markdown double-space line break
}

function formatVersesMarkdown(apiResponse, includeAttribution = true, customAttribution = '', referenceSlidePosition = 'end', scriptureFromPrefix = 'Scripture from the') {
  if (!apiResponse) return '⚠️ No passage data.';
  const verses = apiResponse.verses || [];
  const ref = buildCanonicalReference(apiResponse);
  const translation = apiResponse.translation_name || apiResponse.translation_id || '';
  const customAttrib = String(customAttribution || '').trim();
  const referenceAttribution = stripScriptureFromPrefix(customAttrib || translation);
  const copyright = includeAttribution
    ? (customAttrib ? `\n\n:ATTRIB:${scriptureFromPrefix} ${customAttrib}` : escapeAngle(apiResponse.copyright))
    : '';

  const body = verses.map(v => {
    // Normalize: strip leading/trailing spaces, preserve line breaks
    const text = toMarkdownLines(v.text);

    // Build full verse reference
    const book = v.book_name || (ref.split(' ')[0] ?? '');
    const chap = v.chapter || (ref.match(/\d+/)?.[0] ?? '');
    const verseRef = verseRefLabel(book, chap, v.verse, v.verseEnd);

    // A chapter heading (a psalm title) goes on a line above verse 1, in the same slide.
    const covers1 = Number(v.verse) <= 1 && Number(v.verseEnd || v.verse) >= 1;
    const heading = covers1 && apiResponse.heading ? `*${toMarkdownLines(apiResponse.heading)}*  \n` : '';

    // Return formatted block — no blank line before reference
    return `${heading}${text}  \n_${verseRef}_${copyright}`;
  }).join('\n\n---\n\n');

  const referenceSlide = `### ${escapeAngle(ref)}\n\n*${escapeAngle(referenceAttribution)}*` +
    (apiResponse.copyrightFull ? `\n\n<cite class="attrib">${escapeAngle(apiResponse.copyrightFull)}</cite>` : '');

  if (referenceSlidePosition === 'none') {
    return body + `\n\n***\n\n`;
  }

  if (referenceSlidePosition === 'beginning') {
    return referenceSlide + `\n\n---\n\n` + body + `\n\n***\n\n`;
  }

  return body + `\n\n---\n\n` + referenceSlide + `\n\n***\n\n`;
}



// "John 3:16-18" → "John.3.16-18" (OSIS-ish form fetch-passage expects).
// A bare chapter ("Galatians 2") fetches the whole chapter.
function humanRefToOsis(ref) {
  let s = String(ref || '').trim();
  if (s && !/:/.test(s)) s += ':1-200';
  return s
    .replace(/^(.+?)\s+(\d)/, '$1.$2')
    .replace(/:/, '.');
}

// Shared verse fetch used by both fetch-passage (markdown) and set-live-verse (HTML).
// Returns { success, data, scriptureFromPrefix } or { success:false, error }.
async function getPassageData(osis, translation, translationLanguageCode = '', { includeHeading = false } = {}) {
  await biblesReady;
  const cfg = AppCtx.plugins['bibletext'].getCfg();
  let resolvedTranslationLanguageCode = normalizeLanguageInfo(translationLanguageCode).languageCode;
  let t = String(translation || '').toLowerCase();

  let localBible = false;
  if (t.endsWith('.local')) {
    t = t.slice(0, -6);
    localBible = localBibles.getInfo(t);
    if (!localBible) return { success: false, error: `Local Bible "${t}" not found.` };
  }

  if (localBible) {
    if (!resolvedTranslationLanguageCode || resolvedTranslationLanguageCode === 'und') {
      resolvedTranslationLanguageCode = normalizeLanguageInfo(localBible?.info?.language).languageCode;
    }
    const scriptureFromPrefix = resolveScriptureFromPrefix(resolvedTranslationLanguageCode);
    const reference = osis.replace(/\./, ' ').replace(/\./, ':');
    const result = localBibles.getVerse(localBible.id, reference, { includeHeading });
    if (result.error) return { success: false, error: result.error };

    let copyright = `\n\n:ATTRIB:${scriptureFromPrefix} ${localBible.name}`;
    if (localBible.name !== localBible.info.identifier.toUpperCase()) {
      copyright += ` (${localBible.info.identifier.toUpperCase()})`;
    }
    const data = {
      verses: result.verses.map(v => ({
        book_name: result.book,
        chapter: result.chapter,
        verse: v.num,
        verseEnd: v.end,
        text: v.text
      })),
      ...(result.heading ? { heading: result.heading } : {}),
      reference,
      translation_name: localBible.name,
      translation_id: localBible.info.identifier,
      copyright
    };
    return { success: true, data, scriptureFromPrefix };
  }

  const scriptureFromPrefix = resolveScriptureFromPrefix(resolvedTranslationLanguageCode);
  if (t === 'esv') {
    const data = await fetchESVPassage(osis, cfg.esvApiKey, scriptureFromPrefix);
    return { success: true, data, scriptureFromPrefix };
  }
  const data = await fetchPassage(cfg.bibleAPI, osis, translation, scriptureFromPrefix);
  return { success: true, data, scriptureFromPrefix };
}

// Shared helpers reused by the bibletext-live companion plugin (verse fetch and
// reference formatting) via AppContext.plugins['bibletext'], rather than
// duplicating them. See plugins/bibletext-live/plugin.js.
bibleTextPlugin.getPassageData = getPassageData;
bibleTextPlugin.reloadBibles = reloadBibles; // used by lib/firstRunBibles.js after the setup's downloads
bibleTextPlugin.humanRefToOsis = humanRefToOsis;
bibleTextPlugin.buildCanonicalReference = buildCanonicalReference;
bibleTextPlugin.verseRefLabel = verseRefLabel;

module.exports = bibleTextPlugin;
