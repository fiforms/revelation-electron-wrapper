// plugins/credit_ccli/report.js  (renderer script for report.html: the "CCLI Usage Report" window)
// Filters the usage log (date range, minimum seconds, pre-service, window role), shows counts per
// song and each use, lets the user untick a use, and exports CSV. Talks to plugin.js via
// window.electronAPI.pluginTrigger('credit_ccli', ...): get-usage-report, set-usage-excluded,
// export-usage-csv, show-usage-log-file. All log data is rendered with textContent.

window.translationsources ||= [];
window.translationsources.push(new URL('./locales/translations.json', window.location.href).pathname);

function t(key) {
  return typeof window.tr === 'function' ? window.tr(key) : key;
}

const ROLE_LABELS = {
  local: () => t('Local'),
  'master-push': () => t('Pushed from here'),
  'virtual-peer': () => t('Virtual peer'),
  follower: () => t('Pushed to here')
};

const REASON_LABELS = {
  '': () => t('Counted'),
  excluded: () => t('Unticked'),
  'pre-service': () => t('Pre-service'),
  'too-short': () => t('Too short'),
  role: () => t('Role filtered out')
};

const fromDate = document.getElementById('fromDate');
const toDate = document.getElementById('toDate');
const minSeconds = document.getElementById('minSeconds');
const includePreService = document.getElementById('includePreService');
const rolesFieldset = document.getElementById('roles');
const statusEl = document.getElementById('status');
const summaryEl = document.getElementById('summary');
const songRows = document.getElementById('songRows');
const useRows = document.getElementById('useRows');
const currentModeEl = document.getElementById('currentMode');
const logStateEl = document.getElementById('logState');

const roleInputs = {};
for (const role of Object.keys(ROLE_LABELS)) {
  const label = document.createElement('label');
  label.className = 'inline';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = true;
  input.addEventListener('change', refresh);
  label.append(input, ` ${ROLE_LABELS[role]()}`);
  rolesFieldset.appendChild(label);
  roleInputs[role] = input;
}

function isoDate(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Default: the last six months (CCLI's reporting periods are six months long).
const today = new Date();
const sixMonthsAgo = new Date(today);
sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
fromDate.value = isoDate(sixMonthsAgo);
toDate.value = isoDate(today);

function filters() {
  return {
    from: fromDate.value,
    to: toDate.value,
    minSeconds: Number(minSeconds.value) || 0,
    includePreService: includePreService.checked,
    roles: Object.entries(roleInputs).filter(([, input]) => input.checked).map(([role]) => role)
  };
}

function cell(text, className = '') {
  const td = document.createElement('td');
  if (className) td.className = className;
  td.textContent = text == null ? '' : String(text);
  return td;
}

function formatWhen(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso || '') : date.toLocaleString();
}

function songLabel(item) {
  return item.song ? `${item.title} (#${item.song})` : item.title;
}

function renderSongs(report) {
  songRows.replaceChildren();
  if (!report.songs.length) {
    const tr = document.createElement('tr');
    const td = cell(t('No songs counted for these filters.'), 'empty');
    td.colSpan = 6;
    tr.appendChild(td);
    songRows.appendChild(tr);
  }
  for (const row of report.songs) {
    const tr = document.createElement('tr');
    const numberCell = cell(row.song);
    if (row.missingNumber) {
      const flag = document.createElement('span');
      flag.className = 'flag';
      flag.textContent = t('missing CCLI #');
      numberCell.appendChild(flag);
    }
    tr.append(
      numberCell,
      cell(row.title),
      cell([row.words, row.music && row.music !== row.words ? row.music : ''].filter(Boolean).join(' / ')),
      cell([row.year, row.copyright].filter(Boolean).join(' ')),
      cell(row.count, 'num'),
      cell(formatWhen(row.lastUsed).split(',')[0])
    );
    songRows.appendChild(tr);
  }
  summaryEl.textContent = `${report.totalCounted} ${t('uses of')} ${report.songs.length} ${t('songs counted.')}`;
}

function renderUses(report) {
  useRows.replaceChildren();
  if (!report.uses.length) {
    const tr = document.createElement('tr');
    const td = cell(t('Nothing logged in this date range.'), 'empty');
    td.colSpan = 10;
    tr.appendChild(td);
    useRows.appendChild(tr);
  }
  for (const use of report.uses) {
    const tr = document.createElement('tr');
    if (!use.counted) tr.className = 'not-counted';
    const toggleCell = document.createElement('td');
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = !use.excluded;
    toggle.title = t('Count this use');
    toggle.addEventListener('change', async () => {
      toggle.disabled = true;
      try {
        await window.electronAPI.pluginTrigger('credit_ccli', 'set-usage-excluded', { useId: use.useId, excluded: !toggle.checked });
        await refresh();
      } catch (err) {
        statusEl.textContent = `${t('Could not save:')} ${err.message}`;
        toggle.disabled = false;
      }
    });
    toggleCell.appendChild(toggle);
    tr.append(
      toggleCell,
      cell(formatWhen(use.at)),
      cell(songLabel(use)),
      cell(use.dwellSeconds, 'num'),
      cell(use.slidesShown, 'num'),
      cell([...use.roles.map((role) => (ROLE_LABELS[role] ? ROLE_LABELS[role]() : role)), ...use.screens].join(', ')),
      cell(use.pushedBy.join(', ')),
      cell(use.preService ? t('Pre-service') : t('Performance')),
      cell(use.presentations.join(', ')),
      cell((REASON_LABELS[use.reason] || (() => use.reason))())
    );
    useRows.appendChild(tr);
  }
}

async function refresh() {
  if (!window.electronAPI?.pluginTrigger) {
    statusEl.textContent = t('The CCLI usage report is only available in the desktop app.');
    return;
  }
  statusEl.textContent = t('Loading…');
  try {
    const result = await window.electronAPI.pluginTrigger('credit_ccli', 'get-usage-report', filters());
    if (!result?.report) throw new Error(t('No report returned.'));
    currentModeEl.textContent = result.mode === 'pre-service' ? t('Pre-service') : t('Performance');
    currentModeEl.className = `mode ${result.mode}`;
    logStateEl.textContent = result.logEnabled ? t('Logging is on') : t('Logging is off (Settings → Plugin Manager → credit_ccli)');
    renderSongs(result.report);
    renderUses(result.report);
    statusEl.textContent = '';
  } catch (err) {
    statusEl.textContent = `${t('Could not load the report:')} ${err.message}`;
  }
}

for (const input of [fromDate, toDate, minSeconds, includePreService]) {
  input.addEventListener('change', refresh);
}
document.getElementById('refreshButton').addEventListener('click', refresh);
document.getElementById('logFileButton').addEventListener('click', () => {
  window.electronAPI?.pluginTrigger('credit_ccli', 'show-usage-log-file', {});
});
document.getElementById('exportButton').addEventListener('click', async () => {
  try {
    const result = await window.electronAPI.pluginTrigger('credit_ccli', 'export-usage-csv', filters());
    if (result?.filePath) statusEl.textContent = `${t('Saved:')} ${result.filePath}`;
  } catch (err) {
    statusEl.textContent = `${t('Export failed:')} ${err.message}`;
  }
});

refresh();
