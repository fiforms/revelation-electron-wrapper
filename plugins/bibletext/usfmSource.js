// plugins/bibletext/usfmSource.js  (main process, pure Node; required by localbiblemanager.js and bibleDownloader.js)
//
// Source adapter: a zip of USFM book files (eBible.org's *_usfm.zip, the NET download) -> the Bible JSON model of
// bibleSchema.js. The zip is the Bible's source of truth and stays on disk as <name>.usfm.zip; localbiblemanager.js
// builds the .json cache from it (and rebuilds it when the schema version moves on), so a newer app can read more
// of the same file (word tags, poetry, ...) without downloading it again.
//
//   readUsfmZip(zipPath, { info, deuterocanon, label }) -> { id, name, info, books: [{ num, name, chapters, nums?, flow?, runs? }], notes }
//   sidecarInfoPath(zipPath)   <name>.info.json beside the zip: the metadata USFM does not carry (title, rights, ...),
//                              written by bibleDownloader.installNet. Without one the title and identifier come from the file name.
// Gotchas: entries are read into memory by name and never extracted, so a hostile path in the zip goes nowhere.
//   Only *.usfm / *.sfm entries at the top level, or inside one wrapper folder (a Door43 repository archive is
//   en_ult/01-GEN.usfm), are used; macOS resource forks are ignored. A book whose \id code is not a known Bible
//   book or front matter is skipped with a note, never silently. Throws (message fit to log) when the zip has no usable book.
const fs = require('fs');
const path = require('path');
const unzipper = require('unzipper');
const { bookForUsfm, parseUsfmBook } = require('./usfm');

const MAX_USFM_BYTES = 20 * 1024 * 1024; // per book file
const MAX_BOOK_FILES = 200;
// Book ids that are not scripture: front and back matter, glossaries, concordances, other and extra-biblical sections.
const FRONT_MATTER = /^(?:FRT|INT|BAK|GLO|CNC|TDX|OTH|XX[A-G]|TOC)$/;
const ZIP_SUFFIX = /(?:\.usfm)?\.zip$/i;

const zipStem = (zipPath) => path.basename(zipPath).replace(ZIP_SUFFIX, '');
const sidecarInfoPath = (zipPath) => path.join(path.dirname(zipPath), `${zipStem(zipPath)}.info.json`);

function readSidecar(zipPath) {
  try {
    const info = JSON.parse(fs.readFileSync(sidecarInfoPath(zipPath), 'utf8'));
    return info && typeof info === 'object' ? info : null;
  } catch {
    return null;
  }
}

// opts.info overrides the sidecar (installNet validates a zip before it has a sidecar). opts.deuterocanon includes the
// Septuagint's extra books, numbered after the 66.
async function readUsfmZip(zipPath, { info, deuterocanon = true, label } = {}) {
  const stem = zipStem(zipPath);
  const directory = await unzipper.Open.file(zipPath);
  const entries = directory.files.filter((e) =>
    e.type === 'File' && /^(?:[^/\\]+\/)?[^/\\]+\.(?:usfm|sfm)$/i.test(e.path) && !/^__MACOSX\/|(?:^|\/)\._/.test(e.path)
    && e.uncompressedSize <= MAX_USFM_BYTES);
  if (!entries.length || entries.length > MAX_BOOK_FILES) {
    throw new Error(`${label || stem}: this zip is not the expected USFM zip (no usable book files).`);
  }

  const byNum = new Map();
  const notes = [];
  for (const entry of entries) {
    const usfm = (await entry.buffer()).toString('utf8');
    const book = bookForUsfm(usfm, { deuterocanon });
    if (!book) {
      const code = (/^\\id\s+(\S+)/m.exec(usfm.replace(/^\uFEFF/, '')) || [])[1];
      if (code && !FRONT_MATTER.test(code) && /\\c\s+\d/.test(usfm)) notes.push(`${label || stem}: book ${code} skipped (not a book this app knows)`);
      continue;
    }
    const parsed = parseUsfmBook(usfm, book.name);
    notes.push(...parsed.notes);
    const out = { num: book.num, name: book.name, chapters: parsed.chapters };
    if (parsed.nums) out.nums = parsed.nums;
    if (parsed.flow) out.flow = parsed.flow;
    if (parsed.runs) out.runs = parsed.runs;
    byNum.set(book.num, out);
  }
  if (!byNum.size) throw new Error(`${label || stem}: no recognizable Bible books in the zip.`);

  const meta = info || readSidecar(zipPath) || {};
  const identifier = String(meta.identifier || stem).toLowerCase().replace(/[^\w.-]+/g, '_');
  const title = String(meta.title || stem);
  return {
    id: stem.toLowerCase().replace(/\s+/g, '_'),
    name: title,
    info: { language: 'ENG', ...meta, title, identifier, format: 'USFM', type: 'Bible' },
    books: [...byNum.values()].sort((a, b) => a.num - b.num),
    notes
  };
}

module.exports = { readUsfmZip, sidecarInfoPath, zipStem };
