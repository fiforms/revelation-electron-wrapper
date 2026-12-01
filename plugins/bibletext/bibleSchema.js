// plugins/bibletext/bibleSchema.js  (pure Node; required by localbiblemanager.js and usfmSource.js)
//
// The shape of the text cache localbiblemanager.js builds from a Bible source (bibleCache.js stores it gzipped), and its version.
//
//   { schemaVersion, id, name, info: { title, identifier, language, rights, ... },
//     books: [{ num, name, abbr, chapters: [[verse text, ...], ...], nums?, flow?, hasRuns? }] }
//
//   chapters[c][i]   the plain verse text of the i-th entry of the chapter, in reading order. Search, the reader and the API
//                    read this, so it is always present.
//   nums[c]          optional. null (or no `nums` at all) means the entries are verses 1..n in order. Otherwise nums[c][i] is the
//                    verse number of entry i: an integer, or [first, last] for a range (\v 3-4: one entry, text under both),
//                    with 0 for a heading that belongs to the chapter but has no number (a psalm title, shown without one).
//                    A verse the source lacks is simply absent; entries may be in any order.
//                    Use localbiblemanager's verse helpers instead of reading this by hand.
//   flow[c]          optional, only for sources that carry paragraph structure (USFM): [[i, kind, offset?], ...] in reading
//                    order. A paragraph or poetry line of `kind` starts in entry i (an index into chapters[c]), at character `offset` of the plain
//                    text, or at its start when offset is omitted. kind is the USFM marker: p, m, pi1, pc, pr, q1, q2, qm1,
//                    qc, qr, li1, ... or b (a blank line between stanzas). A reader that wants paragraph flow breaks the verse
//                    stream there; one that does not ignores it.
//   hasRuns          true when bibleCache.readRuns(textPath, book.num) has this book's word-level data, kept out of the text
//                    cache because it is large: runs[c][v] is null for a verse with none, else an array of strings (text
//                    between words; indexed like chapters) and word objects { w: "beginning", s: "H7225", l: "lemma", m: "morph",
//                    o: "original" } (s/l/m/o each only when the source had it). In a word-aligned text (unfoldingWord's ULT/UST) an
//                    English word carries the data of the Hebrew or Greek word(s) it translates: s Strong's number, l lemma, m
//                    morphology, o the word as written, one value per source word, separated by spaces. Strong's numbers are as the
//                    source writes them (H0430, G0746, G17220); strongKey() makes them comparable. Joining the strings and the w values gives exactly chapters[c][v].
//
// SCHEMA_VERSION: bump it whenever a converter (Zefania, USFM) starts producing something different. A cache whose
// schemaVersion differs is rebuilt from its source on the next load, which is how a new app version picks up new
// data (e.g. Strong's tags) from sources already on disk without downloading anything.
const SCHEMA_VERSION = 4;

// Flatten a verse's runs back to text (the same string as chapters[c][v]).
function runsToText(runs) {
  return (runs || []).map((r) => (typeof r === 'string' ? r : r.w)).join('');
}

// "G17220" (unfoldingWord: number + a sense digit), "G0746" and "G746" are the same Strong's number; so are "H0430" and
// "H430". Returns the canonical key ("G1722", "G746", "H430"; a Hebrew letter suffix is kept: "H1254a"), or '' for junk.
function strongKey(value) {
  const m = /^([GH])0*(\d+)([a-z]?)$/i.exec(String(value || '').trim());
  if (!m) return '';
  let digits = m[2];
  if (m[1].toUpperCase() === 'G' && /^\d{5}$/.test(m[2]) && m[2].endsWith('0')) digits = m[2].slice(0, 4); // unfoldingWord's sense digit
  return `${m[1].toUpperCase()}${String(Number(digits))}${m[3].toLowerCase()}`;
}

module.exports = { SCHEMA_VERSION, runsToText, strongKey };
