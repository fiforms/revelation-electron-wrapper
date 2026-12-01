// plugins/bibletext/bibles.js  (browser, loaded by bibles.html)
// The Bible Downloads page. The Bible Library card lists the recommended Bibles by language category (each with a "Download
// Recommended (Language)" button and a collapsed accordion of its individual Bibles), a "Download All Recommended" button on
// top, and a search over every other Bible eBible offers. The NET card and "Install a Bible file" are below it.
// The Installed Bibles card lists what is on this computer with Remove (and Update for library Bibles), and a Rebuild caches button.
// Calls pluginTrigger('bibletext', get-bible-downloads | get-ebible-library | install-bible-download | get-download-progress |
// install-bible-file | get-installed-bibles | remove-bible | rebuild-bible-caches). install-bible-download takes { id: 'recommended', categories? } (omit categories for all),
// { id: 'ebible', translationId } or { id: 'net' }; the call stays pending until the download finishes, so progress comes from
// polling get-download-progress. All text is set with textContent. UI strings are translated through window.tr()
// (locales/translations.json).
(async () => {
  const api = window.electronAPI;
  const call = (name, data) => api.pluginTrigger('bibletext', name, data);

  window.translationsources ||= [];
  window.translationsources.push(new URL('./locales/translations.json', window.location.href).pathname);
  if (typeof window.loadTranslations === 'function') await window.loadTranslations();
  let language = 'en';
  try {
    const cfg = await api.getAppConfig();
    language = String(cfg?.language || 'en').split('-')[0].toLowerCase() || 'en';
  } catch (_err) {
    // keep English
  }
  if (typeof window.translatePage === 'function') window.translatePage(language);
  const t = (key) => (typeof window.tr === 'function' ? window.tr(key) : key);

  const net = {
    button: document.querySelector('[data-offer="net"] button'),
    status: document.querySelector('[data-offer="net"] .status'),
    progress: document.querySelector('[data-offer="net"] progress'),
    label: document.querySelector('[data-offer="net"] button').textContent
  };
  const libraryBody = document.getElementById('libraryBody');
  const libraryStatus = document.getElementById('libraryStatus');
  const libraryProgress = document.getElementById('libraryProgress');
  const libraryRefresh = document.getElementById('libraryRefresh');
  const downloadAllButton = document.getElementById('downloadAllBtn');
  const installedBody = document.getElementById('installedBody');
  const installedStatus = document.getElementById('installedStatus');
  const rebuildButton = document.getElementById('rebuildBtn');
  const fileButton = document.getElementById('installFileBtn');
  const fileStatus = document.getElementById('installFileStatus');

  const MAX_RESULTS = 100;
  const library = { state: 'loading', error: '', categories: [], recommended: [], entries: [], status: {}, query: '', openCategory: null };
  let busy = false;
  let pollTimer = null;
  let searchTimer = null;
  let netInstalled = false;
  const installed = { state: 'loading', list: [], error: '' };

  function say(el, text, kind) {
    el.textContent = text;
    el.classList.toggle('ok', kind === 'ok');
    el.classList.toggle('error', kind === 'error');
  }

  // ---- what is still to download -------------------------------------------------------------------------------------
  const isDone = (row) => library.status[row.id] === 'installed';
  const pendingRows = (category) => library.recommended.filter((r) => (!category || r.category === category) && !isDone(r));

  // The interface language's category goes first (a Spanish interface lists Spanish at the top), the rest keep their order.
  function orderedCategories() {
    const list = [...library.categories];
    const mine = list.findIndex((c) => c.ui === language && c.ui !== 'en');
    if (mine > 0) list.unshift(list.splice(mine, 1)[0]);
    return list;
  }

  // ---- rendering -----------------------------------------------------------------------------------------------------
  function bookCounts(entry) {
    const parts = [];
    if (entry.ot) parts.push(`${t('OT')} ${entry.ot}`);
    if (entry.nt) parts.push(`${t('NT')} ${entry.nt}`);
    if (entry.dc) parts.push(`${t('DC')} ${entry.dc}`);
    return parts.join(' · ');
  }

  function libraryRow(entry, recommended) {
    const row = document.createElement('div');
    row.className = `lib-row${entry.rtl ? ' rtl' : ''}`;
    const text = document.createElement('div');
    text.className = 'lib-text';
    const title = document.createElement('div');
    title.className = 'lib-title';
    title.textContent = recommended && entry.label ? entry.label : entry.title;
    const meta = document.createElement('div');
    meta.className = 'lib-meta';
    const license = entry.publicDomain ? t('Public domain') : entry.copyright;
    meta.textContent = [entry.language, license, bookCounts(entry)].filter(Boolean).join(' · ');
    text.append(title, meta);
    row.appendChild(text);

    const state = library.status[entry.id];
    if (state === 'installed') {
      const done = document.createElement('span');
      done.className = 'lib-done';
      done.textContent = `✓ ${t('Installed.')}`;
      row.appendChild(done);
    } else {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.install = '1';
      button.disabled = busy;
      button.textContent = state === 'outdated' ? t('Update') : t('Download');
      button.addEventListener('click', () => runInstall(entry.label || entry.title, { id: 'ebible', translationId: entry.id }));
      row.appendChild(button);
    }
    return row;
  }

  function categoryBlock(category) {
    const rows = library.recommended.filter((r) => r.category === category.id);
    const pending = pendingRows(category.id);
    const block = document.createElement('div');
    block.className = 'lib-cat';

    const head = document.createElement('div');
    head.className = 'lib-cat-head';
    const title = document.createElement('h4');
    title.textContent = t(category.label);
    head.appendChild(title);
    if (pending.length) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.install = '1';
      button.disabled = busy;
      button.textContent = `${t('Download Recommended')} (${t(category.label)})`;
      button.addEventListener('click', () => runInstall(t(category.label), { id: 'recommended', categories: [category.id] }));
      head.appendChild(button);
    } else {
      const done = document.createElement('span');
      done.className = 'lib-done';
      done.textContent = `✓ ${t('Installed.')}`;
      head.appendChild(done);
    }
    block.appendChild(head);

    // The individual Bibles, collapsed: one category is open at a time.
    const details = document.createElement('details');
    details.dataset.category = category.id;
    details.open = library.openCategory === category.id;
    const summary = document.createElement('summary');
    summary.textContent = `${rows.length} ${t(rows.length === 1 ? 'Bible' : 'Bibles')}`;
    details.appendChild(summary);
    const list = document.createElement('div');
    list.className = 'lib-rows';
    rows.forEach((r) => list.appendChild(libraryRow(r, true)));
    details.appendChild(list);
    details.addEventListener('toggle', () => {
      if (details.open) {
        library.openCategory = category.id;
        libraryBody.querySelectorAll('details[open]').forEach((d) => { if (d !== details) d.open = false; });
      } else if (library.openCategory === category.id) {
        library.openCategory = null;
      }
    });
    block.appendChild(details);
    return block;
  }

  function searchMatches(entry, words) {
    const hay = `${entry.language} ${entry.nativeLanguage} ${entry.title} ${entry.id} ${entry.description}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }

  function renderResults() {
    const box = document.getElementById('libraryResults');
    if (!box) return;
    box.textContent = '';
    const words = library.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const note = (text) => {
      const p = document.createElement('p');
      p.className = 'small';
      p.textContent = text;
      box.appendChild(p);
    };
    if (!words.length) return note(t('Type a language or a name to search.'));
    const all = [...library.recommended, ...library.entries].filter((e) => searchMatches(e, words));
    all.slice(0, MAX_RESULTS).forEach((e) => box.appendChild(libraryRow(e, !!e.category)));
    if (!all.length) note(t('No matches found.'));
    else if (all.length > MAX_RESULTS) note(`${t('Showing the first')} ${MAX_RESULTS} ${t('of')} ${all.length}. ${t('Type more to narrow the list.')}`);
  }

  function renderAllButton() {
    const left = pendingRows().length;
    downloadAllButton.hidden = library.state !== 'ready';
    downloadAllButton.disabled = busy || !left;
    if (library.state === 'ready' && !left && !busy && !libraryStatus.textContent) say(libraryStatus, `✓ ${t('All recommended Bibles are installed.')}`, 'ok');
  }

  function renderLibrary() {
    libraryBody.textContent = '';
    renderAllButton();
    if (library.state === 'loading') {
      libraryBody.textContent = t('Loading…');
      return;
    }
    if (library.state === 'failed') {
      const message = document.createElement('span');
      message.className = 'status error';
      message.textContent = `${t('Could not load the list of Bibles:')} ${library.error} `;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'link';
      retry.textContent = t('Try Again');
      retry.addEventListener('click', () => loadLibrary());
      libraryBody.append(message, retry);
      return;
    }

    const heading = (text) => {
      const h = document.createElement('div');
      h.className = 'lib-section';
      h.textContent = text;
      return h;
    };
    libraryBody.appendChild(heading(t('Recommended')));
    orderedCategories().forEach((c) => libraryBody.appendChild(categoryBlock(c)));

    libraryBody.appendChild(heading(`${t('All translations')} (${library.entries.length + library.recommended.length})`));
    const search = document.createElement('input');
    search.type = 'search';
    search.value = library.query;
    search.placeholder = t('Search by language or name');
    search.addEventListener('input', () => {
      library.query = search.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(renderResults, 150);
    });
    libraryBody.appendChild(search);
    const results = document.createElement('div');
    results.id = 'libraryResults';
    libraryBody.appendChild(results);
    renderResults();
  }

  function updateButtons() {
    net.button.disabled = busy;
    fileButton.disabled = busy;
    libraryRefresh.disabled = busy;
    rebuildButton.disabled = busy;
    libraryBody.querySelectorAll('button[data-install]').forEach((b) => { b.disabled = busy; });
    installedBody.querySelectorAll('button[data-install]').forEach((b) => { b.disabled = busy; });
    renderAllButton();
  }

  async function loadLibrary(force) {
    library.state = 'loading';
    renderLibrary();
    let result;
    try {
      result = await call('get-ebible-library', { force: !!force });
    } catch (err) {
      result = { success: false, error: err && err.message ? err.message : String(err) };
    }
    if (result && result.success) {
      Object.assign(library, { state: 'ready', categories: result.categories, recommended: result.recommended, entries: result.entries, status: result.status || {} });
      say(libraryStatus, result.stale ? t('Showing the saved list (eBible.org could not be reached).') : '');
    } else {
      library.state = 'failed';
      library.error = (result && result.error) || '';
    }
    renderLibrary();
  }

  // ---- Installed Bibles ----------------------------------------------------------------------------------------------
  const sizeText = (bytes) => `${Math.max(0.1, bytes / (1024 * 1024)).toFixed(1)} MB`;

  function installedRow(item) {
    const row = document.createElement('div');
    row.className = 'lib-row';
    const text = document.createElement('div');
    text.className = 'lib-text';
    const title = document.createElement('div');
    title.className = 'lib-title';
    title.textContent = item.identifier ? `${item.name} [${item.identifier.toUpperCase()}.local]` : item.name;
    const meta = document.createElement('div');
    meta.className = 'lib-meta';
    meta.textContent = [item.language, sizeText(item.size), item.removable ? '' : t('Included with the app'), item.loaded ? '' : t('Not loaded: another file has the same identifier')]
      .filter(Boolean).join(' · ');
    text.append(title, meta);
    row.appendChild(text);

    if (item.ebibleId && library.status[item.ebibleId] === 'outdated') {
      const update = document.createElement('button');
      update.type = 'button';
      update.dataset.install = '1';
      update.disabled = busy;
      update.textContent = t('Update');
      update.addEventListener('click', () => runInstall(item.name, { id: 'ebible', translationId: item.ebibleId }));
      row.appendChild(update);
    }
    if (item.removable) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'inst-warn';
      remove.dataset.install = '1';
      remove.disabled = busy;
      remove.textContent = t('Remove');
      remove.addEventListener('click', () => removeBible(item));
      row.appendChild(remove);
    }
    return row;
  }

  function renderInstalled() {
    installedBody.textContent = '';
    if (installed.state === 'loading') {
      installedBody.textContent = t('Loading…');
    } else if (installed.state === 'failed') {
      installedBody.textContent = `${t('Could not load the list of Bibles:')} ${installed.error}`;
    } else if (!installed.list.length) {
      installedBody.textContent = t('No Bibles are installed.');
    } else {
      installed.list.forEach((item) => installedBody.appendChild(installedRow(item)));
    }
  }

  async function loadInstalled() {
    let result;
    try {
      result = await call('get-installed-bibles');
    } catch (err) {
      result = { success: false, error: err && err.message ? err.message : String(err) };
    }
    if (result && result.success) Object.assign(installed, { state: 'ready', list: result.bibles });
    else Object.assign(installed, { state: 'failed', error: (result && result.error) || '' });
    renderInstalled();
  }

  async function removeBible(item) {
    if (busy) return;
    const question = item.ebibleId
      ? `${t('Remove')} "${item.name}"? ${t('Its files are deleted from this computer. You can download it again from the library.')}`
      : `${t('Remove')} "${item.name}"? ${t('It did not come from the library, so it cannot be downloaded again here.')}`;
    if (!window.confirm(question)) return;
    busy = true;
    updateButtons();
    say(installedStatus, '');
    let result;
    try {
      result = await call('remove-bible', { file: item.file });
    } catch (err) {
      result = { success: false, error: err && err.message ? err.message : String(err) };
    }
    busy = false;
    if (result && result.success) say(installedStatus, `${t('Removed:')} ${item.name}`, 'ok');
    else say(installedStatus, `${t('Remove failed:')} ${(result && result.error) || ''}`, 'error');
    await loadInstalled();
    await refreshLibraryStatus();
    updateButtons();
  }

  async function rebuildCaches() {
    if (busy) return;
    busy = true;
    updateButtons();
    say(installedStatus, t('Rebuilding…'));
    let result;
    try {
      result = await call('rebuild-bible-caches');
    } catch (err) {
      result = { success: false, error: err && err.message ? err.message : String(err) };
    }
    busy = false;
    if (result && result.success) say(installedStatus, `${t('Caches rebuilt.')} (${result.bibles} ${t('Bibles')})`, 'ok');
    else say(installedStatus, `${t('Rebuild failed:')} ${(result && result.error) || ''}`, 'error');
    await loadInstalled();
    updateButtons();
  }

  // ---- progress and installing ---------------------------------------------------------------------------------------
  function renderLibraryRunning(progress) {
    const { phase, label, received, total } = progress || {};
    libraryProgress.hidden = false;
    let where = '';
    if (total) {
      libraryProgress.value = Math.floor((Math.min(received, total) / total) * 100);
      where = ` ${Math.min(received + 1, total)}/${total}`;
    } else {
      libraryProgress.removeAttribute('value');
    }
    say(libraryStatus, `${phase === 'converting' ? t('Installing…') : t('Downloading…')}${where}${label ? ` ${label}` : ''}`);
  }

  function renderNetRunning(progress) {
    net.progress.hidden = false;
    net.progress.removeAttribute('value');
    say(net.status, (progress && progress.phase === 'converting') ? t('Installing…') : t('Downloading…'));
  }

  function renderRunning(id, progress) {
    if (id === 'net') renderNetRunning(progress);
    else renderLibraryRunning(progress);
  }

  function startPolling(id) {
    stopPolling();
    pollTimer = setInterval(async () => {
      try {
        renderRunning(id, await call('get-download-progress'));
      } catch (_err) {
        // the install call reports the real outcome
      }
    }, 500);
  }

  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  async function refreshStatus() {
    const res = await call('get-bible-downloads').catch(() => null);
    netInstalled = !!(res && res.status && res.status.net && res.status.net.installed);
  }

  function renderIdle() {
    net.progress.hidden = true;
    libraryProgress.hidden = true;
    net.button.textContent = netInstalled ? t('Download Again') : t(net.label);
    if (netInstalled) say(net.status, t('Installed.'), 'ok');
    updateButtons();
  }

  // Re-reads which library Bibles are installed or outdated (from disk, no network when the catalog is cached).
  async function refreshLibraryStatus() {
    const fresh = await call('get-ebible-library', {}).catch(() => null);
    if (fresh && fresh.success) {
      Object.assign(library, { categories: fresh.categories, recommended: fresh.recommended, entries: fresh.entries, status: fresh.status || {} });
      renderLibrary();
    }
  }

  // One install through the main process: a single Bible, one category's recommended Bibles, or all of them.
  async function runInstall(what, payload) {
    if (busy) return;
    busy = true;
    updateButtons();
    say(libraryStatus, '');
    renderLibraryRunning({ label: what });
    startPolling(payload.id);
    let result;
    try {
      result = await call('install-bible-download', payload);
    } catch (err) {
      result = { success: false, error: err && err.message ? err.message : String(err) };
    }
    stopPolling();
    busy = false;
    libraryProgress.hidden = true;
    if (result && result.success) say(libraryStatus, `${t('Installed:')} ${what}`, 'ok');
    else say(libraryStatus, `${t('Install failed:')} ${(result && result.error) || ''}`, 'error');
    // The statuses come from disk, so partly finished batches show exactly what arrived.
    await refreshLibraryStatus();
    await loadInstalled();
    renderLibrary();
    updateButtons();
  }

  async function downloadNet() {
    if (busy) return;
    busy = true;
    updateButtons();
    renderNetRunning({});
    startPolling('net');
    let result;
    try {
      result = await call('install-bible-download', { id: 'net' });
    } catch (err) {
      result = { success: false, error: err && err.message ? err.message : String(err) };
    }
    stopPolling();
    busy = false;
    await refreshStatus();
    renderIdle();
    loadInstalled();
    if (result && result.success) {
      say(net.status, t('Installed.'), 'ok');
    } else {
      net.button.textContent = t('Try Again');
      say(net.status, `${t('Install failed:')} ${(result && result.error) || ''}`, 'error');
    }
  }

  downloadAllButton.addEventListener('click', () => runInstall(t('All recommended Bibles'), { id: 'recommended' }));
  net.button.addEventListener('click', downloadNet);
  libraryRefresh.addEventListener('click', () => loadLibrary(true));
  rebuildButton.addEventListener('click', rebuildCaches);

  // "Install XML Bible Module": the main process shows the file dialog (this page never handles a path), checks and copies
  // the file, and reloads the list, so the new Bible is usable straight away.
  fileButton.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    updateButtons();
    fileStatus.textContent = '';
    fileStatus.classList.remove('ok', 'error');
    let result;
    try {
      result = await call('install-bible-file');
    } catch (err) {
      result = { success: false, error: err && err.message ? err.message : String(err) };
    }
    busy = false;
    updateButtons();
    if (!result || result.canceled) return;
    loadInstalled();
    if (result.success) {
      fileStatus.textContent = `${t('Installed:')} ${result.name} (${result.books} ${t('books')})`;
      fileStatus.classList.add('ok');
    } else {
      fileStatus.textContent = `${t('Install failed:')} ${result.error || ''}`;
      fileStatus.classList.add('error');
    }
  });

  await refreshStatus();
  renderIdle();
  loadLibrary().then(loadInstalled); // the library's installed/outdated marks decide which rows get an Update button
  renderInstalled();

  const initial = await call('get-bible-downloads');
  if (initial && initial.progress && initial.progress.running) {
    // Opened while a download (started from the first-run setup or another window) is still going.
    const id = initial.progress.running;
    busy = true;
    updateButtons();
    renderRunning(id, initial.progress);
    startPolling(id);
    const waitDone = setInterval(async () => {
      const p = await call('get-download-progress').catch(() => null);
      if (p && !p.running) {
        clearInterval(waitDone);
        stopPolling();
        busy = false;
        await refreshStatus();
        renderIdle();
        loadLibrary().then(loadInstalled);
      }
    }, 1000);
  }
})();
