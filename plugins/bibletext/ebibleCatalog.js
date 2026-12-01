// plugins/bibletext/ebibleCatalog.js  (main process, pure Node: no Electron)
//
// eBible.org's catalog of Bibles (https://ebible.org/Scriptures/translations.csv: ~1,500 translations in ~1,000
// languages, each with a <id>_usfm.zip) as the app's "library", plus the small hand-picked RECOMMENDED set that is listed
// first. Nothing is redistributed: a Bible goes from eBible.org to the user's disk (bibleDownloader.installEbible), the
// same way the NET Bible does, so it is also always current.
//
//   CATALOG_URL, USFM_BASE_URL
//   parseCatalog(csvText)        -> entries (see below), only the ones the app may offer, sorted by language then title
//   loadCatalog({ cacheFile, force, maxAgeMs, httpsOnly, url })
//                                -> { entries, fetchedAt, stale }  downloads the CSV when the cache is missing or older than
//                                   maxAgeMs (7 days); when the network fails an older cache is used (stale: true)
//   recommendedList(entries)     -> the RECOMMENDED rows that exist in the catalog, each merged with its entry:
//                                   { ...entry, category, label, identifier, aliases, supersedes }, in RECOMMENDED order
//   infoForEntry(entry, rec)     -> the metadata written beside the zip (NET.info.json style) for usfmSource.js
//   usfmUrl(id)                  -> the download URL for a valid id, else throws
//   RECOMMENDED, CATEGORIES      the hand-picked rows and the language categories they are listed under
//
// Rows that are not in eBible's catalog are in RECOMMENDED only: source 'door43' (unfoldingWord's ULT/UST, repo) and source 'cdn'
// (a file on REVELation's own mirror, file: the three Open Translation Bibles eBible has no Bible for). An entry: { id, title, description, language (English name), nativeLanguage, languageCode (ISO 639-3), copyright,
//   publicDomain, updated (eBible's UpdateDate), ot, nt, dc (book counts), rtl }.
// What is offered: eBible's "Redistributable" is True, the zip is downloadable and the Bible has at least one book. The
// NET and the bundled KJV have their own offers and are left out.
// Gotchas: titles are often in the Bible's own language (the Greek NT is "Η Καινή Διαθήκη"), so the recommended rows carry
//   an English `label`. A recommended row whose id is missing from the catalog is dropped, never shown broken.
//   `rightsNote` is extra credit a license requires (the Hebrew WLC's CC BY-SA data). `supersedes` lists older files (base names) the same text replaces: installing the eBible one removes them, and the
//   collection no longer downloads them. `aliases` are old identifiers that must keep resolving (saved "WEB.local").
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parse } = require('csv-parse/sync');
const { downloadToFile } = require(path.join(__dirname, '..', '..', 'lib', 'httpUtil'));

const CATALOG_URL = 'https://ebible.org/Scriptures/translations.csv';
const USFM_BASE_URL = 'https://ebible.org/Scriptures/';
const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
const NOT_OFFERED = new Set(['engnet', 'eng-kjv2006']); // their own offers (net, the bundled KJV)

// The language categories the page lists the recommended Bibles under, in display order. ui: the interface language that floats
// the category to the top (a Spanish interface lists Spanish first).
const CATEGORIES = [
  { id: 'english', label: 'English', ui: 'en' },
  { id: 'original', label: 'Original Languages and Septuagint' },
  { id: 'spanish', label: 'Spanish', ui: 'es' },
  { id: 'french', label: 'French', ui: 'fr' },
  { id: 'german', label: 'German', ui: 'de' },
  { id: 'italian', label: 'Italian', ui: 'it' },
  { id: 'portuguese', label: 'Portuguese', ui: 'pt' },
  { id: 'dutch', label: 'Dutch', ui: 'nl' },
  { id: 'russian', label: 'Russian', ui: 'ru' },
  { id: 'chinese', label: 'Chinese', ui: 'zh' },
  { id: 'arabic', label: 'Arabic', ui: 'ar' },
  { id: 'korean', label: 'Korean', ui: 'ko' },
  { id: 'japanese', label: 'Japanese', ui: 'ja' },
  { id: 'nordic', label: 'Finnish, Icelandic and Norwegian' }
];

// The hand-picked set shown first, in this order. label: an English name (the catalog title may be in the Bible's own
// language). category: which CATEGORIES entry it is listed under. identifier: what the Bible is called in the app ("BSB.local"); keep the old one when this replaces a file
// that had it. All of these are public domain and carry word-level Strong's numbers or paragraph structure.
const SF = (name) => `SF_${name}`;
const RECOMMENDED = [
  { id: 'engbsb', category: 'english', identifier: 'bsb', label: 'Berean Standard Bible (BSB)', supersedes: ['BSB'] },
  { id: 'engwebu', category: 'english', identifier: 'web', label: 'World English Bible (WEB), with Deuterocanon', supersedes: [SF('2009-01-20_ENG_WEB_(WORLD ENGLISH BIBLE)')] },
  // unfoldingWord's Literal and Simplified Texts come from Door43, not eBible (source: 'door43'): their latest release is
  // looked up when they are installed. Every English word is aligned to the Hebrew or Greek word(s) it translates.
  { id: 'ult', source: 'door43', repo: 'en_ult', category: 'english', identifier: 'ult', label: 'unfoldingWord Literal Text (ULT), aligned to Hebrew and Greek',
    title: 'unfoldingWord® Literal Text', description: 'A literal English translation for Bible study, with every word aligned to the Hebrew or Greek.', supersedes: ['ULT'] },
  { id: 'ust', source: 'door43', repo: 'en_ust', category: 'english', identifier: 'ust', label: 'unfoldingWord Simplified Text (UST), aligned to Hebrew and Greek',
    title: 'unfoldingWord® Simplified Text', description: 'A clear, simplified English translation for Bible study, with every word aligned to the Hebrew or Greek.', supersedes: ['UST'] },
  { id: 'eng-asv', category: 'english', identifier: 'asv', label: 'American Standard Version (ASV, 1901)' },
  { id: 'engkjvcpb', category: 'english', identifier: 'kjvcpb', label: 'King James, Cambridge Paragraph Bible' },
  { id: 'engDRA', category: 'english', identifier: 'drb', label: 'Douay-Rheims (1899)' },
  { id: 'eng-lxx2012', category: 'original', identifier: 'lxx2012', label: 'Septuagint in English (LXX2012)', supersedes: ['LXX2012'] },
  { id: 'grcbrent', category: 'original', identifier: 'lxx-grc', label: 'Septuagint in Greek (Brenton)', supersedes: ['LXX_Swete'] },
  { id: 'hboWLC', category: 'original', identifier: 'wlc', aliases: ['oshb'], label: 'Hebrew Old Testament (Westminster Leningrad Codex)',
    rightsNote: 'The Strong\'s, lemma and morphology data are licensed under Creative Commons Attribution-ShareAlike 3.0 (https://creativecommons.org/licenses/by-sa/3.0/); credit the Open Scriptures Hebrew Bible Project. The WLC text itself is public domain.', supersedes: [SF('2022-09-18_HEB_OSHB_(Open Scriptures Hebrew Bible)')] },
  { id: 'grcbyz', category: 'original', identifier: 'byz', aliases: ['gnt'], label: 'Greek New Testament (1904 Patriarchal Text)', supersedes: [SF('2009-01-20_GRC_GNT_(ROBINSON PIERPONT BYZANTINE GREEK NT)')] },
  { id: 'spaRV1909', category: 'spanish', identifier: 'rv1909', aliases: ['bible.sparv'], label: 'Spanish: Reina-Valera 1909', supersedes: [SF('2009-01-22_SPA_BIBLE_SPARV_(SPANISH REINA-VALERA)')] },
  { id: 'spabes', category: 'spanish', identifier: 'bes', label: 'Spanish: La Biblia en Español Sencillo' },
  { id: 'fraLSG', category: 'french', identifier: 'lsg', aliases: ['fren'], label: 'French: Louis Segond (1910)', supersedes: [SF('2009-01-20_FRE_FREN_(FRENCH LOUIS SEGOND)')] },
  { id: 'deu1912', category: 'german', identifier: 'luth1912', label: 'German: Luther (1912)', supersedes: [SF('2009-01-20_GER_LUTH1912_(LUTHER 1912)')] },
  { id: 'ita1885', category: 'italian', identifier: 'diodati', label: 'Italian: Diodati (1885)' },
  { id: 'porbrbsl', category: 'portuguese', identifier: 'bpm', label: 'Portuguese: Bíblia Portuguesa Mundial' },
  { id: 'nld', category: 'dutch', identifier: 'sv1917', label: 'Dutch: Statenvertaling (1917)' },
  { id: 'russyn', category: 'russian', identifier: 'synodal', label: 'Russian: Synodal Translation' },
  { id: 'cmn-cu89s', category: 'chinese', identifier: 'cuvs', label: 'Chinese: Union Version (Simplified)' },
  { id: 'cmn-cu89t', category: 'chinese', identifier: 'cuvt', label: 'Chinese: Union Version (Traditional)' },
  { id: 'arb-vd', category: 'arabic', identifier: 'vandyck', label: 'Arabic: Van Dyck' },
  { id: 'kor', category: 'korean', identifier: 'kor', label: 'Korean' },
  { id: 'jpnm', category: 'japanese', identifier: 'jpnm', label: 'Japanese: Freedom Bible' },
  // eBible has no Bible for these languages. They are the Open Translation Bible (CC BY-SA 4.0), kept as a file on the
  // REVELation mirror; the download is checked against the hash in the mirror's manifest.json.
  { id: 'otb-fi', source: 'cdn', file: 'OTB_fi-FI.xml.gz', category: 'nordic', label: 'Finnish: Open Translation Bible', language: 'Finnish', languageCode: 'fin' },
  { id: 'otb-is', source: 'cdn', file: 'OTB_is-IS.xml.gz', category: 'nordic', label: 'Icelandic: Open Translation Bible', language: 'Icelandic', languageCode: 'isl' },
  { id: 'otb-nb', source: 'cdn', file: 'OTB_nb-NO.xml.gz', category: 'nordic', label: 'Norwegian: Open Translation Bible', language: 'Norwegian', languageCode: 'nob' }
];

function usfmUrl(id) {
  if (!ID_PATTERN.test(String(id || ''))) throw new Error('Not a valid eBible translation id.');
  return `${USFM_BASE_URL}${id}_usfm.zip`;
}

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const count = (s) => Number.parseInt(s, 10) || 0;

function parseCatalog(csvText) {
  const rows = parse(String(csvText || ''), { columns: true, bom: true, skip_empty_lines: true, relax_column_count: true, relax_quotes: true });
  const entries = [];
  for (const r of rows) {
    const id = clean(r.translationId);
    if (!ID_PATTERN.test(id) || NOT_OFFERED.has(id)) continue;
    if (clean(r.Redistributable).toLowerCase() !== 'true' || clean(r.downloadable).toLowerCase() === 'false') continue;
    const ot = count(r.OTbooks);
    const nt = count(r.NTbooks);
    const dc = count(r.DCbooks);
    if (ot + nt + dc < 1) continue;
    const copyright = clean(r.Copyright);
    entries.push({
      id,
      title: clean(r.title) || id,
      description: clean(r.description),
      language: clean(r.languageNameInEnglish) || clean(r.languageName) || clean(r.languageCode),
      nativeLanguage: clean(r.languageName),
      languageCode: clean(r.languageCode).toLowerCase(),
      copyright,
      publicDomain: /public\s*domain/i.test(copyright),
      updated: clean(r.UpdateDate),
      ot, nt, dc,
      rtl: clean(r.textDirection).toLowerCase() === 'rtl'
    });
  }
  return entries.sort((a, b) => a.language.localeCompare(b.language) || a.title.localeCompare(b.title));
}

async function loadCatalog({ cacheFile, force = false, maxAgeMs = DEFAULT_MAX_AGE_MS, httpsOnly = true, url = CATALOG_URL, workDir = os.tmpdir() } = {}) {
  let cached = null;
  if (cacheFile) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (parsed && Array.isArray(parsed.entries)) cached = parsed;
    } catch {
      cached = null;
    }
  }
  if (cached && !force && Date.now() - Number(cached.fetchedAt || 0) < maxAgeMs) return { entries: cached.entries, fetchedAt: cached.fetchedAt, stale: false };

  const tmp = fs.mkdtempSync(path.join(workDir, 'revelation-ebible-'));
  try {
    const csvPath = path.join(tmp, 'translations.csv');
    await downloadToFile(url, csvPath, { httpsOnly, maxBytes: MAX_CATALOG_BYTES });
    const entries = parseCatalog(fs.readFileSync(csvPath, 'utf8'));
    if (!entries.length) throw new Error('The eBible catalog looks empty or damaged.');
    const fetchedAt = Date.now();
    if (cacheFile) {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(`${cacheFile}.part`, JSON.stringify({ fetchedAt, entries }), 'utf8');
      fs.renameSync(`${cacheFile}.part`, cacheFile);
    }
    return { entries, fetchedAt, stale: false };
  } catch (err) {
    if (cached) return { entries: cached.entries, fetchedAt: cached.fetchedAt, stale: true, error: err.message };
    throw err;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const SELF_ENTRY = { // what a row outside eBible's catalog lacks
  language: 'English', nativeLanguage: 'English', languageCode: 'eng', publicDomain: false, updated: '', ot: 39, nt: 27, dc: 0, rtl: false,
  copyright: 'CC BY-SA 4.0 © unfoldingWord'
};
const OTB_COPYRIGHT = 'CC BY-SA 4.0 © Open Translation Bible contributors';

function recommendedList(entries) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  // A Door43 or mirror row is its own entry (it is not in eBible's catalog), so it is always offered.
  return RECOMMENDED.filter((r) => r.source || byId.has(r.id))
    .map((r) => {
      if (r.source === 'cdn') return { ...SELF_ENTRY, copyright: OTB_COPYRIGHT, nativeLanguage: r.language, ...r };
      if (r.source === 'door43') return { ...SELF_ENTRY, ...r };
      return { ...byId.get(r.id), ...r };
    });
}

// The metadata saved as <id>.info.json: usfmSource.js reads it for the title, identifier and rights (USFM carries none),
// and bibleDownloader.js reads ebibleId / ebibleUpdated / supersedes back to show what is installed and what is outdated.
function infoForEntry(entry, rec = {}) {
  if (rec.source === 'door43') {
    const page = `https://git.door43.org/unfoldingWord/${rec.repo}`;
    return {
      title: rec.label || entry.title, creator: 'unfoldingWord', description: entry.description || '', publisher: 'unfoldingWord',
      identifier: String(rec.identifier || entry.id).toLowerCase(), language: 'eng', languageName: 'English',
      rights: `${entry.copyright}. Licensed under the Creative Commons Attribution-ShareAlike 4.0 license (https://creativecommons.org/licenses/by-sa/4.0/); credit unfoldingWord® if you share it. Source: ${page}.`,
      ebibleId: entry.id, ebibleUpdated: entry.updated || '', ...(rec.supersedes && rec.supersedes.length ? { supersedes: rec.supersedes } : {})
    };
  }
  const page = `https://ebible.org/find/show.php?id=${entry.id}`;
  const identifier = String(rec.identifier || entry.id).toLowerCase().replace(/[^a-z0-9._-]+/g, '_');
  return {
    title: rec.label || entry.title,
    creator: 'eBible.org',
    description: entry.description || '',
    publisher: 'eBible.org',
    identifier,
    ...(rec.aliases && rec.aliases.length ? { aliases: rec.aliases } : {}),
    language: entry.languageCode,
    languageName: entry.language,
    rights: `${entry.publicDomain ? 'Public domain' : entry.copyright.replace(/[.\s]+$/, '')}. Text from eBible.org (${page}).${rec.rightsNote ? ` ${rec.rightsNote}` : ''}`,
    ebibleId: entry.id,
    ebibleUpdated: entry.updated,
    ...(rec.supersedes && rec.supersedes.length ? { supersedes: rec.supersedes } : {})
  };
}

module.exports = {
  CATALOG_URL, USFM_BASE_URL, CATEGORIES, RECOMMENDED,
  parseCatalog, loadCatalog, recommendedList, infoForEntry, usfmUrl
};
