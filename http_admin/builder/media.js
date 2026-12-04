/*
 * Media/tint/audio/format menus and insert helpers.
 *
 * Sections:
 * - Media/audio selection
 * - Media menu rendering
 * - Audio/format/tint menus
 * - Menu open/close handlers
 * - Storage handlers
 *
 * Media is chosen in the Insert Media lightbox (media-insert.js). Its result, and the answer of a
 * plugin media window (getMediaCreators, e.g. virtualbiblesnapshots) that arrives as a
 * localStorage[returnKey] `storage` event (handleAddMediaStorage), both go through
 * insertPickedMedia(), which adds a library item's alias to the front matter and inserts the
 * markdown (`![](media:tag)` etc., see markdown.js buildMediaMarkdown / buildFileMarkdown).
 */
import { customTransitionNames } from '/js/transitions.js';
import {
  trFormat,
  slug,
  mdFile,
  pendingAddMedia,
  prunePendingReturns,
  topEditorEl,
  editorEl,
  state
} from './context.js';
import {
  buildMediaMarkdown,
  buildFileMarkdown,
  getYaml,
  parseFrontMatterText,
  stringifyFrontMatter
} from './markdown.js';
import {
  applyInsertToEditor,
  applyBackgroundInsertToEditor,
  applyAudioMacroToTopEditor,
  applyAudioMacroToBodyEditor,
  applyMacroInsertToTopEditor,
  applyMacroInsertToBodyEditor
} from './editor-actions.js';
import { renderTintMenu } from './tint.js';
import { markDirty } from './app-state.js';
import { schedulePreviewUpdate } from './preview.js';
import { openMediaInsertDialog } from './media-insert.js';


let activeMediaMenu = null;
let activeMediaButton = null;
let activeAudioMenu = null;
let activeAudioButton = null;
let activeFormatMenu = null;
let activeFormatButton = null;
let activeTintMenu = null;
let activeTintButton = null;
let activeTransitionDialog = null;

// --- Media/audio selection ---
// Ask the desktop app to pick an audio file (copied into the presentation); returns its relative path.
async function selectAudioFile() {
  if (!window.electronAPI?.mediaImport) {
    window.alert(tr('Audio selection is only available in the desktop app.'));
    return null;
  }
  if (!slug || !mdFile) {
    window.alert(tr('Missing presentation metadata.'));
    return null;
  }
  try {
    const result = await window.electronAPI.mediaImport.selectFile({ slug, mdFile, kind: 'audio' });
    if (!result?.success) {
      if (!result?.canceled && result?.error) {
        window.alert(trFormat('Audio selection failed: {message}', { message: result.error }));
      }
      return null;
    }
    return result.relPath || result.filename || null;
  } catch (err) {
    console.error(err);
    window.alert(trFormat('Audio selection failed: {message}', { message: err.message }));
    return null;
  }
}

// Add or update a media entry in the YAML front matter.
function addMediaToFrontmatter(tag, item) {
  const yaml = getYaml();
  if (!yaml) {
    window.alert(tr('Media insert requires YAML support.'));
    return false;
  }
  const normalized = tag.toLowerCase();
  if (!/^[a-z0-9_]+$/.test(normalized)) {
    window.alert(tr('Media tag must use lowercase letters, numbers, and underscores only.'));
    return false;
  }
  const data = parseFrontMatterText(state.frontmatter);
  if (data === null) {
    window.alert(tr('Failed to parse front matter. Please fix it before inserting media.'));
    return false;
  }
  if (!data.media) data.media = {};
  const existing = data.media[normalized];
  if (existing && existing.filename && existing.filename !== item.filename) {
    window.alert(trFormat('Media tag "{tag}" already exists.', { tag: normalized }));
    return false;
  }
  const entry = {
    filename: item.filename || '',
    title: item.title || '',
    mediatype: item.mediatype || '',
    description: item.description || '',
    attribution: item.attribution || '',
    license: item.license || '',
    url_origin: item.url_origin || '',
    url_library: item.url_library || '',
    url_direct: item.url_direct || ''
  };
  if (item.large_variant && item.large_variant.filename) {
    entry.large_variant = {
      filename: item.large_variant.filename || '',
      original_filename: item.large_variant.original_filename || '',
      url_direct: item.large_variant.url_direct || ''
    };
  }
  data.media[normalized] = entry;
  state.frontmatter = stringifyFrontMatter(data);
  markDirty();
  schedulePreviewUpdate();
  return true;
}

// Open the Insert Media lightbox (media-insert.js). insertTarget: 'top' | 'body'.
function openAddMediaDialog(insertTarget, tagTypeOverride = null) {
  if (!window.electronAPI?.mediaImport) {
    window.alert(tr('Media insert is only available in the desktop app.'));
    return;
  }
  if (!slug || !mdFile) {
    window.alert(tr('Missing presentation metadata.'));
    return;
  }
  openMediaInsertDialog(insertTarget, tagTypeOverride);
}

// Remember a plugin media window's returnKey so its localStorage answer is inserted at insertTarget.
function createMediaReturnKey(insertTarget) {
  const returnKey = `media:builder:${slug}:${mdFile}:${Date.now()}`;
  prunePendingReturns(pendingAddMedia);
  pendingAddMedia.set(returnKey, { insertTarget, createdAt: Date.now() });
  localStorage.removeItem(returnKey);
  return returnKey;
}

// --- Media menu rendering ---
// Return sorted linked media entries from front matter.
function getLinkedMediaEntries() {
  const data = parseFrontMatterText(state.frontmatter);
  if (!data) return null;
  const media = data.media;
  if (!media || typeof media !== 'object') return [];
  return Object.entries(media)
    .filter(([tag]) => typeof tag === 'string' && tag.trim() !== '')
    .map(([tag, item]) => ({
      tag,
      mediatype: String(item?.mediatype || '').trim().toLowerCase()
    }))
    .sort((a, b) => a.tag.localeCompare(b.tag));
}

function getLinkedAudioEntries() {
  const linked = getLinkedMediaEntries();
  if (!Array.isArray(linked)) return linked;
  return linked.filter((entry) => entry.mediatype === 'audio');
}

async function getProjectImages() {
  if (!window.electronAPI?.listPresentationImages) return null;
  if (!slug) return null;
  try {
    const images = await window.electronAPI.listPresentationImages(slug);
    return Array.isArray(images) ? images : [];
  } catch (err) {
    console.warn('Failed to load project images:', err);
    return [];
  }
}

// Paint menu items ({label, onClick, disabled}) into a dropdown element.
function paintMenuItems(menuEl, items) {
  menuEl.innerHTML = '';
  items.forEach(({ label, onClick, disabled }) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'builder-dropdown-item';
    item.textContent = label;
    if (disabled) {
      item.classList.add('is-disabled');
      item.disabled = true;
    } else {
      item.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        onClick(event);
      });
    }
    menuEl.appendChild(item);
  });
}

// Render a dropdown list of media tags for insertion.
async function renderMediaMenu(menuEl, insertTarget) {
  if (!menuEl) return;
  if (window.electronAPI?.listPresentationImages && slug) {
    paintMenuItems(menuEl, [{ label: tr('Loading project images…'), disabled: true }]);
  }
  paintMenuItems(menuEl, await collectMediaItems(insertTarget));
}

// Items for the background-media menu: linked media from the front matter and
// the project's images. Shared by the text-side menu and the rich editor's
// Insert menu (window.RevelationInsert).
async function collectMediaItems(insertTarget) {
  const items = [];
  const isVideoFile = (filename = '') => /\.(webm|mp4|mov|m4v)$/i.test(String(filename));
  const addItem = (label, onClick, disabled = false) => items.push({ label, onClick, disabled });

  const hasYaml = !!getYaml();
  let tags = [];
  let tagsError = null;
  if (!hasYaml) {
    tagsError = 'no-yaml';
  } else {
    const linked = getLinkedMediaEntries();
    if (linked === null) {
      tagsError = 'invalid';
    } else {
      tags = linked;
    }
  }

  let projectImages = null;
  if (window.electronAPI?.listPresentationImages && slug) {
    projectImages = await getProjectImages();
  }

  if (insertTarget === 'body') {
    addItem(tr('Add non-looping background video…'), () => {
      closeMediaMenu();
      openAddMediaDialog('body', 'backgroundnoloop');
    });
  }

  if (tagsError === 'no-yaml') {
    addItem(tr('YAML support unavailable.'), null, true);
  } else if (tagsError === 'invalid') {
    addItem(tr('Invalid front matter.'), null, true);
  } else if (tags.length) {
    addItem(tr('Linked Media'), null, true);
    tags.forEach((entry) => {
      addItem(entry.tag, () => {
        closeMediaMenu();
        const tagType = insertTarget === 'top' ? 'backgroundsticky' : 'background';
        const snippet = buildMediaMarkdown(tagType, entry.tag);
        if (!snippet) return;
        if (insertTarget === 'top') {
          applyBackgroundInsertToEditor(topEditorEl, 'top', snippet);
        } else {
          applyBackgroundInsertToEditor(editorEl, 'body', snippet);
        }
      });
      if (insertTarget === 'body' && entry.mediatype === 'video') {
        addItem(`${entry.tag} (${tr('non-looping background')})`, () => {
          closeMediaMenu();
          const snippet = buildMediaMarkdown('backgroundnoloop', entry.tag);
          if (!snippet) return;
          applyBackgroundInsertToEditor(editorEl, 'body', snippet);
        });
      }
    });
  } else {
    addItem(tr('No linked media in front matter.'), null, true);
  }

  if (projectImages !== null) {
    if (projectImages.length) {
      addItem(tr('Project Images'), null, true);
      projectImages.forEach((item) => {
        addItem(item.filename, () => {
          closeMediaMenu();
          const tagType = insertTarget === 'top' ? 'backgroundsticky' : 'background';
          const encoded = encodeURIComponent(item.filename);
          const snippet = buildFileMarkdown(tagType, encoded, item.attribution, item.ai);
          if (!snippet) return;
          const useBackgroundInsert = snippet.trim().startsWith('![background');
          if (insertTarget === 'top') {
            if (useBackgroundInsert) {
              applyBackgroundInsertToEditor(topEditorEl, 'top', snippet);
            } else {
              applyInsertToEditor(topEditorEl, 'top', snippet);
            }
          } else if (useBackgroundInsert) {
            applyBackgroundInsertToEditor(editorEl, 'body', snippet);
          } else {
            applyInsertToEditor(editorEl, 'body', snippet);
          }
        });
        if (insertTarget === 'body' && isVideoFile(item.filename)) {
          addItem(`${item.filename} (${tr('non-looping background')})`, () => {
            closeMediaMenu();
            const encoded = encodeURIComponent(item.filename);
            const snippet = buildFileMarkdown('backgroundnoloop', encoded, item.attribution, item.ai);
            if (!snippet) return;
            applyBackgroundInsertToEditor(editorEl, 'body', snippet);
          });
        }
      });
    } else {
      addItem(tr('No project images found.'), null, true);
    }
  }
  return items;
}

// --- Audio/format/tint menus ---
function buildAudioMacro(command, src, insertTarget) {
  if (insertTarget === 'top') {
    if (command === 'stop') return '{{audio:stop}}';
    if (command === 'play') return `{{audio:play:${src}}}`;
    if (command === 'playloop') return `{{audio:playloop:${src}}}`;
    return '';
  }
  if (command === 'stop') return ':audio:stop:';
  if (command === 'play') return `:audio:play:${src}:`;
  if (command === 'playloop') return `:audio:playloop:${src}:`;
  return '';
}

function applyAudioMacroForTarget(macro, insertTarget) {
  if (!macro) return;
  if (insertTarget === 'top') {
    applyAudioMacroToTopEditor(macro);
  } else {
    applyAudioMacroToBodyEditor(macro);
  }
}

// Render audio action menu (play/loop/stop).
function renderAudioMenu(menuEl, insertTarget) {
  if (!menuEl) return;
  paintMenuItems(menuEl, collectAudioItems(insertTarget));
}

function collectAudioItems(insertTarget) {
  const items = [];
  const addItem = (label, onClick, disabled = false) => items.push({ label, onClick, disabled });

  const hasYaml = !!getYaml();
  let audioTags = [];
  let tagsError = null;
  if (!hasYaml) {
    tagsError = 'no-yaml';
  } else {
    const linked = getLinkedAudioEntries();
    if (linked === null) {
      tagsError = 'invalid';
    } else {
      audioTags = linked;
    }
  }

  if (tagsError === 'no-yaml') {
    addItem(tr('YAML support unavailable.'), null, true);
  } else if (tagsError === 'invalid') {
    addItem(tr('Invalid front matter.'), null, true);
  } else if (audioTags.length) {
    addItem(tr('Linked Audio'), null, true);
    audioTags.forEach((entry) => {
      const src = `media:${entry.tag}`;
      addItem(`${entry.tag} (${tr('play')})`, () => {
        closeAudioMenu();
        applyAudioMacroForTarget(buildAudioMacro('play', src, insertTarget), insertTarget);
      });
      addItem(`${entry.tag} (${tr('loop')})`, () => {
        closeAudioMenu();
        applyAudioMacroForTarget(buildAudioMacro('playloop', src, insertTarget), insertTarget);
      });
    });
  } else {
    addItem(tr('No linked audio in front matter.'), null, true);
  }

  const fileDisabled = !window.electronAPI?.mediaImport;
  addItem(tr('Local Audio Files'), null, true);
  addItem(tr('Play audio…'), async () => {
    closeAudioMenu();
    const src = await selectAudioFile();
    if (!src) return;
    applyAudioMacroForTarget(buildAudioMacro('play', src, insertTarget), insertTarget);
  }, fileDisabled);
  addItem(tr('Loop audio…'), async () => {
    closeAudioMenu();
    const src = await selectAudioFile();
    if (!src) return;
    applyAudioMacroForTarget(buildAudioMacro('playloop', src, insertTarget), insertTarget);
  }, fileDisabled);
  addItem(tr('Stop audio'), () => {
    closeAudioMenu();
    applyAudioMacroForTarget(buildAudioMacro('stop', '', insertTarget), insertTarget);
  });
  return items;
}

const formatMenuItems = [
  { label: 'Light Background', key: 'lightbg' },
  { label: 'Dark Background', key: 'darkbg' },
  { label: 'Light Text', key: 'lighttext' },
  { label: 'Dark Text', key: 'darktext' },
  { label: 'Shift Right', key: 'shiftright' },
  { label: 'Shift Left', key: 'shiftleft' },
  { label: 'Lower Third', key: 'lowerthird' },
  { label: 'Upper Third', key: 'upperthird' },
  { label: 'Info Slide', key: 'info' },
  { label: 'Info Slide Full', key: 'infofull' },
  { label: 'Image Caption', key: 'caption:' }
];

function buildFormatMacro(key, insertTarget) {
  return insertTarget === 'top' ? `{{${key}}}` : `:${key}:`;
}

function buildAnimateMacro(insertTarget, mode = '') {
  const suffix = mode ? `:${mode}` : '';
  return insertTarget === 'top' ? `{{animate${suffix}}}` : `:animate${suffix}:`;
}

function buildAutoslideMacro(insertTarget, ms) {
  if (!ms) return '';
  return insertTarget === 'top' ? `{{autoslide:${ms}}}` : `:autoslide:${ms}:`;
}

function buildTransitionMacro(insertTarget, mode, inTransition, outTransition) {
  const inValue = (inTransition || '').trim();
  const outValue = (outTransition || '').trim();
  const normalizedMode = (mode || 'in+out').trim().toLowerCase();
  let transitionValue = '';

  if (normalizedMode === 'in') {
    transitionValue = inValue ? `${inValue}-in` : '';
  } else if (normalizedMode === 'out') {
    transitionValue = outValue ? `${outValue}-out` : '';
  } else if (inValue && outValue) {
    transitionValue = inValue === outValue ? inValue : `${inValue}-in ${outValue}-out`;
  }

  if (!transitionValue) {
    return '';
  }

  return insertTarget === 'top'
    ? `{{transition:${transitionValue}}}`
    : `:transition:${transitionValue}:`;
}

function closeTransitionDialog() {
  if (!activeTransitionDialog) return;
  activeTransitionDialog.remove();
  activeTransitionDialog = null;
}

function openTransitionDialog(insertTarget) {
  closeTransitionDialog();

  const transitionOptions = ['fade', 'slide', 'convex', 'concave', 'zoom', ...customTransitionNames(), 'linear', 'default', 'none'];

  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'builder-transition-lightbox';
    const modal = document.createElement('div');
    modal.className = 'builder-transition-dialog';

    const title = document.createElement('h3');
    title.textContent = tr('Transition');
    modal.appendChild(title);

    const modeRow = document.createElement('label');
    modeRow.className = 'builder-transition-row';
    modeRow.textContent = tr('Mode');
    const modeSelect = document.createElement('select');
    modeSelect.innerHTML = [
      `<option value="in+out">${tr('in+out')}</option>`,
      `<option value="in">${tr('in')}</option>`,
      `<option value="out">${tr('out')}</option>`
    ].join('');
    modeRow.appendChild(modeSelect);
    modal.appendChild(modeRow);

    const inRow = document.createElement('label');
    inRow.className = 'builder-transition-row';
    inRow.textContent = tr('In transition');
    const inSelect = document.createElement('select');
    transitionOptions.forEach((name) => inSelect.add(new Option(name, name)));
    inRow.appendChild(inSelect);
    modal.appendChild(inRow);

    const outRow = document.createElement('label');
    outRow.className = 'builder-transition-row';
    outRow.textContent = tr('Out transition');
    const outSelect = document.createElement('select');
    transitionOptions.forEach((name) => outSelect.add(new Option(name, name)));
    outRow.appendChild(outSelect);
    modal.appendChild(outRow);

    const preview = document.createElement('div');
    preview.className = 'builder-transition-preview';
    modal.appendChild(preview);

    const actions = document.createElement('div');
    actions.className = 'builder-transition-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'panel-button';
    cancelBtn.textContent = tr('Cancel');
    const insertBtn = document.createElement('button');
    insertBtn.type = 'button';
    insertBtn.className = 'panel-button';
    insertBtn.textContent = tr('Insert');
    actions.appendChild(cancelBtn);
    actions.appendChild(insertBtn);
    modal.appendChild(actions);

    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    activeTransitionDialog = overlay;

    const updatePreview = () => {
      const macro = buildTransitionMacro(insertTarget, modeSelect.value, inSelect.value, outSelect.value);
      const mode = modeSelect.value;
      inSelect.disabled = mode === 'out';
      outSelect.disabled = mode === 'in';
      preview.textContent = macro || tr('Invalid transition selection');
      insertBtn.disabled = !macro;
    };

    const cleanup = () => {
      document.removeEventListener('keydown', onKeydown);
      closeTransitionDialog();
    };

    const finish = (macro) => {
      cleanup();
      resolve(macro);
    };

    const onKeydown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish('');
      }
    };

    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) {
        finish('');
      }
    });
    cancelBtn.addEventListener('click', () => finish(''));
    insertBtn.addEventListener('click', () => {
      const macro = buildTransitionMacro(insertTarget, modeSelect.value, inSelect.value, outSelect.value);
      finish(macro);
    });
    modeSelect.addEventListener('change', updatePreview);
    inSelect.addEventListener('change', updatePreview);
    outSelect.addEventListener('change', updatePreview);
    document.addEventListener('keydown', onKeydown);

    updatePreview();
    modeSelect.focus();
  });
}

// Plugin entries for the macro menu (getMacroMenuItems hook): [{ label, macro }].
// Only offered for the body editor (not the top/inherited-macro editor).
function listPluginMacroItems() {
  const items = [];
  Object.entries(window.RevelationPlugins || {})
    .map(([name, plugin]) => ({ name, plugin, priority: plugin?.priority ?? 999 }))
    .sort((a, b) => a.priority - b.priority)
    .forEach(({ name, plugin }) => {
      if (typeof plugin?.getMacroMenuItems !== 'function') return;
      try {
        (plugin.getMacroMenuItems({ slug, mdFile }) || []).forEach((item) => {
          if (typeof item?.label === 'string' && item.label && typeof item.macro === 'string') items.push(item);
        });
      } catch (err) {
        console.error(`[builder] getMacroMenuItems failed for plugin '${name}':`, err);
      }
    });
  return items;
}

// Render macro menu (light/dark/thirds/clear for top).
function renderFormatMenu(menuEl, insertTarget) {
  if (!menuEl) return;
  menuEl.innerHTML = '';
  const applyMacro = (macro) => {
    if (!macro) return;
    if (insertTarget === 'top') {
      applyMacroInsertToTopEditor(macro);
    } else {
      applyMacroInsertToBodyEditor(macro);
    }
  };
  const addItem = (label, onClick) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'builder-dropdown-item';
    item.textContent = label;
    item.addEventListener('click', () => {
      closeFormatMenu();
      onClick();
    });
    menuEl.appendChild(item);
  };

  if (insertTarget === 'top') {
    addItem(tr('Clear Inherited Macros'), () => applyMacro('{{}}'));
  }
  formatMenuItems.forEach((item) => {
    addItem(tr(item.label), () => applyMacro(buildFormatMacro(item.key, insertTarget)));
  });
  if (insertTarget !== 'top') {
    listPluginMacroItems().forEach((item) => addItem(item.label, () => applyMacro(item.macro)));
    addItem(tr('Countdown (5:00)'), () => applyMacro(':countdown:from:5:00:'));
  }
  addItem(tr('Transition…'), async () => {
    const macro = await openTransitionDialog(insertTarget);
    applyMacro(macro);
  });
  addItem(tr('Auto Animate'), () => applyMacro(buildAnimateMacro(insertTarget)));
  addItem(tr('Auto Animate Restart'), () => applyMacro(buildAnimateMacro(insertTarget, 'restart')));
  addItem(tr('Auto Slide (ms)'), () => applyMacro(buildAutoslideMacro(insertTarget, '1000')));
}

// Tint menu rendering moved to tint.js.

// --- Menu open/close handlers ---
// Open a media tag menu and register outside/escape handlers.
function openMediaMenu(menuEl, buttonEl, insertTarget) {
  if (!menuEl || !buttonEl) return;
  closeMediaMenu();
  renderMediaMenu(menuEl, insertTarget);
  menuEl.hidden = false;
  buttonEl.classList.add('is-active');
  activeMediaMenu = menuEl;
  activeMediaButton = buttonEl;
  document.addEventListener('click', handleMediaOutsideClick);
  document.addEventListener('keydown', handleMediaKeydown);
}

// Close the active media tag menu.
function closeMediaMenu() {
  if (!activeMediaMenu || !activeMediaButton) return;
  activeMediaMenu.hidden = true;
  activeMediaButton.classList.remove('is-active');
  document.removeEventListener('click', handleMediaOutsideClick);
  document.removeEventListener('keydown', handleMediaKeydown);
  activeMediaMenu = null;
  activeMediaButton = null;
}

// Close media menu on outside click.
function handleMediaOutsideClick(event) {
  if (!activeMediaMenu || !activeMediaButton) return;
  if (activeMediaMenu.contains(event.target) || activeMediaButton.contains(event.target)) return;
  closeMediaMenu();
}

// Close media menu on Escape key.
function handleMediaKeydown(event) {
  if (event.key === 'Escape') {
    closeMediaMenu();
  }
}

// Open audio menu and register outside/escape handlers.
function openAudioMenu(menuEl, buttonEl, insertTarget) {
  if (!menuEl || !buttonEl) return;
  closeAudioMenu();
  renderAudioMenu(menuEl, insertTarget);
  menuEl.hidden = false;
  buttonEl.classList.add('is-active');
  activeAudioMenu = menuEl;
  activeAudioButton = buttonEl;
  document.addEventListener('click', handleAudioOutsideClick);
  document.addEventListener('keydown', handleAudioKeydown);
}

// Close the active audio menu.
function closeAudioMenu() {
  if (!activeAudioMenu || !activeAudioButton) return;
  activeAudioMenu.hidden = true;
  activeAudioButton.classList.remove('is-active');
  document.removeEventListener('click', handleAudioOutsideClick);
  document.removeEventListener('keydown', handleAudioKeydown);
  activeAudioMenu = null;
  activeAudioButton = null;
}

// Close audio menu on outside click.
function handleAudioOutsideClick(event) {
  if (!activeAudioMenu || !activeAudioButton) return;
  if (activeAudioMenu.contains(event.target) || activeAudioButton.contains(event.target)) return;
  closeAudioMenu();
}

// Close audio menu on Escape key.
function handleAudioKeydown(event) {
  if (event.key === 'Escape') {
    closeAudioMenu();
  }
}

// Open format menu and register outside/escape handlers.
function openFormatMenu(menuEl, buttonEl, insertTarget) {
  if (!menuEl || !buttonEl) return;
  closeFormatMenu();
  renderFormatMenu(menuEl, insertTarget);
  menuEl.hidden = false;
  buttonEl.classList.add('is-active');
  activeFormatMenu = menuEl;
  activeFormatButton = buttonEl;
  document.addEventListener('click', handleFormatOutsideClick);
  document.addEventListener('keydown', handleFormatKeydown);
}

// Close the active format menu.
function closeFormatMenu() {
  if (!activeFormatMenu || !activeFormatButton) return;
  activeFormatMenu.hidden = true;
  activeFormatButton.classList.remove('is-active');
  document.removeEventListener('click', handleFormatOutsideClick);
  document.removeEventListener('keydown', handleFormatKeydown);
  activeFormatMenu = null;
  activeFormatButton = null;
}

// Close format menu on outside click.
function handleFormatOutsideClick(event) {
  if (!activeFormatMenu || !activeFormatButton) return;
  if (activeFormatMenu.contains(event.target) || activeFormatButton.contains(event.target)) return;
  closeFormatMenu();
}

// Close format menu on Escape key.
function handleFormatKeydown(event) {
  if (event.key === 'Escape') {
    closeFormatMenu();
  }
}

// Open tint menu and register outside/escape handlers.
function openTintMenu(menuEl, buttonEl) {
  if (!menuEl || !buttonEl) return;
  closeTintMenu();
  renderTintMenu(menuEl, closeTintMenu);
  menuEl.hidden = false;
  buttonEl.classList.add('is-active');
  activeTintMenu = menuEl;
  activeTintButton = buttonEl;
  document.addEventListener('click', handleTintOutsideClick);
  document.addEventListener('keydown', handleTintKeydown);
}

// Close the active tint menu.
function closeTintMenu() {
  if (!activeTintMenu || !activeTintButton) return;
  activeTintMenu.hidden = true;
  activeTintButton.classList.remove('is-active');
  document.removeEventListener('click', handleTintOutsideClick);
  document.removeEventListener('keydown', handleTintKeydown);
  activeTintMenu = null;
  activeTintButton = null;
}

// Close tint menu on outside click.
function handleTintOutsideClick(event) {
  if (!activeTintMenu || !activeTintButton) return;
  if (activeTintMenu.contains(event.target) || activeTintButton.contains(event.target)) return;
  closeTintMenu();
}

// Close tint menu on Escape key.
function handleTintKeydown(event) {
  if (event.key === 'Escape') {
    closeTintMenu();
  }
}

// --- Inserting a choice ---
// payload (from the lightbox or a plugin window):
//   { mode: 'media', item, tag, tagType }          library item: alias added to the front matter
//   { mode: 'file', encoded|filename, tagType, attrib?, ai? }   file in the presentation folder
//   { mode: 'audio-file', encoded|filename, tagType }           audio file (play / playloop macro)
// tagType 'none' with a library item only adds the alias. Returns true when handled.
function insertPickedMedia(payload, insertTarget) {
  if (payload?.mode === 'audio-file') {
    const src = payload.encoded || payload.filename || '';
    const command = payload.tagType === 'audioloop' ? 'playloop' : 'play';
    applyAudioMacroForTarget(buildAudioMacro(command, src, insertTarget), insertTarget);
    return true;
  }
  const isFile = payload?.mode === 'file';
  if (!isFile && (!payload?.item || !payload?.tag)) {
    window.alert(tr('Media selection was incomplete.'));
    return false;
  }
  if (!isFile && !addMediaToFrontmatter(payload.tag, payload.item)) return false;
  const snippet = isFile
    ? buildFileMarkdown(payload.tagType, payload.encoded || payload.filename, payload.attrib, payload.ai)
    : buildMediaMarkdown(payload.tagType, payload.tag);
  if (!snippet) return true;
  const useBackgroundInsert = snippet.trim().startsWith('![background');
  const editor = insertTarget === 'top' ? topEditorEl : editorEl;
  const target = insertTarget === 'top' ? 'top' : 'body';
  if (useBackgroundInsert) {
    applyBackgroundInsertToEditor(editor, target, snippet);
  } else {
    applyInsertToEditor(editor, target, snippet);
  }
  return true;
}

// --- Storage handlers ---
// A plugin media window answered through localStorage[returnKey].
function handleAddMediaStorage(event) {
  if (!event.key || !pendingAddMedia.has(event.key) || !event.newValue) return false;
  let payload;
  try {
    payload = JSON.parse(event.newValue);
  } catch (err) {
    console.warn('Invalid media payload:', err);
    return false;
  }
  const pending = pendingAddMedia.get(event.key);
  pendingAddMedia.delete(event.key);
  localStorage.removeItem(event.key);
  if (payload?.canceled) return true;
  insertPickedMedia(payload, payload.insertTarget || pending?.insertTarget);
  return true;
}

// Insert actions for the rich editor's Insert menu (plugins/richbuilder). Each
// writes at the markdown textarea's caret, which the caller positions first.
window.RevelationInsert = {
  openImageDialog: () => openAddMediaDialog('body'),
  getMediaItems: () => collectMediaItems('body'),
  getAudioItems: () => collectAudioItems('body'),
  insertSnippet: (text) => applyInsertToEditor(editorEl, 'body', text),
  // Fragment marker at the end of the caret's line.
  insertFragment: () => applyInsertToEditor(editorEl, 'body', '++', true),
  // atEnd: append at the end of the slide markdown instead of at the caret.
  insertMacro: (macro, { atEnd = false } = {}) => {
    if (atEnd && editorEl) {
      editorEl.selectionStart = editorEl.selectionEnd = editorEl.value.length;
    }
    applyMacroInsertToBodyEditor(macro);
  },
  duplicateSlide: async () => (await import('./slides.js')).duplicateCurrentSlide()
};

export {
  openAddMediaDialog,
  createMediaReturnKey,
  insertPickedMedia,
  renderMediaMenu,
  openMediaMenu,
  closeMediaMenu,
  openAudioMenu,
  closeAudioMenu,
  openFormatMenu,
  closeFormatMenu,
  openTintMenu,
  closeTintMenu,
  handleAddMediaStorage
};
