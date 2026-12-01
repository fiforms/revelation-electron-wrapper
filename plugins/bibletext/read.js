// plugins/bibletext/read.js  (page script for read.html, the "Bible Text" sidebar page)
// Local-translation chapter reader and verse search (pluginTrigger get-local-*,
// read-local-chapter, search-local-verses). Per-verse "present" buttons call
// bibletext-live's set-live-verse / clear-live-verse when that plugin is enabled.
document.addEventListener('DOMContentLoaded', async () => {
  const normalizeLanguageCode = (value) => {
    const raw = String(value || '').trim().toLowerCase();
    if (/^[a-z]{2}(?:-[a-z0-9]+)?$/.test(raw)) return raw.slice(0, 2);
    if (/^[a-z]{3}$/.test(raw)) {
      const iso3ToIso2 = {
        ara: 'ar',
        ces: 'cs',
        chi: 'zh',
        cze: 'cs',
        deu: 'de',
        dut: 'nl',
        ell: 'el',
        eng: 'en',
        fin: 'fi',
        fra: 'fr',
        fre: 'fr',
        ger: 'de',
        gre: 'el',
        heb: 'he',
        hin: 'hi',
        hun: 'hu',
        ita: 'it',
        jpn: 'ja',
        kor: 'ko',
        lat: 'la',
        nld: 'nl',
        nor: 'no',
        pol: 'pl',
        por: 'pt',
        ron: 'ro',
        rum: 'ro',
        rus: 'ru',
        spa: 'es',
        swe: 'sv',
        tur: 'tr',
        ukr: 'uk',
        zho: 'zh'
      };
      return iso3ToIso2[raw] || raw;
    }
    return '';
  };
  const resolvePreferredLanguageCode = async () => {
    if (window.electronAPI?.getAppConfig) {
      try {
        const cfg = await window.electronAPI.getAppConfig();
        const configured = normalizeLanguageCode(cfg?.preferredPresentationLanguage || cfg?.language);
        if (configured) return configured;
      } catch (_err) {
        // Fall back to browser language.
      }
    }
    return normalizeLanguageCode(navigator.language) || 'en';
  };
  const language = await resolvePreferredLanguageCode();
  window.translationsources ||= [];
  window.translationsources.push(new URL('./locales/translations.json', window.location.href).pathname);
  if (typeof window.loadTranslations === 'function') {
    await window.loadTranslations();
  }
  if (typeof window.translatePage === 'function') {
    window.translatePage(language);
  }

  const t = (key) => (typeof window.tr === 'function' ? window.tr(key) : key);
  // Copyright dialog: the open module's own <INFORMATION> block, shown as plain text.
  const copyrightBackdrop = document.getElementById('copyrightBackdrop');
  const copyrightFields = document.getElementById('copyrightFields');
  const COPYRIGHT_LABELS = [
    ['rights', 'Rights'], ['creator', 'Creator'], ['publisher', 'Publisher'], ['contributors', 'Contributors'],
    ['source', 'Source'], ['date', 'Date'], ['language', 'Language'], ['identifier', 'Identifier'], ['description', 'Description']
  ];
  const closeCopyright = () => { copyrightBackdrop.hidden = true; };
  async function showCopyright() {
    const translation = document.getElementById('translation').value;
    if (!translation) return;
    let res;
    try {
      res = await window.electronAPI.pluginTrigger('bibletext', 'get-local-translation-info', { translation });
    } catch (err) {
      res = { success: false, error: err && err.message ? err.message : String(err) };
    }
    document.getElementById('copyrightTitle').textContent = (res && res.success && (res.info.title || res.name)) || t('Copyright');
    copyrightFields.textContent = '';
    const add = (label, value) => {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      copyrightFields.append(dt, dd);
    };
    if (!res || !res.success) {
      add(t('Error:'), (res && res.error) || '');
    } else {
      COPYRIGHT_LABELS.forEach(([key, label]) => { if (res.info[key]) add(t(label), res.info[key]); });
      if (!res.info.rights) add(t('Rights'), t('No copyright information is recorded for this Bible.'));
    }
    copyrightBackdrop.hidden = false;
  }
  document.getElementById('copyrightBtn')?.addEventListener('click', showCopyright);
  document.getElementById('copyrightClose')?.addEventListener('click', closeCopyright);
  copyrightBackdrop?.addEventListener('click', (e) => { if (e.target === copyrightBackdrop) closeCopyright(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !copyrightBackdrop.hidden) closeCopyright(); });

  document.getElementById('bibleDownloadsBtn')?.addEventListener('click', () => {
    const accessKey = new URLSearchParams(window.location.search).get('key') || '';
    window.location.href = `bibles.html?key=${encodeURIComponent(accessKey)}`;
  });
  const esc = (value) =>
    String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const translationSelect = document.getElementById('translation');
  const bookSelect = document.getElementById('book');
  const chapterSelect = document.getElementById('chapter');
  const referenceInput = document.getElementById('reference');
  const prevBtn = document.getElementById('prevBtn');
  const nextBtn = document.getElementById('nextBtn');
  const clearBtn = document.getElementById('clearBtn');
  const chapterHeader = document.getElementById('chapterHeader');
  const chapterMeta = document.getElementById('chapterMeta');
  const chapterText = document.getElementById('chapterText');
  const status = document.getElementById('status');

  referenceInput.placeholder = t('Enter chapter reference');

  let localTranslations = [];
  let bookCatalog = [];
  let currentTranslationName = '';
  let currentMode = 'chapter';
  let currentBook = '';
  let currentChapter = null;
  let selectedVerse = null;

  // The live-verse push/clear actions live in the separate, opt-in "Live Bible
  // Text" plugin (see plugins/bibletext-live). Detect whether it's enabled so
  // this reader can disable "present" affordances instead of silently failing.
  let liveEnabled = false;

  // Let the chapter pane take keyboard focus so Enter/Arrow drive the live slide
  // without the reference box being focused.
  chapterText.tabIndex = -1;

  const setStatus = (message = '') => {
    status.textContent = message;
  };

  const normalizeBookKey = (value) => String(value || '').trim().toLowerCase().replace(/\s+/g, '');
  const parseReferenceForFocus = (reference) => {
    const raw = String(reference || '').trim().replace(/\s+/g, ' ');
    if (!raw) return null;
    const match = raw.match(/^(.+?)\s+(\d+)(?:\s*[:.]\s*(\d+))?/);
    if (!match) return null;
    const chapter = Number(match[2]);
    const verse = match[3] ? Number(match[3]) : null;
    return {
      book: match[1].trim(),
      chapter: Number.isInteger(chapter) ? chapter : null,
      verse: Number.isInteger(verse) ? verse : null
    };
  };
  const rewriteReferenceBookName = ({ reference, fromBook = '', fromAbbr = '', toBook = '' }) => {
    const rawReference = String(reference || '').trim().replace(/\s+/g, ' ');
    const targetBook = String(toBook || '').trim();
    if (!rawReference || !targetBook) return rawReference;

    const parsed = parseReferenceForFocus(rawReference);
    if (!parsed?.book || !Number.isInteger(parsed.chapter)) return rawReference;

    const parsedBookKey = normalizeBookKey(parsed.book);
    const fromBookKey = normalizeBookKey(fromBook);
    const fromAbbrKey = normalizeBookKey(fromAbbr);
    if (parsedBookKey !== fromBookKey && parsedBookKey !== fromAbbrKey) {
      return rawReference;
    }

    return parsed.verse
      ? `${targetBook} ${parsed.chapter}:${parsed.verse}`
      : `${targetBook} ${parsed.chapter}`;
  };

  const focusVerseInChapter = (verseNum) => {
    if (!Number.isInteger(verseNum) || verseNum < 1) return;
    const verseNode = chapterText.querySelector(`.verse[data-verse="${verseNum}"]`);
    if (!verseNode) return;
    chapterText.querySelectorAll('.verse.highlight').forEach(node => node.classList.remove('highlight'));
    verseNode.classList.add('highlight');
    verseNode.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const selectReferenceText = () => {
    referenceInput.focus();
    referenceInput.select();
  };

  // Push one verse to every magic slide (local projector + LAN) and highlight it here.
  const pushVerse = async (verseNum) => {
    if (!liveEnabled) {
      setStatus(`❌ ${t('Enable the Live Bible Text plugin in Settings to present verses.')}`);
      return;
    }
    if (!Number.isInteger(verseNum) || !currentBook || !Number.isInteger(currentChapter)) return;
    selectedVerse = verseNum;
    focusVerseInChapter(verseNum);
    referenceInput.value = `${currentBook} ${currentChapter}:${verseNum}`;
    // Keep the reference box as the command center: focused with its text selected,
    // ready for the next reference or another Alt+Enter / arrow keystroke.
    selectReferenceText();
    setStatus(`${t('Presenting…')} ${currentBook} ${currentChapter}:${verseNum}`);
    const res = await window.electronAPI.pluginTrigger('bibletext-live', 'set-live-verse', {
      book: currentBook,
      chapter: currentChapter,
      verse: verseNum,
      translation: translationSelect.value
    });
    if (!res?.success) {
      setStatus(`❌ ${t('Error:')} ${res?.error || t('Unknown error')}`);
    } else {
      setStatus('');
    }
  };

  // Highlight a verse without sending it (so Enter can push it next).
  const selectVerse = (verseNum) => {
    if (!Number.isInteger(verseNum)) return;
    selectedVerse = verseNum;
    focusVerseInChapter(verseNum);
    referenceInput.value = `${currentBook} ${currentChapter}:${verseNum}`;
    chapterText.focus({ preventScroll: true });
  };

  // Arrow keys: step to the previous/next verse and present it, crossing chapter
  // boundaries best-effort so the operator can follow the reader continuously.
  const moveAndPush = async (delta) => {
    if (currentMode !== 'chapter') return;
    const verseEls = chapterText.querySelectorAll('.verse[data-verse]');
    const maxVerse = verseEls.length;
    const target = (Number.isInteger(selectedVerse) ? selectedVerse : (delta > 0 ? 0 : 1)) + delta;

    if (target >= 1 && target <= maxVerse) {
      await pushVerse(target);
      return;
    }

    const next = canNavigateChapter(delta);
    if (!next) return;
    referenceInput.value = `${next.book} ${next.chapter}`;
    selectedVerse = null;
    await readCurrentChapter({ useReference: true });
    const newCount = chapterText.querySelectorAll('.verse[data-verse]').length;
    if (!newCount) return;
    await pushVerse(delta > 0 ? 1 : newCount);
  };

  const renderBookOptions = ({ preferredBook = '', preferredBookNum = null, preferredBookIndex = null, preferredChapter = 1 } = {}) => {
    if (!bookCatalog.length) {
      bookSelect.innerHTML = `<option value="">${esc(t('No books available'))}</option>`;
      chapterSelect.innerHTML = `<option value="">-</option>`;
      bookSelect.disabled = true;
      chapterSelect.disabled = true;
      return;
    }
    bookSelect.disabled = false;
    chapterSelect.disabled = false;
    bookSelect.innerHTML = bookCatalog
      .map((book, idx) => `<option value="${idx}">${esc(book.name)}</option>`)
      .join('');
    const preferredKey = normalizeBookKey(preferredBook);
    const preferredIndexByName = preferredKey
      ? bookCatalog.findIndex(book =>
          normalizeBookKey(book.name) === preferredKey || normalizeBookKey(book.abbr) === preferredKey
        )
      : -1;
    const preferredIndexByBookNum = Number.isInteger(preferredBookNum)
      ? bookCatalog.findIndex(book => Number(book.num) === preferredBookNum)
      : -1;
    const preferredIndexByNumber = Number.isInteger(preferredBookIndex) && preferredBookIndex >= 0 && preferredBookIndex < bookCatalog.length
      ? preferredBookIndex
      : -1;
    const resolvedPreferredIndex = preferredIndexByName >= 0
      ? preferredIndexByName
      : preferredIndexByBookNum >= 0
      ? preferredIndexByBookNum
      : preferredIndexByNumber >= 0
      ? preferredIndexByNumber
      : -1;
    bookSelect.selectedIndex = resolvedPreferredIndex >= 0 ? resolvedPreferredIndex : 0;
    renderChapterOptions(preferredChapter);
  };

  const renderChapterOptions = (preferredChapter = 1) => {
    const idx = Number(bookSelect.value);
    const selectedBook = Number.isInteger(idx) && idx >= 0 ? bookCatalog[idx] : null;
    const count = selectedBook?.chapterCount || 0;
    if (!count) {
      chapterSelect.innerHTML = `<option value="">-</option>`;
      return;
    }
    const options = [];
    for (let i = 1; i <= count; i += 1) {
      options.push(`<option value="${i}">${i}</option>`);
    }
    chapterSelect.innerHTML = options.join('');
    const preferred = String(Number(preferredChapter) || 1);
    chapterSelect.value = [...chapterSelect.options].some(o => o.value === preferred) ? preferred : '1';
  };

  const syncSelectorsFromReference = (bookName, chapterNum) => {
    const key = normalizeBookKey(bookName);
    const matchIndex = bookCatalog.findIndex((book) =>
      normalizeBookKey(book.name) === key || normalizeBookKey(book.abbr) === key
    );
    if (matchIndex < 0) return;
    bookSelect.value = String(matchIndex);
    renderChapterOptions();
    const chapterValue = String(chapterNum);
    if ([...chapterSelect.options].some(o => o.value === chapterValue)) {
      chapterSelect.value = chapterValue;
    }
  };

  const renderChapter = (chapterData) => {
    const verses = Array.isArray(chapterData?.verses) ? chapterData.verses : [];
    currentMode = 'chapter';
    currentBook = String(chapterData.book || '');
    currentChapter = Number(chapterData.chapter);
    chapterHeader.textContent = `${chapterData.book} ${chapterData.chapter}`;
    chapterMeta.textContent = `${chapterData.translationName || currentTranslationName}`;
    referenceInput.value = `${chapterData.book} ${chapterData.chapter}`;
    prevBtn.disabled = false;
    nextBtn.disabled = false;

    if (!verses.length) {
      chapterText.textContent = t('No verse text found for this chapter.');
      return;
    }

    const presentTitle = `${esc(t('Present this verse'))} (Alt+Enter)`;
    chapterText.innerHTML = verses
      .map(v => {
        // Verse 0 is the chapter's heading (a psalm title): shown on its own line, with no number and nothing to present.
        if (Number(v.num) === 0) return `<span class="verse-heading" data-verse="0">${esc(v.text)}</span>`;
        const numLabel = v.end ? `${v.num}-${v.end}` : String(v.num);
        const presentButton = liveEnabled
          ? `<button type="button" class="verse-present" data-present-verse="${v.num}" title="${presentTitle}">▶</button>`
          : '';
        return `<span class="verse" data-verse="${v.num}">${presentButton}<span class="verse-num">${esc(numLabel)}</span>${esc(v.text)}</span>`;
      })
      .join('');
  };

  const renderSearchResults = (searchData) => {
    const query = String(searchData?.query || '').trim();
    const matches = Array.isArray(searchData?.matches) ? searchData.matches : [];
    const translationName = String(searchData?.translationName || currentTranslationName || '');
    currentMode = 'search';
    chapterHeader.textContent = `${t('Search Results')}: "${query}"`;
    chapterMeta.textContent = translationName;
    referenceInput.value = query;
    prevBtn.disabled = true;
    nextBtn.disabled = true;

    if (!matches.length) {
      chapterText.textContent = t('No matches found.');
      return;
    }

    chapterText.innerHTML = matches
      .map((m) => {
        const ref = Number(m.verse) === 0 ? `${m.book} ${m.chapter}` : `${m.book} ${m.chapter}:${m.verse}${m.verseEnd ? `-${m.verseEnd}` : ''}`;
        return `<span class="verse"><a href="#" class="verse-ref-link" data-book="${esc(m.book)}" data-chapter="${m.chapter}" data-verse="${m.verse}">${esc(ref)}</a>${esc(m.text)}</span>`;
      })
      .join('');
  };

  const runReferenceSearch = async (reference) => {
    setStatus(t('Searching verses...'));
    const res = await window.electronAPI.pluginTrigger('bibletext', 'search-local-verses', {
      translation: translationSelect.value,
      query: reference
    });
    if (!res?.success) {
      setStatus(`❌ ${t('Error:')} ${res?.error || t('Unknown error')}`);
      return false;
    }
    renderSearchResults(res.results);
    setStatus('');
    return true;
  };

  const canNavigateChapter = (delta) => {
    const idx = Number(bookSelect.value);
    const selectedBook = Number.isInteger(idx) && idx >= 0 ? bookCatalog[idx] : null;
    if (!selectedBook) return null;
    const chapter = Number(chapterSelect.value);
    if (!Number.isInteger(chapter)) return null;
    const nextChapter = chapter + delta;
    if (nextChapter < 1 || nextChapter > selectedBook.chapterCount) return null;
    return { book: selectedBook.name, chapter: nextChapter };
  };

  const readCurrentChapter = async ({ useReference = false, focusVerse = null } = {}) => {
    if (!translationSelect.value) {
      setStatus(`❌ ${t('No local translations found')}`);
      return;
    }

    const payload = { translation: translationSelect.value };
    let reference = '';
    if (useReference && referenceInput.value.trim()) {
      reference = referenceInput.value.trim();
      payload.reference = reference;
    } else {
      const idx = Number(bookSelect.value);
      const selectedBook = Number.isInteger(idx) && idx >= 0 ? bookCatalog[idx] : null;
      if (!selectedBook) {
        setStatus(`❌ ${t('Choose a book first.')}`);
        return;
      }
      payload.book = selectedBook.name;
      payload.chapter = Number(chapterSelect.value);
    }

    if (useReference && reference && !/\d$/.test(reference)) {
      return runReferenceSearch(reference);
    }

    let verseToFocus = Number.isInteger(focusVerse) ? focusVerse : null;
    if (useReference && reference && !verseToFocus) {
      const parsedRef = parseReferenceForFocus(reference);
      if (parsedRef?.verse) verseToFocus = parsedRef.verse;
    }

    setStatus(t('Loading chapter...'));
    const res = await window.electronAPI.pluginTrigger('bibletext', 'read-local-chapter', payload);
    if (!res?.success) {
      if (useReference && reference) {
        return runReferenceSearch(reference);
      }
      setStatus(`❌ ${t('Error:')} ${res?.error || t('Unknown error')}`);
      return;
    }

    const chapterData = res.chapter;
    renderChapter(chapterData);
    syncSelectorsFromReference(chapterData.book, chapterData.chapter);
    // Looking up a specific verse selects it, so Alt+Enter can present it right away;
    // a chapter-only lookup clears any stale selection.
    selectedVerse = Number.isInteger(verseToFocus) ? verseToFocus : null;
    if (verseToFocus) {
      referenceInput.value = `${chapterData.book} ${chapterData.chapter}:${verseToFocus}`;
      focusVerseInChapter(verseToFocus);
    }
    setStatus('');
  };

  const loadBookCatalog = async ({ preferredBook = '', preferredBookNum = null, preferredBookIndex = null, preferredChapter = 1 } = {}) => {
    const translation = translationSelect.value;
    if (!translation) {
      bookCatalog = [];
      renderBookOptions({ preferredBook, preferredBookNum, preferredBookIndex, preferredChapter });
      return;
    }

    setStatus(t('Loading books...'));
    const res = await window.electronAPI.pluginTrigger('bibletext', 'get-local-books', { translation });
    if (!res?.success) {
      bookCatalog = [];
      renderBookOptions();
      setStatus(`❌ ${t('Error:')} ${res?.error || t('Unknown error')}`);
      return;
    }

    currentTranslationName = String(res.translationName || '');
    bookCatalog = Array.isArray(res.books) ? res.books : [];
    renderBookOptions({ preferredBook, preferredBookNum, preferredBookIndex, preferredChapter });
    setStatus('');
  };

  const boot = async () => {
    try {
      const cfg = await window.electronAPI.getAppConfig();
      liveEnabled = Array.isArray(cfg?.plugins) && cfg.plugins.includes('bibletext-live');
    } catch (_err) {
      liveEnabled = false;
    }
    clearBtn.style.display = liveEnabled ? '' : 'none';

    setStatus(t('Loading local bibles...'));
    const res = await window.electronAPI.pluginTrigger('bibletext', 'get-local-translations');
    localTranslations = (res?.success && Array.isArray(res.translations)) ? res.translations : [];

    if (!localTranslations.length) {
      translationSelect.innerHTML = `<option value="">${esc(t('No local translations found'))}</option>`;
      translationSelect.disabled = true;
      setStatus(t('Add local XML bibles in the bibletext/bibles folder to use this reader.'));
      return;
    }

    translationSelect.disabled = false;
    translationSelect.innerHTML = localTranslations
      .map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`)
      .join('');
    const preferredTranslationIndex = localTranslations.findIndex((item) =>
      normalizeLanguageCode(item?.languageCode || item?.language) === language
    );
    translationSelect.selectedIndex = preferredTranslationIndex >= 0 ? preferredTranslationIndex : 0;

    await loadBookCatalog();
    await readCurrentChapter();
  };

  translationSelect.addEventListener('change', async () => {
    const selectedIdx = Number(bookSelect.value);
    const selectedBook = Number.isInteger(selectedIdx) && selectedIdx >= 0 ? bookCatalog[selectedIdx] : null;
    const preservedBook = selectedBook?.name || '';
    const preservedBookAbbr = selectedBook?.abbr || '';
    const preservedBookNum = Number.isInteger(Number(selectedBook?.num)) ? Number(selectedBook.num) : null;
    const preservedBookIndex = selectedBook?.index ? Number(selectedBook.index) - 1 : selectedIdx;
    const preservedChapter = Number(chapterSelect.value) || 1;
    const preservedReference = referenceInput.value.trim();

    await loadBookCatalog({
      preferredBook: preservedBook,
      preferredBookNum: preservedBookNum,
      preferredBookIndex: preservedBookIndex,
      preferredChapter: preservedChapter
    });
    if (preservedReference) {
      const remappedIdx = Number(bookSelect.value);
      const remappedBook = Number.isInteger(remappedIdx) && remappedIdx >= 0
        ? bookCatalog[remappedIdx]?.name || ''
        : '';
      referenceInput.value = rewriteReferenceBookName({
        reference: preservedReference,
        fromBook: preservedBook,
        fromAbbr: preservedBookAbbr,
        toBook: remappedBook
      }) || preservedReference;
      await readCurrentChapter({ useReference: true });
      return;
    }
    await readCurrentChapter();
  });

  bookSelect.addEventListener('change', async () => {
    renderChapterOptions();
    await readCurrentChapter({ useReference: false });
  });

  chapterSelect.addEventListener('change', async () => {
    await readCurrentChapter({ useReference: false });
  });

  referenceInput.addEventListener('keydown', async (event) => {
    // Present / navigate verses straight from the reference box. stopPropagation keeps
    // the document-level handler from firing the same action a second time.
    if ((event.altKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (currentMode === 'chapter' && Number.isInteger(selectedVerse)) pushVerse(selectedVerse);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      moveAndPush(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      moveAndPush(-1);
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    await readCurrentChapter({ useReference: true });
  });
  referenceInput.addEventListener('click', () => {
    referenceInput.select();
  });

  chapterText.addEventListener('click', async (event) => {
    const presentBtn = event.target.closest('.verse-present');
    if (presentBtn) {
      event.preventDefault();
      await pushVerse(Number(presentBtn.dataset.presentVerse));
      return;
    }

    const link = event.target.closest('.verse-ref-link');
    if (link) {
      event.preventDefault();

      const book = String(link.dataset.book || '').trim();
      const chapter = Number(link.dataset.chapter);
      const verse = Number(link.dataset.verse);
      if (!book || !Number.isInteger(chapter) || chapter < 1) return;

      referenceInput.value = Number.isInteger(verse) && verse > 0
        ? `${book} ${chapter}:${verse}`
        : `${book} ${chapter}`;
      await readCurrentChapter({ useReference: true, focusVerse: Number.isInteger(verse) ? verse : null });
      return;
    }

    // Click verse text → select/highlight it (Enter then presents it).
    const verseEl = event.target.closest('.verse[data-verse]');
    if (verseEl && currentMode === 'chapter') {
      selectVerse(Number(verseEl.dataset.verse));
    }
  });

  prevBtn.addEventListener('click', async () => {
    if (currentMode === 'search') return;
    const next = canNavigateChapter(-1);
    if (!next) return;
    referenceInput.value = `${next.book} ${next.chapter}`;
    await readCurrentChapter({ useReference: true });
  });

  nextBtn.addEventListener('click', async () => {
    if (currentMode === 'search') return;
    const next = canNavigateChapter(1);
    if (!next) return;
    referenceInput.value = `${next.book} ${next.chapter}`;
    await readCurrentChapter({ useReference: true });
  });

  const clearScreen = async () => {
    if (!liveEnabled) {
      setStatus(`❌ ${t('Enable the Live Bible Text plugin in Settings to present verses.')}`);
      return;
    }
    selectedVerse = null;
    chapterText.querySelectorAll('.verse.highlight').forEach(node => node.classList.remove('highlight'));
    setStatus(t('Clearing screen…'));
    const res = await window.electronAPI.pluginTrigger('bibletext-live', 'clear-live-verse');
    setStatus(res?.success ? '' : `❌ ${t('Error:')} ${res?.error || t('Unknown error')}`);
  };

  clearBtn.addEventListener('click', clearScreen);

  document.addEventListener('keydown', (event) => {
    // Alt+Enter or Cmd+Enter (present highlighted verse) and Escape (clear) work anywhere,
    // even while typing in the reference box.
    if ((event.altKey || event.metaKey) && event.key === 'Enter') {
      if (currentMode === 'chapter' && Number.isInteger(selectedVerse)) {
        event.preventDefault();
        pushVerse(selectedVerse);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      clearScreen();
      return;
    }

    // The remaining shortcuts only apply when the chapter pane (not an input) has focus.
    const tag = (event.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
    if (currentMode !== 'chapter') return;
    if (event.key === 'Enter') {
      if (!Number.isInteger(selectedVerse)) return;
      event.preventDefault();
      pushVerse(selectedVerse);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveAndPush(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveAndPush(-1);
    }
  });

  await boot();
  setTimeout(() => {
    selectReferenceText();
  }, 0);
});
