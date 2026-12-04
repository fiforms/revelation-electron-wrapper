/*
 * Insert Media lightbox: the builder's one place to choose media (opened by the 🖼️ buttons, the media
 * menu's "non-looping background video" item, and the rich editor's Insert > Image).
 *
 * openMediaInsertDialog(insertTarget, tagType?) shows, inside the builder window:
 *   - "Insert as": how the media is placed (image, fit, background, background video without loop,
 *     sticky background, audio once / looped). Remembered per target for the session.
 *   - "Into this slide" sources: a file from this computer (electronAPI.mediaImport.selectFile), the
 *     shared media library (http_admin/media-import/library-picker.html in an iframe, answering by
 *     postMessage), and every plugin entry from the getMediaCreators({ slug, mdFile }) hook.
 *   - "As new slides" (slide target only): several images (mediaImport.selectImages), a PDF or PowerPoint
 *     deck (mediaImport.openPdfWindow, a child window of the builder that answers through a content return
 *     key), and the media files in the presentation folder that no slide uses yet (mediaImport.unlinkedMedia).
 *
 * Plugin entries: { label, action(context), description?, icon? }. The lightbox closes, then calls
 * action({ slug, mdFile, returnKey, insertTarget, tagType, origin: 'builder' }). A plugin window answers by
 * writing localStorage[returnKey] (see media.js insertPickedMedia for the payload). Plugins open such windows
 * with AppContext.openDialogWindow so they belong to the builder, not the main window.
 *
 * Library picks go to a naming step: the front-matter alias (lowercase letters, digits, _), with an option to
 * only add the alias. Everything else inserts directly. Escape goes back a step or closes.
 */
import { slug, mdFile, dir, state, trFormat } from './context.js';
import { setStatus } from './app-state.js';
import { insertSlidesFromMarkdown, createContentReturnKey } from './content.js';
import { getFullMarkdown } from './document.js';
import { insertPickedMedia, createMediaReturnKey } from './media.js';

const TAG_TYPES = [
  { value: 'normal', label: 'Image', visual: true },
  { value: 'fit', label: 'Fit to slide', visual: true },
  { value: 'background', label: 'Background', visual: true },
  { value: 'backgroundnoloop', label: 'Background video, no loop', visual: true },
  { value: 'backgroundsticky', label: 'Sticky background', visual: true },
  { value: 'audioplay', label: 'Audio, play once', audio: true },
  { value: 'audioloop', label: 'Audio, loop', audio: true }
];
// The tag types the "As new slides" sources understand (lib/mediaImport.js slideMarkdownFor).
const SLIDE_TAG_TYPES = new Set(['normal', 'fit', 'background', 'backgroundnoloop']);

const lastTagType = { top: null, body: null };
let active = null; // { overlay, dialog, insertTarget, tagType, view, opener, onKeydown, onMessage }

const isAudioTag = (value) => value === 'audioplay' || value === 'audioloop';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function libraryKey() {
  const match = String(dir || '').match(/^presentations_(.+)$/);
  return match ? match[1] : null;
}

function collectPluginSources() {
  const sources = [];
  Object.entries(window.RevelationPlugins || {})
    .map(([name, plugin]) => ({ name, plugin, priority: plugin?.priority ?? 100 }))
    .sort((a, b) => a.priority - b.priority)
    .forEach(({ name, plugin }) => {
      if (typeof plugin?.getMediaCreators !== 'function') return;
      try {
        (plugin.getMediaCreators({ slug, md: mdFile, mdFile }) || []).forEach((item) => {
          if (item && typeof item.label === 'string' && typeof item.action === 'function') {
            sources.push({ ...item, pluginName: name });
          }
        });
      } catch (err) {
        console.error(`[builder] getMediaCreators failed for plugin '${name}':`, err);
      }
    });
  return sources;
}

// --- Lifecycle ---
function closeMediaInsertDialog() {
  if (!active) return;
  const { overlay, opener, onKeydown, onMessage } = active;
  document.removeEventListener('keydown', onKeydown, true);
  window.removeEventListener('message', onMessage);
  overlay.remove();
  active = null;
  if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
}

function openMediaInsertDialog(insertTarget = 'body', tagTypeOverride = null) {
  closeMediaInsertDialog();
  const target = insertTarget === 'top' ? 'top' : 'body';
  const tagType = tagTypeOverride || lastTagType[target] || (target === 'top' ? 'backgroundsticky' : 'normal');

  const overlay = el('div', 'builder-lightbox media-insert-lightbox');
  const dialog = el('div', 'media-insert-dialog');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'media-insert-title');
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);

  active = {
    overlay,
    dialog,
    insertTarget: target,
    tagType,
    view: 'home',
    opener: document.activeElement,
    onKeydown: (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (active?.view !== 'home') renderHome(); else closeMediaInsertDialog();
    },
    onMessage: handleLibraryMessage
  };
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay) closeMediaInsertDialog();
  });
  // Keys typed in the lightbox are not builder shortcuts (slide navigation, editor commands).
  overlay.addEventListener('keydown', (event) => event.stopPropagation());
  document.addEventListener('keydown', active.onKeydown, true);
  window.addEventListener('message', active.onMessage);
  renderHome();
}

// Header with title, optional back button and close button; returns the body element.
function renderFrame({ title, subtitle, back }) {
  const { dialog } = active;
  dialog.innerHTML = '';
  dialog.classList.toggle('is-wide', active.view === 'library');

  const header = el('header', 'media-insert-header');
  if (back) {
    const backBtn = el('button', 'media-insert-icon-btn', '←');
    backBtn.type = 'button';
    backBtn.title = tr('Back');
    backBtn.setAttribute('aria-label', tr('Back'));
    backBtn.addEventListener('click', back);
    header.appendChild(backBtn);
  }
  const titles = el('div', 'media-insert-titles');
  const h = el('h3', '', title);
  h.id = 'media-insert-title';
  titles.appendChild(h);
  if (subtitle) titles.appendChild(el('div', 'media-insert-subtitle', subtitle));
  header.appendChild(titles);
  const closeBtn = el('button', 'media-insert-icon-btn', '✕');
  closeBtn.type = 'button';
  closeBtn.title = tr('Close');
  closeBtn.setAttribute('aria-label', tr('Close'));
  closeBtn.addEventListener('click', closeMediaInsertDialog);
  header.appendChild(closeBtn);
  dialog.appendChild(header);

  const body = el('div', 'media-insert-body');
  dialog.appendChild(body);
  return body;
}

function setTagType(value) {
  active.tagType = value;
  lastTagType[active.insertTarget] = value;
  active.dialog.querySelectorAll('.media-insert-chip').forEach((chip) => {
    const on = chip.dataset.value === value;
    chip.classList.toggle('is-selected', on);
    chip.setAttribute('aria-checked', String(on));
  });
  // Sources that only make sense for some placements.
  active.dialog.querySelectorAll('[data-needs]').forEach((card) => {
    const needs = card.dataset.needs;
    const ok = needs === 'slide-tag' ? SLIDE_TAG_TYPES.has(value) : true;
    card.disabled = !ok;
    card.title = ok ? '' : tr('Not available for this placement.');
  });
}

function sourceCard({ icon, label, description, onClick, needs }) {
  const card = el('button', 'media-insert-card');
  card.type = 'button';
  if (needs) card.dataset.needs = needs;
  card.appendChild(el('span', 'media-insert-card-icon', icon || '➕'));
  const text = el('span', 'media-insert-card-text');
  text.appendChild(el('span', 'media-insert-card-label', label));
  if (description) text.appendChild(el('span', 'media-insert-card-desc', description));
  card.appendChild(text);
  card.addEventListener('click', onClick);
  return card;
}

// Plugin labels often start with an emoji; show it as the card icon.
function splitIcon(label) {
  const match = String(label).match(/^(\p{Extended_Pictographic}️?)\s*(.*)$/u);
  return match ? { icon: match[1], label: match[2] } : { icon: '🧩', label };
}

// --- Views ---
function renderHome() {
  active.view = 'home';
  const isTop = active.insertTarget === 'top';
  const body = renderFrame({
    title: tr('Insert Media'),
    subtitle: isTop ? tr('Into the top matter (applies to this and following slides)') : tr('Into the selected slide')
  });

  // Insert as
  const placement = el('section', 'media-insert-section');
  placement.appendChild(el('h4', '', tr('Insert as')));
  const chips = el('div', 'media-insert-chips');
  chips.setAttribute('role', 'radiogroup');
  chips.setAttribute('aria-label', tr('Insert as'));
  TAG_TYPES.forEach((type) => {
    const chip = el('button', 'media-insert-chip', tr(type.label));
    chip.type = 'button';
    chip.dataset.value = type.value;
    chip.setAttribute('role', 'radio');
    chip.addEventListener('click', () => setTagType(type.value));
    chips.appendChild(chip);
  });
  chips.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const list = TAG_TYPES.map((t) => t.value);
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const next = list[(list.indexOf(active.tagType) + step + list.length) % list.length];
    setTagType(next);
    chips.querySelector(`[data-value="${next}"]`)?.focus();
  });
  placement.appendChild(chips);
  body.appendChild(placement);

  // Into this slide
  const single = el('section', 'media-insert-section');
  single.appendChild(el('h4', '', isTop ? tr('Choose media') : tr('Into this slide')));
  const grid = el('div', 'media-insert-grid');
  grid.appendChild(sourceCard({
    icon: '💻',
    label: tr('From this computer'),
    description: tr('Copy an image, video or audio file into the presentation.'),
    onClick: pickFromComputer
  }));
  if (libraryKey()) {
    grid.appendChild(sourceCard({
      icon: '📚',
      label: tr('Media library'),
      description: tr('Media shared between your presentations.'),
      onClick: renderLibrary
    }));
  }
  collectPluginSources().forEach((source) => {
    const { icon, label } = source.icon ? { icon: source.icon, label: source.label } : splitIcon(source.label);
    grid.appendChild(sourceCard({ icon, label, description: source.description, onClick: () => runPluginSource(source) }));
  });
  single.appendChild(grid);
  body.appendChild(single);

  // As new slides
  if (!isTop) {
    const multi = el('section', 'media-insert-section');
    multi.appendChild(el('h4', '', tr('As new slides')));
    const multiGrid = el('div', 'media-insert-grid');
    multiGrid.appendChild(sourceCard({
      icon: '🖼️',
      label: tr('Several images'),
      description: tr('One slide per image, after the selected slide.'),
      needs: 'slide-tag',
      onClick: importSeveralImages
    }));
    multiGrid.appendChild(sourceCard({
      icon: '📄',
      label: tr('PDF or PowerPoint'),
      description: tr('One slide per page.'),
      onClick: openPdfImport
    }));
    multiGrid.appendChild(sourceCard({
      icon: '🗂️',
      label: tr('Unused files in this presentation'),
      description: tr('A slide for each image or video in the presentation folder that no slide uses yet.'),
      needs: 'slide-tag',
      onClick: addUnlinkedMedia
    }));
    multi.appendChild(multiGrid);
    body.appendChild(multi);
  }

  setTagType(active.tagType);
  body.querySelector('.media-insert-chip.is-selected')?.focus();
}

function renderLibrary() {
  active.view = 'library';
  const body = renderFrame({ title: tr('Media library'), subtitle: tr('Click an item to use it.'), back: renderHome });
  body.classList.add('is-flush');
  const frame = el('iframe', 'media-insert-library-frame');
  frame.title = tr('Media library');
  frame.src = `/admin/media-import/library-picker.html?key=${encodeURIComponent(libraryKey())}`;
  body.appendChild(frame);
  active.libraryFrame = frame;
}

function handleLibraryMessage(event) {
  if (!active || event.origin !== window.location.origin) return;
  if (!active.libraryFrame || event.source !== active.libraryFrame.contentWindow) return;
  const data = event.data;
  if (data?.type !== 'revelation:media-pick') return;
  if (!data.item) {
    renderHome();
    return;
  }
  renderTagStep(data.item);
}

// Default alias: first word of the original filename (≤7 chars) + up to four digits of the stored name.
function defaultTagFor(item) {
  const base = String(item.original_filename || item.filename || 'media').split(/\W+/)[0].slice(0, 7) || 'media';
  const digits = (String(item.filename || '').match(/\d/g) || []).slice(0, 4);
  while (digits.length < 4) digits.push(String(Math.floor(Math.random() * 10)));
  return `${base}${digits.join('')}`.toLowerCase().replace(/[^a-z0-9_]/g, '') || 'media';
}

function renderTagStep(item) {
  active.view = 'tag';
  const isAudio = String(item.mediatype || '').toLowerCase() === 'audio';
  // Keep the placement sensible for the picked item.
  if (isAudio && !isAudioTag(active.tagType)) active.tagType = 'audioplay';
  if (!isAudio && isAudioTag(active.tagType)) active.tagType = active.insertTarget === 'top' ? 'backgroundsticky' : 'normal';

  const body = renderFrame({ title: tr('Add from media library'), back: renderLibrary });
  const card = el('div', 'media-insert-picked');
  const name = item.title || item.original_filename || item.filename || tr('Selected media');
  card.appendChild(el('div', 'media-insert-picked-name', name));
  card.appendChild(el('div', 'media-insert-picked-meta', [item.mediatype, item.original_filename].filter(Boolean).join(' · ')));
  body.appendChild(card);

  const typeRow = el('label', 'media-insert-field');
  typeRow.appendChild(el('span', '', tr('Insert as')));
  const typeSelect = el('select');
  TAG_TYPES.filter((type) => (isAudio ? type.audio : type.visual)).forEach((type) => {
    typeSelect.add(new Option(tr(type.label), type.value, false, type.value === active.tagType));
  });
  typeSelect.add(new Option(tr('Only add to front matter'), 'none', false, active.tagType === 'none'));
  typeRow.appendChild(typeSelect);
  body.appendChild(typeRow);

  const tagRow = el('label', 'media-insert-field');
  tagRow.appendChild(el('span', '', tr('Name in front matter')));
  const tagInput = el('input');
  tagInput.type = 'text';
  tagInput.spellcheck = false;
  tagInput.autocomplete = 'off';
  tagInput.value = defaultTagFor(item);
  tagRow.appendChild(tagInput);
  body.appendChild(tagRow);
  const hint = el('div', 'media-insert-hint', tr('Lowercase letters, numbers and _ only. Slides refer to the media as media:<name>.'));
  body.appendChild(hint);

  const actions = el('div', 'media-insert-actions');
  const insertBtn = el('button', 'panel-button media-insert-primary', tr('Insert'));
  insertBtn.type = 'button';
  actions.appendChild(insertBtn);
  body.appendChild(actions);

  const validate = () => {
    const ok = /^[a-z0-9_]+$/.test(tagInput.value);
    hint.classList.toggle('is-error', !ok);
    insertBtn.disabled = !ok;
    return ok;
  };
  tagInput.addEventListener('input', () => {
    const cleaned = tagInput.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (cleaned !== tagInput.value) tagInput.value = cleaned;
    validate();
  });
  const submit = () => {
    if (!validate()) return;
    const insertTarget = active.insertTarget;
    const tagType = typeSelect.value;
    if (tagType !== 'none') lastTagType[insertTarget] = tagType;
    const payload = { mode: 'media', item, tag: tagInput.value, tagType };
    closeMediaInsertDialog();
    if (insertPickedMedia(payload, insertTarget)) {
      setStatus(tagType === 'none' ? tr('Media added to front matter.') : tr('Media inserted.'));
    }
  };
  insertBtn.addEventListener('click', submit);
  tagInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  });
  validate();
  tagInput.focus();
  tagInput.select();
}

// Disable the dialog while a native dialog or import runs.
async function busy(fn) {
  const dialog = active?.dialog;
  dialog?.classList.add('is-busy');
  dialog?.querySelectorAll('button').forEach((b) => { b.dataset.wasDisabled = b.disabled ? '1' : ''; b.disabled = true; });
  try {
    return await fn();
  } finally {
    if (active?.dialog === dialog) {
      dialog.classList.remove('is-busy');
      dialog.querySelectorAll('button').forEach((b) => { b.disabled = b.dataset.wasDisabled === '1'; });
      setTagType(active.tagType);
    }
  }
}

function reportFailure(result, fallback) {
  if (result?.canceled) return;
  window.alert(trFormat('{action} failed: {message}', { action: fallback, message: result?.error || tr('Unknown error') }));
}

// --- Actions ---
async function pickFromComputer() {
  const { insertTarget, tagType } = active;
  const kind = isAudioTag(tagType) ? 'audio' : 'visual';
  const result = await busy(() => window.electronAPI.mediaImport.selectFile({ slug, mdFile, kind }));
  if (!result?.success) {
    reportFailure(result, tr('Media import'));
    return;
  }
  closeMediaInsertDialog();
  insertPickedMedia(kind === 'audio'
    ? { mode: 'audio-file', encoded: result.relPath, filename: result.filename, tagType }
    : { mode: 'file', encoded: result.encoded, filename: result.filename, tagType }, insertTarget);
  setStatus(trFormat('Inserted {name}.', { name: result.filename }));
}

function runPluginSource(source) {
  const { insertTarget, tagType } = active;
  const returnKey = createMediaReturnKey(insertTarget);
  closeMediaInsertDialog();
  Promise.resolve()
    .then(() => source.action({ slug, mdFile, md: mdFile, returnKey, insertTarget, tagType, origin: 'builder' }))
    .catch((err) => {
      console.error(err);
      window.alert(trFormat('Failed to start {label}: {message}', { label: source.label, message: err.message }));
    });
}

function insertAsSlides(markdown, insertAt) {
  if (!insertSlidesFromMarkdown(markdown, insertAt)) {
    window.alert(tr('No content was returned from the plugin.'));
    return false;
  }
  return true;
}

async function importSeveralImages() {
  const insertAt = { ...state.selected };
  const tagType = active.tagType;
  const result = await busy(() => window.electronAPI.mediaImport.selectImages({ slug, mdFile, tagType }));
  if (!result?.success) {
    reportFailure(result, tr('Image import'));
    return;
  }
  closeMediaInsertDialog();
  if (insertAsSlides(result.markdown, insertAt)) {
    setStatus(trFormat('Added {count} image slide(s).', { count: result.count }));
  }
}

// Opens the PDF / PowerPoint import window (a child of the builder); its slides arrive through a
// content return key and are inserted after the slide selected now.
async function openPdfImportWindow() {
  const returnKey = createContentReturnKey({ ...state.selected });
  const result = await window.electronAPI.mediaImport.openPdfWindow({ slug, mdFile, returnKey });
  if (!result?.success) reportFailure(result, tr('PDF import'));
  return result;
}

async function openPdfImport() {
  const result = await busy(openPdfImportWindow);
  if (result?.success) closeMediaInsertDialog();
}

async function addUnlinkedMedia() {
  const insertAt = { ...state.selected };
  const tagType = active.tagType;
  const result = await busy(() => window.electronAPI.mediaImport.unlinkedMedia({
    slug, mdFile, tagType, sortOrder: 'name', markdown: getFullMarkdown()
  }));
  if (!result?.success) {
    reportFailure(result, tr('Media import'));
    return;
  }
  if (!result.count) {
    window.alert(tr('Every image and video in the presentation folder is already used.'));
    return;
  }
  closeMediaInsertDialog();
  if (insertAsSlides(result.markdown, insertAt)) {
    setStatus(trFormat('Added {count} slide(s).', { count: result.count }));
  }
}

export { openMediaInsertDialog, closeMediaInsertDialog, openPdfImportWindow };
