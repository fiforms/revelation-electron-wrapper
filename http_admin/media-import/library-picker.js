// http_admin/media-import/library-picker.js  (page script for library-picker.html)
// The shared media library grid (/js/media-core.js initMediaLibrary, "picker" mode) shown in an iframe in
// the builder's Insert Media lightbox (http_admin/builder/media-insert.js). A pick, or Cancel (item null),
// is posted to the parent window as { type: 'revelation:media-pick', item }, same origin only.
// ?key=<access key> selects the library (/presentations_<key>/_media/index.json).
import { initMediaLibrary } from '/js/media-core.js';

const key = new URLSearchParams(window.location.search).get('key');

// Preload scripts do not run in sub-frames. Borrow the one call the picker uses (which items are in use)
// from the builder window.
if (!window.electronAPI) {
  try {
    const parentApi = window.parent !== window ? window.parent.electronAPI : null;
    if (parentApi?.getUsedMedia) {
      window.electronAPI = { getUsedMedia: () => parentApi.getUsedMedia() };
    }
  } catch (_err) {
    // Parent not reachable; the picker works without usage badges.
  }
}

const post = (item) => {
  window.parent?.postMessage({ type: 'revelation:media-pick', item: item || null }, window.location.origin);
};

initMediaLibrary(document.getElementById('media-grid-container'), {
  key,
  mode: 'picker',
  onPick: (picked) => post(picked?.item)
});
