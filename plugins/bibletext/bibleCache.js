// plugins/bibletext/bibleCache.js  (main process, pure Node; required by localbiblemanager.js)
//
// The on-disk cache localbiblemanager.js builds from a Bible source. Two kinds of file, both gzipped JSON:
//   <name>.json.gz            the text cache: info, books, plain verse text, paragraph flow (bibleSchema.js). Small, and the only
//                             file read for the reader, search and the API.
//   <name>.runs/<num>.json.gz word-level data (Strong's, lemma, morph) for one book, read only when a caller asks for it, so a
//                             tagged Bible does not make every chapter fetch and search slower.
// The text cache is written last (atomically), so its presence means the whole cache is complete; an interrupted build is
// simply rebuilt. A <name>.json beside it is the uncompressed cache of older app versions and is removed on a rebuild.
//
//   runsDirFor(textPath)             the .runs folder for a text cache path
//   writeCache(textPath, bible)      bible as readUsfmZip/_parseXMLBIBLE return it (books may carry .runs); resolves when written
//   readText(textPath)               the parsed text cache; throws when missing or corrupt
//   readRuns(textPath, bookNum)      that book's runs ([[null | [...]]...] parallel to its chapters), or null
//   removeCaches(dir, { keep })      deletes the caches in a folder except those whose text-cache path is in `keep` (a Set); with no
//                                    keep, all of them. Only real caches are touched: a *.json.gz that parses as a Bible cache and
//                                    a *.runs folder of numbered .json.gz files, never ebible-catalog.json, *.info.json or the rest.
//                                    Returns how many were removed. Used for orphans (their source is gone) and "Rebuild caches".
//   cachePathsFor(srcFile)           the cache file names of a source file name: { text, runs, legacy }
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { SCHEMA_VERSION } = require('./bibleSchema');

const gzip = promisify(zlib.gzip);
const TEXT_SUFFIX = /\.json\.gz$/i;

const runsDirFor = (textPath) => textPath.replace(TEXT_SUFFIX, '.runs');
const legacyJsonFor = (textPath) => textPath.replace(TEXT_SUFFIX, '.json');

async function writeAtomic(file, buf) {
  await fsp.writeFile(`${file}.tmp`, buf);
  await fsp.rename(`${file}.tmp`, file);
}

async function writeCache(textPath, bible) {
  const runsDir = runsDirFor(textPath);
  await fsp.rm(runsDir, { recursive: true, force: true });
  const books = [];
  for (const { runs, ...book } of bible.books) {
    if (runs) {
      await fsp.mkdir(runsDir, { recursive: true });
      await writeAtomic(path.join(runsDir, `${Number(book.num)}.json.gz`), await gzip(JSON.stringify(runs)));
      book.hasRuns = true;
    }
    books.push(book);
  }
  await writeAtomic(textPath, await gzip(JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...bible, books })));
  await fsp.rm(legacyJsonFor(textPath), { force: true }).catch(() => {}); // may sit in a folder we cannot write to
}

function readText(textPath) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(textPath)).toString('utf8'));
}

function readRuns(textPath, bookNum) {
  try {
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(runsDirFor(textPath), `${Number(bookNum)}.json.gz`))).toString('utf8'));
  } catch {
    return null;
  }
}

// The cache names of a source file name ("NET.usfm.zip" -> NET.usfm.json.gz, NET.usfm.runs; "BSB.xml.gz" -> BSB.json.gz, BSB.runs),
// the same names localbiblemanager.js builds. legacy is the uncompressed cache of older app versions.
function cachePathsFor(srcFile) {
  const base = String(srcFile).replace(/\.(?:xml(?:\.gz)?|zip)$/i, '');
  return { text: `${base}.json.gz`, runs: `${base}.runs`, legacy: `${base}.json` };
}

function looksLikeCache(file) {
  try {
    const bible = readText(file);
    return !!bible && typeof bible === 'object' && Array.isArray(bible.books) && Number.isInteger(bible.schemaVersion);
  } catch {
    return false;
  }
}

function removeCaches(dir, { keep = new Set() } = {}) {
  let removed = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    try {
      if (entry.isFile() && TEXT_SUFFIX.test(entry.name)) {
        if (keep.has(full) || !looksLikeCache(full)) continue;
        fs.rmSync(full, { force: true });
        fs.rmSync(runsDirFor(full), { recursive: true, force: true });
        removed += 1;
      } else if (entry.isDirectory() && /\.runs$/i.test(entry.name)) {
        // A runs folder of a cache that is kept stays; one whose text cache is gone (an orphan, or an interrupted build) goes,
        // but only if it holds nothing but the numbered files this module writes.
        if (keep.has(path.join(dir, entry.name.replace(/\.runs$/i, '.json.gz')))) continue;
        const names = fs.readdirSync(full);
        if (!names.every((n) => /^\d+\.json\.gz$/.test(n))) continue;
        fs.rmSync(full, { recursive: true, force: true });
        removed += 1;
      }
    } catch {
      // a file we cannot remove (read-only folder) is left alone
    }
  }
  return removed;
}

module.exports = { runsDirFor, writeCache, readText, readRuns, removeCaches, cachePathsFor, TEXT_SUFFIX };
