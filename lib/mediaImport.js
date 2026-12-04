// lib/mediaImport.js -- media import into a presentation folder (core; formerly the Add Media plugin).
//
// Copies images, video and audio into <presentationsDir>/<slug>/ and returns the markdown or paths the
// builder inserts. The builder owns the document, so nothing here writes the .md file (the PDF import's
// appendToMarkdown, used by the Import Presentation page, is the one exception; see lib/pdfImport.js).
//
// IPC (preload.js exposes these as window.electronAPI.mediaImport.*):
//   media-import:types              -> { image: [...ext], video: [...], audio: [...] } (no leading dot)
//   media-import:select-file        { slug, mdFile, kind: 'visual'|'audio' } native picker, one file
//                                   -> { success, filename, encoded } | { success:false, canceled }
//   media-import:select-images      { slug, mdFile, tagType } multi-select picker -> { success, count, folder, imported, markdown }
//   media-import:import-dropped     { slug, mdFile, filePaths, uploads:[{name,dataBase64}] }
//                                   -> { success, imported:[{ kind, filename, relPath, encoded }], folder }
//   media-import:unlinked-media     { slug, mdFile, tagType, sortOrder: 'name'|'date', markdown? }
//                                   media files in the presentation folder not linked from `markdown`
//                                   (the builder's current text; the file on disk when absent)
//                                   -> { success, count, markdown }
//   media-import:pdf-select / pdf-select-pptx / pdf-import / pdf-next-folder / pdf-folder-exists
//                                   lib/pdfImport.js selectPdf / selectPptx / importPdf / nextPdfFolderName / pdfFolderExists
//   media-import:detect-poppler     { pdftoppmPath, pdfinfoPath } (Settings) -> { pdftoppmPath, pdfinfoPath, found }
//   media-import:open-pdf-window    { slug, mdFile, returnKey } opens /admin/media-import/bulk-pdf.html as a
//                                   child of the calling window (lib/dialogWindow.js); the page answers through
//                                   localStorage[returnKey] ({ markdown } | { canceled }).
// Exports: mediaImport (register), and the helpers used by tests: importVisualMedia, importAudioFiles,
//   listUnlinkedMedia, slideMarkdownFor, MEDIA_EXTENSIONS.
// Security: slug/mdFile are confined with lib/pathSafety.js and the read-only opened-.revel slug is refused
//   (pdfImport.locatePresentation); upload names must be plain basenames.
//   filePaths are absolute paths from a native dialog or a drop (Electron webUtils.getPathForFile); they are
//   only read and copied, and only files with an allowed extension are accepted.

const { dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { isInside, isSafeBasename } = require('./pathSafety');
const pdfImport = require('./pdfImport');
const { resolvePopplerTools } = require('./popplerResolver');
const { openDialogWindow, parentWindowFor } = require('./dialogWindow');

const { encodeMediaPath, locatePresentation } = pdfImport;

// The one list of media types import accepts (drops, the file pickers, the unlinked-media scan).
const MEDIA_EXTENSIONS = {
  image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'],
  video: ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv'],
  audio: ['mp3', 'ogg', 'wav', 'm4a', 'aac', 'opus', 'flac']
};
const VISUAL_SET = new Set([...MEDIA_EXTENSIONS.image, ...MEDIA_EXTENSIONS.video]);
const AUDIO_SET = new Set(MEDIA_EXTENSIONS.audio);
// The audio picker also takes .webm (audio-only WebM); a dropped .webm is treated as video.
const AUDIO_PICK_SET = new Set([...MEDIA_EXTENSIONS.audio, 'webm']);

const extOf = (name) => path.extname(String(name || '')).slice(1).toLowerCase();

// 'image' | 'video' | 'audio' | null. `.webm` counts as video (it is also in the audio picker filter).
function mediaKindOf(name) {
  const ext = extOf(name);
  if (MEDIA_EXTENSIONS.image.includes(ext)) return 'image';
  if (MEDIA_EXTENSIONS.video.includes(ext)) return 'video';
  if (AUDIO_SET.has(ext)) return 'audio';
  return null;
}

// Slide markdown for one media file; `encoded` is a link target (encodeMediaPath).
// tagType: normal | fit | fill | background | backgroundnoloop.
function slideMarkdownFor(tagType, encoded) {
  const alt = {
    background: 'background',
    backgroundnoloop: 'background:noloop',
    fit: 'fit',
    fill: 'fill'
  }[tagType] || '';
  return `\n\n![${alt}](${encoded})\n\n---\n\n`;
}

function makeUniqueName(destDir, originalName) {
  const parsed = path.parse(originalName);
  let candidate = parsed.base;
  for (let counter = 1; fs.existsSync(path.join(destDir, candidate)); counter += 1) {
    candidate = `${parsed.name}-${counter}${parsed.ext}`;
  }
  return candidate;
}

function ensureImportFolder(presDir) {
  for (let idx = 1; idx < 1000; idx += 1) {
    const folderName = `image_import_${String(idx).padStart(2, '0')}`;
    const folderPath = path.join(presDir, folderName);
    if (!fs.existsSync(folderPath)) {
      fs.mkdirSync(folderPath, { recursive: true });
      return { folderName, folderPath };
    }
  }
  throw new Error('Unable to create import folder.');
}

const normalizePaths = (filePaths) => (Array.isArray(filePaths) ? filePaths : [])
  .filter((item) => typeof item === 'string' && item.trim() !== '')
  .map((item) => item.trim());

const normalizeUploads = (uploads) => (Array.isArray(uploads) ? uploads : [])
  .filter((item) => item && typeof item === 'object')
  .map((item) => ({
    name: typeof item.name === 'string' ? path.basename(item.name.trim()) : '',
    dataBase64: typeof item.dataBase64 === 'string' ? item.dataBase64.trim() : ''
  }))
  .filter((item) => item.name && item.dataBase64 && isSafeBasename(item.name));

// Copies (or, for a file already inside the presentation, references) one source into destDir.
// source: { path } or { name, dataBase64 }. Returns { filename, relPath, encoded }.
function placeFile(presDir, source, folder) {
  if (source.path && isInside(presDir, source.path)) {
    const relPath = path.relative(presDir, source.path).replace(/\\/g, '/');
    return { filename: path.basename(source.path), relPath, encoded: encodeMediaPath(relPath) };
  }
  const destDir = folder ? folder.folderPath : presDir;
  const baseName = makeUniqueName(destDir, source.path ? path.basename(source.path) : source.name);
  const dest = path.join(destDir, baseName);
  if (source.path) {
    fs.copyFileSync(source.path, dest);
  } else {
    fs.writeFileSync(dest, Buffer.from(source.dataBase64, 'base64'));
  }
  const relPath = folder ? `${folder.folderName}/${baseName}` : baseName;
  return { filename: baseName, relPath, encoded: encodeMediaPath(relPath) };
}

// Images and video. More than three files go into a new image_import_NN folder.
// Returns { success, count, folder, imported:[{ kind, filename, relPath, encoded }], markdown }.
function importVisualMedia(AppContext, { slug, mdFile, tagType, filePaths, uploads }) {
  const located = locatePresentation(AppContext, slug, mdFile);
  if (located.error) return { success: false, error: located.error };
  const { presDir } = located;

  const sources = [
    ...normalizePaths(filePaths).filter((p) => VISUAL_SET.has(extOf(p)) && fs.existsSync(p)).map((p) => ({ path: p })),
    ...normalizeUploads(uploads).filter((u) => VISUAL_SET.has(extOf(u.name)))
  ];
  if (!sources.length) return { success: false, canceled: true, error: 'No image or video files selected' };

  const needsFolder = sources.filter((s) => !(s.path && isInside(presDir, s.path))).length > 3;
  const folder = needsFolder ? ensureImportFolder(presDir) : null;
  const imported = sources.map((source) => ({
    kind: mediaKindOf(source.path || source.name),
    ...placeFile(presDir, source, folder)
  }));

  const markdown = imported.map((item) => slideMarkdownFor(tagType, item.encoded)).join('');
  AppContext.log(`🖼️ Imported ${imported.length} media file(s) into ${slug}${folder ? `/${folder.folderName}` : ''}`);
  return { success: true, count: imported.length, folder: folder?.folderName || '', imported, markdown };
}

// Audio files go into the presentation folder itself. `:audio:play:<file>:` cannot hold a colon.
function importAudioFiles(AppContext, { slug, mdFile, filePaths, uploads, allowed = AUDIO_SET }) {
  const located = locatePresentation(AppContext, slug, mdFile);
  if (located.error) return { success: false, error: located.error };
  const { presDir } = located;

  const sources = [
    ...normalizePaths(filePaths).filter((p) => allowed.has(extOf(p)) && fs.existsSync(p)).map((p) => ({ path: p })),
    ...normalizeUploads(uploads).filter((u) => allowed.has(extOf(u.name)))
  ];
  if (!sources.length) return { success: false, canceled: true, error: 'No audio files selected' };
  const withColon = sources.find((s) => path.basename(s.path || s.name).includes(':'));
  if (withColon) {
    return { success: false, error: `Filename cannot contain colon (:) character: ${path.basename(withColon.path || withColon.name)}` };
  }

  const imported = sources.map((source) => {
    const placed = placeFile(presDir, source, null);
    // Audio macros take the plain relative path, not a markdown link target.
    return { kind: 'audio', ...placed, encoded: placed.relPath };
  });
  AppContext.log(`🔊 Imported ${imported.length} audio file(s) into ${slug}`);
  return { success: true, count: imported.length, imported };
}

// Media files at the top of the presentation folder that `markdown` does not link to yet.
function listUnlinkedMedia(AppContext, { slug, mdFile, tagType, sortOrder, markdown }) {
  const located = locatePresentation(AppContext, slug, mdFile);
  if (located.error) return { success: false, error: located.error };
  const { presDir, mdPath } = located;

  const raw = typeof markdown === 'string' ? markdown : fs.readFileSync(mdPath, 'utf-8');
  // Targets may be `<...>`-wrapped (encodeMediaPath) and may contain a malformed `%`.
  const safeDecode = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
  const linked = new Set(
    [...raw.matchAll(/\]\(\s*(?:<([^>]*)>|([^)\s]+))/g)]
      .map((m) => safeDecode(path.basename(m[1] ?? m[2])))
      .concat(['thumbnail.jpg'])
  );

  const unlinked = fs.readdirSync(presDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && VISUAL_SET.has(extOf(entry.name)) && !linked.has(entry.name))
    .map((entry) => ({ filename: entry.name, mtime: fs.statSync(path.join(presDir, entry.name)).mtimeMs }));

  if (sortOrder === 'date') {
    unlinked.sort((a, b) => a.mtime - b.mtime);
  } else {
    unlinked.sort((a, b) => a.filename.localeCompare(b.filename));
  }

  const out = unlinked.map((m) => slideMarkdownFor(tagType, encodeMediaPath(m.filename))).join('');
  return { success: true, count: unlinked.length, markdown: out };
}

async function selectFile(AppContext, event, { slug, mdFile, kind }) {
  const located = locatePresentation(AppContext, slug, mdFile);
  if (located.error) return { success: false, error: located.error };
  const isAudio = kind === 'audio';
  const { canceled, filePaths } = await dialog.showOpenDialog(parentWindowFor(AppContext, event?.sender), {
    title: isAudio ? 'Select Audio File' : 'Select Media File',
    properties: ['openFile'],
    filters: isAudio
      ? [{ name: 'Audio Files', extensions: [...AUDIO_PICK_SET] }]
      : [{ name: 'Images and Video', extensions: [...VISUAL_SET] }]
  });
  if (canceled || !filePaths?.length) return { success: false, canceled: true, error: 'No file selected' };

  const result = isAudio
    ? importAudioFiles(AppContext, { slug, mdFile, filePaths, allowed: AUDIO_PICK_SET })
    : importVisualMedia(AppContext, { slug, mdFile, filePaths });
  if (!result.success) return result;
  const [item] = result.imported;
  return { success: true, kind: item.kind, filename: item.filename, relPath: item.relPath, encoded: item.encoded };
}

async function selectImages(AppContext, event, { slug, mdFile, tagType }) {
  const located = locatePresentation(AppContext, slug, mdFile);
  if (located.error) return { success: false, error: located.error };
  const { canceled, filePaths } = await dialog.showOpenDialog(parentWindowFor(AppContext, event?.sender), {
    title: 'Select Images to Import',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Image Files', extensions: MEDIA_EXTENSIONS.image }]
  });
  if (canceled || !filePaths?.length) return { success: false, canceled: true, error: 'No files selected' };
  return importVisualMedia(AppContext, { slug, mdFile, tagType, filePaths });
}

function importDropped(AppContext, data) {
  const filePaths = normalizePaths(data.filePaths);
  const uploads = normalizeUploads(data.uploads);
  const isAudio = (name) => AUDIO_SET.has(extOf(name)) && !VISUAL_SET.has(extOf(name));
  const audio = { filePaths: filePaths.filter(isAudio), uploads: uploads.filter((u) => isAudio(u.name)) };
  const visual = {
    filePaths: filePaths.filter((p) => VISUAL_SET.has(extOf(p))),
    uploads: uploads.filter((u) => VISUAL_SET.has(extOf(u.name)))
  };

  const imported = [];
  let folder = '';
  if (audio.filePaths.length || audio.uploads.length) {
    const res = importAudioFiles(AppContext, { ...data, ...audio });
    if (!res.success) return res;
    imported.push(...res.imported);
  }
  if (visual.filePaths.length || visual.uploads.length) {
    const res = importVisualMedia(AppContext, { ...data, ...visual });
    if (!res.success) return res;
    imported.push(...res.imported);
    folder = res.folder;
  }
  if (!imported.length) return { success: false, error: 'No image, video or audio files were found in the drop.' };
  return { success: true, count: imported.length, imported, folder };
}

// Wraps a handler so a thrown error (e.g. a path outside the presentations folder) becomes { success:false }.
const safely = (fn) => async (event, data) => {
  try {
    return await fn(event, data || {});
  } catch (err) {
    return { success: false, error: err.message };
  }
};

const mediaImport = {
  register(ipcMain, AppContext) {
    const parent = (event) => parentWindowFor(AppContext, event?.sender);

    ipcMain.handle('media-import:types', safely(async () => MEDIA_EXTENSIONS));
    ipcMain.handle('media-import:select-file', safely((event, data) => selectFile(AppContext, event, data)));
    ipcMain.handle('media-import:select-images', safely((event, data) => selectImages(AppContext, event, data)));
    ipcMain.handle('media-import:import-dropped', safely(async (_event, data) => importDropped(AppContext, data)));
    ipcMain.handle('media-import:unlinked-media', safely(async (_event, data) => listUnlinkedMedia(AppContext, data)));
    ipcMain.handle('media-import:pdf-select', safely((event, data) => pdfImport.selectPdf(AppContext, data, parent(event))));
    ipcMain.handle('media-import:pdf-select-pptx', safely((event, data) => pdfImport.selectPptx(AppContext, data, parent(event))));
    ipcMain.handle('media-import:pdf-import', safely((event, data) => pdfImport.importPdf(AppContext, data, parent(event))));
    ipcMain.handle('media-import:pdf-next-folder', safely(async (_event, data) => pdfImport.nextPdfFolderName(AppContext, data)));
    ipcMain.handle('media-import:pdf-folder-exists', safely(async (_event, data) => pdfImport.pdfFolderExists(AppContext, data)));

    // Settings: where the Poppler tools would be found with the paths typed in (blank = automatic).
    ipcMain.handle('media-import:detect-poppler', safely(async (_event, { pdftoppmPath = '', pdfinfoPath = '' }) => {
      const tools = await resolvePopplerTools({
        ...AppContext,
        config: { ...AppContext.config, pdftoppmPath: String(pdftoppmPath).trim(), pdfinfoPath: String(pdfinfoPath).trim() }
      });
      return {
        pdftoppmPath: tools.pdftoppmPath,
        pdfinfoPath: tools.pdfinfoPath,
        found: fs.existsSync(tools.pdftoppmPath) && fs.existsSync(tools.pdfinfoPath)
      };
    }));

    ipcMain.handle('media-import:open-pdf-window', safely(async (event, { slug, mdFile, returnKey }) => {
      const located = locatePresentation(AppContext, slug, mdFile); // throws outside the presentations folder
      if (located.error) return { success: false, error: located.error };
      openDialogWindow(AppContext, {
        event,
        path: '/admin/media-import/bulk-pdf.html',
        query: { slug, md: mdFile, returnKey, nosidebar: '1' },
        width: 640,
        height: 680
      });
      return { success: true };
    }));
  }
};

module.exports = {
  mediaImport,
  MEDIA_EXTENSIONS,
  mediaKindOf,
  slideMarkdownFor,
  importVisualMedia,
  importAudioFiles,
  importDropped,
  listUnlinkedMedia
};
