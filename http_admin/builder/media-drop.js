/*
 * Drag-and-drop of image, video and audio files onto the builder.
 *
 * setupMediaDrop() (called once from events.js) listens on window for file drags, shows a drop overlay, and
 * sends the dropped files to electronAPI.mediaImport.importDropped (lib/mediaImport.js), which copies them
 * into the presentation and reports each file's kind. Files with a local path are sent by path
 * (electronAPI.getPathForFile); others (e.g. dragged out of a browser) are read and sent as base64.
 * The new slides go in through window.RevelationBuilderHost.transact (one undo step):
 *   - audio goes into the selected slide (replacing its :audio: lines), images/video after it;
 *   - an empty selected slide takes the first image instead of getting a new slide after it.
 * Images use `![fit](…)`, video `![fill](…)`, audio `:audio:play:…:`.
 */
import { slug, mdFile, trFormat } from './context.js';

let mediaTypes = null; // { image, video, audio } from the main process, fetched on the first drop

function isFileDrag(event) {
  return Array.from(event?.dataTransfer?.types || []).includes('Files');
}

function getFilePath(file) {
  try {
    return window.electronAPI?.getPathForFile?.(file) || '';
  } catch (_e) {
    return '';
  }
}

async function getMediaExtensions() {
  if (!mediaTypes) mediaTypes = await window.electronAPI.mediaImport.types();
  return new Set([...(mediaTypes.image || []), ...(mediaTypes.video || []), ...(mediaTypes.audio || [])]);
}

async function fileToBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

// Dropped files with a known media extension, split into { filePaths, uploads }.
async function collectDroppedFiles(event, allowedExtensions) {
  const dt = event.dataTransfer;
  const files = [
    ...Array.from(dt?.files || []),
    ...Array.from(dt?.items || []).map((item) => (typeof item.getAsFile === 'function' ? item.getAsFile() : null))
  ].filter(Boolean);
  const unique = new Map();
  files.forEach((file) => {
    const key = `${file.name || ''}:${file.size || 0}`;
    if (!unique.has(key)) unique.set(key, file);
  });

  const filePaths = [];
  const uploads = [];
  for (const file of unique.values()) {
    const ext = String(file.name || '').split('.').pop()?.toLowerCase() || '';
    if (!allowedExtensions.has(ext)) continue;
    const filePath = getFilePath(file);
    if (filePath) {
      filePaths.push(filePath);
    } else {
      try {
        uploads.push({ name: String(file.name || 'media'), dataBase64: await fileToBase64(file) });
      } catch (err) {
        console.warn('[media-drop] could not read dropped file:', file.name, err);
      }
    }
  }
  return { filePaths, uploads };
}

function slideBodyFor(item) {
  if (item.kind === 'audio') return `:audio:play:${item.encoded || item.relPath}:`;
  if (item.kind === 'video') return `![fill](${item.encoded})`;
  return `![fit](${item.encoded})`;
}

function insertDroppedMediaAsSlides(imported) {
  const host = window.RevelationBuilderHost;
  if (!host?.transact || !host.getSelection || !host.getDocument) return false;

  const audioSlides = imported.filter((item) => item.kind === 'audio').map((item) => ({ body: slideBodyFor(item) }));
  const visualSlides = imported.filter((item) => item.kind !== 'audio').map((item) => ({ body: slideBodyFor(item) }));

  // The first image shares the slide of the last audio file.
  const merged = [...audioSlides];
  if (visualSlides.length) {
    if (merged.length) {
      merged[merged.length - 1].body += `\n${visualSlides[0].body}`;
      merged.push(...visualSlides.slice(1));
    } else {
      merged.push(...visualSlides);
    }
  }
  if (!merged.length) return false;

  const sel = host.getSelection() || { h: 0, v: 0 };
  const doc = host.getDocument();
  const currentSlide = doc?.stacks?.[sel.h]?.[sel.v];
  const goesToCurrentSlide = audioSlides.length > 0 || !currentSlide?.body?.trim();

  host.transact('media:drop', (tx) => {
    let rest = merged;
    if (goesToCurrentSlide) {
      let body = (currentSlide?.body || '')
        .split('\n')
        .filter((line) => !line.trim().startsWith(':audio:'))
        .join('\n')
        .trim();
      if (body) body += '\n';
      body += merged[0].body;
      const col = (doc.stacks[sel.h] || []).slice();
      col[sel.v] = { ...(col[sel.v] || {}), body: body.trim() };
      tx.replaceColumn(sel.h, col);
      rest = merged.slice(1);
    }
    if (rest.length) tx.insertSlides(sel, rest);
  });
  return true;
}

function setupMediaDrop() {
  if (!window.electronAPI?.mediaImport) return;

  let overlay = null;
  let dragDepth = 0;

  const showOverlay = () => {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'builder-drop-overlay';
      const card = document.createElement('div');
      card.className = 'builder-drop-card';
      card.textContent = tr('Drop images, videos, or audio files');
      overlay.appendChild(card);
      document.body.appendChild(overlay);
    }
    overlay.hidden = false;
  };
  const hideOverlay = () => {
    dragDepth = 0;
    if (overlay) overlay.hidden = true;
  };

  window.addEventListener('dragenter', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth += 1;
    showOverlay();
  }, true);

  window.addEventListener('dragover', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    showOverlay();
  }, true);

  window.addEventListener('dragleave', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth = Math.max(dragDepth - 1, 0);
    if (dragDepth === 0) hideOverlay();
  }, true);

  window.addEventListener('drop', async (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    hideOverlay();
    try {
      const { filePaths, uploads } = await collectDroppedFiles(event, await getMediaExtensions());
      if (!filePaths.length && !uploads.length) {
        window.alert(tr('No image, video or audio files were found in the drop.'));
        return;
      }
      const result = await window.electronAPI.mediaImport.importDropped({ slug, mdFile, filePaths, uploads });
      if (!result?.success) {
        window.alert(trFormat('Media import failed: {message}', { message: result?.error || tr('Unknown error') }));
        return;
      }
      if (!insertDroppedMediaAsSlides(result.imported || [])) {
        window.alert(tr('Media files were imported, but slide insertion is unavailable in this view.'));
        return;
      }
      window.RevelationBuilderHost?.notify?.(trFormat('Imported {count} media file(s).', { count: result.count || 0 }));
    } catch (err) {
      window.alert(trFormat('Media import failed: {message}', { message: err.message }));
    }
  }, true);
}

export { setupMediaDrop };
