// lib/mediaLibraryCore.js: media library operations with no Electron in them, shared by the desktop
// (lib/mediaLibrary.js, IPC delete-media-item) and the Android app (android/node/import.js,
// request media-delete).
//
//   deleteMediaItem(mediaDir, filename) -> { deleted }   removes a library item: the file, its sidecar
//       (<file>.json), its thumbnails (.thumbnail.jpg, legacy .thumbnail.webp) and its high-res
//       variant (named by the sidecar's large_variant.filename).
//
// Security: `filename` comes from a page, and the sidecar's large_variant.filename may come from an
// imported presentation; both must be plain basenames (pathSafety) before being joined onto the flat
// `_media` folder. Whether the item is still used by a presentation is the caller's business.
const fs = require('fs');
const path = require('path');
const { isSafeBasename, assertSafeBasename } = require('./pathSafety');

function deleteMediaItem(mediaDir, filename) {
  assertSafeBasename(filename, 'media filename');
  const base = path.join(mediaDir, filename);
  const files = [base, `${base}.json`, `${base}.thumbnail.jpg`, `${base}.thumbnail.webp`];

  try {
    const large = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8'))?.large_variant?.filename;
    if (typeof large === 'string' && large !== filename && isSafeBasename(large)) files.push(path.join(mediaDir, large));
  } catch {
    // No sidecar, or not JSON: nothing else to remove.
  }

  let deleted = 0;
  for (const file of files) {
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      deleted++;
    }
  }
  return { deleted };
}

module.exports = { deleteMediaItem };
