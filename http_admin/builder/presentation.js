/*
 * Presentation load/save/reparse operations.
 *
 * Sections:
 * - Save
 * - Load
 * - Re-parse from temp preview
 *
 * IPC: window.electronAPI.savePresentationMarkdown({ slug, mdFile, content[, targetFile] }).
 * Without targetFile it writes the real file; with targetFile (state `tempFile`) it writes
 * the preview temp file (also used to run save guards before the real save).
 * Loading is a plain fetch of /<dir>/<slug>/<mdFile> from the local Vite server.
 * Emits host events save:before / save:after and exposes window.__revelationBuilderForceSave.
 */
import {
  trFormat,
  slug,
  dir,
  mdFile,
  tempFile,
  saveBtn,
  state
} from './context.js';
import { setStatus, setSaveIndicator, setSaveState, updatePresentationPropertiesState } from './app-state.js';
import { extractFrontMatter, parseSlides, createEmptySlide, getNoteSeparatorFromFrontmatter, parseFrontMatterText, loadImportsData, stringifyFrontMatter } from './markdown.js';
import { updatePreview } from './preview.js';
import { selectSlide, applyCurrentColumnMarkdown } from './slides.js';
import { getFullMarkdown } from './document.js';
import { resetHistory, markHistorySaved, recordHistoryChange, flushEditors } from './history.js';
import { isReadOnlyPresentation, armReadOnlyGuard } from './readonly.js';

// --- Save ---
async function savePresentation({ skipGuards = false } = {}) {
  if (isReadOnlyPresentation) {
    setStatus(tr('Read-only: import this presentation to save changes.'));
    return false;
  }
  if (!window.electronAPI?.savePresentationMarkdown) {
    setStatus(tr('Save unavailable outside of Electron.'));
    return false;
  }
  // The rich editor writes keystrokes back one frame late: sync it first, or a quick Ctrl+S
  // saves the text minus the last edit and the late sync then marks the builder dirty again.
  flushEditors();
  applyCurrentColumnMarkdown();
  const content = getFullMarkdown();
  if (!skipGuards && typeof window.__revelationBuilderHostInternalRunSaveGuards === 'function') {
    await window.electronAPI.savePresentationMarkdown({
      slug,
      mdFile,
      content,
      targetFile: tempFile
    });
    const proceed = await window.__revelationBuilderHostInternalRunSaveGuards({ slug, mdFile });
    if (!proceed) {
      setSaveIndicator(tr('Save blocked'));
      return false;
    }
  }
  if (typeof window.__revelationBuilderHostInternalEmit === 'function') {
    window.__revelationBuilderHostInternalEmit('save:before', {
      slug,
      mdFile
    });
  }
  setSaveIndicator(tr('Saving…'));
  const res = await window.electronAPI.savePresentationMarkdown({
    slug,
    mdFile,
    content
  });
  if (res?.success) {
    markHistorySaved();
    state.dirty = false;
    setSaveIndicator(tr('Saved'));
    setSaveState(false);
    updatePresentationPropertiesState();
    setStatus(tr('Presentation saved.'));
    if (state.columnMarkdownMode) {
      await updatePreview({ force: true, silent: true });
    }
    if (typeof window.__revelationBuilderHostInternalEmit === 'function') {
      window.__revelationBuilderHostInternalEmit('save:after', {
        slug,
        mdFile,
        success: true
      });
    }
    return true;
  } else {
    setSaveIndicator(tr('Save failed'));
  }
  if (typeof window.__revelationBuilderHostInternalEmit === 'function') {
    window.__revelationBuilderHostInternalEmit('save:after', {
      slug,
      mdFile,
      success: false
    });
  }
  return false;
}

// --- Load ---
async function loadPresentation() {
  if (!slug || !dir) {
    setStatus(tr('Missing presentation metadata.'));
    return;
  }
  const fileUrl = `/${dir}/${slug}/${mdFile}`;
  if (saveBtn) saveBtn.title = `${slug}/${mdFile} (Ctrl+S)`;

  const response = await fetch(fileUrl);
  if (!response.ok) {
    throw new Error(trFormat('Failed to load {path}', { path: fileUrl }));
  }
  const raw = await response.text();
  const { frontmatter, body } = extractFrontMatter(raw);
  state.frontmatter = frontmatter;
  state.originalFrontmatter = frontmatter;

  // Load external imports if specified in frontmatter
  state.importsData = null;
  const metadata = parseFrontMatterText(frontmatter);
  if (metadata?.imports && typeof metadata.imports === 'string') {
    try {
      state.importsData = await loadImportsData(metadata.imports, dir, slug);
      // Update state.frontmatter with merged imports for preview/validation
      if (state.importsData && (state.importsData.macros || state.importsData.media)) {
        const mergedMetadata = parseFrontMatterText(frontmatter);
        state.frontmatter = stringifyFrontMatter(mergedMetadata);
      }
    } catch (err) {
      console.warn('Failed to load imports:', err);
    }
  }

  state.noteSeparator = getNoteSeparatorFromFrontmatter(frontmatter);
  state.stacks = parseSlides(body, state.noteSeparator);
  if (!state.stacks.length) {
    state.stacks = [[createEmptySlide()]];
  }
  selectSlide(0, 0);
  setSaveState(false);
  updatePresentationPropertiesState();
  resetHistory();
  await updatePreview();
  setStatus(tr('Presentation loaded.'));
  armReadOnlyGuard();
}

// --- Re-parse from temp preview ---
async function reparseFromFile() {
  if (!window.electronAPI?.savePresentationMarkdown) {
    setStatus(tr('Re-parse unavailable outside of Electron.'));
    return;
  }
  applyCurrentColumnMarkdown();
  /*
  const ok = window.confirm(
    'Re-parse will rebuild slides from the temporary preview file and will not touch the saved file. Continue?'
  );
  if (!ok) return;
  */
  const content = getFullMarkdown();
  await window.electronAPI.savePresentationMarkdown({
    slug,
    mdFile,
    content,
    targetFile: tempFile
  });
  const fileUrl = `/${dir}/${slug}/${tempFile}`;
  const response = await fetch(fileUrl);
  if (!response.ok) {
    throw new Error(trFormat('Failed to load {path}', { path: fileUrl }));
  }
  const raw = await response.text();
  const { frontmatter, body } = extractFrontMatter(raw);
  const { h, v } = state.selected;
  state.frontmatter = frontmatter;
  state.noteSeparator = getNoteSeparatorFromFrontmatter(frontmatter);
  state.stacks = parseSlides(body, state.noteSeparator);
  if (!state.stacks.length) {
    state.stacks = [[createEmptySlide()]];
  }
  selectSlide(h, v);
  recordHistoryChange();
  await updatePreview({ force: true, silent: true });
  setStatus(tr('Slides re-parsed from preview file.'));
}

window.__revelationBuilderForceSave = () => savePresentation({ skipGuards: true });

export { savePresentation, loadPresentation, reparseFromFile };
