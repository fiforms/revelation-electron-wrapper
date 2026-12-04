// lib/pdfImport.js -- PDF and PowerPoint import: one full-screen image slide per page.
//
// Exports: selectPdf, selectPptx, importPdf, importPdfFile, nextPdfFolderName, pdfFolderExists,
//   isValidFolderName, parsePdfPageSize, extractPptxNotes.
// Callers: lib/mediaImport.js (IPC media-import:pdf-*, see there), which passes the parent window for
//   the native file dialogs. Used by the builder's PDF import window (http_admin/media-import/bulk-pdf.*)
//   and the Import Presentation page (http_admin/import-presentation.js, `standalone` / appendToMarkdown).
//
// External programs: Poppler pdfinfo (page size) and pdftoppm (pages -> JPEG), found by lib/popplerResolver.js
//   on every call; LibreOffice (lib/libreofficeResolver.js) converts .pptx/.ppt/.odp/.key to PDF first, and to
//   .pptx when the speaker notes have to be read from another format.
// Files: creates <presentationsDir>/<slug>/<folderName>/page-N.jpg (folderName defaults to the next free
//   image_import_NN; the window proposes pdf_import_NN). With appendToMarkdown it also rewrites the .md file.
// Security: slug/mdFile are confined by lib/pathSafety.js and the read-only opened-.revel slug is refused
//   (locatePresentation); folderName must match isValidFolderName.
//   pdfPath/sourcePath/pptxPath are absolute paths the renderer got from the native dialogs here; they are
//   only read.
// Errors are returned as { success: false, error, missingPoppler?, missingLibreOffice?, canceled? }.

const { dialog } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const unzipper = require('unzipper');
const xml2js = require('xml2js');
const yaml = require('js-yaml');
const { resolvePresentationDir, resolveInside } = require('./pathSafety');
const { resolvePopplerTools } = require('./popplerResolver');
const { POWERPOINT_EXTENSIONS, isPowerPointFile, convertToPdf, convertToPptx } = require('./libreofficeResolver');
const { parseFrontMatter } = require('./frontMatter');
const { assertWritableSlug } = require('./openedPresentation');

const FOLDER_NAME_RE = /^[A-Za-z0-9_-]+$/;
const isValidFolderName = (name) => typeof name === 'string' && FOLDER_NAME_RE.test(name) && name.length <= 100;

const pptxParser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: false });

const runExec = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) => {
    if (err) {
      const message = (stderr || err.message || '').trim();
      const wrapped = new Error(message || 'Command failed');
      wrapped.code = err.code;
      return reject(wrapped);
    }
    resolve(stdout || '');
  });
});

// If the path contains any character that breaks unquoted markdown links, wrap it
// in angle brackets (CommonMark syntax). Inside angle brackets, only %, < and >
// need encoding — % must go first so we don't double-encode the others.
const encodeMediaPath = (relPath) => {
  if (/^[A-Za-z0-9._\-/]+$/.test(relPath)) return relPath;
  const safe = relPath.split('').map((c) => {
    if (c === '%') return '%25';
    if (c === '<') return '%3C';
    if (c === '>') return '%3E';
    return c;
  }).join('');
  return `<${safe}>`;
};

const parsePdfPageSize = (infoText) => {
  const match = infoText.match(/Page\s+\d+\s+size:\s*([\d.]+)\s*x\s*([\d.]+)\s*(pts|pt|in|mm)/i)
    || infoText.match(/Page size:\s*([\d.]+)\s*x\s*([\d.]+)\s*(pts|pt|in|mm)/i);
  if (!match) return null;
  const rawWidth = Number(match[1]);
  const rawHeight = Number(match[2]);
  const unit = (match[3] || '').toLowerCase();
  if (!Number.isFinite(rawWidth) || !Number.isFinite(rawHeight) || rawWidth <= 0 || rawHeight <= 0) {
    return null;
  }
  let widthPts = rawWidth;
  let heightPts = rawHeight;
  if (unit === 'in') {
    widthPts = rawWidth * 72;
    heightPts = rawHeight * 72;
  } else if (unit === 'mm') {
    widthPts = (rawWidth / 25.4) * 72;
    heightPts = (rawHeight / 25.4) * 72;
  }
  return { widthPts, heightPts };
};

// --- PowerPoint speaker notes ---
const collectAText = (node, out = []) => {
  if (node == null) return out;
  if (typeof node === 'string' || typeof node === 'number') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectAText(item, out);
    return out;
  }
  if (typeof node !== 'object') return out;

  for (const [key, value] of Object.entries(node)) {
    if (key === 'a:t') {
      if (Array.isArray(value)) {
        for (const item of value) out.push(String(item));
      } else {
        out.push(String(value));
      }
    } else {
      collectAText(value, out);
    }
  }
  return out;
};

const collectNotesWithParagraphs = (obj) => {
  const lines = [];
  const walk = (node) => {
    if (node == null) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'a:p') {
        const ps = Array.isArray(value) ? value : [value];
        for (const p of ps) {
          const line = collectAText(p, []).join('').replace(/\s+/g, ' ').trim();
          if (line) lines.push(line);
        }
      } else {
        walk(value);
      }
    }
  };
  walk(obj);
  if (lines.length === 0) {
    const flat = collectAText(obj, []).join(' ').replace(/\s+/g, ' ').trim();
    if (flat) lines.push(flat);
  }
  return lines.join('\n\n');
};

// A notes page also holds placeholders for the slide number, header, footer, date and
// slide thumbnail; their text (e.g. the slide-number field) is not part of the notes.
const NON_NOTES_PLACEHOLDERS = new Set(['sldNum', 'hdr', 'ftr', 'dt', 'sldImg']);

const notesTextShapes = (notesObj) => {
  const shapes = notesObj?.['p:notes']?.['p:cSld']?.['p:spTree']?.['p:sp'];
  if (!shapes) return notesObj;
  const list = Array.isArray(shapes) ? shapes : [shapes];
  return list.filter((sp) => !NON_NOTES_PLACEHOLDERS.has(sp?.['p:nvSpPr']?.['p:nvPr']?.['p:ph']?.$?.type));
};

const findNotesTarget = (relsObj) => {
  const rels = relsObj?.Relationships?.Relationship;
  if (!rels) return null;
  const list = Array.isArray(rels) ? rels : [rels];
  const notesRel = list.find((rel) => rel?.$?.Type === 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide');
  return notesRel?.$?.Target ?? null;
};

const normalizeTargetPath = (target) => {
  if (!target) return null;
  const cleaned = target.replace(/^..\//, 'ppt/');
  return cleaned.startsWith('ppt/') ? cleaned : `ppt/${cleaned}`;
};

const readZipText = async (zip, entryPath) => {
  const entry = zip.files.find((file) => file.path === entryPath);
  if (!entry) return null;
  const buffer = await entry.buffer();
  return buffer.toString('utf8');
};

// Returns an array indexed by slide number (1-based) of notes text.
const extractPptxNotes = async (pptxPath) => {
  const zip = await unzipper.Open.file(pptxPath);
  const slideEntries = zip.files
    .filter((file) => /^ppt\/slides\/slide\d+\.xml$/.test(file.path))
    .sort((a, b) => {
      const na = Number(a.path.match(/slide(\d+)\.xml$/)?.[1] || 0);
      const nb = Number(b.path.match(/slide(\d+)\.xml$/)?.[1] || 0);
      return na - nb;
    });

  const notesBySlide = [];
  for (const slide of slideEntries) {
    const slideNum = Number(slide.path.match(/slide(\d+)\.xml$/)?.[1] || 0);
    if (!slideNum) continue;
    const relsXml = await readZipText(zip, `ppt/slides/_rels/slide${slideNum}.xml.rels`);
    if (!relsXml) {
      notesBySlide[slideNum] = '';
      continue;
    }
    const target = findNotesTarget(await pptxParser.parseStringPromise(relsXml));
    if (!target) {
      notesBySlide[slideNum] = '';
      continue;
    }
    const notesXml = await readZipText(zip, normalizeTargetPath(target));
    if (!notesXml) {
      notesBySlide[slideNum] = '';
      continue;
    }
    const notesObj = await pptxParser.parseStringPromise(notesXml);
    notesBySlide[slideNum] = collectNotesWithParagraphs(notesTextShapes(notesObj)).trim();
  }
  return notesBySlide;
};

// --- Poppler ---
const getPdfPageSize = async (tools, pdfPath) => {
  const info = await runExec(tools.pdfinfoPath, ['-f', '1', '-l', '1', pdfPath]);
  const parsed = parsePdfPageSize(info);
  if (!parsed) throw new Error('Unable to read PDF page size.');
  return parsed;
};

// --- Presentation checks ---
// The presentation folder and markdown file an import writes to. Returns { presDir, mdPath } or { error }.
// Throws for a slug or mdFile outside the presentations folder, and for the read-only copy of an opened
// .revel file (lib/openedPresentation.js). Shared with lib/mediaImport.js.
function locatePresentation(AppContext, slug, mdFile) {
  if (!slug) return { error: 'Presentation slug not provided.' };
  assertWritableSlug(slug);
  const presDir = resolvePresentationDir(AppContext.config.presentationsDir, slug);
  const mdPath = resolveInside(presDir, mdFile || 'presentation.md');
  if (!fs.existsSync(mdPath)) return { error: `Markdown file not found: ${mdFile || 'presentation.md'}` };
  return { presDir, mdPath };
}

function nextPdfFolderName(AppContext, { slug } = {}) {
  if (!slug) return { success: false, error: 'Presentation slug not provided.' };
  const presDir = resolvePresentationDir(AppContext.config.presentationsDir, slug);
  for (let idx = 1; idx < 1000; idx += 1) {
    const folderName = `pdf_import_${String(idx).padStart(2, '0')}`;
    if (!fs.existsSync(path.join(presDir, folderName))) return { success: true, folderName };
  }
  return { success: false, error: 'Unable to find available folder name.' };
}

function pdfFolderExists(AppContext, { slug, folderName } = {}) {
  if (!slug || !isValidFolderName(folderName)) return { exists: true };
  const presDir = resolvePresentationDir(AppContext.config.presentationsDir, slug);
  return { exists: fs.existsSync(path.join(presDir, folderName)) };
}

// --- File selection ---
// standalone: picking a file before the presentation exists (Import Presentation window).
async function selectPdf(AppContext, data = {}, parentWindow = null) {
  const { slug, mdFile, standalone, allowPowerPoint } = data;
  if (!standalone) {
    const located = locatePresentation(AppContext, slug, mdFile);
    if (located.error) return { success: false, error: located.error };
  }

  // allowPowerPoint: PowerPoint files are converted to PDF (LibreOffice) at import time.
  const filters = allowPowerPoint
    ? [
        { name: 'PDF, PowerPoint or Keynote', extensions: ['pdf', ...POWERPOINT_EXTENSIONS] },
        { name: 'PDF Files', extensions: ['pdf'] },
        { name: 'PowerPoint and Keynote Files', extensions: POWERPOINT_EXTENSIONS }
      ]
    : [{ name: 'PDF Files', extensions: ['pdf'] }];
  const { canceled, filePaths } = await dialog.showOpenDialog(parentWindow, {
    title: allowPowerPoint ? 'Select PDF, PowerPoint or Keynote to Import' : 'Select PDF to Import',
    properties: ['openFile'],
    filters
  });
  if (canceled || !filePaths.length) return { success: false, canceled: true, error: 'No file selected' };

  const pdfPath = filePaths[0];
  if (allowPowerPoint && isPowerPointFile(pdfPath)) {
    return { success: true, kind: 'powerpoint', sourcePath: pdfPath, filename: path.basename(pdfPath) };
  }

  try {
    const tools = await resolvePopplerTools(AppContext);
    const page = await getPdfPageSize(tools, pdfPath);
    return { success: true, pdfPath, filename: path.basename(pdfPath), page };
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { success: false, missingPoppler: true, error: 'Poppler (pdfinfo) was not found.' };
    }
    return { success: false, error: `pdfinfo failed: ${err.message}` };
  }
}

async function selectPptx(AppContext, data = {}, parentWindow = null) {
  const { slug, mdFile, standalone } = data;
  if (!standalone) {
    const located = locatePresentation(AppContext, slug, mdFile);
    if (located.error) return { success: false, error: located.error };
  }
  const { canceled, filePaths } = await dialog.showOpenDialog(parentWindow, {
    title: 'Select PPTX for Speaker Notes (Optional)',
    properties: ['openFile'],
    filters: [{ name: 'PowerPoint Files', extensions: ['pptx'] }]
  });
  if (canceled || !filePaths.length) return { success: false, canceled: true, error: 'No file selected' };
  const pptxPath = filePaths[0];
  return { success: true, pptxPath, filename: path.basename(pptxPath) };
}

// --- Import ---
// data.sourcePath: a PowerPoint/Keynote file to convert to PDF with LibreOffice first; otherwise
// data.pdfPath (see importPdfFile).
async function importPdf(AppContext, data = {}, parentWindow = null) {
  const { sourcePath } = data;
  if (!sourcePath) return importPdfFile(AppContext, data, parentWindow);
  if (!isPowerPointFile(sourcePath)) return { success: false, error: 'Unsupported file type for conversion.' };
  if (!data.slug) return { success: false, error: 'Presentation slug not provided.' };
  if (data.folderName && !isValidFolderName(data.folderName)) {
    return { success: false, error: 'Folder name can only contain letters, numbers, underscores, and hyphens.' };
  }

  let converted;
  try {
    converted = await convertToPdf(AppContext, sourcePath);
  } catch (err) {
    return { success: false, missingLibreOffice: !!err.missingLibreOffice, error: err.message };
  }
  try {
    // Speaker notes: .pptx/.ppsx are read directly; other formats (.odp, .ppt, .pps, .key)
    // are converted to .pptx first. Notes are optional, so a failed conversion just skips them.
    let notesPath = data.pptxPath || null;
    if (!notesPath) {
      const ext = path.extname(sourcePath).toLowerCase();
      if (ext === '.pptx' || ext === '.ppsx') {
        notesPath = sourcePath;
      } else {
        try {
          notesPath = await convertToPptx(AppContext, sourcePath, converted.workDir);
        } catch (err) {
          AppContext.log(`[pdfImport] Skipping speaker notes: ${err.message}`);
        }
      }
    }
    return await importPdfFile(AppContext, {
      ...data,
      sourcePath: undefined,
      pdfPath: converted.pdfPath,
      pptxPath: notesPath,
      notesOptional: !data.pptxPath
    }, parentWindow);
  } finally {
    fs.rmSync(converted.workDir, { recursive: true, force: true });
  }
}

// data: { slug, mdFile, pdfPath?, preset ('1080p'|'2160p'|'4k'|'hd'), dpi?, pptxPath?, notesOptional?,
//   folderName?, appendToMarkdown?, fitConfigHeight? }. Without pdfPath a file dialog is shown.
// Returns { success, count, folder, width, height, markdown }.
async function importPdfFile(AppContext, data = {}, parentWindow = null) {
  const {
    slug, mdFile, preset, pdfPath: providedPdfPath, dpi: providedDpi, pptxPath,
    folderName: providedFolderName, appendToMarkdown, fitConfigHeight
  } = data;
  const located = locatePresentation(AppContext, slug, mdFile);
  if (located.error) return { success: false, error: located.error };
  const { presDir, mdPath } = located;
  if (providedFolderName && !isValidFolderName(providedFolderName)) {
    return { success: false, error: 'Folder name can only contain letters, numbers, underscores, and hyphens.' };
  }

  const tools = await resolvePopplerTools(AppContext);
  let pdfPath = providedPdfPath;

  if (!pdfPath) {
    const { canceled, filePaths } = await dialog.showOpenDialog(parentWindow, {
      title: 'Select PDF to Import',
      properties: ['openFile'],
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
    });
    if (canceled || !filePaths.length) return { success: false, canceled: true, error: 'No file selected' };
    pdfPath = filePaths[0];
  }

  const getImportFolder = (customFolderName) => {
    const folderName = customFolderName || (() => {
      for (let idx = 1; idx < 1000; idx += 1) {
        const name = `image_import_${String(idx).padStart(2, '0')}`;
        if (!fs.existsSync(path.join(presDir, name))) return name;
      }
      throw new Error('Unable to find available folder name.');
    })();
    const folderPath = path.join(presDir, folderName);
    if (fs.existsSync(folderPath)) throw new Error(`Folder already exists: ${folderName}`);
    fs.mkdirSync(folderPath, { recursive: true });
    return { folderName, folderPath };
  };

  try {
    await runExec(tools.pdftoppmPath, ['-v']);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { success: false, missingPoppler: true, error: 'Poppler (pdftoppm) was not found.' };
    }
    return { success: false, error: `pdftoppm failed: ${err.message}` };
  }

  let pageSize = null;
  try {
    pageSize = await getPdfPageSize(tools, pdfPath);
  } catch (err) {
    if (err.code === 'ENOENT') {
      if (!Number.isFinite(Number(providedDpi))) {
        return { success: false, missingPoppler: true, error: 'Poppler (pdfinfo) was not found.' };
      }
      AppContext.log('[pdfImport] pdfinfo not found. Proceeding without page size info.');
    } else if (!Number.isFinite(Number(providedDpi))) {
      return { success: false, error: `pdfinfo failed: ${err.message}` };
    } else {
      AppContext.log(`[pdfImport] pdfinfo failed: ${err.message}`);
    }
  }

  let dpi = Number(providedDpi);
  let widthPx = null;
  let heightPx = null;

  if (!Number.isFinite(dpi) || dpi <= 0) {
    if (!pageSize) return { success: false, error: 'PDF page size unavailable for DPI calculation.' };
    const normalizedPreset = (preset || '').toLowerCase();
    const widthIn = pageSize.widthPts / 72;
    const heightIn = pageSize.heightPts / 72;
    // '1080p' / '2160p': fixed page height, width follows the page's aspect ratio.
    const heightPreset = { '1080p': 1080, '2160p': 2160 }[normalizedPreset];
    if (heightPreset) {
      dpi = heightPreset / heightIn;
    } else {
      const base = normalizedPreset === '4k' ? { width: 3840, height: 2160 } : { width: 1920, height: 1080 };
      dpi = pageSize.heightPts > pageSize.widthPts ? base.height / heightIn : base.width / widthIn;
    }
  }

  if (!Number.isFinite(dpi) || dpi <= 0) return { success: false, error: 'Invalid DPI provided.' };

  if (pageSize) {
    widthPx = Math.round(dpi * (pageSize.widthPts / 72));
    heightPx = Math.round(dpi * (pageSize.heightPts / 72));
  }

  // Read notes before creating the output folder so a bad PPTX leaves nothing behind.
  // notesOptional: notes were picked up implicitly (PowerPoint source), so skip them on failure.
  let notesBySlide = null;
  if (pptxPath) {
    try {
      if (!fs.existsSync(pptxPath)) throw new Error(`PPTX file not found: ${pptxPath}`);
      notesBySlide = await extractPptxNotes(pptxPath);
    } catch (err) {
      if (!data.notesOptional) return { success: false, error: `PPTX notes failed: ${err.message}` };
      AppContext.log(`[pdfImport] Skipping speaker notes: ${err.message}`);
    }
  }

  let importFolder;
  try {
    importFolder = getImportFolder(providedFolderName);
  } catch (err) {
    return { success: false, error: err.message };
  }
  const { folderName, folderPath } = importFolder;
  const failAndCleanUp = (result) => {
    fs.rmSync(folderPath, { recursive: true, force: true });
    return result;
  };

  try {
    await runExec(tools.pdftoppmPath, ['-jpeg', '-r', String(dpi), pdfPath, path.join(folderPath, 'page')]);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return failAndCleanUp({ success: false, missingPoppler: true, error: 'Poppler (pdftoppm) was not found.' });
    }
    return failAndCleanUp({ success: false, error: `pdftoppm failed: ${err.message}` });
  }

  const generated = fs.readdirSync(folderPath)
    .filter((name) => name.toLowerCase().endsWith('.jpg'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  if (!generated.length) return failAndCleanUp({ success: false, error: 'No pages were generated.' });

  const markdown = generated
    .map((filename, index) => {
      const encoded = encodeMediaPath(path.join(folderName, filename).replace(/\\/g, '/'));
      const notesText = notesBySlide ? (notesBySlide[index + 1] || '').trim() : '';
      if (!notesText) return `\n\n![fill](${encoded})\n\n---\n\n`;
      return `\n\n![fill](${encoded})\n\n:note:\n\n${notesText}\n\n---\n\n`;
    })
    .join('');

  // appendToMarkdown: write slides straight into the file (no builder open to insert them).
  if (appendToMarkdown) {
    let existing = fs.readFileSync(mdPath, 'utf-8');
    // fitConfigHeight: size the presentation to the pages — config.height as given,
    // config.width from the page aspect ratio.
    const fitHeight = Number(fitConfigHeight);
    if (pageSize && Number.isFinite(fitHeight) && fitHeight > 0) {
      const parsedExisting = parseFrontMatter(existing);
      // Leave unreadable front matter alone rather than replacing it with a bare config block.
      if (!parsedExisting.malformed) {
        const meta = parsedExisting.data;
        const config = meta.config && typeof meta.config === 'object' ? meta.config : {};
        config.width = Math.round(fitHeight * (pageSize.widthPts / pageSize.heightPts));
        config.height = Math.round(fitHeight);
        meta.config = config;
        existing = `---\n${yaml.dump(meta)}---\n${parsedExisting.body}`;
      }
    }
    const trimmedMarkdown = markdown.replace(/\s*---\s*$/, '\n');
    const hasBody = parseFrontMatter(existing).body.trim().length > 0;
    const prefix = hasBody ? `${existing.replace(/\s*$/, '')}\n\n---\n` : existing.replace(/\s*$/, '\n');
    fs.writeFileSync(mdPath, `${prefix}${trimmedMarkdown}`, 'utf-8');
  }

  AppContext.log(`📄 Imported ${generated.length} PDF pages into ${slug}/${folderName} at ${widthPx || '?'}x${heightPx || '?'}`);
  return { success: true, count: generated.length, folder: folderName, width: widthPx, height: heightPx, markdown };
}

module.exports = {
  locatePresentation,
  selectPdf,
  selectPptx,
  importPdf,
  importPdfFile,
  nextPdfFolderName,
  pdfFolderExists,
  isValidFolderName,
  parsePdfPageSize,
  extractPptxNotes,
  encodeMediaPath
};
