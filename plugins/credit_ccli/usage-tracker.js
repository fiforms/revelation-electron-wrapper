// plugins/credit_ccli/usage-tracker.js  (browser ES module; pure parts are tested under Node)
// Records which CCLI songs a presentation page actually showed, for the CCLI usage log.
// The page never sends anything: it keeps a snapshot on window.__revelationCcliUsage and the
// credit_ccli main half (plugin.js) reads it with executeJavaScript. That works the same in
// windows with no preload (peer-pushed URLs, additional screens) and keeps this page from
// needing any IPC. Callers: client.js (installUsageTracker on the 'presentations' page).
//
// Songs come from the data-ccli-* attributes markdown-preprocessor.js puts on a :credits: cite.
// assignSongsToSlides(): a slide with a credits marker starts that song; following slides
// belong to it; a second marker for the same song (SongSelect smart paste puts one on the
// first and last slide) closes it, so slides after the song are not counted as the song.
// Gotchas: the builder preview pane (?builderPreview=1) is never tracked; the snapshot is
// untrusted input for the main process (it may come from another machine's client.js).

export const SNAPSHOT_VERSION = 1;

// slides: array (deck order) of null or { key, ...songInfo } from readSlideMarker().
export function assignSongsToSlides(markers) {
  const out = [];
  let current = null;
  let currentHasOtherSlides = false;
  for (const marker of markers) {
    if (marker) {
      if (current && current.key === marker.key && currentHasOtherSlides) {
        out.push(current);
        current = null;
        continue;
      }
      current = marker;
      currentHasOtherSlides = false;
      out.push(current);
      continue;
    }
    if (current) currentHasOtherSlides = true;
    out.push(current);
  }
  return out;
}

function cleanText(value, max = 200) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

// Reads the song marker from a slide element; null when the slide has no CCLI credits.
export function readSlideMarker(slide) {
  const cite = slide?.querySelector?.('cite[data-ccli-license="ccli"]');
  if (!cite) return null;
  const data = cite.dataset || {};
  const song = /^\d{1,10}$/.test(String(data.ccliSong || '')) ? String(data.ccliSong) : '';
  let title = cleanText(data.ccliTitle);
  if (!title) {
    const heading = slide.querySelector('h1, h2, h3');
    title = cleanText(heading?.textContent);
  }
  return {
    key: song ? `ccli:${song}` : `title:${title.toLowerCase()}`,
    song,
    title,
    words: cleanText(data.ccliWords),
    music: cleanText(data.ccliMusic),
    copyright: cleanText(data.ccliCopyright),
    year: cleanText(data.ccliYear, 20)
  };
}

// Tracks dwell and distinct slides per song for one page load.
export function createUsageTracker({ now = () => Date.now(), sessionId, page = {} } = {}) {
  const songs = new Map();
  let slideSongs = [];
  let currentIndex = -1;
  let currentSince = 0;

  function closeCurrent(at) {
    const song = slideSongs[currentIndex];
    if (!song) return;
    const record = songs.get(song.key);
    if (record) {
      record.dwellMs += Math.max(0, at - currentSince);
      record.lastShownAt = at;
    }
  }

  return {
    setSlides(markers) {
      slideSongs = assignSongsToSlides(markers);
    },
    showSlide(index) {
      const at = now();
      closeCurrent(at);
      currentIndex = index;
      currentSince = at;
      const song = slideSongs[index];
      if (!song) return;
      let record = songs.get(song.key);
      if (!record) {
        record = { ...song, firstShownAt: at, lastShownAt: at, dwellMs: 0, slides: new Set() };
        songs.set(song.key, record);
      }
      record.slides.add(index);
      record.lastShownAt = at;
    },
    snapshot() {
      const at = now();
      const current = slideSongs[currentIndex] || null;
      return {
        v: SNAPSHOT_VERSION,
        sessionId,
        page,
        currentKey: current ? current.key : '',
        songs: [...songs.values()].map((record) => ({
          key: record.key,
          song: record.song,
          title: record.title,
          words: record.words,
          music: record.music,
          copyright: record.copyright,
          year: record.year,
          firstShownAt: record.firstShownAt,
          lastShownAt: current && current.key === record.key ? at : record.lastShownAt,
          dwellMs: record.dwellMs + (current && current.key === record.key ? Math.max(0, at - currentSince) : 0),
          slidesShown: record.slides.size
        }))
      };
    }
  };
}

function randomId() {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

// Wires a tracker to window.deck. No-op in the builder preview pane.
export function installUsageTracker(win = window) {
  const params = new URLSearchParams(win.location.search);
  if (params.get('builderPreview') === '1') return null;
  if (win.__revelationCcliUsage) return win.__revelationCcliUsage;

  const tracker = createUsageTracker({
    sessionId: randomId(),
    page: {
      title: cleanText(win.document.title),
      path: cleanText(win.location.pathname, 300),
      md: cleanText(params.get('p'), 200),
      variant: cleanText(params.get('variant'), 40),
      sourceMode: cleanText(params.get('ccliMode'), 20),
      multiplexId: cleanText(params.get('remoteMultiplexId'), 100)
    }
  });
  const api = { snapshot: () => tracker.snapshot() };
  win.__revelationCcliUsage = api;

  const attach = () => {
    const deck = win.deck;
    if (!deck || typeof deck.on !== 'function') {
      setTimeout(attach, 200);
      return;
    }
    const refreshSlides = () => {
      const slides = typeof deck.getSlides === 'function' ? deck.getSlides() : [];
      tracker.setSlides(slides.map((slide) => readSlideMarker(slide)));
      return slides;
    };
    const showCurrent = () => {
      const slides = typeof deck.getSlides === 'function' ? deck.getSlides() : [];
      const index = slides.indexOf(deck.getCurrentSlide?.());
      if (index >= 0) tracker.showSlide(index);
    };
    const onReady = () => {
      refreshSlides();
      showCurrent();
    };
    if (typeof deck.isReady === 'function' && deck.isReady()) onReady();
    else deck.on('ready', onReady);
    deck.on('slidechanged', showCurrent);
  };
  attach();
  return api;
}
