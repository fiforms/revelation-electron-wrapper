// plugins/bibletext/usfm.js  (pure Node, no Electron; shared by the converters and the runtime installer)
//
// USFM -> verse text (with verse numbers, runs and paragraph flow) -> Zefania XMLBIBLE, the one copy of that logic.
// Callers: usfmSource.js (every USFM Bible the app loads), import-otb.js (buildZefaniaXml).
//
//   BOOKS                      [{ code, num, name }] for the 66 books; num is the canonical 1-66, name matches the other modules
//   DEUTEROCANON               the same for the Septuagint's extra books (Tobit ... Prayer of Manasseh), numbered 67 up
//   bookForUsfm(usfm, opts)    the BOOKS entry for a file's \id line, or null (front matter, unknown code); with
//                              { deuterocanon: true } the DEUTEROCANON entries are found too
//   parseUsfmBook(usfm, label) -> { chapters: [[verse text, ...], ...], nums, runs, flow, notes: [...] }
//                              nums: null, or [null | [number | [first, last], ...], ...] parallel to chapters: the verse number of
//                              each entry, given only for a chapter that is not plain 1..n (a gap, a range, a heading as verse 0)
//                              runs: null, or [[null | [string | { w, s?, l?, m? }, ...], ...], ...] parallel to chapters,
//                              holding the \w word attributes and the word alignment of unfoldingWord files (see bibleSchema.js);
//                              null when no word carried any
//                              flow: null, or [[[verseIndex, kind, offset?], ...], ...] parallel to chapters: where a paragraph
//                              or poetry line starts (kind p, m, pi1, q1, q2, b, li1 ...; offset = character index in the plain
//                              verse text when the break falls inside a verse, omitted at its start); null when the source has none
//   buildZefaniaXml(info, books) -> { xml, verseCount, emptyCount }   books: [{ num, name, chapters, nums? }]
//                              (nums as parseUsfmBook returns it; a range is written under its first number, Zefania has no ranges)
//
// Handles both plain USFM (eBible: \w word|strong="H1"\w*, nested \+w) and the word-aligned unfoldingWord
// files (\zaln-s ... \zaln-e). The verse text keeps only the words; the \w attributes (strong, lemma, x-morph) and, for an aligned
// English word, the Strong's number, lemma, morph and original form of the Hebrew or Greek word(s) it translates are
// returned separately as `runs`. Dropped: footnotes and cross references (\f \x),
// section headings and references (\s \sr \r \ms \mt \mr \cl \rem), acrostic labels (\qa), speaker labels (\sp),
// the stray ¶ some editions print at a paragraph start. Paragraph and poetry markers (\p \q1 \b ...) leave the verse
// text alone and are returned separately as `flow`. \nd (name of God) is upper-cased, so
// "Lord" marked \nd reads LORD.
// Verses keep their own numbers (see bibleSchema.js), so nothing is padded or refused for numbering:
//   - a verse range (\v 3-4) is one entry numbered [3, 4];
//   - a verse missing from the source is simply absent;
//   - a psalm title (\d, before verse 1) is its own entry, verse 0, shown without a number;
//   - a chapter the source skips forward over is kept as an empty one (chapters are positional); a chapter that goes
//     backwards, or jumps by more than 60, throws.

const MAX_CHAPTER_GAP = 60; // a larger jump is a damaged file, not a book with a late first chapter

const BOOK_LIST = [
  ['GEN', 'Genesis'], ['EXO', 'Exodus'], ['LEV', 'Leviticus'], ['NUM', 'Numbers'], ['DEU', 'Deuteronomy'],
  ['JOS', 'Joshua'], ['JDG', 'Judges'], ['RUT', 'Ruth'], ['1SA', '1 Samuel'], ['2SA', '2 Samuel'],
  ['1KI', '1 Kings'], ['2KI', '2 Kings'], ['1CH', '1 Chronicles'], ['2CH', '2 Chronicles'], ['EZR', 'Ezra'],
  ['NEH', 'Nehemiah'], ['EST', 'Esther'], ['JOB', 'Job'], ['PSA', 'Psalms'], ['PRO', 'Proverbs'],
  ['ECC', 'Ecclesiastes'], ['SNG', 'Song of Solomon'], ['ISA', 'Isaiah'], ['JER', 'Jeremiah'], ['LAM', 'Lamentations'],
  ['EZK', 'Ezekiel'], ['DAN', 'Daniel'], ['HOS', 'Hosea'], ['JOL', 'Joel'], ['AMO', 'Amos'],
  ['OBA', 'Obadiah'], ['JON', 'Jonah'], ['MIC', 'Micah'], ['NAM', 'Nahum'], ['HAB', 'Habakkuk'],
  ['ZEP', 'Zephaniah'], ['HAG', 'Haggai'], ['ZEC', 'Zechariah'], ['MAL', 'Malachi'], ['MAT', 'Matthew'],
  ['MRK', 'Mark'], ['LUK', 'Luke'], ['JHN', 'John'], ['ACT', 'Acts'], ['ROM', 'Romans'],
  ['1CO', '1 Corinthians'], ['2CO', '2 Corinthians'], ['GAL', 'Galatians'], ['EPH', 'Ephesians'], ['PHP', 'Philippians'],
  ['COL', 'Colossians'], ['1TH', '1 Thessalonians'], ['2TH', '2 Thessalonians'], ['1TI', '1 Timothy'], ['2TI', '2 Timothy'],
  ['TIT', 'Titus'], ['PHM', 'Philemon'], ['HEB', 'Hebrews'], ['JAS', 'James'], ['1PE', '1 Peter'],
  ['2PE', '2 Peter'], ['1JN', '1 John'], ['2JN', '2 John'], ['3JN', '3 John'], ['JUD', 'Jude'], ['REV', 'Revelation']
];
const BOOKS = BOOK_LIST.map(([code, name], i) => ({ code, num: i + 1, name }));

// Deuterocanonical books (the Septuagint's extras), numbered 67 and up. Only bookForUsfm(usfm, { deuterocanon: true })
// returns them, so a caller that wants exactly the 66 (installNet) never sees them.
const DEUTEROCANON = [
  ['TOB', 'Tobit'], ['JDT', 'Judith'], ['WIS', 'Wisdom of Solomon'], ['SIR', 'Sirach'], ['BAR', 'Baruch'],
  ['LJE', 'Letter of Jeremiah'], ['S3Y', 'Prayer of Azariah and Song of the Three'], ['SUS', 'Susanna'],
  ['BEL', 'Bel and the Dragon'], ['1MA', '1 Maccabees'], ['2MA', '2 Maccabees'], ['3MA', '3 Maccabees'],
  ['4MA', '4 Maccabees'], ['1ES', '1 Esdras'], ['MAN', 'Prayer of Manasseh'],
  // Added later and numbered after the rest, so the numbers above never change: Greek Esther and Daniel (the longer
  // Septuagint texts, kept apart from the Hebrew books), Psalm 151 and 2 Esdras (WEB, Brenton, KJV with Apocrypha).
  ['ESG', 'Esther (Greek)'], ['DAG', 'Daniel (Greek)'], ['PS2', 'Psalm 151'], ['2ES', '2 Esdras']
].map(([code, name], i) => ({ code, num: BOOKS.length + i + 1, name }));

const BOOK_BY_CODE = new Map(BOOKS.map((b) => [b.code, b]));
const DEUTERO_BY_CODE = new Map(DEUTEROCANON.map((b) => [b.code, b]));

function bookForUsfm(usfm, { deuterocanon = false } = {}) {
  const m = /^\\id\s+([A-Z0-9]{3})\b/m.exec(String(usfm).replace(/^\uFEFF/, ''));
  if (!m) return null;
  return BOOK_BY_CODE.get(m[1]) || (deuterocanon && DEUTERO_BY_CODE.get(m[1])) || null;
}

const escapeXml = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Any remaining character-style or paragraph marker: \q1, \p, \it, \+bd, \qs*, ...
const ANY_MARKER = /\\\+?[a-z]+\d?(?:\*\*?)?/g; // eBible writes some closers as \qt**

// A word that carries attributes is marked in the text with private-use characters so the whitespace and punctuation
// tidying below treats it like any other word; splitRuns() then reads the marks back out.
const W_OPEN = '\uE000';
const W_MID = '\uE001';
const W_CLOSE = '\uE002';
// A paragraph or poetry marker is turned into a mark the verse splitter below consumes (it never reaches verse text).
const P_OPEN = '\uE003';
const P_CLOSE = '\uE004';
const PARA_MARKER = /\\(p|pi\d?|m|mi|pc|pr|pm[orc]?|po|cls|q\d?|qm\d?|qc|qr|b|li\d?)(?![a-z0-9*+])/g;
const paraKind = (k) => (/^(?:q|pi|li|qm)$/.test(k) ? `${k}1` : k);
const WORD_MARK = /\uE000(\d+)\uE001([^\uE002]*)\uE002/g;

// \w attributes: key="value" pairs; a bare value is the lemma (USFM's default attribute). Returns null when the word
// has no strong, lemma or morph.
function parseWordAttrs(attrs) {
  const out = {};
  const pairs = /([\w-]+)\s*=\s*"([^"]*)"/g;
  let m;
  let rest = attrs;
  while ((m = pairs.exec(attrs))) {
    const v = m[2].trim();
    if (!v) continue;
    if (m[1] === 'strong') out.s = v;
    else if (m[1] === 'x-strong') out.s = v.split(':').pop(); // "b:H7225": b: is a prefix (preposition, article, conjunction); the morph keeps it
    else if (m[1] === 'lemma' || m[1] === 'x-lemma') out.l = v;
    else if (m[1] === 'x-morph' || m[1] === 'morph') out.m = v;
    else if (m[1] === 'x-content') out.o = v; // the aligned source word as written
  }
  rest = attrs.replace(pairs, '').trim();
  if (rest && !out.l) out.l = rest;
  return Object.keys(out).length ? out : null;
}

// A verse string with word marks -> { text, runs }; runs is null when the verse has no marked word.
function splitRuns(marked, words) {
  if (!marked.includes(W_OPEN)) return { text: marked, runs: null };
  const runs = [];
  let text = '';
  let last = 0;
  let m;
  WORD_MARK.lastIndex = 0;
  while ((m = WORD_MARK.exec(marked))) {
    if (m.index > last) runs.push(marked.slice(last, m.index));
    runs.push({ w: m[2], ...words[Number(m[1])] });
    text += marked.slice(last, m.index) + m[2];
    last = m.index + m[0].length;
  }
  if (last < marked.length) runs.push(marked.slice(last));
  text += marked.slice(last);
  return { text, runs };
}

// \zaln-s opens (attributes after the |), \zaln-e closes, a word, or \c / \v (which resets open groups).
const ALIGN_OR_WORD = /\\zaln-s\s*\|([^\\]*)\\\*|\\(zaln-e)\\\*|\\[cv]\s|\\\+?w\s+([^\\|]*?)(?:\|([^\\]*))?\\\+?w\*/g;

// The data of several nested source words as one word's: each field holds one value per source word, separated by spaces.
function joinGroups(groups) {
  const out = {};
  for (const key of ['s', 'l', 'm', 'o']) {
    const values = groups.map((g) => g[key]).filter(Boolean);
    if (values.length) out[key] = values.join(' ');
  }
  return Object.keys(out).length ? out : null;
}

function parseUsfmBook(usfm, label) {
  const notes = [];
  const words = [];
  const groups = [];
  const start = usfm.search(/^\\c\s+\d+/m);
  if (start < 0) throw new Error(`${label}: no chapters found`);
  const body = usfm.slice(start).replace(/\r\n?/g, '\n')
    .replace(/\\(f|fe|x)\s[\s\S]*?\\\1\*/g, '')                    // footnotes, cross references
    .replace(/'l s="[^"]*"'|'\/l'|'seg(?: [^']*)?'/g, '')            // tags eBible's Hebrew WLC has left in the text of a few verses ('seg type="x-large"')
    .replace(/^\\sp\b[\s\S]*?(?=^\\(?!\+?w\s|zaln))/gm, '')         // speaker label, runs until the next non-word marker
    .replace(/^\\(?:ts\\\*|s\d?|sr|r|mt\d?|ms\d?|mr|cl|qa|rem)(?=\s|$).*$/gm, '') // headings, references, labels, blank lines
    .replace(/\\ts\\\*/g, '')
    // One pass over words and word alignment (unfoldingWord): \zaln-s |x-strong=".." ...\* opens a group of source-word data, \zaln-e\*
    // closes it, and a \w inside open groups takes their data (several nested groups: one value per source word, space-separated).
    // \w word|attributes\w* and nested \+w; a chapter or verse marker drops groups a damaged file left open.
    .replace(ALIGN_OR_WORD, (m, zalnAttrs, zalnEnd, word, attrs) => {
      if (zalnAttrs !== undefined) {
        const g = parseWordAttrs(zalnAttrs);
        if (g) groups.push(g);
        else groups.push({}); // keeps open/close in step
        return '';
      }
      if (zalnEnd !== undefined) {
        groups.pop();
        return '';
      }
      if (word === undefined) { // \c or \v
        groups.length = 0;
        return m;
      }
      let a = attrs && parseWordAttrs(attrs);
      if (!a && groups.some((g) => Object.keys(g).length)) a = joinGroups(groups);
      if (!a) return word;
      words.push(a);
      return `${W_OPEN}${words.length - 1}${W_MID}${word}${W_CLOSE}`;
    })
    .replace(/\\nd\s([\s\S]*?)\\nd\*/g, (_m, s) => s.replace(ANY_MARKER, '').toUpperCase())
    .replace(PARA_MARKER, (_m, kind) => `${P_OPEN}${paraKind(kind)}${P_CLOSE}`)
    .replace(/[{}]/g, '');                                          // non-contiguous alignment groups

  const chapters = [];
  let chapter = null;
  let chNums = null;
  const numsByChapter = [];
  let target = null; // 'verse' once a verse or heading has started
  let verseIdx = -1;

  // A marker becomes a space, so tidy what that leaves next to punctuation and quotes. A stray * is source damage
  // (eBible NET has a few), never real text.
  const clean = (s) => s.replace(ANY_MARKER, ' ').replace(/[*¶]/g, '').replace(/\s+/g, ' ').replace(/ ([,.;:!?”’)\]])/g, '$1').replace(/([“‘(\[]) /g, '$1').trim();
  const append = (arr, i, text) => {
    if (text) arr[i] = arr[i] ? `${arr[i]} ${text}` : text;
  };

  // Starts the next verse entry of the chapter with this number (an integer, or [first, last] for a range).
  const newEntry = (num) => {
    verseIdx = chapter.length;
    for (const b of breaks) if (b.open) { b.entry[0] = verseIdx; b.entry.length = 2; b.open = false; }
    chapter.push('');
    chNums.push(num);
    target = 'verse';
  };

  const re = /\\c\s+(\d+)|\\v\s+(\d+)(?:-(\d+))?|\\d(?=\s)|\uE003([^\uE004]+)\uE004/g;
  let m;
  let last = 0;
  // Breaks of the chapter being read. One that has had no verse text since it was seen is `open`: if a verse starts next
  // it belongs to that verse (the usual \q1 \v 1), otherwise it was a trailing break and is dropped.
  let breaks = [];
  const flowByChapter = [];
  const closeBreaks = () => { for (const b of breaks) b.open = false; };
  const flush = (end) => {
    const text = clean(body.slice(last, end));
    if (!text) return;
    if (target === 'verse') closeBreaks();
    if (!chapter) notes.push(`${label}: text before first chapter: ${text.slice(0, 40)}`);
    else if (target === 'verse') append(chapter, verseIdx, text);
    else notes.push(`${label} ${chapters.length}: text before any verse: ${text.slice(0, 40)}`);
  };

  while ((m = re.exec(body))) {
    flush(m.index);
    last = re.lastIndex;
    if (m[1]) {
      const n = Number(m[1]);
      if (chapter && !chapter.length && n === chapters.length) {
        notes.push(`${label} ${n}: chapter marker repeated, ignored`); // seen in eBible's Greek LXX Psalms: \c 2 twice
        continue;
      }
      if (chapter) flowByChapter.push(breaks.filter((b) => !b.open).map((b) => b.entry));
      breaks = [];
      if (n < chapters.length + 1 || n > chapters.length + 1 + MAX_CHAPTER_GAP) {
        throw new Error(`${label}: chapter ${n} out of sequence (expected ${chapters.length + 1})`);
      }
      // Chapters stay positional (chapter n is chapters[n - 1]), so a chapter the source skips (the additions to Esther start
      // at a later number) is kept as an empty one.
      for (let skipped = chapters.length + 1; skipped < n; skipped++) {
        notes.push(`${label} ${skipped}: chapter missing from source, left empty`);
        chapters.push([]);
        numsByChapter.push([]);
        flowByChapter.push([]);
      }
      chapter = [];
      chapters.push(chapter);
      chNums = [];
      numsByChapter.push(chNums);
      target = null;
      verseIdx = -1;
    } else if (m[2]) {
      // A verse is an entry with its own number; gaps, ranges (\v 3-4, kept as [3, 4]) and any order are as the source has them.
      const v = Number(m[2]);
      newEntry(m[3] ? [v, Number(m[3])] : v);
    } else if (m[4]) {
      if (!chapter) continue;
      const entry = [Math.max(verseIdx, 0), m[4]];
      const text = verseIdx >= 0 ? chapter[verseIdx].replace(WORD_MARK, '$2') : '';
      if (text) entry.push(text.length + 1); // the next text is joined with a space
      breaks.push({ entry, open: true });
    } else if (verseIdx < 0) {
      // \d before verse 1: a psalm title or other heading that belongs to the text. It is verse 0 of the chapter.
      newEntry(0);
    } else {
      target = 'verse'; // \d after a verse starts: more text for that verse
    }
  }
  flush(body.length);

  if (chapter) flowByChapter.push(breaks.filter((b) => !b.open).map((b) => b.entry));
  const anyFlow = flowByChapter.some((c) => c.length);
  let anyRuns = false;
  const runs = chapters.map((verses, c) => verses.map((marked, v) => {
    const split = splitRuns(marked, words);
    chapters[c][v] = split.text;
    if (split.runs) anyRuns = true;
    return split.runs;
  }));

  // Numbers are only returned for a chapter that is not simply 1..n, so ordinary chapters stay as plain arrays of text.
  const nums = numsByChapter.map((ns) => (ns.every((n, i) => n === i + 1) ? null : ns));
  return { chapters, nums: nums.some(Boolean) ? nums : null, runs: anyRuns ? runs : null, flow: anyFlow ? flowByChapter : null, notes };
}

// info: { title, creator, subject?, description, publisher, contributors?, date, identifier, source, language, rights }
// books: [{ num, name, chapters: [[verse text, ...], ...] }]
function buildZefaniaXml(info, books) {
  let body = '';
  let verseCount = 0;
  let emptyCount = 0;
  for (const book of books) {
    body += `  <BIBLEBOOK bnumber="${book.num}" bname="${escapeXml(book.name)}">\n`;
    book.chapters.forEach((verses, c) => {
      body += `    <CHAPTER cnumber="${c + 1}">\n`;
      verses.forEach((text, v) => {
        const n = book.nums && book.nums[c] ? book.nums[c][v] : v + 1;
        body += `      <VERS vnumber="${Array.isArray(n) ? n[0] : n}">${escapeXml(text)}</VERS>\n`;
        verseCount++;
        if (!text) emptyCount++;
      });
      body += '    </CHAPTER>\n';
    });
    body += '  </BIBLEBOOK>\n';
  }

  const header = `<?xml version="1.0" encoding="utf-8"?>
<XMLBIBLE version="2.0.1.18" status="v" biblename="${escapeXml(info.title)}" type="x-bible" revision="0">
  <INFORMATION>
    <title>${escapeXml(info.title)}</title>
    <creator>${escapeXml(info.creator)}</creator>
    <subject>${escapeXml(info.subject || 'The Holy Bible')}</subject>
    <description>${escapeXml(info.description)}</description>
    <publisher>${escapeXml(info.publisher)}</publisher>
    ${info.contributors ? `<contributors>${escapeXml(info.contributors)}</contributors>` : '<contributors />'}
    <date>${escapeXml(info.date)}</date>
    <type>Bible</type>
    <format>Zefania XML Bible Markup Language</format>
    <identifier>${escapeXml(info.identifier)}</identifier>
    <source>${escapeXml(info.source)}</source>
    <language>${escapeXml(info.language)}</language>
    <coverage>provide the Bible to the nations of the world</coverage>
    <rights>${escapeXml(info.rights)}</rights>
  </INFORMATION>
`;
  return { xml: header + body + '</XMLBIBLE>\n', verseCount, emptyCount };
}

module.exports = { BOOKS, DEUTEROCANON, bookForUsfm, parseUsfmBook, buildZefaniaXml };
