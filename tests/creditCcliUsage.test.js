// plugins/credit_ccli CCLI usage log: song markers in the credits markup, the page tracker,
// the main-process recorder/report (usage-log.js) and lib/peerPushTracker.js role classification.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const { pathToFileURL } = require('url');

const pluginDir = path.join(__dirname, '..', 'plugins', 'credit_ccli');
const importPlugin = (file) => import(pathToFileURL(path.join(pluginDir, file)).href);
const usageLog = require('../plugins/credit_ccli/usage-log');
const peerPush = require('../lib/peerPushTracker');

globalThis.tr ||= (s) => s;

function tempLog() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccli-usage-'));
  return path.join(dir, 'log.jsonl');
}

function snapshot(sessionId, songs, currentKey = '', page = {}) {
  return { v: 1, sessionId, currentKey, page, songs };
}

function song(number, extra = {}) {
  return { key: `ccli:${number}`, song: String(number), title: `Song ${number}`, dwellMs: 0, slidesShown: 1, ...extra };
}

test('credits cite carries escaped data-ccli-* markers for ccli songs only', async () => {
  const { preprocessMarkdown } = await importPlugin('markdown-preprocessor.js');
  const ctx = { parseYAML: yaml.load, appConfig: { pluginConfigs: { credit_ccli: { licenseNumber: '999' } } } };
  const out = preprocessMarkdown(':credits:\n  title: \'A "B" <C>: D\'\n  words: W\n  cclisong: 72439\n  license: ccli\n', ctx);
  assert.match(out, /data-ccli-license="ccli"/);
  assert.match(out, /data-ccli-song="72439"/);
  assert.match(out, /data-ccli-title="A &quot;B&quot; &lt;C&gt;&#58; D"/);
  const missing = preprocessMarkdown(':credits:\n  words: W\n  license: ccli\n', ctx);
  assert.match(missing, /data-ccli-license="ccli"/);
  assert.doesNotMatch(missing, /data-ccli-song/);
  const pd = preprocessMarkdown(':credits:\n  words: W\n  license: public\n', ctx);
  assert.doesNotMatch(pd, /data-ccli-/);
});

test('assignSongsToSlides: a marker opens a song, a repeat marker for the same song closes it', async () => {
  const { assignSongsToSlides } = await importPlugin('usage-tracker.js');
  const a = { key: 'ccli:1' };
  const b = { key: 'ccli:2' };
  const keys = assignSongsToSlides([null, a, null, null, a, null, b, null]).map((s) => s?.key || null);
  assert.deepStrictEqual(keys, [null, 'ccli:1', 'ccli:1', 'ccli:1', 'ccli:1', null, 'ccli:2', 'ccli:2']);
  // Two markers on consecutive slides (title + first verse) do not close the song.
  assert.deepStrictEqual(assignSongsToSlides([a, a, null]).map((s) => s?.key || null), ['ccli:1', 'ccli:1', 'ccli:1']);
});

test('usage tracker accumulates dwell and distinct slides per song', async () => {
  const { createUsageTracker } = await importPlugin('usage-tracker.js');
  let clock = 1000;
  const tracker = createUsageTracker({ now: () => clock, sessionId: 's1' });
  tracker.setSlides([{ key: 'ccli:5', song: '5', title: 'Five' }, null, null]);
  tracker.showSlide(0);
  clock += 4000;
  tracker.showSlide(1);
  clock += 6000;
  let snap = tracker.snapshot();
  assert.strictEqual(snap.currentKey, 'ccli:5');
  assert.strictEqual(snap.songs[0].dwellMs, 10000);
  assert.strictEqual(snap.songs[0].slidesShown, 2);
  tracker.showSlide(1);
  clock += 1000;
  snap = tracker.snapshot();
  assert.strictEqual(snap.songs[0].slidesShown, 2);
  assert.strictEqual(snap.songs[0].dwellMs, 11000);
});

test('sanitizeSnapshot rejects junk and caps fields', () => {
  assert.strictEqual(usageLog.sanitizeSnapshot(null), null);
  assert.strictEqual(usageLog.sanitizeSnapshot({ v: 2, sessionId: 'x' }), null);
  assert.strictEqual(usageLog.sanitizeSnapshot({ v: 1 }), null);
  const clean = usageLog.sanitizeSnapshot(snapshot('s', [
    { song: '12; DROP', title: 'x'.repeat(500), dwellMs: -5, slidesShown: 'lots' },
    { song: '', title: '' },
    song(7, { dwellMs: 1e15 })
  ], 'ccli:nope', { sourceMode: 'weird' }));
  assert.strictEqual(clean.songs.length, 2);
  assert.strictEqual(clean.songs[0].song, '');
  assert.strictEqual(clean.songs[0].title.length, 200);
  assert.strictEqual(clean.songs[0].dwellMs, 0);
  assert.strictEqual(clean.songs[1].dwellMs, 24 * 3600 * 1000);
  assert.strictEqual(clean.currentKey, '');
  assert.strictEqual(clean.page.sourceMode, '');
});

test('recorder merges windows showing the same song into one use, and splits after the gap', () => {
  const lines = [];
  let clock = Date.parse('2026-12-13T10:00:00Z');
  const rec = usageLog.createUsageRecorder({ now: () => clock, append: (line) => lines.push(line) });
  const ctx = { mode: 'performance', classification: { role: 'local' } };
  const main = { windowKey: 'main:1', kind: 'main' };
  const extra = { windowKey: 'additional:2', kind: 'additional', screenIndex: 0 };
  rec.ingest(main, usageLog.sanitizeSnapshot(snapshot('a', [song(1)], 'ccli:1')), ctx);
  clock += 3000;
  rec.ingest(extra, usageLog.sanitizeSnapshot(snapshot('b', [song(1)], 'ccli:1')), ctx);
  assert.strictEqual(lines.length, 2);
  assert.strictEqual(lines[0].useId, lines[1].useId);
  assert.notStrictEqual(lines[0].recordId, lines[1].recordId);

  // Leaving the song flushes the final dwell.
  clock += 3000;
  rec.ingest(main, usageLog.sanitizeSnapshot(snapshot('a', [song(1, { dwellMs: 6000, slidesShown: 3 })], '')), ctx);
  assert.strictEqual(lines.at(-1).dwellSeconds, 6);
  assert.strictEqual(lines.at(-1).slidesShown, 3);

  // Same song again well after the gap, in a new page load: a new use.
  clock += usageLog.DEFAULT_GAP_MS + 60000;
  rec.ingest(main, usageLog.sanitizeSnapshot(snapshot('c', [song(1)], 'ccli:1')), ctx);
  assert.notStrictEqual(lines.at(-1).useId, lines[0].useId);
});

test('recorder upgrades a local record once the presentation is pushed', () => {
  const lines = [];
  let clock = 0;
  const rec = usageLog.createUsageRecorder({ now: () => clock, append: (line) => lines.push(line), flushMs: 1000 });
  const win = { windowKey: 'main:1', kind: 'main' };
  rec.ingest(win, usageLog.sanitizeSnapshot(snapshot('a', [song(3)], 'ccli:3')), { classification: { role: 'local' } });
  clock += 5000;
  rec.ingest(win, usageLog.sanitizeSnapshot(snapshot('a', [song(3)], 'ccli:3')), { classification: { role: 'master-push' } });
  assert.strictEqual(lines.at(-1).role, 'master-push');
});

test('report: counts uses per song, applies pre-service/min-seconds/role/date filters and exclusions', () => {
  const file = tempLog();
  let clock = Date.parse('2026-12-13T15:00:00Z');
  const rec = usageLog.createUsageRecorder({ filePath: file, now: () => clock, flushMs: 0 });
  const show = (key, sessionId, s, ctx, page) => rec.ingest({ windowKey: key, kind: 'main' }, usageLog.sanitizeSnapshot(snapshot(sessionId, [s], s.key, page)), ctx);
  show('w1', 'a', song(1, { dwellMs: 120000 }), { mode: 'performance', classification: { role: 'follower', pushedBy: { id: 'm1', name: 'Laptop' } } });
  clock += 3600 * 1000;
  show('w1', 'b', song(1, { dwellMs: 90000 }), { mode: 'performance', classification: { role: 'local' } });
  clock += 3600 * 1000;
  show('w1', 'c', song(2, { dwellMs: 5000 }), { mode: 'performance', classification: { role: 'local' } });
  clock += 3600 * 1000;
  // Follower in performance mode, but the pushing master was in pre-service.
  show('w1', 'd', song(3, { dwellMs: 200000 }), { mode: 'performance', classification: { role: 'follower' } }, { sourceMode: 'pre-service' });
  rec.flushAll();

  let report = usageLog.buildUsageReport(usageLog.readUsageLog(file), { minSeconds: 30 });
  assert.deepStrictEqual(report.songs.map((r) => [r.song, r.count]), [['1', 2]]);
  assert.strictEqual(report.uses.find((u) => u.song === '2').reason, 'too-short');
  assert.strictEqual(report.uses.find((u) => u.song === '3').reason, 'pre-service');
  assert.deepStrictEqual(report.uses.find((u) => u.song === '1' && u.roles.includes('follower')).pushedBy, ['Laptop']);

  report = usageLog.buildUsageReport(usageLog.readUsageLog(file), { minSeconds: 30, includePreService: true, roles: ['follower'] });
  assert.deepStrictEqual(report.songs.map((r) => [r.song, r.count]).sort(), [['1', 1], ['3', 1]]);

  const firstUse = report.uses.find((u) => u.song === '3').useId;
  usageLog.appendExclusion(file, firstUse, true);
  report = usageLog.buildUsageReport(usageLog.readUsageLog(file), { includePreService: true });
  assert.strictEqual(report.uses.find((u) => u.song === '3').reason, 'excluded');
  usageLog.appendExclusion(file, firstUse, false);
  report = usageLog.buildUsageReport(usageLog.readUsageLog(file), { includePreService: true });
  assert.strictEqual(report.uses.find((u) => u.song === '3').counted, true);

  report = usageLog.buildUsageReport(usageLog.readUsageLog(file), { from: '2026-12-14' });
  assert.strictEqual(report.uses.length, 0);
});

test('readUsageLog skips bad lines; CSV quotes and guards formula-like cells', () => {
  const file = tempLog();
  fs.writeFileSync(file, 'not json\n{"v":9,"type":"show"}\n\n');
  assert.deepStrictEqual(usageLog.readUsageLog(file).records, []);
  assert.deepStrictEqual(usageLog.readUsageLog(file + '.missing').records, []);
  const csv = usageLog.usageReportCsv({ songs: [{ song: '', title: '=HYPERLINK("x")', words: 'A, B', music: '', copyright: '', year: '', count: 2, lastUsed: '2026-12-13T10:00:00.000Z' }] });
  const lines = csv.trim().split('\r\n');
  assert.strictEqual(lines[0], 'CCLI Song Number,Title,Words,Music,Copyright,Year,Times Used,Last Used');
  assert.strictEqual(lines[1], '(missing),"\'=HYPERLINK(""x"")","A, B",,,,2,2026-12-13');
});

test('peerPushTracker classifies follower, master-push, virtual-peer and local windows', () => {
  peerPush.resetPeerPushTracker();
  const local = 'http://localhost:8000/presentations_k/song/index.html?p=presentation.md';
  assert.strictEqual(peerPush.classifyPresentationUrl(local).role, 'local');

  peerPush.noteOutgoingPush({ url: 'http://192.168.1.5:8000/presentations_k/song/index.html?p=presentation.md&remoteMultiplexId=abc' });
  assert.strictEqual(peerPush.classifyPresentationUrl(local).role, 'master-push');
  assert.strictEqual(peerPush.classifyPresentationUrl(`${local}&remoteMultiplexId=abc`).role, 'virtual-peer');
  peerPush.clearOutgoingPush();
  assert.strictEqual(peerPush.classifyPresentationUrl(local).role, 'local');

  peerPush.noteIncomingPush({ masterId: 'm1', masterName: 'Laptop', url: 'http://10.0.0.2:8000/presentations_x/a/index.html?p=a.md&remoteMultiplexId=zzz' });
  const pip = `http://localhost:8000/pip.html?src=${encodeURIComponent('http://10.0.0.2:8000/presentations_x/a/index.html?p=a.md&remoteMultiplexId=zzz')}`;
  const result = peerPush.classifyPresentationUrl(pip);
  assert.strictEqual(result.role, 'follower');
  assert.deepStrictEqual(result.pushedBy, { id: 'm1', name: 'Laptop' });
  peerPush.resetPeerPushTracker();
});

test('recorder skips songs paged past before minDwellMs, logging only the one stayed on', () => {
  const lines = [];
  let clock = Date.parse('2026-12-13T10:00:00Z');
  const rec = usageLog.createUsageRecorder({ now: () => clock, append: (line) => lines.push(line) });
  const win = { windowKey: 'main:1', kind: 'main' };
  const ctx = { classification: { role: 'local' }, minDwellMs: 20000 };
  // Song 1 for 9 s, then song 2 for 6 s, then song 3 stays.
  rec.ingest(win, usageLog.sanitizeSnapshot(snapshot('a', [song(1, { dwellMs: 9000 })], 'ccli:1')), ctx);
  clock += 15000;
  rec.ingest(win, usageLog.sanitizeSnapshot(snapshot('a', [song(1, { dwellMs: 9000 }), song(2, { dwellMs: 6000 })], 'ccli:2')), ctx);
  clock += 3000;
  rec.ingest(win, usageLog.sanitizeSnapshot(snapshot('a', [song(1, { dwellMs: 9000 }), song(2, { dwellMs: 6000 }), song(3, { dwellMs: 3000 })], 'ccli:3')), ctx);
  assert.strictEqual(lines.length, 0);
  clock += 18000;
  rec.ingest(win, usageLog.sanitizeSnapshot(snapshot('a', [song(1, { dwellMs: 9000 }), song(2, { dwellMs: 6000 }), song(3, { dwellMs: 21000 })], 'ccli:3')), ctx);
  assert.deepStrictEqual(lines.map((line) => line.song), ['3']);
  // The logged start time is when the song went on screen, not when it crossed the threshold.
  assert.strictEqual(lines[0].at, new Date(clock - 21000).toISOString());
  rec.forgetWindow('main:1');
  assert.ok(lines.every((line) => line.song === '3'));
});
