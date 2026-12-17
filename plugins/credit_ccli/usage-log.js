// plugins/credit_ccli/usage-log.js  (main process, plain Node; no Electron imports so it is testable)
// The CCLI usage log: an append-only JSONL file of songs shown on this machine's presentation
// windows, and the report built from it.
//
// Line types (all carry v:1):
//   {type:'show', recordId, useId, ...}  one window showing one song in one page load. Written when
//       first seen, then rewritten (same recordId, a new line; the last line wins) when it leaves the
//       screen or every FLUSH_MS while it changes.
//   {type:'exclude', useId, excluded}    the report's per-use tick box; the last line wins.
// A "use" (useId) groups every window on this machine that showed the same song with no gap longer
// than gapMs: main screen + virtual peers + notes views of one singing count once.
// A song is not recorded at all until it has been on screen for context.minDwellMs (plugin setting
// usageMinSeconds, default 20), so paging through songs logs only the one you stay on.
// Callers: plugin.js (createUsageRecorder, readUsageLog, buildUsageReport, usageReportCsv,
// appendExclusion). Input from pages is untrusted (it can come from another machine's client.js):
// sanitizeSnapshot() caps every field and timestamps come from this process's clock.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LOG_VERSION = 1;
const DEFAULT_GAP_MS = 10 * 60 * 1000;
const FLUSH_MS = 30 * 1000;
const MAX_SONGS_PER_SNAPSHOT = 200;
const ROLES = ['local', 'master-push', 'virtual-peer', 'follower'];
const MODES = ['pre-service', 'performance'];

function cleanText(value, max = 200) {
  return String(value ?? '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanInt(value, max) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, max);
}

function cleanMode(value) {
  const mode = cleanText(value, 20).toLowerCase();
  return MODES.includes(mode) ? mode : '';
}

// Validates a page snapshot (usage-tracker.js snapshot()). Returns null when unusable.
function sanitizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== 1) return null;
  const sessionId = cleanText(raw.sessionId, 80);
  if (!sessionId) return null;
  const page = raw.page && typeof raw.page === 'object' ? raw.page : {};
  const songs = [];
  for (const song of Array.isArray(raw.songs) ? raw.songs.slice(0, MAX_SONGS_PER_SNAPSHOT) : []) {
    if (!song || typeof song !== 'object') continue;
    const number = /^\d{1,10}$/.test(String(song.song || '')) ? String(song.song) : '';
    const title = cleanText(song.title);
    const key = number ? `ccli:${number}` : `title:${title.toLowerCase()}`;
    if (!number && !title) continue;
    songs.push({
      key,
      song: number,
      title,
      words: cleanText(song.words),
      music: cleanText(song.music),
      copyright: cleanText(song.copyright),
      year: cleanText(song.year, 20),
      dwellMs: cleanInt(song.dwellMs, 24 * 3600 * 1000),
      slidesShown: cleanInt(song.slidesShown, 10000)
    });
  }
  const currentKey = cleanText(raw.currentKey, 220);
  return {
    sessionId,
    currentKey: songs.some((s) => s.key === currentKey) ? currentKey : '',
    page: {
      title: cleanText(page.title),
      path: cleanText(page.path, 300),
      md: cleanText(page.md),
      variant: cleanText(page.variant, 40),
      sourceMode: cleanMode(page.sourceMode)
    },
    songs
  };
}

function newId() {
  return crypto.randomUUID();
}

// Records page snapshots into the log file. `append(line)` defaults to fs.appendFileSync.
function createUsageRecorder({ filePath, now = () => Date.now(), gapMs = DEFAULT_GAP_MS, flushMs = FLUSH_MS, append } = {}) {
  const records = new Map();   // windowKey|sessionId|songKey -> state
  const uses = new Map();      // songKey -> { useId, lastSeenAt }
  const write = append || ((line) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(line)}\n`, 'utf8');
  });

  function lineFor(state) {
    return {
      v: LOG_VERSION,
      type: 'show',
      recordId: state.recordId,
      useId: state.useId,
      at: new Date(state.firstSeenAt).toISOString(),
      lastAt: new Date(state.lastSeenAt).toISOString(),
      ...state.fields,
      dwellSeconds: Math.round(state.dwellMs / 1000),
      slidesShown: state.slidesShown
    };
  }

  function flush(state) {
    write(lineFor(state));
    state.dirty = false;
    state.lastWrittenAt = now();
  }

  // windowInfo: { windowKey, kind, screenIndex, target }.
  // context: { mode, profile, machineId, machineName, classification: { role, pushedBy }, minDwellMs }.
  function ingest(windowInfo, snapshot, context = {}) {
    if (!snapshot) return;
    const at = now();
    const minDwellMs = Math.max(0, Number(context.minDwellMs) || 0);
    const classification = context.classification || { role: 'local', pushedBy: null };
    for (const song of snapshot.songs) {
      const recordKey = `${windowInfo.windowKey}|${snapshot.sessionId}|${song.key}`;
      const showing = snapshot.currentKey === song.key;
      let state = records.get(recordKey);
      // Paging past a song does not log it: wait until it has been on screen for minDwellMs.
      if (!state && song.dwellMs < minDwellMs) continue;
      if (!state) {
        const use = uses.get(song.key);
        const useId = use && at - use.lastSeenAt <= gapMs ? use.useId : newId();
        state = {
          recordKey,
          windowKey: windowInfo.windowKey,
          recordId: newId(),
          useId,
          firstSeenAt: at - song.dwellMs,
          lastSeenAt: at,
          dwellMs: song.dwellMs,
          slidesShown: song.slidesShown,
          showing,
          dirty: true,
          lastWrittenAt: 0,
          fields: {
            song: song.song,
            missingNumber: !song.song,
            title: song.title,
            words: song.words,
            music: song.music,
            copyright: song.copyright,
            year: song.year,
            mode: cleanMode(context.mode) || 'performance',
            sourceMode: snapshot.page.sourceMode,
            role: classification.role,
            pushedBy: classification.pushedBy || null,
            screen: { kind: windowInfo.kind, index: windowInfo.screenIndex ?? null, target: windowInfo.target || '', variant: snapshot.page.variant },
            presentation: { title: snapshot.page.title, path: snapshot.page.path, md: snapshot.page.md },
            machine: { id: cleanText(context.machineId, 40), name: cleanText(context.machineName, 120) },
            profile: cleanText(context.profile, 80)
          }
        };
        records.set(recordKey, state);
        flush(state);
      } else {
        const wasShowing = state.showing;
        if (song.dwellMs !== state.dwellMs || song.slidesShown !== state.slidesShown) state.dirty = true;
        state.dwellMs = Math.max(state.dwellMs, song.dwellMs);
        state.slidesShown = Math.max(state.slidesShown, song.slidesShown);
        state.showing = showing;
        // A push can start after the song was first seen locally: keep the more specific role.
        if (state.fields.role === 'local' && classification.role !== 'local') {
          state.fields.role = classification.role;
          state.fields.pushedBy = classification.pushedBy || null;
          state.dirty = true;
        }
        if (showing) state.lastSeenAt = at;
        if (state.dirty && ((wasShowing && !showing) || at - state.lastWrittenAt >= flushMs)) flush(state);
      }
      if (showing) state.lastSeenAt = at;
      const use = uses.get(song.key);
      if (!use || use.useId !== state.useId || use.lastSeenAt < state.lastSeenAt) {
        uses.set(song.key, { useId: state.useId, lastSeenAt: state.lastSeenAt });
      }
    }
    // Records of an earlier page load in the same window are finished.
    for (const state of records.values()) {
      if (state.windowKey === windowInfo.windowKey && !state.recordKey.startsWith(`${windowInfo.windowKey}|${snapshot.sessionId}|`)) {
        if (state.dirty) flush(state);
        records.delete(state.recordKey);
      }
    }
  }

  // The window closed or navigated away from a presentation.
  function forgetWindow(windowKey) {
    for (const state of [...records.values()]) {
      if (state.windowKey !== windowKey) continue;
      if (state.dirty) flush(state);
      records.delete(state.recordKey);
    }
  }

  function flushAll() {
    for (const state of records.values()) {
      if (state.dirty) flush(state);
    }
  }

  return { ingest, forgetWindow, flushAll, windowKeys: () => new Set([...records.values()].map((s) => s.windowKey)) };
}

function appendExclusion(filePath, useId, excluded, now = () => Date.now()) {
  const id = cleanText(useId, 80);
  if (!id) throw new Error('useId is required.');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify({ v: LOG_VERSION, type: 'exclude', useId: id, excluded: !!excluded, at: new Date(now()).toISOString() })}\n`, 'utf8');
}

// Reads the log, keeping the last line per recordId. Bad lines are skipped.
function readUsageLog(filePath) {
  const records = new Map();
  const excluded = new Map();
  let text = '';
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { records: [], excluded: new Set() };
    throw err;
  }
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let line;
    try {
      line = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!line || line.v !== LOG_VERSION) continue;
    if (line.type === 'show' && line.recordId && line.useId) records.set(line.recordId, line);
    else if (line.type === 'exclude' && line.useId) excluded.set(line.useId, !!line.excluded);
  }
  return {
    records: [...records.values()],
    excluded: new Set([...excluded].filter(([, value]) => value).map(([id]) => id))
  };
}

function dayStart(dateText) {
  const t = Date.parse(`${dateText}T00:00:00`);
  return Number.isFinite(t) ? t : null;
}

// filters: { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD', includePreService, minSeconds, roles: [] }
function buildUsageReport(log, filters = {}) {
  const from = filters.from ? dayStart(filters.from) : null;
  const toStart = filters.to ? dayStart(filters.to) : null;
  const to = toStart === null ? null : toStart + 24 * 3600 * 1000;
  const minSeconds = Math.max(0, Number(filters.minSeconds) || 0);
  const roles = Array.isArray(filters.roles) && filters.roles.length ? new Set(filters.roles) : new Set(ROLES);
  const includePreService = filters.includePreService === true;

  const byUse = new Map();
  for (const record of log.records) {
    let use = byUse.get(record.useId);
    if (!use) {
      use = {
        useId: record.useId,
        at: record.at,
        lastAt: record.lastAt,
        song: record.song || '',
        missingNumber: !record.song,
        title: record.title || '',
        words: record.words || '',
        music: record.music || '',
        copyright: record.copyright || '',
        year: record.year || '',
        dwellSeconds: 0,
        slidesShown: 0,
        roles: new Set(),
        modes: new Set(),
        pushedBy: new Set(),
        screens: new Set(),
        presentations: new Set()
      };
      byUse.set(record.useId, use);
    }
    if (record.at < use.at) use.at = record.at;
    if (record.lastAt > use.lastAt) use.lastAt = record.lastAt;
    use.dwellSeconds = Math.max(use.dwellSeconds, Number(record.dwellSeconds) || 0);
    use.slidesShown = Math.max(use.slidesShown, Number(record.slidesShown) || 0);
    if (record.role) use.roles.add(record.role);
    if (record.mode) use.modes.add(record.mode);
    if (record.sourceMode) use.modes.add(record.sourceMode);
    if (record.pushedBy?.name || record.pushedBy?.id) use.pushedBy.add(record.pushedBy.name || record.pushedBy.id);
    if (record.screen?.kind) use.screens.add(record.screen.variant ? `${record.screen.kind} (${record.screen.variant})` : record.screen.kind);
    if (record.presentation?.title || record.presentation?.path) use.presentations.add(record.presentation.title || record.presentation.path);
  }

  const uses = [];
  for (const use of byUse.values()) {
    const t = Date.parse(use.at);
    if (from !== null && t < from) continue;
    if (to !== null && t >= to) continue;
    const preService = use.modes.has('pre-service');
    let reason = '';
    if (log.excluded.has(use.useId)) reason = 'excluded';
    else if (preService && !includePreService) reason = 'pre-service';
    else if (use.dwellSeconds < minSeconds) reason = 'too-short';
    else if (![...use.roles].some((role) => roles.has(role))) reason = 'role';
    uses.push({
      ...use,
      preService,
      roles: [...use.roles],
      modes: [...use.modes],
      pushedBy: [...use.pushedBy],
      screens: [...use.screens],
      presentations: [...use.presentations],
      excluded: log.excluded.has(use.useId),
      counted: !reason,
      reason
    });
  }
  uses.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  const songs = new Map();
  for (const use of uses) {
    if (!use.counted) continue;
    const key = use.song ? `ccli:${use.song}` : `title:${use.title.toLowerCase()}`;
    let row = songs.get(key);
    if (!row) {
      row = { song: use.song, missingNumber: use.missingNumber, title: use.title, words: use.words, music: use.music, copyright: use.copyright, year: use.year, count: 0, lastUsed: use.at };
      songs.set(key, row);
    }
    row.count += 1;
    if (use.at > row.lastUsed) row.lastUsed = use.at;
  }
  const songRows = [...songs.values()].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
  return { uses, songs: songRows, totalCounted: songRows.reduce((sum, row) => sum + row.count, 0) };
}

function csvCell(value) {
  let text = String(value ?? '');
  // Spreadsheet formula injection: song data is user-entered.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function usageReportCsv(report) {
  const rows = [['CCLI Song Number', 'Title', 'Words', 'Music', 'Copyright', 'Year', 'Times Used', 'Last Used']];
  for (const row of report.songs) {
    rows.push([row.song || '(missing)', row.title, row.words, row.music, row.copyright, row.year, row.count, String(row.lastUsed || '').slice(0, 10)]);
  }
  return `${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

module.exports = {
  ROLES,
  MODES,
  DEFAULT_GAP_MS,
  sanitizeSnapshot,
  createUsageRecorder,
  appendExclusion,
  readUsageLog,
  buildUsageReport,
  usageReportCsv
};
