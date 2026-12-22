// importCore.js: the presentation import pipelines with no Electron in them, shared by the desktop
// (lib/importPresentation.js, which adds dialogs, ffmpeg thumbnails, download-origin marks and sync
// peers) and the Android app (android/node/import.js, Node 18 under nodejs-mobile).
//
//   extractZipPresentation({ zipPath, destPath, mediaDir, appVersion, hooks, log })
//       .revel/.zip -> destPath: revelFormat.extractRevelArchive (content rules, SVG sanitizing, size
//       limits) -> hooks.onExtracted -> check files against manifest.json (size/sha1; a mismatch asks
//       hooks.confirmValidation) -> move _resources/_media into the shared library -> offer to
//       download missing media -> delete top-level .html and _resources -> touch .md files.
//   downloadUrlPresentation({ url, presentationsDir, slug, hooks, log })
//       A hosted presentation, via its manifest.json: each listed file streamed to disk (httpUtil)
//       under the same name/signature/SVG rules. Returns what the caller needs to record the source.
//   importMediaFromResources(folder, mediaDir, log), importMissingMedia(folder, mediaDir, hooks, log)
//   importUrlMedia({ destPath, mediaDir, baseUrl, hooks, log })
//       After downloadUrlPresentation: bundled _resources/_media into the library (as for a .revel),
//       then the front matter's media from the source's own library (<baseUrl>/../_media/, where a
//       REVELation server keeps it, with its sidecar and thumbnail), then any other download
//       addresses (asking first). Used by the Android app; the desktop's URL import does not call it.
//   Path helpers: uniquePresentationDestPath, resolvePresentationDestPath, suggestZipSlug,
//   validateZipPath, touchPresentationMarkdownFiles.
//
// hooks (all optional):
//   confirmValidation(errors, checked, context) -> Promise<bool>   default: proceed
//   confirmMediaDownload(count) -> Promise<bool>                    default: do not download
//   downloadToTemp(url) -> Promise<tmpPath>                         required to download missing media
//   makeThumbnail(mediaPath, thumbPath, mediaType) -> Promise       default: no thumbnail written
//   sourceMediaBase: URL      a library to fetch missing media from first, without asking (the
//                             server the presentation itself was imported from); set by importUrlMedia
//   onExtracted({ zipPath, destPath, extraction }) -> Promise
//   chooseExisting({ presentationId, matches }) -> Promise<{ slug } | { canceled: true } | null>
//       Asked when the incoming presentation's manifest presentationId matches library folders
//       (matches: their slugs). { slug } (one of matches) updates that folder in place: a .revel
//       replaces it, a URL import becomes a one-way sync (unchanged files, by sha1, are copied from
//       the old folder instead of downloaded; files gone from the source are dropped). null
//       imports a separate copy. Without the hook every import is a new copy.
//   onProgress({ phase: 'files' | 'media', done, total }) before each download.
// log: { log, warn } (default console).
//
// Security: the media `filename` values read from an imported file's front matter / media sidecars
// are untrusted. They must pass pathSafety.isSafeMediaFilename (plain basename, not a prohibited
// type) before being joined onto the shared `_media` path; entries that fail are skipped with a
// warning. Library files are written with COPYFILE_EXCL so an existing one is never overwritten.
// Downloads are vetted with revelFormat.vetFileOnDisk before they enter `_media`.
// Format and security notes: doc/dev/REVEL_FORMAT.md, doc/dev/REVEL_IMPLEMENTATION.md.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isSafeMediaFilename, resolveInside, slugify } = require('./pathSafety');
const {
  extractRevelArchive, compareVersions, isProhibitedName, isUnsafeEntryName, hasHiddenSegment, prohibitionReason,
  sanitizeSvg, finalExtension, vetFileOnDisk, MAX_TOTAL_BYTES, MAX_SVG_BYTES
} = require('./revelFormat');
const { downloadToFile, fetchBuffer, DEFAULT_MAX_FILE_BYTES, DEFAULT_MAX_BUFFER_BYTES } = require('./httpUtil');
const { parseFrontMatter } = require('./frontMatter');
const { normalizePresentationId, readPresentationId, findPresentationsById } = require('./presentationManifest');

const consoleLog = { log: (...a) => console.log(...a), warn: (...a) => console.warn(...a) };

// --- .revel / .zip --------------------------------------------------------------------------

async function extractZipPresentation({ zipPath, destPath, mediaDir, appVersion = '', hooks = {}, log = consoleLog }) {
  let extraction;
  try {
    extraction = await extractRevelArchive(zipPath, destPath);
  } catch (err) {
    fs.rmSync(destPath, { recursive: true, force: true });
    throw err;
  }
  if (hooks.onExtracted) await hooks.onExtracted({ zipPath, destPath, extraction });
  // Files that were dropped or rewritten no longer match the manifest, so do not validate them.
  const notValidated = new Set([...extraction.skipped.map((s) => s.name), ...extraction.cleaned]);

  let validation = null;
  let newerVersion = null;
  const bundledManifestPath = path.join(destPath, 'manifest.json');
  if (fs.existsSync(bundledManifestPath)) {
    let manifestData = null;
    try {
      manifestData = JSON.parse(fs.readFileSync(bundledManifestPath, 'utf-8'));
    } catch {
      log.log('⚠️ ZIP manifest.json could not be parsed — skipping validation');
    }
    if (manifestData) {
      const fileVersion = String(manifestData.appVersion || '').trim();
      if (fileVersion && appVersion && compareVersions(fileVersion, appVersion) > 0) {
        newerVersion = { fileVersion, appVersion };
        log.log(`⚠️ File was made by a newer version (${fileVersion}); this is ${appVersion}`);
      }
      const { errors, checked } = await validateAgainstManifest(destPath, manifestData, notValidated);
      if (errors.length > 0) {
        const proceed = hooks.confirmValidation ? await hooks.confirmValidation(errors, checked, 'ZIP extraction') : true;
        if (!proceed) {
          fs.rmSync(destPath, { recursive: true, force: true });
          return { success: false, canceled: true, error: 'Import cancelled: validation failed.' };
        }
      }
      validation = { passed: errors.length === 0, checked, errors };
    }
  }

  const presentationsDir = path.dirname(destPath);
  const existing = await chooseExistingCopy(hooks, presentationsDir, readPresentationId(destPath), [path.basename(destPath)]);
  if (existing.canceled) {
    fs.rmSync(destPath, { recursive: true, force: true });
    return { success: false, canceled: true, error: 'Import cancelled.' };
  }

  let media;
  try {
    await importMediaFromResources(destPath, mediaDir, log);
    media = await importMissingMedia(destPath, mediaDir, hooks, log);
  } catch (err) {
    fs.rmSync(destPath, { recursive: true, force: true });
    throw err;
  }

  for (const file of fs.readdirSync(destPath)) {
    const fullPath = path.join(destPath, file);
    if (file.endsWith('.html') && fs.statSync(fullPath).isFile()) {
      fs.unlinkSync(fullPath);
    }
  }
  fs.rmSync(path.join(destPath, '_resources'), { recursive: true, force: true });

  if (existing.slug) {
    const target = path.join(presentationsDir, existing.slug);
    replacePresentationFolder(destPath, target);
    destPath = target;
  }
  touchPresentationMarkdownFiles(destPath);

  const slug = path.basename(destPath);
  log.log(`📥 ${existing.slug ? 'Updated' : 'Imported'} presentation ZIP into ${destPath}`);

  const skippedCount = extraction.skipped.length;
  if (skippedCount) {
    log.log(`⚠️ Skipped ${skippedCount} prohibited entr${skippedCount === 1 ? 'y' : 'ies'}: ${extraction.skipped.map((s) => s.name).join(', ')}`);
  }
  const notes = [];
  if (skippedCount) notes.push(`${skippedCount} prohibited file${skippedCount === 1 ? '' : 's'} skipped`);
  if (newerVersion) notes.push(`made by newer version ${newerVersion.fileVersion}`);

  return {
    success: true,
    slug,
    destPath,
    skipped: extraction.skipped,
    cleaned: extraction.cleaned,
    newerVersion,
    media,
    updated: !!existing.slug,
    message: `${existing.slug ? 'Updated' : 'Imported ZIP into'} ${slug}${notes.length ? ` (${notes.join('; ')})` : ''}`,
    validation
  };
}

// --- URL (hosted presentation + manifest.json) ----------------------------------------------

async function downloadUrlPresentation({ url, presentationsDir, slug: requestedSlug = '', hooks = {}, log = consoleLog }) {
  url = String(url || '').trim();
  if (!url) {
    throw new Error('A presentation URL is required.');
  }

  const parsedInput = parseHttpUrl(url);
  const resolvedRemote = await resolveRemotePresentationSource(parsedInput);
  const { baseUrl, manifestUrl, manifest } = resolvedRemote;
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Manifest is empty or invalid JSON.');
  }
  if (!Array.isArray(manifest.files) || !manifest.files.length) {
    throw new Error('Manifest is missing a non-empty files array.');
  }

  const existing = await chooseExistingCopy(hooks, presentationsDir, manifest.presentationId, []);
  if (existing.canceled) return { success: false, canceled: true, error: 'Import cancelled.' };

  const slug = existing.slug || slugify(String(requestedSlug || '').trim()) || buildDefaultSlugFromUrl(baseUrl);
  if (!slug) {
    throw new Error('Unable to determine a valid destination slug.');
  }

  const presentationsBase = path.resolve(presentationsDir);
  const finalPath = path.resolve(presentationsBase, slug);
  if (!finalPath.startsWith(presentationsBase + path.sep)) {
    throw new Error('Invalid destination slug.');
  }
  if (!existing.slug && fs.existsSync(finalPath)) {
    throw new Error(`Presentation slug already exists: ${slug}`);
  }
  // An update is built beside the old copy (hidden, so the index skips it) and swapped in at the end,
  // so a failed or cancelled download leaves the old copy as it was.
  const reuseDir = existing.slug ? finalPath : null;
  let destPath = existing.slug
    ? path.join(presentationsBase, `.incoming-${crypto.randomBytes(6).toString('hex')}`)
    : finalPath;

  fs.mkdirSync(destPath, { recursive: true });

  let downloaded = 0;
  let reused = 0;
  let totalBytes = 0;
  const validationErrors = [];
  let validationChecked = 0;
  const urlSkipped = [];
  const urlWritten = [];

  try {
    const totalFiles = manifest.files.length;
    for (const [index, manifestEntry] of manifest.files.entries()) {
      if (hooks.onProgress) hooks.onProgress({ phase: 'files', done: index, total: totalFiles });
      const relPath = normalizeManifestPath(manifestEntry);
      if (!relPath) continue;

      // Same content rules as a .revel (doc/dev/REVEL_FORMAT.md section 3.1).
      if (isUnsafeEntryName(relPath)) { urlSkipped.push(relPath); continue; }
      if (relPath !== 'manifest.json' && (hasHiddenSegment(relPath) || isProhibitedName(relPath))) {
        if (!hasHiddenSegment(relPath)) urlSkipped.push(relPath);
        continue;
      }

      const sourceUrl = new URL(relPath, baseUrl).toString();
      const targetPath = resolveManifestTarget(destPath, relPath);

      fs.mkdirSync(path.dirname(targetPath), { recursive: true });

      if (relPath === 'manifest.json') {
        fs.writeFileSync(targetPath, await fetchBuffer(sourceUrl));
        downloaded += 1;
        urlWritten.push(relPath);
        continue;
      }

      // Sync: the old copy already has this exact file (it passed the content rules when it came in).
      if (reuseDir && await copyIfUnchanged(manifestEntry, resolveManifestTarget(reuseDir, relPath), targetPath)) {
        reused += 1;
        urlWritten.push(relPath);
        continue;
      }

      // Stream to a sibling temp file: media can be several GB, so nothing is held in memory.
      // Size and sha1 are computed on the stream. A file may be at most DEFAULT_MAX_FILE_BYTES, and the
      // whole presentation at most MAX_TOTAL_BYTES (the same total limit a .revel has). An SVG must
      // fit the sanitizer's limit, and one that does not is skipped like any other unsafe file.
      const isSvg = finalExtension(relPath) === '.svg';
      const partPath = `${targetPath}.part-${crypto.randomBytes(6).toString('hex')}`;
      let received;
      try {
        received = await downloadToFile(sourceUrl, partPath, {
          maxBytes: isSvg ? MAX_SVG_BYTES : Math.min(DEFAULT_MAX_FILE_BYTES, MAX_TOTAL_BYTES - totalBytes)
        });
      } catch (err) {
        if (err.code === 'too-large' && isSvg) { urlSkipped.push(relPath); continue; }
        if (err.code === 'too-large') {
          throw new Error(`${relPath} is too large to import (limit ${formatBytes(MAX_TOTAL_BYTES)} for the whole presentation).`);
        }
        throw err;
      }
      totalBytes += received.size;

      // Validate size and sha1 from manifest entry metadata (new-format manifests only)
      if (manifestEntry && typeof manifestEntry === 'object') {
        const { size: expectedSize, sha1: expectedSha1 } = manifestEntry;
        if (expectedSize !== undefined || expectedSha1) {
          validationChecked++;
          if (expectedSize !== undefined && received.size !== expectedSize) {
            validationErrors.push({
              filename: relPath,
              issue: `Size mismatch: expected ${expectedSize} B, got ${received.size} B`
            });
          } else if (expectedSha1 && received.sha1 !== expectedSha1) {
            validationErrors.push({ filename: relPath, issue: 'SHA1 mismatch — file may be corrupted' });
          }
        }
      }

      // Content checks come after validation, which compares the bytes as hosted.
      if (prohibitionReason(relPath, received.head)) {
        fs.rmSync(partPath, { force: true });
        urlSkipped.push(relPath);
        continue;
      }
      if (isSvg) {
        // finalExtension() also catches "a.svg." / "a.svg " (trailing dot or space, which Windows strips).
        const cleaned = sanitizeSvg(fs.readFileSync(partPath));
        fs.rmSync(partPath, { force: true });
        if (!cleaned.ok) { urlSkipped.push(relPath); continue; }
        fs.writeFileSync(targetPath, cleaned.text, 'utf8');
      } else {
        fs.renameSync(partPath, targetPath);
      }
      downloaded += 1;
      urlWritten.push(relPath);
    }
  } catch (err) {
    fs.rmSync(destPath, { recursive: true, force: true });
    throw err;
  }

  if (validationErrors.length > 0) {
    const proceed = hooks.confirmValidation
      ? await hooks.confirmValidation(validationErrors, validationChecked, 'URL download')
      : true;
    if (!proceed) {
      fs.rmSync(destPath, { recursive: true, force: true });
      return { success: false, canceled: true, error: 'Import cancelled: validation failed.' };
    }
  }

  const validation = validationChecked > 0
    ? { passed: validationErrors.length === 0, checked: validationChecked, errors: validationErrors }
    : null;

  if (urlSkipped.length) {
    log.log(`⚠️ Skipped ${urlSkipped.length} prohibited file(s) from URL import: ${urlSkipped.join(', ')}`);
  }

  if (reuseDir) {
    replacePresentationFolder(destPath, finalPath);
    destPath = finalPath;
  }
  touchPresentationMarkdownFiles(destPath);
  log.log(`📥 ${reuseDir ? 'Updated' : 'Imported'} presentation from URL into ${destPath} (${downloaded} downloaded, ${reused} unchanged)`);
  const skippedNote = urlSkipped.length ? ` (${urlSkipped.length} prohibited file${urlSkipped.length === 1 ? '' : 's'} skipped)` : '';

  return {
    success: true,
    slug,
    destPath,
    parsedInput,
    baseUrl,
    manifestUrl,
    manifest,
    downloaded,
    reused,
    updated: !!reuseDir,
    written: urlWritten,
    skipped: urlSkipped,
    message: reuseDir
      ? `Updated ${slug}: ${downloaded} file${downloaded === 1 ? '' : 's'} downloaded, ${reused} unchanged${skippedNote}`
      : `Imported ${downloaded} files into ${slug}${skippedNote}`,
    validation
  };
}

// --- Updating an existing copy (same presentationId) ----------------------------------------

// { slug } to update, { canceled: true }, or {} for a new copy. `exclude`: slugs that are the
// incoming copy itself (a .revel is extracted before its manifest can be read).
async function chooseExistingCopy(hooks, presentationsDir, presentationId, exclude) {
  const id = normalizePresentationId(presentationId);
  if (!hooks.chooseExisting || !id) return {};
  const matches = findPresentationsById(presentationsDir, id).filter((slug) => !exclude.includes(slug));
  if (!matches.length) return {};
  const choice = await hooks.chooseExisting({ presentationId: id, matches });
  if (choice?.canceled) return { canceled: true };
  if (choice?.slug && matches.includes(choice.slug)) return { slug: choice.slug };
  return {};
}

// Copies `localPath` to `targetPath` when the manifest entry has a sha1 and the local file matches it.
async function copyIfUnchanged(manifestEntry, localPath, targetPath) {
  if (!manifestEntry || typeof manifestEntry !== 'object' || !manifestEntry.sha1) return false;
  let stat;
  try { stat = fs.lstatSync(localPath); } catch { return false; }
  if (!stat.isFile()) return false;
  if (manifestEntry.size !== undefined && stat.size !== manifestEntry.size) return false;
  if (await hashFileSha1(localPath) !== manifestEntry.sha1) return false;
  fs.copyFileSync(localPath, targetPath);
  return true;
}

// Puts the folder `stagedPath` where `targetPath` is, removing the old one. If the swap fails
// halfway the old folder is put back.
function replacePresentationFolder(stagedPath, targetPath) {
  const aside = path.join(path.dirname(targetPath), `.replaced-${crypto.randomBytes(6).toString('hex')}`);
  fs.renameSync(targetPath, aside);
  try {
    fs.renameSync(stagedPath, targetPath);
  } catch (err) {
    fs.renameSync(aside, targetPath);
    fs.rmSync(stagedPath, { recursive: true, force: true });
    throw err;
  }
  fs.rmSync(aside, { recursive: true, force: true });
}

// --- Destination paths ----------------------------------------------------------------------

function randomFourDigits() {
  return String(1000 + Math.floor(Math.random() * 9000));
}

function buildDefaultSlugFromUrl(baseUrl) {
  const parts = baseUrl.pathname.split('/').filter(Boolean);
  let base = parts.length ? parts[parts.length - 1] : 'presentation';
  base = slugify(base);
  if (!base) base = 'presentation';
  return `${base}-${randomFourDigits()}`;
}

function uniquePresentationDestPath(presentationsDir, baseSlug) {
  const initial = path.join(presentationsDir, baseSlug);
  if (!fs.existsSync(initial)) return initial;

  let candidate = `${initial}_${Date.now()}`;
  while (fs.existsSync(candidate)) {
    candidate = `${candidate}_1`;
  }
  return candidate;
}

function resolvePresentationDestPath(presentationsDir, slug) {
  let candidate;
  try {
    candidate = resolveInside(presentationsDir, slug);
  } catch {
    throw new Error('Invalid destination slug.');
  }
  if (fs.existsSync(candidate)) {
    throw new Error(`Presentation slug already exists: ${slug}`);
  }
  return candidate;
}

function suggestZipSlug(zipPath, presentationsDir) {
  const baseSlug = slugify(path.basename(zipPath, path.extname(zipPath))) || 'presentation';
  const baseDir = path.resolve(presentationsDir);

  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = `${baseSlug}-${randomFourDigits()}`;
    const fullPath = path.resolve(baseDir, candidate);
    if (!fullPath.startsWith(baseDir + path.sep)) continue;
    if (!fs.existsSync(fullPath)) return candidate;
  }

  return `${baseSlug}-${Date.now().toString().slice(-4)}`;
}

function validateZipPath(zipPath) {
  if (!zipPath) {
    throw new Error('ZIP file path is required.');
  }
  const normalized = path.resolve(zipPath);
  if (!fs.existsSync(normalized) || !fs.statSync(normalized).isFile()) {
    throw new Error('Selected ZIP file was not found.');
  }
  const ext = path.extname(normalized).toLowerCase();
  if (ext !== '.zip' && ext !== '.revel') {
    throw new Error('Selected file is not a ZIP archive.');
  }
  return normalized;
}

// --- Manifest checks ------------------------------------------------------------------------

function hashFileSha1(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1');
    fs.createReadStream(filePath)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

async function validateAgainstManifest(destPath, manifestData, exclude = new Set()) {
  const errors = [];
  let checked = 0;

  const entries = Array.isArray(manifestData?.files) ? manifestData.files : [];
  for (const entry of entries) {
    const filename = entry?.filename;
    if (!filename || filename === 'manifest.json') continue;
    if (exclude.has(filename)) continue;
    if (entry.size === undefined && !entry.sha1) continue;

    checked++;
    const filePath = path.join(destPath, filename);

    if (!fs.existsSync(filePath)) {
      errors.push({ filename, issue: 'File missing after extraction' });
      continue;
    }

    if (entry.size !== undefined) {
      const actual = fs.statSync(filePath).size;
      if (actual !== entry.size) {
        errors.push({ filename, issue: `Size mismatch: expected ${entry.size} B, got ${actual} B` });
        continue;
      }
    }

    if (entry.sha1) {
      const actual = await hashFileSha1(filePath);
      if (actual !== entry.sha1) {
        errors.push({ filename, issue: 'SHA1 mismatch — file may be corrupted' });
      }
    }
  }

  return { errors, checked };
}

function touchPresentationMarkdownFiles(presentationPath) {
  if (!fs.existsSync(presentationPath)) return;
  const mdFiles = fs
    .readdirSync(presentationPath)
    .filter((file) => file.endsWith('.md') && file !== '__builder_temp.md');
  if (!mdFiles.length) return;

  // Bump mtime enough to be reliably observed by file watchers.
  const touchedTime = new Date(Date.now() + 2000);
  for (const mdFile of mdFiles) {
    const mdPath = path.join(presentationPath, mdFile);
    if (!fs.existsSync(mdPath)) continue;
    fs.utimesSync(mdPath, touchedTime, touchedTime);
  }
}

// --- Hosted presentation resolution ---------------------------------------------------------

function parseHttpUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('URL must start with http:// or https://');
  }

  return parsed;
}

function derivePresentationBaseUrl(parsed) {
  const base = new URL(parsed.toString());
  base.search = '';
  base.hash = '';

  if (/\/index\.html?$/i.test(base.pathname)) {
    base.pathname = base.pathname.replace(/\/index\.html?$/i, '/');
  } else if (!base.pathname.endsWith('/')) {
    const idx = base.pathname.lastIndexOf('/');
    base.pathname = idx >= 0 ? `${base.pathname.slice(0, idx + 1)}` : '/';
  }

  return base;
}

async function resolveRemotePresentationSource(parsedInput) {
  const requestedBaseUrl = derivePresentationBaseUrl(parsedInput);
  const requestedManifestUrl = new URL('manifest.json', requestedBaseUrl).toString();

  try {
    return {
      baseUrl: requestedBaseUrl,
      manifestUrl: requestedManifestUrl,
      manifest: await fetchJson(requestedManifestUrl)
    };
  } catch (manifestErr) {
    const pageHtml = await fetchText(requestedBaseUrl.toString());
    const canonicalBaseHref = extractHtmlBaseHref(pageHtml, requestedBaseUrl);
    if (!canonicalBaseHref) {
      throw manifestErr;
    }

    const canonicalBaseUrl = derivePresentationBaseUrl(parseHttpUrl(canonicalBaseHref));
    const canonicalManifestUrl = new URL('manifest.json', canonicalBaseUrl).toString();

    try {
      return {
        baseUrl: canonicalBaseUrl,
        manifestUrl: canonicalManifestUrl,
        manifest: await fetchJson(canonicalManifestUrl)
      };
    } catch (canonicalErr) {
      throw new Error(
        `Failed to load manifest from ${requestedManifestUrl} and fallback ${canonicalManifestUrl}: ${canonicalErr.message}`
      );
    }
  }
}

function extractHtmlBaseHref(html, fallbackUrl) {
  const match = String(html || '').match(/<base\s+[^>]*href=(["'])(.*?)\1/i);
  if (!match || !match[2]) {
    return '';
  }

  try {
    return new URL(match[2], fallbackUrl).toString();
  } catch {
    return '';
  }
}

function normalizeManifestPath(entry) {
  let rawPath = entry;
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    rawPath = entry.filename;
  }

  if (typeof rawPath !== 'string') {
    throw new Error('Manifest files array entries must be string paths or objects with a filename field.');
  }

  let rel = rawPath.trim();
  rel = rel.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!rel || rel.endsWith('/')) return null;
  if (rel.startsWith('/')) {
    throw new Error(`Manifest file path cannot be absolute: ${rawPath}`);
  }

  const segments = rel.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Manifest file path is invalid: ${rawPath}`);
  }

  return rel;
}

function resolveManifestTarget(destPath, relPath) {
  try {
    return resolveInside(destPath, relPath);
  } catch {
    throw new Error(`Manifest file path escapes destination folder: ${relPath}`);
  }
}

// Small bodies only (manifest, page HTML): read into memory with httpUtil's buffer cap.
function fetchJson(url) {
  return fetchBuffer(url).then((buffer) => {
    try {
      return JSON.parse(buffer.toString('utf8'));
    } catch {
      throw new Error(`Invalid JSON at ${url}`);
    }
  });
}

function fetchText(url) {
  return fetchBuffer(url).then((buffer) => buffer.toString('utf8'));
}

function formatBytes(bytes) {
  const gib = bytes / (1024 * 1024 * 1024);
  return gib >= 1 ? `${gib.toFixed(gib >= 10 ? 0 : 1)} GiB` : `${Math.round(bytes / (1024 * 1024))} MiB`;
}

// --- Media into the shared _media library ---------------------------------------------------

async function importMediaFromResources(importedPresFolder, mediaDir, log = consoleLog) {
  const resMediaPath = path.join(importedPresFolder, '_resources', '_media');
  if (!fs.existsSync(resMediaPath)) return;

  const jsonFiles = fs.readdirSync(resMediaPath).filter(f => f.endsWith('.json'));
  if (!jsonFiles.length) return;

  log.log(`📥 Importing ${jsonFiles.length} media assets from ${resMediaPath}`);

  fs.mkdirSync(mediaDir, { recursive: true });

  for (const jsonFile of jsonFiles) {
    const metaPath = path.join(resMediaPath, jsonFile);
    let metadata = {};

    try {
      metadata = JSON.parse(fs.readFileSync(metaPath, 'utf8')) || {};
    } catch (err) {
      log.warn(`⚠️ Could not parse metadata for ${jsonFile}: ${err.message}`);
      continue;
    }

    const filename = metadata.filename;
    if (!filename) {
      log.warn(`⚠️ Skipping ${jsonFile}: missing filename`);
      continue;
    }
    // Untrusted: also covers the variant name, which is copied into the library sidecar below.
    if (!isSafeMediaFilename(filename)
      || (metadata.large_variant?.filename && !isSafeMediaFilename(metadata.large_variant.filename))) {
      log.warn(`⚠️ Skipping ${jsonFile}: unsafe media filename`);
      continue;
    }

    const mediaFile = path.join(resMediaPath, filename);
    const destFile = path.join(mediaDir, filename);
    const destMeta = path.join(mediaDir, jsonFile);

    try {
      if (fs.existsSync(mediaFile)) {
        fs.copyFileSync(mediaFile, destFile, fs.constants.COPYFILE_EXCL);
      } else {
        log.warn(`⚠️ Missing media file: ${filename}`);
      }

      fs.copyFileSync(metaPath, destMeta, fs.constants.COPYFILE_EXCL);

      const thumbFile = mediaFile + '.thumbnail.jpg';
      if (fs.existsSync(thumbFile)) {
        fs.copyFileSync(thumbFile, path.join(mediaDir, path.basename(thumbFile)), fs.constants.COPYFILE_EXCL);
      }

      if (metadata.large_variant?.filename) {
        const largeFile = path.join(resMediaPath, metadata.large_variant.filename);
        if (fs.existsSync(largeFile)) {
          fs.copyFileSync(
            largeFile,
            path.join(mediaDir, metadata.large_variant.filename),
            fs.constants.COPYFILE_EXCL
          );
        } else {
          log.warn(`⚠️ Large variant missing: ${metadata.large_variant.filename}`);
        }
      }

      log.log(`✅ Imported ${filename}`);
    } catch (err) {
      log.warn(`⚠️ Error importing ${filename}: ${err.message}`);
    }
  }

  log.log('✅ Finished importing media from _resources/_media');
}

// Media named in the front matter (`media:`) but absent from the library, downloaded from its
// url_direct / url_library / url_origin once hooks.confirmMediaDownload agrees.
async function importMissingMedia(importedPresFolder, mediaDir, hooks = {}, log = consoleLog) {
  const none = { missingCount: 0, downloadedCount: 0, largeDownloaded: 0, skipped: false };
  const mdFiles = fs.readdirSync(importedPresFolder).filter(f => f.endsWith('.md'));
  if (!mdFiles.length) return none;

  fs.mkdirSync(mediaDir, { recursive: true });

  const missingQueue = new Map();
  const largeVariantQueue = new Map();

  for (const md of mdFiles) {
    const mdPath = path.join(importedPresFolder, md);
    const content = fs.readFileSync(mdPath, 'utf8');
    const parsedFrontMatter = parseFrontMatter(content);
    if (!parsedFrontMatter.hasFrontMatter) continue;
    if (parsedFrontMatter.malformed) {
      log.warn(`⚠️ Could not parse YAML in ${md}: ${parsedFrontMatter.error.message}`);
      continue;
    }
    const frontMatter = parsedFrontMatter.data;

    if (!frontMatter.media || typeof frontMatter.media !== 'object') continue;

    for (const [tag, rawInfo] of Object.entries(frontMatter.media)) {
      if (!rawInfo || typeof rawInfo !== 'object') continue;
      let info = rawInfo;

      const filename = info.filename;
      if (!filename) {
        log.warn(`⚠️ Missing filename for media tag ${tag} in ${md}`);
        continue;
      }
      if (!isSafeMediaFilename(filename)) {
        log.warn(`⚠️ Skipping media tag ${tag} in ${md}: unsafe filename`);
        continue;
      }
      if (info.large_variant?.filename && !isSafeMediaFilename(info.large_variant.filename)) {
        // Drop just the variant, so the unsafe name is neither downloaded nor written to the sidecar.
        log.warn(`⚠️ Ignoring large variant of ${filename} in ${md}: unsafe filename`);
        info = { ...info, large_variant: undefined };
      }

      const destFile = path.join(mediaDir, filename);
      const url = info.url_direct || info.url_library || info.url_origin;
      if (!fs.existsSync(destFile)) {
        if (!url && !hooks.sourceMediaBase) {
          log.warn(`⚠️ No download URL for ${filename} (${tag})`);
        } else if (!missingQueue.has(filename)) {
          missingQueue.set(filename, { info, url });
        }
      }

      if (info.large_variant?.filename && info.large_variant?.url_direct) {
        const largeDest = path.join(mediaDir, info.large_variant.filename);
        if (!fs.existsSync(largeDest) && !largeVariantQueue.has(info.large_variant.filename)) {
          largeVariantQueue.set(info.large_variant.filename, info.large_variant.url_direct);
        }
      }
    }
  }

  if (!missingQueue.size) return none;
  const missingCount = missingQueue.size;

  let downloadedCount = 0;
  let largeDownloaded = 0;
  if (hooks.sourceMediaBase && hooks.downloadToTemp) {
    const queued = [...missingQueue.entries()];
    for (const [index, [filename, { info }]] of queued.entries()) {
      if (hooks.onProgress) hooks.onProgress({ phase: 'media', done: index, total: queued.length });
      const got = await fetchFromSourceLibrary(filename, info, mediaDir, hooks, log);
      if (!got.ok) continue;
      missingQueue.delete(filename);
      downloadedCount += 1;
      if (got.large) {
        largeVariantQueue.delete(got.large);
        largeDownloaded += 1;
      }
    }
  }
  // What the source library did not have can only come from the media's own addresses.
  for (const [filename, { url }] of [...missingQueue.entries()]) {
    if (!url) missingQueue.delete(filename);
  }
  if (!missingQueue.size) return { missingCount, downloadedCount, largeDownloaded, skipped: false };

  const agreed = hooks.confirmMediaDownload ? await hooks.confirmMediaDownload(missingQueue.size) : false;
  if (!agreed || !hooks.downloadToTemp) {
    log.log('ℹ️ Skipped downloading missing media.');
    return { missingCount, downloadedCount, largeDownloaded, skipped: true };
  }

  let mediaIndex = 0;
  for (const [filename, { info, url }] of missingQueue.entries()) {
    if (hooks.onProgress) hooks.onProgress({ phase: 'media', done: mediaIndex++, total: missingQueue.size });
    const destFile = path.join(mediaDir, filename);
    const destMeta = `${destFile}.json`;
    const destThumb = `${destFile}.thumbnail.webp`;

    let tmpPath = null;
    try {
      tmpPath = await hooks.downloadToTemp(url);
      // Same content rules as a .revel entry: no executable/archive content, SVG sanitized in place.
      const vetted = vetFileOnDisk(tmpPath, filename);
      if (!vetted.ok) {
        log.warn(`⚠️ Not importing ${filename}: ${vetted.reason}`);
        continue;
      }
      fs.copyFileSync(tmpPath, destFile, fs.constants.COPYFILE_EXCL);

      let thumbPath = null;
      if (hooks.makeThumbnail) {
        await hooks.makeThumbnail(destFile, destThumb, mediaTypeFromFilename(filename));
        thumbPath = destThumb;
      }

      const metadata = buildMetadataFromYaml(info, filename, thumbPath);
      if (!fs.existsSync(destMeta)) {
        fs.writeFileSync(destMeta, JSON.stringify(metadata, null, 2));
      }

      log.log(`✅ Downloaded and imported missing media: ${filename}`);
      downloadedCount += 1;
    } catch (err) {
      log.warn(`⚠️ Failed downloading ${filename}: ${err.message}`);
    } finally {
      if (tmpPath) fs.rmSync(tmpPath, { force: true });
    }
  }

  for (const [largeFilename, url] of largeVariantQueue.entries()) {
    const largeDest = path.join(mediaDir, largeFilename);
    if (fs.existsSync(largeDest)) continue;
    let tmpLarge = null;
    try {
      tmpLarge = await hooks.downloadToTemp(url);
      const vetted = vetFileOnDisk(tmpLarge, largeFilename);
      if (!vetted.ok) {
        log.warn(`⚠️ Not importing large variant ${largeFilename}: ${vetted.reason}`);
        continue;
      }
      fs.copyFileSync(tmpLarge, largeDest, fs.constants.COPYFILE_EXCL);
      log.log(`✅ Downloaded large variant: ${largeFilename}`);
      largeDownloaded += 1;
    } catch (err) {
      log.warn(`⚠️ Failed downloading large variant ${largeFilename}: ${err.message}`);
    } finally {
      if (tmpLarge) fs.rmSync(tmpLarge, { force: true });
    }
  }

  return { missingCount, downloadedCount, largeDownloaded, skipped: false };
}

// Downloads `url` (hooks.downloadToTemp), vets it as a .revel entry named `name` would be, and adds
// it to the library as `name` without overwriting anything. Returns whether it was added.
async function addVettedDownload(url, name, mediaDir, hooks, log) {
  let tmp = null;
  try {
    tmp = await hooks.downloadToTemp(url);
    const vetted = vetFileOnDisk(tmp, name);
    if (!vetted.ok) {
      log.warn(`⚠️ Not importing ${name}: ${vetted.reason}`);
      return false;
    }
    fs.copyFileSync(tmp, path.join(mediaDir, name), fs.constants.COPYFILE_EXCL);
    return true;
  } catch (err) {
    log.warn(`⚠️ Could not download ${name}: ${err.message}`);
    return false;
  } finally {
    if (tmp) fs.rmSync(tmp, { force: true });
  }
}

// One media file from hooks.sourceMediaBase (another REVELation library): the file, its sidecar
// (<file>.json, untrusted: its names must be safe and its filename must match), its thumbnail and
// its large variant. Returns { ok, large } (large: the variant's filename when that was fetched too).
async function fetchFromSourceLibrary(filename, info, mediaDir, hooks, log) {
  const at = (name) => new URL(encodeURIComponent(name), hooks.sourceMediaBase).toString();
  if (!await addVettedDownload(at(filename), filename, mediaDir, hooks, log)) return { ok: false };

  let sidecar = null;
  try {
    const parsed = JSON.parse((await fetchBuffer(at(`${filename}.json`), { maxBytes: Math.min(DEFAULT_MAX_BUFFER_BYTES, 1024 * 1024) })).toString('utf8'));
    if (parsed && typeof parsed === 'object' && parsed.filename === filename) sidecar = parsed;
  } catch {
    // No sidecar there: build one from the front matter below.
  }
  if (sidecar?.large_variant?.filename && !isSafeMediaFilename(sidecar.large_variant.filename)) delete sidecar.large_variant;

  let thumbPath = null;
  const thumbName = sidecar?.thumbnail;
  if (typeof thumbName === 'string' && isSafeMediaFilename(thumbName) && thumbName.startsWith(`${filename}.thumbnail.`)
    && !fs.existsSync(path.join(mediaDir, thumbName))
    && await addVettedDownload(at(thumbName), thumbName, mediaDir, hooks, log)) {
    thumbPath = path.join(mediaDir, thumbName);
  }

  const metadata = sidecar ? { ...sidecar } : buildMetadataFromYaml(info, filename, null);
  if (thumbPath) metadata.thumbnail = path.basename(thumbPath);
  else delete metadata.thumbnail;
  const metaPath = path.join(mediaDir, `${filename}.json`);
  if (!fs.existsSync(metaPath)) fs.writeFileSync(metaPath, JSON.stringify(metadata, null, 2));

  let large = null;
  const largeName = sidecar?.large_variant?.filename || info.large_variant?.filename;
  if (largeName && isSafeMediaFilename(largeName) && !fs.existsSync(path.join(mediaDir, largeName))
    && await addVettedDownload(at(largeName), largeName, mediaDir, hooks, log)) {
    large = largeName;
  }
  log.log(`✅ Imported ${filename} from the source library`);
  return { ok: true, large };
}

async function importUrlMedia({ destPath, mediaDir, baseUrl, hooks = {}, log = consoleLog }) {
  await importMediaFromResources(destPath, mediaDir, log);
  fs.rmSync(path.join(destPath, '_resources'), { recursive: true, force: true });
  const sourceMediaBase = new URL('../_media/', baseUrl).toString();
  return importMissingMedia(destPath, mediaDir, { ...hooks, sourceMediaBase }, log);
}

// thumbPath null: no thumbnail was made (no ffmpeg), so the sidecar names none.
function buildMetadataFromYaml(info, filename, thumbPath) {
  const metadata = {};
  if (info.title !== undefined) metadata.title = info.title;
  if (info.keywords !== undefined) metadata.keywords = info.keywords;
  if (info.description !== undefined) metadata.description = info.description;
  if (info.attribution !== undefined) metadata.attribution = info.attribution;
  if (info.license !== undefined) metadata.license = info.license;
  if (info.url_origin !== undefined) metadata.url_origin = info.url_origin;
  if (info.url_library !== undefined) metadata.url_library = info.url_library;
  if (info.url_direct !== undefined) metadata.url_direct = info.url_direct;
  metadata.filename = filename;
  metadata.original_filename = info.original_filename || info.title || filename;
  if (thumbPath) metadata.thumbnail = path.basename(thumbPath);
  metadata.mediatype = info.mediatype || mediaTypeFromFilename(filename);

  if (info.large_variant && typeof info.large_variant === 'object') {
    const largeVariant = {};
    if (info.large_variant.filename) largeVariant.filename = info.large_variant.filename;
    if (info.large_variant.original_filename) {
      largeVariant.original_filename = info.large_variant.original_filename;
    }
    if (info.large_variant.url_direct) largeVariant.url_direct = info.large_variant.url_direct;
    if (Object.keys(largeVariant).length) metadata.large_variant = largeVariant;
  }

  return metadata;
}

// Narrower than mediaLibrary.js mediaType() (no audio, svg or avif).
function mediaTypeFromFilename(filename) {
  const ext = path.extname(filename).toLowerCase();
  const isImage = ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext);
  const isVideo = ['.mp4', '.webm', '.mov', '.mkv'].includes(ext);
  if (isImage) return 'image';
  if (isVideo) return 'video';
  return 'unknown';
}

module.exports = {
  extractZipPresentation,
  downloadUrlPresentation,
  importMediaFromResources,
  importMissingMedia,
  importUrlMedia,
  replacePresentationFolder,
  uniquePresentationDestPath,
  resolvePresentationDestPath,
  suggestZipSlug,
  validateZipPath,
  touchPresentationMarkdownFiles
};
