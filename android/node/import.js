// android/node/import.js: presentation import and delete for the Android app, on the control channel
// (see main.js). The pipelines are the desktop's own, from lib/importCore.js (bundled as
// wrapper/lib/ by android/scripts/prepare-node-project.js), so the .revel content rules, SVG
// sanitizing, size limits and path checks are the same.
//
// Requests (from the app), one at a time in arrival order:
//   {type:'import-zip', requestId, path}       path: a copy the app made in its cache dir (deleted after)
//   {type:'import-url', requestId, url}           also what a scanned QR code (the desktop's "A" share) sends
//   {type:'delete-presentation', requestId, slug}
//   {type:'media-used', requestId}                 -> used: the media library's "in use" names
//   {type:'media-delete', requestId, filename}     one library item (refused while a presentation uses it)
// Each is answered with {type:'import-result', requestId, success, slug?, message?, error?, canceled?, used?}.
// The two media requests come from the media library page, through the app (MediaBridge.kt).
// While running, an import may ask the user something:
//   -> {type:'confirm', confirmId, title, message, detail, ok, cancel, alt?}
//   <- {type:'confirm-reply', confirmId, ok: bool, choice?: 'ok'|'alt'|'cancel'}   (alt: a third button)
// and reports progress: {type:'import-progress', requestId, phase:'files'|'media', done, total}.
// Same presentation again: when the incoming manifest's presentationId matches a presentation on the
// phone, the app asks Update / Keep both / Cancel (importCore hooks.chooseExisting). Update keeps the
// folder name; from a URL it is a one-way sync that downloads only changed files.
// Media: a zip/.revel brings its own (_resources/_media goes into the library, as on the desktop). A URL
// import gets the same, plus front-matter media the library lacks from the source's own library
// (importCore.importUrlMedia), so a deck shared from a laptop arrives with its backgrounds.
// After a change the presentation index is rebuilt (the server runs without a file watcher), which
// also tells open list pages to refresh.
// Gotcha: nodejs-mobile's Node 18 has no global `File`, which undici (via cheerio, the SVG sanitizer)
// needs; main.js installs buffer.File as the global before this module loads.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const importCore = require('./wrapper/lib/importCore');
const { slugify, resolveInside } = require('./wrapper/lib/pathSafety');
const { downloadToFile } = require('./wrapper/lib/httpUtil');
const { parseFrontMatter } = require('./wrapper/lib/frontMatter');
const { scanAllPresentations } = require('./wrapper/lib/mediaUsageScanner');
const { deleteMediaItem } = require('./wrapper/lib/mediaLibraryCore');

function createImportHandler({ presentationsDir, cacheDir, appVersion, post, rebuildIndex }) {
  const mediaDir = path.join(presentationsDir, '_media');
  const pendingConfirms = new Map();
  let queue = Promise.resolve();
  let currentRequestId = null; // requests run one at a time; progress is tagged with this one

  // Resolves 'ok', 'alt' (only when an alt label is given) or 'cancel'.
  function ask({ title, message, detail = '', ok = 'OK', cancel = 'Cancel', alt }) {
    const confirmId = crypto.randomUUID();
    return new Promise((resolve) => {
      pendingConfirms.set(confirmId, resolve);
      post({ type: 'confirm', confirmId, title, message, detail, ok, cancel, ...(alt ? { alt } : {}) });
    });
  }
  const confirm = async (options) => (await ask(options)) === 'ok';

  // The title in the presentation's front matter, for the "already on this phone" question.
  function presentationTitle(slug) {
    try {
      const dir = path.join(presentationsDir, slug);
      const md = fs.existsSync(path.join(dir, 'presentation.md'))
        ? 'presentation.md'
        : fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()[0];
      const title = md && parseFrontMatter(fs.readFileSync(path.join(dir, md), 'utf8')).data?.title;
      return title ? String(title) : slug;
    } catch {
      return slug;
    }
  }

  // Several copies can share an ID (a duplicated folder): offer the most recently changed one.
  function newestOf(slugs) {
    const mtime = (slug) => { try { return fs.statSync(path.join(presentationsDir, slug, 'manifest.json')).mtimeMs; } catch { return 0; } };
    return slugs.reduce((a, b) => (mtime(b) > mtime(a) ? b : a));
  }

  const hooks = {
    confirmValidation(errors, checked, context) {
      const list = errors.slice(0, 10).map((e) => `• ${e.filename}: ${e.issue}`).join('\n');
      return confirm({
        title: 'Validation failed',
        message: `${errors.length} of ${checked} file(s) failed validation (${context}).`,
        detail: `${list}\n\nCancelling is strongly recommended. Only proceed if you understand the risk.`,
        ok: 'Import anyway',
        cancel: 'Cancel import'
      });
    },
    confirmMediaDownload(count) {
      return confirm({
        title: 'Download missing media?',
        message: `This presentation uses ${count} media file(s) that are not in your library but can be downloaded.`,
        detail: 'Only do this for presentations you trust.',
        ok: 'Download',
        cancel: 'Skip'
      });
    },
    async chooseExisting({ matches }) {
      const slug = newestOf(matches);
      const title = presentationTitle(slug);
      const answer = await ask({
        title: 'Already on this phone',
        message: `“${title}” is already on this phone${title === slug ? '' : ` (${slug})`}.`,
        detail: 'Update it to this version, or keep both as separate presentations?',
        ok: 'Update',
        alt: 'Keep both',
        cancel: 'Cancel'
      });
      if (answer === 'ok') return { slug };
      if (answer === 'cancel') return { canceled: true };
      return null;
    },
    onProgress({ phase, done, total }) {
      post({ type: 'import-progress', requestId: currentRequestId, phase, done, total });
    },
    async downloadToTemp(url) {
      const dir = path.join(cacheDir, 'media-downloads');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, crypto.randomBytes(8).toString('hex'));
      await downloadToFile(url, target);
      return target;
    }
    // No makeThumbnail: there is no ffmpeg on the phone.
  };

  async function importZip({ path: zipPath }) {
    try {
      const source = importCore.validateZipPath(zipPath);
      const baseSlug = slugify(path.basename(source, path.extname(source))) || 'presentation';
      const destPath = importCore.uniquePresentationDestPath(presentationsDir, baseSlug);
      return await importCore.extractZipPresentation({ zipPath: source, destPath, mediaDir, appVersion, hooks });
    } finally {
      // Only remove what the app put in its cache.
      if (path.resolve(zipPath).startsWith(path.resolve(cacheDir) + path.sep)) fs.rmSync(zipPath, { force: true });
    }
  }

  async function importUrl({ url }) {
    rejectLoopback(url);
    const result = await importCore.downloadUrlPresentation({ url, presentationsDir, hooks });
    if (!result.success) return result;
    const { success, slug, validation, destPath, baseUrl } = result;
    const notes = [];
    try {
      const media = await importCore.importUrlMedia({ destPath, mediaDir, baseUrl, hooks });
      if (media.downloadedCount) notes.push(`added ${media.downloadedCount} media file(s) to the library`);
      const left = media.missingCount - media.downloadedCount;
      if (left > 0) notes.push(`${left} media file(s) could not be added`);
    } catch (err) {
      // The presentation itself is in; it shows without the missing media.
      console.error(`[import] media for ${slug} failed: ${err.message}`);
      notes.push(`its media could not be added: ${err.message}`);
    }
    const message = notes.length ? `${result.message}; ${notes.join('; ')}` : result.message;
    return { success, slug, message, validation };
  }

  // A desktop in localhost mode shares http://localhost:8000/..., which on the phone is the phone.
  function rejectLoopback(url) {
    let host;
    try { host = new URL(String(url).trim()).hostname.replace(/^\[|\]$/g, ''); } catch { return; }
    if (host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) || host === '::1' || host === '0.0.0.0') {
      throw new Error('That address only works on the computer that shared it. '
        + 'On the computer, switch REVELation to network mode, then share the presentation again.');
    }
  }

  async function deletePresentation({ slug }) {
    const name = String(slug || '');
    // Library folders (_media, _current_open...) and hidden entries are not presentations.
    if (!name || name.startsWith('_') || name.startsWith('.')) throw new Error('Not a presentation.');
    const target = resolveInside(presentationsDir, name);
    if (path.dirname(target) !== path.resolve(presentationsDir)) throw new Error('Not a presentation.');
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw new Error('Presentation not found.');
    fs.rmSync(target, { recursive: true, force: true });
    return { success: true, slug: name, message: `Deleted ${name}` };
  }

  async function mediaUsed() {
    return { success: true, used: Array.from(await scanAllPresentations(presentationsDir)) };
  }

  // The page only offers Delete for unused items; check again here, since the page's list can be old.
  async function mediaDelete({ filename }) {
    const name = String(filename || '');
    if ((await scanAllPresentations(presentationsDir)).has(name)) {
      throw new Error('A presentation on this phone still uses this media item.');
    }
    const { deleted } = deleteMediaItem(mediaDir, name);
    if (!deleted) throw new Error('Media item not found.');
    return { success: true, message: `Deleted ${name}` };
  }

  const handlers = {
    'import-zip': importZip, 'import-url': importUrl, 'delete-presentation': deletePresentation,
    'media-used': mediaUsed, 'media-delete': mediaDelete
  };
  const readOnly = new Set(['media-used']);

  // Returns true when the message was ours.
  function handleMessage(data) {
    if (data?.type === 'confirm-reply') {
      const resolve = pendingConfirms.get(data.confirmId);
      if (resolve) {
        pendingConfirms.delete(data.confirmId);
        resolve(data.choice === 'alt' ? 'alt' : data.ok === true ? 'ok' : 'cancel');
      }
      return true;
    }
    const handler = handlers[data?.type];
    if (!handler) return false;
    const requestId = data.requestId || null;
    queue = queue.then(async () => {
      currentRequestId = requestId;
      let reply;
      try {
        const result = await handler(data);
        if (result?.success && !readOnly.has(data.type)) rebuildIndex();
        reply = { success: !!result?.success, canceled: !!result?.canceled, slug: result?.slug, message: result?.message, error: result?.error };
        if (result?.used) reply.used = result.used;
      } catch (err) {
        console.error(`[import] ${data.type} failed: ${err.message}`);
        reply = { success: false, error: err.message };
      }
      post({ type: 'import-result', requestId, ...reply });
    });
    return true;
  }

  return { handleMessage };
}

module.exports = { createImportHandler };
