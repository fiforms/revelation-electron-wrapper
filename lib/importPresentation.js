// Presentation import, desktop side: from a .revel/.zip file (runZipImport) or from a hosted URL via
// its manifest.json (runUrlImport), plus recovery of media that is missing from the shared
// <presentationsDir>/_media library (importMissingMediaFromYaml).
// The pipelines themselves are in lib/importCore.js (no Electron; the Android app runs them too).
// This file adds what is desktop-only: the import window and file dialog, the validation and
// download prompts, ffmpeg thumbnails for downloaded media, the download-origin mark
// (originMark), sync peers for URL imports (presentationSyncPeers) and the transient opened-file slug.
// IPC channels: open-import-presentation, select-import-presentation-zip,
// import-presentation-zip, import-presentation-url, import-missing-media. Menu callback:
// menu:import-presentation. Also called directly by openedPresentation.js (read-only opens).
// Format and security notes: doc/dev/REVEL_FORMAT.md, doc/dev/REVEL_IMPLEMENTATION.md, and the
// security note at the top of importCore.js (untrusted media filenames).
const { getActiveFfmpegPath } = require('./ffmpegResolver');
const fs = require('fs');
const path = require('path');
const { BrowserWindow, dialog, app } = require('electron');
const { downloadToTemp } = require('./mediaLibrary');
const { resolveInside, slugify } = require('./pathSafety');
const ffmpeg = require('fluent-ffmpeg');
const { buildServerURL } = require('./serverUrl');
const { upsertSyncPeer } = require('./presentationSyncPeers');
const { OPEN_SLUG, assertWritableSlug } = require('./openedPresentation');
const { propagateOriginMark, markDownloaded } = require('./originMark');
const importCore = require('./importCore');
const {
  extractZipPresentation, downloadUrlPresentation, uniquePresentationDestPath, resolvePresentationDestPath,
  suggestZipSlug, validateZipPath
} = importCore;

const importPresentation = {
  register(ipcMain, AppContext) {
    AppContext.callbacks['menu:import-presentation'] = () => this.open(AppContext);

    // IPC Handler to open the Import Presentation window (same as menu action)
    ipcMain.handle('open-import-presentation', () => {
      this.open(AppContext);
    });

    ipcMain.handle('select-import-presentation-zip', async () => {
      try {
        const selection = await selectZipFile();
        if (!selection) {
          return { success: false, canceled: true };
        }
        return {
          success: true,
          zipPath: selection,
          suggestedSlug: suggestZipSlug(selection, AppContext.config.presentationsDir)
        };
      } catch (err) {
        AppContext.error('❌ ZIP selection failed:', err.message);
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle('import-presentation-zip', async (_event, payload = {}) => {
      try {
        return await this.runZipImport(payload, AppContext);
      } catch (err) {
        AppContext.error('❌ ZIP import failed:', err.message);
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle('import-presentation-url', async (_event, payload = {}) => {
      try {
        return await this.runUrlImport(payload, AppContext);
      } catch (err) {
        AppContext.error('❌ URL import failed:', err.message);
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle('import-missing-media', async (_event, slug) => {
      try {
        assertWritableSlug(slug);
        const presPath = resolvePresentationPath(slug, AppContext);
        const result = await importMissingMediaFromYaml(presPath, AppContext);
        return { success: true, ...result };
      } catch (err) {
        AppContext.error('❌ Import missing media failed:', err.message);
        return { success: false, error: err.message };
      }
    });
  },

  open(AppContext) {
    const importWin = new BrowserWindow({
      width: 780,
      height: 760,
      webPreferences: {
        preload: AppContext.preload,
      },
    });

    importWin.setMenu(null);
    const url = buildServerURL(AppContext.hostURL, AppContext.config.viteServerPort, AppContext.config.httpsEnabled);
    importWin.loadURL(`${url}/admin/import-presentation.html`);
  },

  // Extracts a .revel/.zip into the library. Steps and security notes are in
  // doc/dev/REVEL_IMPLEMENTATION.md ("Import and extraction"); also used by openedPresentation.js
  // for read-only opens. The file format is specified in doc/dev/REVEL_FORMAT.md.
  async runZipImport(payload, AppContext) {
    let zipPath = String(payload?.zipPath || '').trim();
    if (!zipPath) {
      const selection = await selectZipFile();
      if (!selection) {
        return { success: false, canceled: true };
      }
      zipPath = selection;
    }

    const validatedZipPath = validateZipPath(zipPath);
    const rawSlug = String(payload?.slug || '').trim();
    // The transient slug for a file opened from the OS is fixed, replaces any previous copy,
    // and is not passed through slugify (which would strip its leading underscore).
    const isOpenedFile = rawSlug === OPEN_SLUG;
    const requestedSlug = isOpenedFile ? OPEN_SLUG : slugify(rawSlug);
    if (rawSlug && !requestedSlug) {
      throw new Error('Destination slug is invalid.');
    }
    if (isOpenedFile) {
      fs.rmSync(path.join(AppContext.config.presentationsDir, OPEN_SLUG), { recursive: true, force: true });
    } else if (requestedSlug === OPEN_SLUG) {
      throw new Error('Destination slug is reserved.');
    }
    const destPath = requestedSlug
      ? resolvePresentationDestPath(AppContext.config.presentationsDir, requestedSlug)
      : uniquePresentationDestPath(
        AppContext.config.presentationsDir,
        slugify(path.basename(validatedZipPath, path.extname(validatedZipPath))) || 'presentation'
      );

    // Extraction enforces the .revel content rules (doc/dev/REVEL_FORMAT.md section 3.1): scripts,
    // executables, archives and hidden paths are skipped, SVG is sanitized, and size limits apply.
    return extractZipPresentation({
      zipPath: validatedZipPath,
      destPath,
      mediaDir: path.join(AppContext.config.presentationsDir, '_media'),
      appVersion: app.getVersion(),
      log: desktopLog(AppContext),
      hooks: {
        ...desktopMediaHooks(AppContext),
        confirmValidation: showValidationErrorDialog,
        // Keep the download-origin mark (Mark-of-the-Web / quarantine) of the archive on the documents
        // and other project files taken out of it, as archive tools do. Best effort.
        async onExtracted({ zipPath: source, destPath: dest, extraction }) {
          try {
            const marked = await propagateOriginMark(source, dest, extraction.names);
            if (marked) AppContext.log(`🏷️ Carried the download-origin mark onto ${marked} extracted file(s)`);
          } catch (err) {
            AppContext.log(`⚠️ Could not carry the download-origin mark: ${err.message}`);
          }
        }
      }
    });
  },

  async runUrlImport(payload, AppContext) {
    const result = await downloadUrlPresentation({
      url: payload?.url,
      presentationsDir: AppContext.config.presentationsDir,
      slug: payload?.slug,
      log: desktopLog(AppContext),
      hooks: { confirmValidation: showValidationErrorDialog }
    });
    if (!result.success) return result;
    const { slug, destPath, parsedInput, baseUrl, manifestUrl, manifest, downloaded, skipped, message, validation } = result;

    try {
      await markDownloaded(destPath, result.written, parsedInput.toString());
    } catch (err) {
      AppContext.log(`⚠️ Could not mark downloaded files: ${err.message}`);
    }

    touchPresentationIndex(AppContext);

    try {
      const now = new Date().toISOString();
      upsertSyncPeer(destPath, {
        kind: 'url',
        sourceUrl: parsedInput.toString(),
        baseUrl: baseUrl.toString(),
        manifestUrl,
        lastAction: 'import',
        lastActionAt: now
      });
      // A presentation hosted by the WordPress plugin can later be published back to the same
      // hosted copy, if this desktop is paired with that site.
      const hosted = detectHostedWordPressSource(manifest, parsedInput);
      if (hosted) {
        upsertSyncPeer(destPath, {
          kind: 'wordpress',
          siteBaseUrl: hosted.siteBaseUrl,
          remoteSlug: hosted.remoteSlug,
          presentationUrl: parsedInput.toString(),
          lastAction: 'import',
          lastActionAt: now,
          ...(hosted.base ? { base: hosted.base } : {})
        });
      }
    } catch (err) {
      AppContext.log(`⚠️ Failed to record sync peer for ${slug}: ${err.message}`);
    }

    return { success: true, slug, destPath, manifestUrl, downloaded, skipped, message, validation };
  }
};

function resolvePresentationPath(slug, AppContext) {
  if (!slug || typeof slug !== 'string') {
    throw new Error('Missing presentation slug.');
  }
  let presPath;
  try {
    presPath = resolveInside(AppContext.config.presentationsDir, slug);
  } catch {
    throw new Error('Invalid presentation slug.');
  }
  if (!fs.existsSync(presPath)) {
    throw new Error(`Presentation folder not found: ${presPath}`);
  }
  return presPath;
}

async function showValidationErrorDialog(errors, checked, context) {
  const fileList = errors.map((e) => `  • ${e.filename}: ${e.issue}`).join('\n');
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    buttons: ['Cancel Import', 'Import Anyway'],
    defaultId: 0,
    title: 'Validation Failed',
    message: `${errors.length} of ${checked} file(s) failed validation (${context}):`,
    detail: `${fileList}\n\nCancelling is strongly recommended. Only proceed if you understand the risk.`
  });
  return response === 1;
}

async function selectZipFile() {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Import Presentation',
    filters: [
      { name: 'REVELation Presentations', extensions: ['revel', 'zip'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile']
  });

  if (canceled || filePaths.length === 0) return null;
  return filePaths[0];
}

function touchPresentationIndex(AppContext) {
  const indexPath = path.join(AppContext.config.presentationsDir, 'index.json');
  if (!fs.existsSync(indexPath)) return;
  const time = new Date();
  fs.utimesSync(indexPath, time, time);
}

// Recognize a presentation hosted by the REVELation WordPress plugin. Current hosted manifests
// name their site and slug; older ones fall back to the /_revelation/<slug> page URL.
// siteBaseUrl is normalized the same way wordpress_publish stores pairings.
function detectHostedWordPressSource(manifest, parsedInput) {
  let siteUrl = typeof manifest?.siteUrl === 'string' ? manifest.siteUrl : '';
  let remoteSlug = typeof manifest?.remoteSlug === 'string' ? manifest.remoteSlug : '';
  if (!siteUrl || !remoteSlug) {
    const match = parsedInput.pathname.match(/^(.*?)\/_revelation\/([^/]+)(?:\/(?:embed\/?)?)?$/);
    if (!match) return null;
    siteUrl = `${parsedInput.origin}${match[1]}`;
    try {
      remoteSlug = decodeURIComponent(match[2]);
    } catch {
      return null;
    }
  }

  let site;
  try {
    site = new URL(siteUrl);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(site.protocol)) return null;
  site.search = '';
  site.hash = '';
  site.pathname = site.pathname.replace(/\/+$/, '') || '/';
  remoteSlug = remoteSlug.trim();
  if (!/^[a-z0-9_-]+$/i.test(remoteSlug)) return null;

  // Snapshot of what was downloaded, so the first sync back is a real three-way comparison.
  const hashed = (Array.isArray(manifest?.files) ? manifest.files : [])
    .filter((entry) => entry && typeof entry.filename === 'string' && typeof entry.sha1 === 'string' && entry.sha1);
  const base = hashed.length
    ? {
        revision: Math.max(0, Math.floor(Number(manifest.revision) || 0)),
        syncedAt: new Date().toISOString(),
        files: hashed.map((entry) => ({ filename: entry.filename, size: entry.size, sha1: entry.sha1 }))
      }
    : null;

  return {
    siteBaseUrl: site.toString().replace(/\/+$/, ''),
    remoteSlug,
    base
  };
}

// Desktop log lines go to the app log (AppContext.log); warnings stay on the console.
function desktopLog(AppContext) {
  return { log: (...args) => AppContext.log(...args), warn: (...args) => console.warn(...args) };
}

// The missing-media download as the desktop does it: ask first, download with mediaLibrary's
// downloader, and give each file an ffmpeg thumbnail.
function desktopMediaHooks(AppContext) {
  return {
    async confirmMediaDownload(count) {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        buttons: ['Download', 'Cancel'],
        title: 'Download Missing Media?',
        message: `The imported presentation references (${count}) media files that are missing from your library, but may be downloaded.`,
        detail: 'Should I attempt to download these now? Only do this for presentations that you trust. If you are unsure, click cancel and inspect the markdown first, then try importing again.'
      });
      return response === 0;
    },
    downloadToTemp: (url) => downloadToTemp(url),
    makeThumbnail(mediaPath, thumbPath, mediaType) {
      configureFfmpeg(AppContext);
      return makeWebpThumbnail(mediaPath, thumbPath, mediaType);
    }
  };
}

async function importMediaFromResources(importedPresFolder, AppContext) {
  return importCore.importMediaFromResources(
    importedPresFolder, path.join(AppContext.config.presentationsDir, '_media'), desktopLog(AppContext)
  );
}

async function importMissingMediaFromYaml(importedPresFolder, AppContext) {
  return importCore.importMissingMedia(
    importedPresFolder,
    path.join(AppContext.config.presentationsDir, '_media'),
    desktopMediaHooks(AppContext),
    desktopLog(AppContext)
  );
}

function configureFfmpeg(AppContext) {
  const ffmpegPath = getActiveFfmpegPath(AppContext);
  if (ffmpegPath) ffmpeg.setFfmpegPath(ffmpegPath);
}

// Overlaps mediaLibrary.js makeThumbnail(), but writes `.thumbnail.webp`; the library's own
// thumbnails are `.thumbnail.jpg` (delete-media-item treats .webp as legacy).
async function makeWebpThumbnail(mediaPath, targetPath, mediaType) {
  if (!fs.existsSync(mediaPath)) {
    throw new Error(`Source file not found: ${mediaPath}`);
  }

  return new Promise((resolve, reject) => {
    const command = ffmpeg(mediaPath)
      .outputOptions([
        '-vf', 'scale=w=512:h=512:force_original_aspect_ratio=decrease',
        '-vframes', '1'
      ])
      .output(targetPath)
      .on('end', resolve)
      .on('error', reject);

    if (mediaType === 'video') {
      command.seekInput('00:00:01.000');
    }

    command.run();
  });
}

// The two media helpers are exported for tests/importMedia.test.js only; slugify for openedPresentation.js.
module.exports = { importPresentation, importMediaFromResources, importMissingMediaFromYaml };
