// plugins/credit_ccli/plugin.js  (main process)
// Declares config and exposes client.js. Hooks: priority 120, exposeToBrowser, configTemplate;
// register() adds a provider to AppContext.presentationUrlParamProviders so presentation windows
// get `?ccli=<licenseNumber>&ccliMode=<usageMode>`.
// Config keys: licenseNumber, streamingLicenseNumber, usageLogEnabled, usageMinSeconds, usageMode.
//
// CCLI usage log: every POLL_MS this polls the presentation window and the additional screens
// (lib/presentationWindow) with executeJavaScript for the snapshot usage-tracker.js keeps in the
// page, and records it with usage-log.js into <userData>/ccli-usage-log.jsonl. Polling (rather than
// the page sending IPC) is deliberate: peer-pushed pages and additional screens run with no preload.
// Each entry carries the window's role from lib/peerPushTracker.js and the CCLI mode
// (pre-service | performance, shown and switched from the presentation list badge in client.js).
// The builder's preview pane is never polled (it is not a presentation window).
// api{} (plugin-trigger): get-usage-mode, set-usage-mode, open-usage-report, get-usage-report,
//   set-usage-excluded, export-usage-csv, show-usage-log-file. The report window is
//   report.html/report.js. Files: writes the log file and a user-chosen CSV; no network.
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, shell } = require('electron');
const { presentationWindow } = require('../../lib/presentationWindow');
const { classifyPresentationUrl } = require('../../lib/peerPushTracker');
const { buildServerURL } = require('../../lib/serverUrl');
const {
  MODES,
  sanitizeSnapshot,
  createUsageRecorder,
  appendExclusion,
  readUsageLog,
  buildUsageReport,
  usageReportCsv
} = require('./usage-log');

const POLL_MS = 3000;
const SNAPSHOT_TIMEOUT_MS = 2000;
const LOG_FILE_NAME = 'ccli-usage-log.jsonl';

// Runs in the page. Looks in the window, then same-origin iframes (pip.html wraps the deck).
const SNAPSHOT_SCRIPT = `(() => {
  const pick = (w) => { try { const u = w && w.__revelationCcliUsage; return u ? u.snapshot() : null; } catch { return null; } };
  let s = pick(window);
  if (s) return s;
  for (const frame of document.querySelectorAll('iframe')) { s = pick(frame.contentWindow); if (s) return s; }
  return null;
})()`;

let AppCtx = null;
let recorder = null;
let pollTimer = null;
let reportWindow = null;
const pendingPolls = new Set();

function pluginConfig() {
  return AppCtx?.config?.pluginConfigs?.credit_ccli || {};
}

function usageLogEnabled() {
  const value = pluginConfig().usageLogEnabled;
  return !(value === false || value === 'false' || value === 0 || value === '0');
}

function currentMode() {
  const mode = String(pluginConfig().usageMode || '').trim();
  return MODES.includes(mode) ? mode : 'performance';
}

function minDwellMs() {
  const raw = pluginConfig().usageMinSeconds;
  const seconds = raw === undefined || raw === '' ? 20 : Number(raw);
  return Number.isFinite(seconds) ? Math.max(0, Math.min(600, seconds)) * 1000 : 20000;
}

function logFilePath() {
  return path.join(app.getPath('userData'), LOG_FILE_NAME);
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); })
  ]).finally(() => clearTimeout(timer));
}

function presentationWindowsToPoll() {
  const list = [];
  const main = presentationWindow.presWindow;
  if (main && !main.isDestroyed()) {
    list.push({ win: main, windowKey: `main:${main.id}`, kind: 'main', screenIndex: null, target: '' });
  }
  (presentationWindow.additionalScreenWindows || []).forEach((record, idx) => {
    const win = record?.win;
    if (!win || win.isDestroyed()) return;
    list.push({ win, windowKey: `additional:${win.id}`, kind: 'additional', screenIndex: idx, target: record.config?.target || '' });
  });
  return list;
}

async function pollWindow(entry) {
  if (pendingPolls.has(entry.windowKey)) return;
  pendingPolls.add(entry.windowKey);
  try {
    const url = entry.win.webContents.getURL();
    if (!/^https?:/i.test(url)) {
      recorder.forgetWindow(entry.windowKey);
      return;
    }
    const raw = await withTimeout(entry.win.webContents.executeJavaScript(SNAPSHOT_SCRIPT, false), SNAPSHOT_TIMEOUT_MS);
    const snapshot = sanitizeSnapshot(raw);
    if (!snapshot) {
      recorder.forgetWindow(entry.windowKey);
      return;
    }
    recorder.ingest(entry, snapshot, {
      mode: currentMode(),
      profile: AppCtx.config?.profile || 'Default',
      machineId: AppCtx.config?.mdnsInstanceId || '',
      machineName: AppCtx.config?.mdnsInstanceName || '',
      classification: classifyPresentationUrl(url),
      minDwellMs: minDwellMs()
    });
  } catch (err) {
    AppCtx?.error?.(`[credit_ccli] usage poll failed for ${entry.windowKey}: ${err.message}`);
  } finally {
    pendingPolls.delete(entry.windowKey);
  }
}

async function pollAll() {
  if (!recorder || !usageLogEnabled()) return;
  const windows = presentationWindowsToPoll();
  const live = new Set(windows.map((entry) => entry.windowKey));
  for (const key of recorder.windowKeys()) {
    if (!live.has(key)) recorder.forgetWindow(key);
  }
  await Promise.all(windows.map((entry) => pollWindow(entry)));
}

function startUsagePolling() {
  if (pollTimer) return;
  recorder = createUsageRecorder({ filePath: logFilePath() });
  pollTimer = setInterval(() => {
    pollAll().catch((err) => AppCtx?.error?.(`[credit_ccli] usage poll failed: ${err.message}`));
  }, POLL_MS);
  if (typeof pollTimer.unref === 'function') pollTimer.unref();
  app.on('before-quit', () => {
    try {
      recorder?.flushAll();
    } catch (err) {
      AppCtx?.error?.(`[credit_ccli] usage log flush failed: ${err.message}`);
    }
  });
}

function saveUsageMode(mode) {
  if (!MODES.includes(mode)) throw new Error(`Unknown CCLI mode: ${mode}`);
  AppCtx.config.pluginConfigs ||= {};
  AppCtx.config.pluginConfigs.credit_ccli ||= {};
  AppCtx.config.pluginConfigs.credit_ccli.usageMode = mode;
  if (creditCcliPlugin.config && typeof creditCcliPlugin.config === 'object') {
    creditCcliPlugin.config.usageMode = mode;
  }
  AppCtx.saveConfig(AppCtx.config);
  AppCtx.log(`[credit_ccli-plugin] CCLI mode set to ${mode}.`);
  return mode;
}

function openReportWindow() {
  if (reportWindow && !reportWindow.isDestroyed()) {
    reportWindow.focus();
    return;
  }
  reportWindow = new BrowserWindow({
    width: 1100,
    height: 780,
    webPreferences: { preload: AppCtx.preload }
  });
  reportWindow.setMenu(null);
  reportWindow.on('closed', () => { reportWindow = null; });
  const key = AppCtx.config.key;
  const baseURL = buildServerURL(AppCtx.hostURL, AppCtx.config.viteServerPort, AppCtx.config.httpsEnabled);
  reportWindow.loadURL(`${baseURL}/plugins_${key}/credit_ccli/report.html?key=${encodeURIComponent(key)}`);
}

function readFilters(data = {}) {
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  return {
    from: dateRe.test(String(data.from || '')) ? data.from : '',
    to: dateRe.test(String(data.to || '')) ? data.to : '',
    includePreService: data.includePreService === true,
    minSeconds: Math.max(0, Math.min(3600, Number(data.minSeconds) || 0)),
    roles: Array.isArray(data.roles) ? data.roles.map(String) : []
  };
}

function currentReport(data) {
  recorder?.flushAll();
  return buildUsageReport(readUsageLog(logFilePath()), readFilters(data));
}

const creditCcliPlugin = {
  clientHookJS: 'client.js',
  exposeToBrowser: true,
  priority: 120,
  configTemplate: [
    {
      name: 'licenseNumber',
      type: 'string',
      default: '',
      description: 'CCLI Church Copyright License Number'
    },
    {
      name: 'streamingLicenseNumber',
      type: 'string',
      default: '',
      description: 'CCLI Streaming License Number'
    },
    {
      name: 'usageLogEnabled',
      type: 'boolean',
      default: true,
      description: 'Log CCLI songs shown on this machine\'s presentation screens (for CCLI reporting)'
    },
    {
      name: 'usageMinSeconds',
      type: 'number',
      min: 0,
      max: 600,
      default: 20,
      description: 'Seconds a song must be on screen before it is logged (paging past a song does not log it)'
    },
    {
      name: 'usageMode',
      type: 'select',
      options: [
        { value: 'performance', label: 'Performance (counted in reports)' },
        { value: 'pre-service', label: 'Pre-service (left out of reports by default)' }
      ],
      default: 'performance',
      description: 'CCLI mode: pre-service entries are left out of usage reports by default (also switchable from the presentation list)'
    }
  ],

  register(AppContext) {
    AppCtx = AppContext;
    AppContext.presentationUrlParamProviders.set('credit_ccli', (config) => ({
      ccli: String(config?.pluginConfigs?.credit_ccli?.licenseNumber || '').trim(),
      ccliMode: (() => {
        const mode = String(config?.pluginConfigs?.credit_ccli?.usageMode || '').trim();
        return MODES.includes(mode) ? mode : 'performance';
      })()
    }));
    startUsagePolling();
    AppContext.log('[credit_ccli-plugin] Registered.');
  },

  api: {
    async 'get-usage-mode'() {
      return { mode: currentMode(), logEnabled: usageLogEnabled() };
    },
    async 'set-usage-mode'(_event, data = {}) {
      return { mode: saveUsageMode(String(data.mode || '').trim()) };
    },
    async 'open-usage-report'() {
      openReportWindow();
      return { success: true };
    },
    async 'get-usage-report'(_event, data = {}) {
      return {
        report: currentReport(data),
        mode: currentMode(),
        logEnabled: usageLogEnabled(),
        logFile: logFilePath()
      };
    },
    async 'set-usage-excluded'(_event, data = {}) {
      appendExclusion(logFilePath(), String(data.useId || ''), data.excluded === true);
      return { success: true };
    },
    async 'export-usage-csv'(event, data = {}) {
      const report = currentReport(data);
      const filters = readFilters(data);
      const suffix = [filters.from, filters.to].filter(Boolean).join('_to_') || 'all';
      const owner = BrowserWindow.fromWebContents(event.sender) || undefined;
      const result = await dialog.showSaveDialog(owner, {
        defaultPath: path.join(app.getPath('documents'), `ccli-usage-${suffix}.csv`),
        filters: [{ name: 'CSV', extensions: ['csv'] }]
      });
      if (result.canceled || !result.filePath) return { canceled: true };
      fs.writeFileSync(result.filePath, usageReportCsv(report), 'utf8');
      return { success: true, filePath: result.filePath };
    },
    async 'show-usage-log-file'() {
      const file = logFilePath();
      if (fs.existsSync(file)) shell.showItemInFolder(file);
      else shell.openPath(path.dirname(file));
      return { success: true };
    }
  }
};

module.exports = creditCcliPlugin;
