// plugins/credit_ccli/client.js  (browser)
// Hooks: init, preprocessMarkdown (from markdown-preprocessor.js: `:ccli:` tokens and
//   `:credits:` YAML blocks -> <cite class="attrib">), onBuilderSmartPaste (turns
//   copied SongSelect lyrics into slides), getListMenuItems/getPresentationMenuItems
//   (browser-only "Set Browser CCLI License", stored in localStorage
//   `revelation.credit_ccli.browserLicenseNumber`), getPresentationUrlParams (forwards the
//   license number as `?ccli=`), getMacroMenuItems (builder "Credits: ..." macro entries),
//   getBlockTools + onRichMacroEdit (Rich Builder: "CCLI Credits…" in the Animation menu and
//   the dialog for editing a `:credits:` card; both live in builder.js).
// CCLI usage log: on the 'presentations' page it installs usage-tracker.js (skipped in the builder
//   preview pane); on the presentation list (Electron) it shows the Pre-service / Performance mode
//   badge with the "CCLI usage report…" entry (plugin.js api: get/set-usage-mode, open-usage-report).
//   getPresentationUrlParams also forwards the mode as `?ccliMode=` so followers record it.
import { preprocessMarkdown } from './markdown-preprocessor.js';

const SONGSELECT_TERMS_LINE = /^For use solely with the SongSelect(?:®)? Terms of Use\.?\s+All rights reserved\.\s+www\.ccli\.com\s*$/i;
const SONGSELECT_LICENSE_LINE = /^CCLI License\s*#\s*([A-Za-z0-9-]+)\s*$/i;
const SONGSELECT_CCLI_SONG_LINE = /^CCLI Song\s*#\s*([0-9]+)\s*$/i;
const SONGSELECT_COPYRIGHT_LINE = /^©\s*([0-9]{4})\s+(.+)$/;
const BROWSER_CCLI_STORAGE_KEY = 'revelation.credit_ccli.browserLicenseNumber';

function readBrowserCcliNumber() {
  try {
    return String(window.localStorage?.getItem(BROWSER_CCLI_STORAGE_KEY) || '').trim();
  } catch (err) {
    console.warn('[credit_ccli] Failed to read browser CCLI number:', err);
    return '';
  }
}

function writeBrowserCcliNumber(value) {
  try {
    const normalized = String(value || '').trim();
    if (normalized) {
      window.localStorage?.setItem(BROWSER_CCLI_STORAGE_KEY, normalized);
    } else {
      window.localStorage?.removeItem(BROWSER_CCLI_STORAGE_KEY);
    }
    return true;
  } catch (err) {
    console.warn('[credit_ccli] Failed to persist browser CCLI number:', err);
    return false;
  }
}

function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function ensureBrowserCcliLink(openModal) {
  if (window.electronAPI) return;
  if (document.getElementById('credit-ccli-browser-link')) return;

  const optionsDropdown = document.getElementById('options-dropdown');
  if (!optionsDropdown) return;

  const wrapper = document.createElement('div');
  wrapper.id = 'credit-ccli-browser-link';
  wrapper.style.marginTop = '.5rem';
  wrapper.innerHTML = `
    <button
      type="button"
      style="width:100%;background:#5a3c0b;color:#fff;border:none;border-radius:4px;padding:.4rem .8rem;cursor:pointer;font-weight:600;"
    >
      ${escapeHTML(tr('Set Browser CCLI License'))}
    </button>
    <div id="credit-ccli-browser-current" style="margin-top:.35rem;font-size:.85rem;color:#d6d6d6;"></div>
  `;

  const button = wrapper.querySelector('button');
  const current = wrapper.querySelector('#credit-ccli-browser-current');
  const renderValue = () => {
    const value = readBrowserCcliNumber();
    current.textContent = value
      ? `${tr('Current CCLI')}: ${value}`
      : tr('No browser CCLI license saved.');
  };

  button.addEventListener('click', () => {
    openModal({
      afterSave: renderValue
    });
  });
  renderValue();
  optionsDropdown.appendChild(wrapper);
}

function openBrowserCcliModal({ afterSave = null, reloadOnSave = false } = {}) {
  const existing = document.getElementById('credit-ccli-modal-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'credit-ccli-modal-overlay';
  overlay.style.cssText = [
    'position:fixed',
    'inset:0',
    'background:rgba(0,0,0,0.62)',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'padding:24px',
    'z-index:2147483647'
  ].join(';');

  const currentValue = readBrowserCcliNumber();
  overlay.innerHTML = `
    <div role="dialog" aria-modal="true" aria-labelledby="credit-ccli-modal-title" style="width:min(92vw, 460px);background:#161616;color:#fff;border:1px solid #454545;border-radius:12px;box-shadow:0 18px 50px rgba(0,0,0,.45);padding:20px;">
      <div id="credit-ccli-modal-title" style="font:600 1.05rem/1.3 sans-serif;margin-bottom:10px;">${escapeHTML(tr('Set Browser CCLI License'))}</div>
      <p style="margin:0 0 12px 0;font:14px/1.45 sans-serif;color:#d0d0d0;">
        ${escapeHTML(tr('Use a browser-stored fallback when desktop settings are unavailable.'))}
      </p>
      <label for="credit-ccli-modal-input" style="display:block;font:13px/1.3 sans-serif;margin-bottom:6px;color:#e6e6e6;">${escapeHTML(tr('CCLI License Number'))}</label>
      <input id="credit-ccli-modal-input" type="text" value="${escapeHTML(currentValue)}" placeholder="${escapeHTML(tr('Enter CCLI license number'))}" style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid #555;background:#0d0d0d;color:#fff;font:14px/1.3 sans-serif;" />
      <div style="margin-top:8px;font:12px/1.35 sans-serif;color:#a8a8a8;">
        ${escapeHTML(tr('Saved in this browser only unless the URL already includes ?ccli=.'))}
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px;">
        <button type="button" id="credit-ccli-modal-clear" style="background:#3e2a2a;color:#fff;border:1px solid #6a4a4a;border-radius:8px;padding:9px 12px;cursor:pointer;">${escapeHTML(tr('Clear'))}</button>
        <button type="button" id="credit-ccli-modal-cancel" style="background:#242424;color:#fff;border:1px solid #555;border-radius:8px;padding:9px 12px;cursor:pointer;">${escapeHTML(tr('Cancel'))}</button>
        <button type="button" id="credit-ccli-modal-save" style="background:#0d6a2a;color:#fff;border:1px solid #15933c;border-radius:8px;padding:9px 14px;cursor:pointer;font-weight:600;">${escapeHTML(tr('Save'))}</button>
      </div>
    </div>
  `;

  const close = () => overlay.remove();
  const input = overlay.querySelector('#credit-ccli-modal-input');
  const clearBtn = overlay.querySelector('#credit-ccli-modal-clear');
  const cancelBtn = overlay.querySelector('#credit-ccli-modal-cancel');
  const saveBtn = overlay.querySelector('#credit-ccli-modal-save');

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  cancelBtn.addEventListener('click', close);
  clearBtn.addEventListener('click', () => {
    input.value = '';
    input.focus();
  });
  saveBtn.addEventListener('click', () => {
    const ok = writeBrowserCcliNumber(input.value);
    if (!ok) {
      window.alert(tr('Unable to save the browser CCLI license in local storage.'));
      return;
    }
    close();
    if (typeof afterSave === 'function') afterSave(String(input.value || '').trim());
    if (reloadOnSave) {
      window.location.reload();
      return;
    }
    if (typeof window.showToast === 'function') {
      window.showToast(tr('Browser CCLI license updated.'));
    }
  });

  document.body.appendChild(overlay);
  input.focus();
  input.select();
}

// --- CCLI usage mode badge (presentation list, Electron only) ---------------------------
// Pre-service / Performance. Every usage-log entry records the mode, and the usage report
// leaves out pre-service entries by default. Stored in the plugin config (per profile) by
// plugin.js 'set-usage-mode'.
const USAGE_MODES = ['pre-service', 'performance'];
let currentUsageMode = '';

function usageModeLabel(mode) {
  return mode === 'pre-service' ? tr('Pre-service') : tr('Performance');
}

function renderUsageModeBadge(badge) {
  const mode = currentUsageMode || 'performance';
  const preService = mode === 'pre-service';
  badge.querySelector('.ccli-mode-value').textContent = usageModeLabel(mode);
  badge.style.background = preService ? '#6b4a00' : '#0d5a26';
  badge.style.borderColor = preService ? '#d79b00' : '#1f9c48';
  badge.title = preService
    ? tr('Songs shown now are logged as pre-service and left out of CCLI reports by default. Click to change.')
    : tr('Songs shown now are logged for CCLI reporting. Click to change.');
}

function closeUsageModeMenu() {
  document.getElementById('credit-ccli-mode-menu')?.remove();
}

function openUsageModeMenu(badge) {
  if (document.getElementById('credit-ccli-mode-menu')) {
    closeUsageModeMenu();
    return;
  }
  const rect = badge.getBoundingClientRect();
  const menu = document.createElement('div');
  menu.id = 'credit-ccli-mode-menu';
  menu.style.cssText = `position:fixed;top:${Math.round(rect.bottom + 6)}px;right:${Math.round(window.innerWidth - rect.right)}px;`
    + 'z-index:1001;background:#111;border:1px solid #555;border-radius:8px;padding:.5rem;min-width:220px;'
    + 'box-shadow:0 4px 12px rgba(0,0,0,0.4);font:14px/1.3 sans-serif;color:#fff;';

  const addButton = (label, onClick, { active = null } = {}) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = active === null ? label : (active ? '● ' : '○ ') + label;
    button.style.cssText = 'display:block;width:100%;text-align:left;background:none;color:#fff;border:none;'
      + 'padding:.4rem .5rem;cursor:pointer;border-radius:4px;font:inherit;';
    button.addEventListener('mouseenter', () => { button.style.background = '#2a2a2a'; });
    button.addEventListener('mouseleave', () => { button.style.background = 'none'; });
    button.addEventListener('click', onClick);
    menu.appendChild(button);
    return button;
  };

  for (const mode of USAGE_MODES) {
    addButton(usageModeLabel(mode), async () => {
      closeUsageModeMenu();
      try {
        const result = await window.electronAPI.pluginTrigger('credit_ccli', 'set-usage-mode', { mode });
        currentUsageMode = result?.mode || mode;
        renderUsageModeBadge(badge);
      } catch (err) {
        window.alert(`${tr('Could not change the CCLI mode:')} ${err.message}`);
      }
    }, { active: (currentUsageMode || 'performance') === mode });
  }
  const separator = document.createElement('hr');
  separator.style.cssText = 'border:0;border-top:1px solid #444;margin:.4rem 0;';
  menu.appendChild(separator);
  addButton(tr('CCLI usage report…'), () => {
    closeUsageModeMenu();
    window.electronAPI.pluginTrigger('credit_ccli', 'open-usage-report', {}).catch((err) => {
      window.alert(`${tr('Could not open the CCLI usage report:')} ${err.message}`);
    });
  });

  document.body.appendChild(menu);
  setTimeout(() => {
    document.addEventListener('click', function onOutside(event) {
      if (menu.contains(event.target) || badge.contains(event.target)) return;
      closeUsageModeMenu();
      document.removeEventListener('click', onOutside);
    });
  }, 0);
}

async function ensureUsageModeBadge() {
  if (!window.electronAPI?.pluginTrigger) return;
  if (document.getElementById('credit-ccli-mode-badge')) return;
  let state = null;
  try {
    state = await window.electronAPI.pluginTrigger('credit_ccli', 'get-usage-mode', {});
  } catch (err) {
    console.warn('[credit_ccli] Failed to read CCLI usage mode:', err);
    return;
  }
  if (!state || state.logEnabled === false) return;
  currentUsageMode = state.mode || 'performance';

  const badge = document.createElement('button');
  badge.type = 'button';
  badge.id = 'credit-ccli-mode-badge';
  badge.style.cssText = 'position:fixed;top:1rem;right:7.5rem;z-index:1000;color:#fff;border:1px solid;'
    + 'border-radius:999px;padding:.35rem .8rem;cursor:pointer;font:600 13px/1.2 sans-serif;';
  badge.innerHTML = `<span class="ccli-mode-label"></span>: <span class="ccli-mode-value"></span>`;
  badge.querySelector('.ccli-mode-label').textContent = tr('CCLI');
  badge.addEventListener('click', (event) => {
    event.stopPropagation();
    openUsageModeMenu(badge);
  });
  renderUsageModeBadge(badge);
  document.body.appendChild(badge);
  // The mode can also change in Settings or another window.
  window.addEventListener('focus', async () => {
    try {
      const latest = await window.electronAPI.pluginTrigger('credit_ccli', 'get-usage-mode', {});
      if (latest?.mode) {
        currentUsageMode = latest.mode;
        renderUsageModeBadge(badge);
      }
      badge.style.display = latest?.logEnabled === false ? 'none' : '';
    } catch {
      // keep the last known mode
    }
  });
}

function normalizeLines(text = '') {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[\t ]+$/g, ''));
}

function toSectionTitle(raw = '') {
  const source = String(raw || '').trim();
  if (!source) return '';
  return source
    .replace(/\s+/g, ' ')
    .replace(/^(verse|chorus|bridge|pre-chorus|ending|tag|refrain|intro|outro)\b/i, (match) => {
      const lowered = match.toLowerCase();
      return lowered.charAt(0).toUpperCase() + lowered.slice(1);
    });
}

function looksLikeSectionHeading(line = '') {
  return /^(verse|chorus|bridge|pre-chorus|ending|tag|refrain|intro|outro)\b/i.test(String(line || '').trim());
}

function parseSongSelectSpecialPaste(clipboardText = '') {
  const lines = normalizeLines(clipboardText);
  if (!lines.length) return null;

  const nonEmptyLineIndexes = lines
    .map((line, index) => ({ line: String(line || '').trim(), index }))
    .filter(({ line }) => line.length > 0);
  if (nonEmptyLineIndexes.length < 2) return null;

  const finalLine = nonEmptyLineIndexes[nonEmptyLineIndexes.length - 1];
  const penultimateLine = nonEmptyLineIndexes[nonEmptyLineIndexes.length - 2];
  if (!SONGSELECT_TERMS_LINE.test(penultimateLine.line)) return null;
  if (!SONGSELECT_LICENSE_LINE.test(finalLine.line)) return null;
  const lastTermsIndex = penultimateLine.index;

  const contentLines = lines.slice(0, lastTermsIndex).map((line) => String(line || '').trimEnd());
  while (contentLines.length && !contentLines[contentLines.length - 1].trim()) {
    contentLines.pop();
  }
  if (!contentLines.length) return null;

  const title = String(contentLines[0] || '').trim();
  if (!title) return null;

  const creditsMeta = {
    words: '',
    year: '',
    copyright: '',
    cclisong: ''
  };

  let metaStart = contentLines.length;
  for (let i = contentLines.length - 1; i >= 0; i -= 1) {
    const line = String(contentLines[i] || '').trim();
    if (!line) {
      if (metaStart < contentLines.length) {
        break;
      }
      continue;
    }

    const songMatch = line.match(SONGSELECT_CCLI_SONG_LINE);
    if (songMatch) {
      creditsMeta.cclisong = songMatch[1];
      metaStart = i;
      continue;
    }

    const copyrightMatch = line.match(SONGSELECT_COPYRIGHT_LINE);
    if (copyrightMatch) {
      creditsMeta.year = copyrightMatch[1];
      creditsMeta.copyright = copyrightMatch[2].trim();
      metaStart = i;
      continue;
    }

    if (!creditsMeta.words) {
      creditsMeta.words = line;
      metaStart = i;
      continue;
    }

    break;
  }

  const lyricLines = contentLines.slice(1, metaStart).map((line) => line.trim());
  while (lyricLines.length && !lyricLines[0]) lyricLines.shift();
  while (lyricLines.length && !lyricLines[lyricLines.length - 1]) lyricLines.pop();
  if (!lyricLines.length) return null;

  const sections = [];
  let current = null;

  const pushCurrent = () => {
    if (!current) return;
    const filteredLines = current.lines
      .map((line) => line.trim())
      .filter(Boolean);
    if (!filteredLines.length) {
      current = null;
      return;
    }
    sections.push({ title: current.title, lines: filteredLines });
    current = null;
  };

  lyricLines.forEach((line) => {
    if (!line) return;
    if (looksLikeSectionHeading(line)) {
      pushCurrent();
      current = { title: toSectionTitle(line), lines: [] };
      return;
    }
    if (!current) {
      current = { title: '', lines: [] };
    }
    current.lines.push(line);
  });
  pushCurrent();

  if (!sections.length) return null;

  return {
    title,
    credits: creditsMeta,
    sections
  };
}

function renderSongSelectSmartPaste(song = null) {
  if (!song || !song.title || !Array.isArray(song.sections) || !song.sections.length) {
    return '';
  }

  const out = [];
  out.push(`## ${song.title}`);
  out.push(':credits:');
  if (song.credits.words) out.push(`  words: ${song.credits.words}`);
  if (song.credits.year) out.push(`  year: ${song.credits.year}`);
  if (song.credits.copyright) out.push(`  copyright: ${song.credits.copyright}`);
  if (song.credits.cclisong) out.push(`  cclisong: ${song.credits.cclisong}`);
  out.push('  license: ccli');

  song.sections.forEach((section) => {
    out.push('');
    out.push('---');
    out.push('');
    if (section.title) {
      out.push(`_${section.title}_  `);
    }
    out.push(...section.lines.map((line) => `${line}  `));
  });

  out.push('');
  out.push('---');
  out.push('');
  out.push(`*${song.title}*  `);
  out.push(':credits:');
  if (song.credits.words) out.push(`  words: ${song.credits.words}`);
  if (song.credits.year) out.push(`  year: ${song.credits.year}`);
  if (song.credits.copyright) out.push(`  copyright: ${song.credits.copyright}`);
  if (song.credits.cclisong) out.push(`  cclisong: ${song.credits.cclisong}`);
  out.push('  license: ccli');

  return out.join('\n').trim();
}

window.RevelationPlugins.credit_ccli = {
  name: 'credit_ccli',
  context: null,
  preprocessMarkdown,

  init(context) {
    this.context = context;
    // Register the plugin's Spanish catalog (all pages: slide credit text is translated too).
    if (context?.baseURL) {
      window.translationsources ||= [];
      window.translationsources.push(`${context.baseURL}/locales/translations.json`);
      if (typeof window.loadTranslations === 'function') {
        Promise.resolve(window.loadTranslations()).catch((err) => {
          console.warn('[credit_ccli] failed to load plugin translations:', err);
        });
      }
    }
    const page = String(context?.page || '').trim().toLowerCase();
    if (page === 'presentationlist') {
      ensureBrowserCcliLink((options) => openBrowserCcliModal(options));
      ensureUsageModeBadge();
    }
    if (page === 'presentations') {
      import('./usage-tracker.js')
        .then((mod) => mod.installUsageTracker(window))
        .catch((err) => console.warn('[credit_ccli] usage tracker unavailable:', err));
    }
  },

  // Host hook: extra presentation URL params (see revelation/js/plugin-url-params.js).
  // ccliMode tells a follower which mode the pushing machine was in (recorded as sourceMode).
  getPresentationUrlParams({ appConfig } = {}) {
    const cfg = appConfig?.pluginConfigs?.credit_ccli || {};
    const mode = currentUsageMode || cfg.usageMode || 'performance';
    return {
      ccli: String(cfg.licenseNumber || '').trim(),
      ccliMode: USAGE_MODES.includes(mode) ? mode : 'performance'
    };
  },

  // Host hook: builder macro menu entries (http_admin/builder/media.js).
  getMacroMenuItems() {
    return [
      {
        label: tr('Credits: CCLI'),
        macro: '\n:credits:\n  words:\n  music:\n  year:\n  copyright:\n  cclisong:\n  license: ccli\n'
      },
      {
        label: tr('Credits: Other'),
        macro: '\n:credits:\n  words:\n  music:\n  year:\n  license: public\n  source:\n  sourceurl:\n'
      }
    ];
  },

  // Rich Builder Animation menu, "Plugin Blocks" section (getBlockTools hook).
  getBlockTools() {
    if (String(this.context?.page || '').trim().toLowerCase() !== 'builder') return [];
    return [
      {
        label: tr('CCLI Credits…'),
        onSelect: async (ctx) => {
          const mod = await import('./builder.js');
          return mod.insertCreditsBlock(ctx);
        }
      }
    ];
  },

  // Rich Builder: clicking a `:credits:` card opens the credits dialog.
  async onRichMacroEdit(payload) {
    if (payload?.tag !== ':credits:') return false;
    const mod = await import('./builder.js');
    return mod.editCreditsCard(payload);
  },

  onBuilderSmartPaste(payload = {}) {
    const song = parseSongSelectSpecialPaste(payload.clipboardText || '');
    if (!song) {
      return { continueDefault: true };
    }
    const transformed = renderSongSelectSmartPaste(song);
    if (!transformed) {
      return { continueDefault: true };
    }
    return {
      text: transformed,
      continueDefault: false
    };
  },

  getListMenuItems() {
    if (window.electronAPI) return [];
    return [
      {
        label: '🎵 ' + tr('Set Browser CCLI License'),
        action: () => openBrowserCcliModal()
      }
    ];
  },

  getPresentationMenuItems() {
    if (window.electronAPI) return [];
    return [
      {
        label: '🎵 ' + tr('Set Browser CCLI License'),
        action: () => openBrowserCcliModal({ reloadOnSave: true })
      }
    ];
  }
};
