// android/node/import.js: presentation import and delete for the Android app, on the control channel
// (see main.js). The pipelines are the desktop's own, from lib/importCore.js (bundled as
// wrapper/lib/ by android/scripts/prepare-node-project.js), so the .revel content rules, SVG
// sanitizing, size limits and path checks are the same.
//
// Requests (from the app), one at a time in arrival order:
//   {type:'import-zip', requestId, path}       path: a copy the app made in its cache dir (deleted after)
//   {type:'import-url', requestId, url}           also what a scanned QR code (the desktop's "A" share) sends
//   {type:'delete-presentation', requestId, slug}
// Each is answered with {type:'import-result', requestId, success, slug?, message?, error?, canceled?}.
// While running, an import may ask the user something:
//   -> {type:'confirm', confirmId, title, message, detail, ok, cancel}
//   <- {type:'confirm-reply', confirmId, ok: bool}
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

function createImportHandler({ presentationsDir, cacheDir, appVersion, post, rebuildIndex }) {
  const mediaDir = path.join(presentationsDir, '_media');
  const pendingConfirms = new Map();
  let queue = Promise.resolve();

  function confirm({ title, message, detail = '', ok = 'OK', cancel = 'Cancel' }) {
    const confirmId = crypto.randomUUID();
    return new Promise((resolve) => {
      pendingConfirms.set(confirmId, resolve);
      post({ type: 'confirm', confirmId, title, message, detail, ok, cancel });
    });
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

  const handlers = { 'import-zip': importZip, 'import-url': importUrl, 'delete-presentation': deletePresentation };

  // Returns true when the message was ours.
  function handleMessage(data) {
    if (data?.type === 'confirm-reply') {
      const resolve = pendingConfirms.get(data.confirmId);
      if (resolve) {
        pendingConfirms.delete(data.confirmId);
        resolve(data.ok === true);
      }
      return true;
    }
    const handler = handlers[data?.type];
    if (!handler) return false;
    const requestId = data.requestId || null;
    queue = queue.then(async () => {
      let reply;
      try {
        const result = await handler(data);
        if (result?.success) rebuildIndex();
        reply = { success: !!result?.success, canceled: !!result?.canceled, slug: result?.slug, message: result?.message, error: result?.error };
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
