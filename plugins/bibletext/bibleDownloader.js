// plugins/bibletext/bibleDownloader.js  (main process, pure Node: no Electron, callers pass the directories)
//
// Purpose: the app ships only the KJV (eBible.org's USFM, fetched by installKjv at build time); the other translations are
// downloaded on request into the user's own Bible folder (<userData>/bibles, see plugin.js userBiblesDir). Offers:
//   "ebible"       one Bible: from eBible.org's catalog (ebibleCatalog.js), unfoldingWord's ULT/UST from Door43, or one of three
//                  files on REVELation's mirror. A USFM zip is checked and kept as <id>.usfm.zip with <id>.info.json (title, rights,
//                  old identifiers, what it supersedes); localbiblemanager.js converts it on this machine (usfmSource.js), and again
//                  after an app update that reads more of it. Older files it replaces are removed.
//   "recommended"  the hand-picked rows of ebibleCatalog.js that are missing or outdated: all of them, or those in some language
//                  categories (the page's per-language buttons).
//   "collection"   the same, chosen by language group (the first-run setup's checkboxes: English, Spanish, Ancient Languages,
//                  Other Languages), and remembered in a marker file.
//   "net"          the NET Bible, downloaded from eBible.org's USFM zip, checked here and kept as NET.usfm.zip
//                  (+ NET.info.json for its title and rights). Nothing is redistributed: the text goes from the publisher's
//                  site to the user's disk. The NET terms (https://netbible.com/copyright/): free to copy for others only
//                  when given away, never bundled with anything sold, and quotations end with "(NET)"; the
//                  file's <rights> says so.
// getEbibleLibrary lists the recommended Bibles by category, the rest of the catalog, and which are installed or outdated.
// Exports: MANIFEST_URL, NET_USFM_URL, KJV_USFM_URL, OFFERS, getCollectionGroups, installCollection, installNet, installKjv,
//   installEbible, getEbibleLibrary, listInstalledEbible, removeInstalledBible, installBibleFile, install(id, opts),
//   getStatus(destDir), getProgress(), listBibleBaseNames(dir), bundledBiblesDir(pluginFolder), userBiblesDir(userData),
//   defaultGroups(uiLanguage) (re-exported from bibleGroups.js so lib/ never requires a plugin file at load time).
// Callers: plugin.js (api 'get-bible-downloads' / 'install-bible-download' / 'get-download-progress', the
//   Bible manager page bibles.html), lib/firstRunBibles.js (first-run setup, before any plugin is loaded),
//   fetch-bibles.js (the build-time fetch).
// Gotchas: one install runs at a time (a second call rejects); progress is { received, total, label, phase }
//   where received/total count Bibles for a batch (recommended, collection) and are absent while a single Bible downloads;
//   `ebible` options ({ catalogUrl, usfmBaseUrl, door43Base, force }) exist for tests; only the id and release tag are
//   ever put into a download URL, and only after a pattern check;
//   localbiblemanager.js picks new files up on its next loadBibles() (plugin.js reloads after an install).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { downloadToFile, fetchJson } = require(path.join(__dirname, '..', '..', 'lib', 'httpUtil'));
const { isSafeBasename } = require(path.join(__dirname, '..', '..', 'lib', 'pathSafety'));
const { BOOKS } = require('./usfm');
const { readUsfmZip } = require('./usfmSource');
const { labelForGroup, orderGroups, defaultGroups, groupForLanguage } = require('./bibleGroups');
const ebible = require('./ebibleCatalog');
const localBibles = require('./localbiblemanager');
const bibleCache = require('./bibleCache');

const MANIFEST_URL = 'https://www.pastordaniel.net/bigmedia/bibles/manifest.json';
const NET_USFM_URL = 'https://ebible.org/Scriptures/engnet_usfm.zip';
const KJV_USFM_URL = 'https://ebible.org/Scriptures/eng-kjv2006_usfm.zip';
const OFFERS = ['collection', 'recommended', 'net', 'ebible'];

const MB = 1024 * 1024;
const MAX_BIBLE_BYTES = 300 * MB;   // one Bible module; the largest is far smaller
const MAX_XML_BYTES = 400 * MB;     // what a .xml.gz module may expand to
const MAX_NET_ZIP_BYTES = 50 * MB;
const COLLECTION_MARKER = 'collection-installed.json';
const NET_FILE = 'NET.usfm.zip';
const NET_INFO_FILE = 'NET.info.json';
const NET_LEGACY_FILES = ['NET.xml', 'NET.json', 'NET.json.gz']; // the pre-zip install, replaced when the zip is kept
const NET_MIN_VERSES = 31000;      // the NET has 31,102; fewer means a truncated or wrong download
const KJV_FILE = 'KJV.usfm.zip';
const KJV_INFO_FILE = 'KJV.info.json';
const KJV_RIGHTS = 'Public domain outside the United Kingdom. In the United Kingdom the text is subject to the Crown\'s letters patent (printing it requires permission from Cambridge University Press, Oxford University Press or Collins). Text from eBible.org (https://ebible.org/find/show.php?id=eng-kjv2006), Strong\'s numbers from the Crosswire Bible Society.';
// The Zefania KJV the bundled eBible KJV replaced; installKjv removes any copy already on disk.
const LEGACY_KJV_BASES = ['SF_2009-01-23_ENG_KJV_(KING JAMES VERSION)'];
const DOOR43_BASE = 'https://git.door43.org';
const EBIBLE_CATALOG_FILE = 'ebible-catalog.json';
const EBIBLE_MIN_VERSES = 20;      // a Bible shorter than this (the catalog has one-book portions) is not worth failing on
const NET_RIGHTS = 'NET Bible® copyright ©1996, 2019 by Biblical Studies Press, L.L.C. https://netbible.com/copyright/ - used with permission. Quotations must be followed by (NET).';

const BIBLE_FILE = /\.xml(?:\.gz)?$/i;          // what a mirror row may be
const SOURCE_FILE = /\.(?:xml(?:\.gz)?|usfm\.zip)$/i; // every Bible source the loader reads
const baseName = (name) => name.replace(SOURCE_FILE, '').toLowerCase();
// Every file a Bible called <base> may have in the Bibles folder: its source, caches and metadata.
const cacheNames = (base) => [`${base}.xml`, `${base}.xml.gz`, `${base}.usfm.zip`, `${base}.info.json`, `${base}.json`, `${base}.json.gz`, `${base}.usfm.json.gz`, `${base}.runs`, `${base}.usfm.runs`];

let running = null; // id of the install in progress
let progress = { id: null, phase: 'idle' };

function setProgress(patch, onProgress) {
  progress = { ...progress, ...patch };
  if (typeof onProgress === 'function') onProgress({ ...progress });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

// Where the app's own Bibles live and where downloads go (the user's folder is always writable).
const bundledBiblesDir = (pluginFolder) => path.join(pluginFolder, 'bibletext', 'bibles');
const userBiblesDir = (userDataPath) => path.join(userDataPath, 'bibles');

// Base names (no .xml/.xml.gz, lower case) of the Bibles in a folder, for "already have this one".
function listBibleBaseNames(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => SOURCE_FILE.test(f)).map(baseName);
  } catch {
    return [];
  }
}

// Accepts undefined (every group) or an array of group ids; anything else is refused.
function normalizeGroups(groups) {
  if (groups === undefined || groups === null) return null;
  if (!Array.isArray(groups)) throw new Error('groups must be a list of group ids.');
  const ids = groups.filter((g) => typeof g === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(g));
  if (!ids.length) throw new Error('Choose at least one group of Bibles.');
  return new Set(ids);
}

// ---- eBible library ------------------------------------------------------------------------------------------------
// The eBible catalog (ebibleCatalog.js) as the app's library. `ebibleOpts` is `true` or { catalogUrl, usfmBaseUrl, door43Base,
// manifestUrl, force } (the URLs are for tests); it is passed to the functions that can use eBible, and when it is falsy
// they treat the library as unavailable.

const catalogOptions = (o) => (o && typeof o === 'object' ? { url: o.catalogUrl || undefined, force: !!o.force } : {});

async function ebibleLibrary(destDir, ebibleOpts, httpsOnly = true) {
  // Opt-in on purpose: a caller that forgets it gets this error, not a surprise download from the real eBible.org.
  if (!ebibleOpts) throw new Error('The eBible library is not enabled for this call (pass ebible: true).');
  const cacheFile = destDir ? path.join(destDir, EBIBLE_CATALOG_FILE) : undefined;
  const loaded = await ebible.loadCatalog({ cacheFile, httpsOnly, ...catalogOptions(ebibleOpts) });
  return { ...loaded, recommended: ebible.recommendedList(loaded.entries) };
}

// What is installed from eBible or Door43: Map id -> { updated, file }, read from the <id>.info.json files this module writes.
function listInstalledEbible(destDir) {
  const out = new Map();
  let names = [];
  try {
    names = fs.readdirSync(destDir).filter((f) => /\.info\.json$/i.test(f));
  } catch {
    return out;
  }
  for (const f of names) {
    try {
      const info = JSON.parse(fs.readFileSync(path.join(destDir, f), 'utf8'));
      if (info && typeof info.ebibleId === 'string') out.set(info.ebibleId, { updated: String(info.ebibleUpdated || ''), file: f });
    } catch {
      // not ours or damaged: ignore
    }
  }
  return out;
}

// installed: the Map from listInstalledEbible. A Bible is outdated when eBible's date is later than the one installed.
const isEbibleCurrent = (entry, installed) => {
  const have = installed.get(entry.id);
  return !!have && !(entry.updated && have.updated && entry.updated > have.updated);
};

// 'installed' | 'outdated' | undefined for a library row or entry. A mirror row is a plain file: there, present means installed.
function rowStatus(row, installed, destDir) {
  if (row.source === 'cdn') return destDir && fs.existsSync(path.join(destDir, row.file)) ? 'installed' : undefined;
  if (!installed.has(row.id)) return undefined;
  return isEbibleCurrent(row, installed) ? 'installed' : 'outdated';
}

// Everything the Library card shows: the recommended Bibles with their language categories, every other Bible eBible lets us
// offer, and which are installed or outdated.
// Resolves { categories, recommended, entries, status, fetchedAt, stale }.
async function getEbibleLibrary({ destDir, ebible: ebibleOpts, httpsOnly = true } = {}) {
  const lib = await ebibleLibrary(destDir, ebibleOpts, httpsOnly);
  const installed = listInstalledEbible(destDir);
  const status = {};
  for (const e of [...lib.recommended, ...lib.entries]) { // recommended first: Door43 and mirror rows are not in the eBible entries
    const st = rowStatus(e, installed, destDir);
    if (st) status[e.id] = st;
  }
  const recIds = new Set(lib.recommended.map((r) => r.id));
  return {
    categories: ebible.CATEGORIES.filter((c) => lib.recommended.some((r) => r.category === c.id)),
    recommended: lib.recommended,
    entries: lib.entries.filter((e) => !recIds.has(e.id)),
    status,
    fetchedAt: lib.fetchedAt,
    stale: !!lib.stale
  };
}

// Downloads one eBible Bible (entry from the catalog, rec its RECOMMENDED row if any) and keeps its zip as <id>.usfm.zip
// with <id>.info.json beside it; the files of any older Bible it supersedes are removed. Resolves { file, verseCount }.
function installEbibleBible({ destDir, entry, rec = {}, usfmBaseUrl, ...opts }) {
  if (rec.source === 'door43') return installDoor43Bible({ destDir, entry, rec, ...opts });
  if (rec.source === 'cdn') return installCdnBible({ destDir, rec, ...opts });
  const url = usfmBaseUrl ? new URL(`${entry.id}_usfm.zip`, usfmBaseUrl).toString() : ebible.usfmUrl(entry.id);
  ebible.usfmUrl(entry.id); // the id is validated either way: it becomes a file name
  return installUsfmZip({
    ...opts, destDir, url, label: entry.id, file: `${entry.id}.usfm.zip`, infoFile: `${entry.id}.info.json`,
    info: ebible.infoForEntry(entry, rec), exactBooks: false, deuterocanon: true, minVerses: opts.minVerses || EBIBLE_MIN_VERSES,
    legacyFiles: (rec.supersedes || []).flatMap(cacheNames)
  });
}

// A file on REVELation's mirror (the three Open Translation Bibles). The name comes from the code (a recommended row), never
// from the network or the page; the mirror's manifest.json supplies the sha256 the download must match.
async function installCdnBible({ destDir, rec, manifestUrl = MANIFEST_URL, httpsOnly = true, onProgress, track = true }) {
  if (!isSafeBasename(rec.file) || !BIBLE_FILE.test(rec.file)) throw new Error('Not a mirror Bible file.');
  fs.mkdirSync(destDir, { recursive: true });
  if (track) setProgress({ phase: 'downloading', received: undefined, total: undefined, label: rec.label }, onProgress);
  const manifest = await fetchJson(manifestUrl, { httpsOnly });
  const listed = (Array.isArray(manifest && manifest.files) ? manifest.files : []).find((f) => f && f.name === rec.file);
  if (!listed) throw new Error(`${rec.file} is not listed on the Bible mirror.`);
  const dest = path.join(destDir, rec.file);
  const part = `${dest}.part`;
  try {
    fs.rmSync(part, { force: true });
    await downloadToFile(new URL(rec.file, manifestUrl).toString(), part, { httpsOnly, maxBytes: MAX_BIBLE_BYTES });
    if (listed.sha256 && (await sha256File(part)) !== String(listed.sha256).toLowerCase()) {
      throw new Error('hash mismatch (download is corrupt or the manifest is out of date)');
    }
    fs.renameSync(part, dest);
    fs.rmSync(path.join(destDir, rec.file.replace(/\.xml(?:\.gz)?$/i, '.json.gz')), { force: true }); // a newer file: its cache is rebuilt
    return { file: dest };
  } catch (err) {
    fs.rmSync(part, { force: true });
    throw err;
  }
}

// unfoldingWord's ULT/UST: the latest release of its Door43 repository (a zip of USFM files inside one folder), kept as
// <id>.usfm.zip like the eBible ones. The release tag is read from Door43's API and checked before it is used in a URL.
async function installDoor43Bible({ destDir, entry, rec = {}, door43Base = DOOR43_BASE, httpsOnly = true, ...opts }) {
  if (!/^[a-z0-9_]{1,40}$/.test(String(rec.repo || ''))) throw new Error('Not a Door43 repository.');
  const release = await fetchJson(`${door43Base}/api/v1/repos/unfoldingWord/${rec.repo}/releases/latest`, { httpsOnly });
  const tag = String((release && release.tag_name) || '');
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(tag)) throw new Error('Door43 did not name a release.');
  return installUsfmZip({
    ...opts, destDir, httpsOnly, url: `${door43Base}/unfoldingWord/${rec.repo}/archive/${tag}.zip`, label: entry.id,
    file: `${entry.id}.usfm.zip`, infoFile: `${entry.id}.info.json`, info: ebible.infoForEntry({ ...entry, updated: tag }, rec),
    exactBooks: false, deuterocanon: false, minVerses: opts.minVerses || EBIBLE_MIN_VERSES,
    legacyFiles: (rec.supersedes || []).flatMap(cacheNames)
  });
}

// One Bible by id: a recommended one, or any in the eBible catalog (an id in neither, or not redistributable, is refused).
async function installEbible({ destDir, translationId, ebible: ebibleOpts, onProgress, httpsOnly = true, usfmBaseUrl, workDir } = {}) {
  if (!destDir) throw new Error('installEbible needs destDir');
  const lib = await ebibleLibrary(destDir, ebibleOpts, httpsOnly);
  const wanted = String(translationId || '');
  const rec = lib.recommended.find((r) => r.id === wanted) || {};
  const entry = lib.recommended.find((r) => r.id === wanted) || lib.entries.find((e) => e.id === wanted);
  if (!entry) throw new Error('That Bible is not in the eBible catalog.');
  const o = ebibleOpts && typeof ebibleOpts === 'object' ? ebibleOpts : {};
  return installEbibleBible({ destDir, entry, rec, onProgress, httpsOnly, usfmBaseUrl: usfmBaseUrl || o.usfmBaseUrl, door43Base: o.door43Base, manifestUrl: o.manifestUrl, workDir });
}

// ---- the recommended Bibles, by category or language group ------------------------------------------------------------------

// Accepts undefined (every group) or an array of ids; anything else is refused.
function normalizeGroups(groups, what = 'group') {
  if (groups === undefined || groups === null) return null;
  if (!Array.isArray(groups)) throw new Error(`${what}s must be a list of ${what} ids.`);
  const ids = groups.filter((g) => typeof g === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(g));
  if (!ids.length) throw new Error(`Choose at least one ${what} of Bibles.`);
  return new Set(ids);
}

const groupOfEntry = (entry) => groupForLanguage(entry.languageCode);

// The recommended rows that still need downloading (missing or outdated), optionally limited to some categories, language
// groups or ids. skipNames: base names the app already has (the Bibles bundled with it).
function rowsToInstall(lib, destDir, { categories, groups, ids, skipNames = [] } = {}) {
  const skip = new Set(skipNames.map((n) => String(n).toLowerCase()));
  const installed = destDir ? listInstalledEbible(destDir) : new Map();
  return lib.recommended.filter((r) => (!categories || categories.has(r.category))
    && (!groups || groups.has(groupOfEntry(r)))
    && (!ids || ids.has(r.id))
    && !skip.has(r.id.toLowerCase()) && !skip.has(String(r.file || '').replace(/\.xml(?:\.gz)?$/i, '').toLowerCase())
    && rowStatus(r, installed, destDir) !== 'installed');
}

// Downloads the recommended Bibles that are missing or outdated: all of them, or those in `categories` (category ids, for the
// page), `groups` (language group ids, for the first-run setup) or `ids`. One failed Bible never stops the others.
// Resolves { downloaded, skipped, failed: [{ name, error }] }.
async function installRecommended({ destDir, categories, groups, ids, skipNames = [], ebible: ebibleOpts, onProgress, log = () => {}, httpsOnly = true, usfmBaseUrl } = {}) {
  if (!destDir) throw new Error('installRecommended needs destDir');
  const wanted = {
    categories: normalizeGroups(categories, 'category'), groups: normalizeGroups(groups, 'group'), ids: normalizeGroups(ids, 'id')
  };
  fs.mkdirSync(destDir, { recursive: true });
  const lib = await ebibleLibrary(destDir, ebibleOpts, httpsOnly);
  const jobs = rowsToInstall(lib, destDir, { ...wanted, skipNames });
  if (!jobs.length) log('Nothing new to download.');

  const o = ebibleOpts && typeof ebibleOpts === 'object' ? ebibleOpts : {};
  const result = { downloaded: [], skipped: [], failed: [] };
  for (let i = 0; i < jobs.length; i++) {
    const rec = jobs[i];
    setProgress({ received: i, total: jobs.length, label: rec.label }, onProgress);
    try {
      log(`⬇️ Downloading ${rec.label}…`);
      await installEbibleBible({ destDir, entry: rec, rec, httpsOnly, track: false, usfmBaseUrl: usfmBaseUrl || o.usfmBaseUrl, door43Base: o.door43Base, manifestUrl: o.manifestUrl });
      result.downloaded.push(rec.id);
      log(`✓ Saved ${rec.label}`);
    } catch (err) {
      result.failed.push({ name: rec.label, error: err.message });
      log(`⚠️ Failed: ${rec.label}: ${err.message}`);
    }
  }
  setProgress({ received: jobs.length, total: jobs.length, label: '' }, onProgress);
  return result;
}

// The first-run setup's language groups (English, Spanish, Ancient Languages, Other Languages) for its checkboxes, in display order:
//   { id, label, count, bytes, titles, bundled, installed }
// A group is the recommended Bibles whose language falls in it. count/titles cover only what is still to download (sizes are not
// known, so bytes is 0); what the app already has (skipNames, or installed and current) is counted in `bundled`, so a group that
// is fully covered is still listed, with count 0 and installed true.
async function getCollectionGroups({ skipNames = [], httpsOnly = true, destDir, ebible: ebibleOpts } = {}) {
  const lib = await ebibleLibrary(destDir, ebibleOpts, httpsOnly);
  const todo = new Set(rowsToInstall(lib, destDir, { skipNames }).map((r) => r.id));
  const byId = new Map();
  for (const r of lib.recommended) {
    const id = groupOfEntry(r);
    if (!byId.has(id)) byId.set(id, { id, label: labelForGroup(id), count: 0, bytes: 0, titles: [], bundled: 0 });
    const g = byId.get(id);
    if (todo.has(r.id)) {
      g.count += 1;
      g.titles.push(r.label);
    } else {
      g.bundled += 1;
    }
  }
  const downloaded = new Set(destDir ? readMarker(destDir).groups : []);
  return orderGroups([...byId.keys()]).map((id) => ({ ...byId.get(id), installed: byId.get(id).count === 0 || downloaded.has(id) }));
}

function readMarker(destDir) {
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(destDir, COLLECTION_MARKER), 'utf8'));
    return { groups: Array.isArray(marker.groups) ? marker.groups.filter((g) => typeof g === 'string') : [] };
  } catch {
    return { groups: [] };
  }
}

// The first-run setup's "download the chosen language groups": installRecommended for those groups, and a marker that
// remembers which groups were downloaded. groups omitted means every group. Resolves { downloaded, skipped, failed }.
async function installCollection({ destDir, groups, ...opts } = {}) {
  if (!destDir) throw new Error('installCollection needs destDir');
  const wanted = normalizeGroups(groups, 'group');
  const result = await installRecommended({ destDir, groups: wanted ? [...wanted] : undefined, ...opts });
  if (!result.failed.length) {
    const installedGroups = new Set(readMarker(destDir).groups);
    const lib = await ebibleLibrary(destDir, opts.ebible, opts.httpsOnly);
    for (const r of lib.recommended) if (!wanted || wanted.has(groupOfEntry(r))) installedGroups.add(groupOfEntry(r));
    fs.writeFileSync(path.join(destDir, COLLECTION_MARKER), JSON.stringify({
      installedAt: new Date().toISOString(), files: result.downloaded.length, groups: orderGroups([...installedGroups])
    }), 'utf8');
  }
  return result;
}

// Downloads a Bible's USFM zip from eBible.org, checks it parses to all 66 books and keeps it as <destDir>/<file> (a
// .usfm.zip) with a <infoFile> of metadata beside it (usfmSource.js reads both). legacyFiles are older installs of the
// same Bible, removed once the new one is in place. Resolves { file, verseCount }.
async function installUsfmZip({ destDir, workDir = os.tmpdir(), url, label, file, infoFile, info, legacyFiles = [], exactBooks = true, deuterocanon = false, onProgress, track = true, httpsOnly = true, minVerses = NET_MIN_VERSES } = {}) {
  if (!destDir) throw new Error(`install${label} needs destDir`);
  fs.mkdirSync(destDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(workDir, `revelation-${label.toLowerCase()}-`));
  try {
    const zipPath = path.join(tmp, 'bible.usfm.zip');
    if (track) setProgress({ phase: 'downloading', received: undefined, total: undefined, label }, onProgress);
    await downloadToFile(url, zipPath, { httpsOnly, maxBytes: MAX_NET_ZIP_BYTES });

    if (track) setProgress({ phase: 'converting', received: 1, total: 1 }, onProgress);
    const withSource = { language: 'ENG', ...info, date: new Date().toISOString().slice(0, 10), source: url };
    const bible = await readUsfmZip(zipPath, { info: withSource, deuterocanon, label });
    // The NET and the bundled KJV are whole Bibles, so a short download is a damaged one; a catalog Bible may be a New
    // Testament, the Hebrew Bible or a single book, so it only has to contain some text.
    if (exactBooks && bible.books.length !== BOOKS.length) {
      throw new Error(`The ${label} download had ${bible.books.length} of ${BOOKS.length} books.`);
    }
    const verseCount = bible.books.reduce((n, b) => n + b.chapters.reduce((m, c) => m + c.length, 0), 0);
    if (verseCount < minVerses) throw new Error(`The ${label} download looks incomplete (${verseCount} verses).`);

    const dest = path.join(destDir, file);
    fs.writeFileSync(path.join(destDir, infoFile), JSON.stringify(withSource, null, 2), 'utf8');
    fs.copyFileSync(zipPath, `${dest}.part`);
    fs.renameSync(`${dest}.part`, dest);
    // macOS and Windows filesystems ignore case: a superseded "ULT.usfm.zip" is the file just written as "ult.usfm.zip".
    const keep = new Set([file, infoFile].map((n) => n.toLowerCase()));
    for (const old of legacyFiles.filter((n) => !keep.has(n.toLowerCase()))) fs.rmSync(path.join(destDir, old), { recursive: true, force: true });
    return { file: dest, verseCount };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// The NET Bible: NET.usfm.zip + NET.info.json. Resolves { file, verseCount }.
function installNet({ url = NET_USFM_URL, ...opts } = {}) {
  return installUsfmZip({
    ...opts, url, label: 'NET', file: NET_FILE, infoFile: NET_INFO_FILE, legacyFiles: NET_LEGACY_FILES,
    info: {
      title: 'New English Translation',
      creator: 'Biblical Studies Press, L.L.C.',
      description: 'NET Bible® (New English Translation), text without the translators\' notes, from eBible.org\'s USFM, converted on this computer.',
      publisher: 'Biblical Studies Press, L.L.C.',
      identifier: 'net',
      rights: NET_RIGHTS
    }
  });
}

// The KJV the app bundles: eBible.org's 1769 text with Strong's numbers, as KJV.usfm.zip + KJV.info.json. Run by
// fetch-bibles.js (the build step); it also removes the older Zefania KJV it replaces. Resolves { file, verseCount }.
function installKjv({ url = KJV_USFM_URL, ...opts } = {}) {
  return installUsfmZip({
    ...opts, url, label: 'KJV', file: KJV_FILE, infoFile: KJV_INFO_FILE,
    legacyFiles: LEGACY_KJV_BASES.flatMap(cacheNames),
    info: {
      title: 'King James Version',
      creator: 'Crosswire Bible Society and eBible.org',
      description: 'The King James Version or Authorized Version of the Holy Bible, using the standardized text of 1769, protocanon only, with Strong\'s numbers.',
      publisher: 'eBible.org',
      identifier: 'kjv',
      rights: KJV_RIGHTS
    }
  });
}

// Runs one offer. Rejects if another is running. opts: destDir (required), skipNames and groups (collection), onProgress,
// log, and for tests manifestUrl / url / httpsOnly / workDir / minVerses.
async function install(id, opts = {}) {
  if (!OFFERS.includes(id)) throw new Error(`Unknown Bible download: ${id}`);
  if (running) throw new Error('A Bible download is already running.');
  running = id;
  progress = { id, phase: 'working' };
  try {
    let result;
    if (id === 'collection' || id === 'recommended') {
      result = id === 'collection' ? await installCollection(opts) : await installRecommended(opts);
      if (result.failed.length) {
        const first = result.failed[0];
        throw new Error(`${result.failed.length} of the files failed (${first.name}: ${first.error}).`);
      }
    } else if (id === 'ebible') {
      result = await installEbible(opts);
    } else {
      result = await installNet(opts);
    }
    setProgress({ phase: 'done', error: undefined }, opts.onProgress);
    return result;
  } catch (err) {
    setProgress({ phase: 'failed', error: err.message }, opts.onProgress);
    throw err;
  } finally {
    running = null;
  }
}

// Installs a Bible module the user picked (Zefania XML, .xml or .xml.gz, or a zip of USFM files, kept as <name>.usfm.zip)
// into destDir. The file is checked first by
// converting it with the same code the app uses to load Bibles (localbiblemanager.convertSourceToJSON), in a throwaway
// folder, so a file that is not a Bible, or has no verses, never reaches destDir. A name like "x.xml" is kept (cleaned of
// odd characters); an existing file with the same name is replaced (an update), but a different file that carries the same
// translation identifier is refused, because the loader would silently ignore one of them.
// existing: [{ identifier, base }] of the Bibles already loaded (base = file name without extension). The caller supplies the
// path from a native file dialog in the main process; nothing from a renderer reaches here.
// Resolves { file, name, identifier, books, verses }; rejects with a message fit to show the user.
async function installBibleFile({ srcPath, destDir, existing = [] } = {}) {
  if (!srcPath || !destDir) throw new Error('installBibleFile needs srcPath and destDir');
  const original = path.basename(String(srcPath));
  const ext = (/\.(?:xml(?:\.gz)?|zip)$/i.exec(original) || [])[0];
  if (!ext) throw new Error('Choose a Bible module file ending in .xml, .xml.gz or .zip (USFM).');
  const isZip = /\.zip$/i.test(ext);
  const stem = original.slice(0, -ext.length).replace(isZip ? /\.usfm$/i : /^$/, '').replace(/[^\w .()+-]/g, '_').replace(/^[. ]+/, '').trim() || 'Bible';
  const keptExt = isZip ? '.usfm.zip' : ext.toLowerCase();
  const destName = `${stem}${keptExt}`;

  const stat = fs.statSync(srcPath);
  if (!stat.isFile()) throw new Error('That is not a file.');
  if (stat.size > MAX_BIBLE_BYTES) throw new Error('That file is too large to be a Bible module.');
  if (/\.gz$/i.test(ext)) {
    try {
      zlib.gunzipSync(fs.readFileSync(srcPath), { maxOutputLength: MAX_XML_BYTES });
    } catch (err) {
      throw new Error(err.code === 'ERR_BUFFER_TOO_LARGE' ? 'That file expands to far more than a Bible module should.' : 'That is not a valid .gz file.');
    }
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'revelation-bible-'));
  try {
    const probeXml = path.join(work, `${stem}${keptExt}`); // named like the real file: a zip's identifier comes from its name
    const probeJson = path.join(work, 'probe.json.gz');
    fs.copyFileSync(srcPath, probeXml);
    const unreadable = new Error('That file is not a Bible module REVELation can read (Zefania XML, <bible><b><c><v> XML, or a zip of USFM files).');
    let bible;
    try {
      await localBibles.convertSourceToJSON(probeXml, probeJson); // throws on XML with no books; logs and writes nothing on bad XML
      bible = bibleCache.readText(probeJson);
    } catch {
      throw unreadable;
    }
    const books = Array.isArray(bible.books) ? bible.books : [];
    const verses = books.reduce((n, b) => n + (b.chapters || []).reduce((m, c) => m + c.filter(Boolean).length, 0), 0);
    if (!books.length || !verses) throw new Error('That file has no Bible text in it.');
    const identifier = String((bible.info && bible.info.identifier) || bible.id || '').toLowerCase();
    if (!identifier) throw new Error('That Bible module has no identifier, so it cannot be told apart from others.');
    const clash = existing.find((b) => String(b.identifier).toLowerCase() === identifier && b.base !== stem);
    if (clash) throw new Error(`A Bible with the identifier "${identifier}" is already installed (${clash.base}). Remove that one first.`);

    fs.mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, destName);
    fs.copyFileSync(srcPath, `${dest}.part`);
    fs.renameSync(`${dest}.part`, dest);
    const cache = path.join(destDir, `${stem}${isZip ? '.usfm' : ''}`); // the cache is rebuilt from the new file
    fs.rmSync(`${cache}.json.gz`, { force: true });
    fs.rmSync(`${cache}.json`, { force: true });
    fs.rmSync(`${cache}.runs`, { recursive: true, force: true });
    return { file: dest, name: String(bible.name || identifier), identifier, books: books.length, verses };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// Removes one Bible from the user's Bibles folder: its source file, the metadata beside it (<name>.info.json of a USFM zip) and its
// caches. `file` is the source's file name, taken from the Bible list, never a path: it must be a plain name of a Bible source that
// is really in destDir (a symlink or a folder is refused). The bundled Bibles are in another folder, so they cannot be removed here.
// Resolves { removed: file }.
function removeInstalledBible({ destDir, file } = {}) {
  if (!destDir) throw new Error('removeInstalledBible needs destDir');
  if (typeof file !== 'string' || !isSafeBasename(file) || !SOURCE_FILE.test(file)) throw new Error('That is not a Bible file.');
  const src = path.join(destDir, file);
  let stat = null;
  try {
    stat = fs.lstatSync(src);
  } catch {
    // reported below
  }
  if (!stat || !stat.isFile()) throw new Error('That Bible is not in your Bibles folder.');
  fs.rmSync(src);
  const { text, runs, legacy } = bibleCache.cachePathsFor(file);
  for (const name of [text, legacy]) fs.rmSync(path.join(destDir, name), { force: true });
  fs.rmSync(path.join(destDir, runs), { recursive: true, force: true });
  if (/\.zip$/i.test(file)) fs.rmSync(path.join(destDir, file.replace(/(?:\.usfm)?\.zip$/i, '.info.json')), { force: true });
  return { removed: file };
}

// Snapshot for the UI to poll: which offer is running and how far along it is.
function getProgress() {
  return { ...progress, running };
}

// collection.groups: the group ids downloaded so far (the marker accumulates them across downloads).
function getStatus(destDir) {
  return {
    collection: { installed: fs.existsSync(path.join(destDir, COLLECTION_MARKER)), groups: readMarker(destDir).groups },
    net: { installed: [NET_FILE, ...NET_LEGACY_FILES.slice(0, 1)].some((f) => fs.existsSync(path.join(destDir, f))) }
  };
}

module.exports = {
  MANIFEST_URL, NET_USFM_URL, KJV_USFM_URL, OFFERS,
  getCollectionGroups, installCollection, installRecommended, installNet, installKjv, installEbible, getEbibleLibrary, listInstalledEbible, removeInstalledBible, installBibleFile, install, getStatus, getProgress,
  listBibleBaseNames, bundledBiblesDir, userBiblesDir, defaultGroups
};
