# Bible Text Plugin

## Table of Contents
* [Overview](#bibletext-overview)
* [What It Adds](#bibletext-what-it-adds)
* [How It Works](#bibletext-how-it-works)
* [Live Bible Verse Slide](#bibletext-live-verse)
* [Downloading More Bibles](#bibletext-downloads)
* [Loading Local XML Bibles](#bibletext-local-xml)
* [ESV API Key Setup](#bibletext-esv-api-key)
* [Configuration](#bibletext-configuration)

---

<a id="bibletext-overview"></a>
## Overview

The Bible Text plugin searches and inserts scripture passages as formatted markdown slides.
It does not require or enable any viewer-collaboration features on its own.

---

<a id="bibletext-what-it-adds"></a>
## What It Adds

- Passage search dialog in the builder
- Translation selection (local and online)
- Passage formatting with verse text and references
- Attribution lines for inserted scripture
- A **Bible reader** sidebar for browsing/searching local translations by chapter
- A **Copyright** button in the reader that shows the open translation's own copyright and source information

---

<a id="bibletext-how-it-works"></a>
## How It Works

The plugin can read local bible data (`*.local` translations) and can also query online APIs. After fetching verses, it formats markdown and appends it to the selected presentation file.

**References.** The reference box takes a verse (`John 3:16`), a range or list (`John 3:16-18,20`) or a whole chapter with no verse range (`Psalm 3`). In a one-chapter book a bare number is a verse (`Jude 3`).

**Headings.** Some chapters have a heading that belongs to the text but is not a numbered verse, such as a psalm title. Local Bibles store it as verse 0 and show it without a number. The **Include heading above verse 1** checkbox (on by default, remembered) puts it on its own line above verse 1 *in the same slide*, whenever the passage includes verse 1, whether you asked for `Psalm 3:1`, `Psalm 3:1-4` or the whole chapter. It never becomes a slide of its own unless you ask for it (`Psalm 3:0`, shown with the reference `Psalm 3`). Online sources do not send headings, so the checkbox is disabled for them.

**Verse numbers.** A local Bible keeps each verse's real number: a verse range in the source (`3-4`) is one verse labelled `3-4`, a verse the source lacks is simply absent, and nothing is padded with empty verses.

---

<a id="bibletext-live-verse"></a>
## Live Bible Verse Slide

Pushing a verse live to the screen during a service — the dynamic `:bibleverse:` slide, the
"present" buttons in the reader sidebar, and the Socket.IO delivery — is a **separate, opt-in
plugin: [Live Bible Text](../bibletext-live/README.md)**. It is split out from this plugin
because it is a viewer-collaboration feature: anyone holding the presentation link can change
what every live-verse slide shows. Enable it in Settings if you want that feature; the
search/insert features on this page work without it.

The Bible reader sidebar here still shows per-verse "present" buttons, but they are disabled
(with a note) until the Live Bible Text plugin is enabled.

---

<a id="bibletext-downloads"></a>
## Downloading More Bibles

A release build bundles only the King James Version (eBible.org's 1769 text with Strong's numbers). Other translations are downloaded when you ask for them:

- **First-run setup:** the *Bible Translations* step lists language groups as checkboxes with a **Download Selected Bibles** button, plus a **Download NET Bible** button.
- **Any time:** the **Bible Downloads** button at the top right of the Bible Text reader opens the downloads page.
- **Developers:** `npm install` (or `npm run fetch-blobs`) fetches only the KJV into this plugin's `bibles/` folder. `node plugins/bibletext/fetch-bibles.js --all` also fetches every manifest module and recommended Bible.

**Bible Library** (the first card on the downloads page) is every Bible [eBible.org](https://ebible.org) lets us offer: about 1,300 translations in over a thousand languages. Each Bible goes straight from eBible.org to your disk, one click at a time, and the original USFM is kept, so the app can re-read it when it learns to use more of it (Strong's numbers, paragraphs, poetry). A Bible that eBible has updated shows **Update**. Only Bibles eBible marks as redistributable are listed, and each one's copyright is kept in its "Copyright" information in the reader.

- **Recommended Bibles** are listed first, grouped by language: *English*, *Original Languages and Septuagint*, then Spanish, French, German, Italian, Portuguese, Dutch, Russian, Chinese, Arabic, Korean, Japanese, and Finnish, Icelandic and Norwegian (a Spanish interface lists Spanish first). Each language has its own **Download Recommended (Language)** button, and a collapsed list of its individual Bibles (one list open at a time) with a **Download** button each. **Download All Recommended** at the top fetches every recommended Bible you do not have yet; a download that fails does not stop the others, and what did arrive is kept.
- **All translations** is a search over the rest of eBible's catalog (language, name or description).

The recommended set is hand-picked in `ebibleCatalog.js` (`RECOMMENDED`): the BSB, WEB, ASV, the KJV Cambridge Paragraph Bible, Douay-Rheims, the Septuagint in English and Greek, the Hebrew WLC, the Greek New Testament, and a flagship Bible for each major language. Two kinds of recommended Bible do not come from eBible: unfoldingWord's *Literal* and *Simplified* texts come from [Door43](https://git.door43.org/unfoldingWord) (CC BY-SA 4.0; the latest release is downloaded, and every English word is aligned to the Hebrew or Greek word(s) it translates), and the Open Translation Bibles for Finnish, Icelandic and Norwegian, which eBible has no Bible for, come from REVELation's own mirror and are checked against the hash in its `manifest.json`.

The catalog (`translations.csv`, about 700 KB) is downloaded when you open the page and saved for a week; if eBible.org cannot be reached the saved list is used, and **Refresh list** fetches it again.

Installing a recommended Bible removes the older copy it replaces (the old BSB, WEB, Louis Segond, Luther, Reina-Valera, Greek NT, Hebrew OSHB, LXX and ULT/UST files), and their old identifiers (`WEB`, `FREN`, `GNT`, `OSHB`, `BIBLE.SPARV`) keep working, so saved references such as `WEB.local` still resolve.

The first-run setup keeps its language-group checkboxes (*English*, *Spanish*, *Ancient Languages*, *Other Languages*); a group downloads the recommended Bibles of that language group.

**NET Bible** is downloaded directly from eBible.org (USFM) and kept on your computer as `NET.usfm.zip` (the app builds its reading cache from that file; verses only, without the translators' notes). Because the original USFM is kept, a later app version can re-read it for more detail without downloading again. The NET is © Biblical Studies Press, L.L.C. It is free for personal study and non-commercial ministry, quotations should end with "(NET)", and it must not be bundled with anything sold; see [netbible.com/copyright](https://netbible.com/copyright/). REVELation never redistributes the NET text: it goes from the publisher's site to your disk.

Downloads are saved in the `bibles` folder of the app's user-data folder (next to your settings), not in the plugin folder, so they survive app updates and need no write access to the installation. The plugin reads both folders and picks up a new download straight away; no restart is needed.

**Install XML Bible Module** (on the same page) adds a Bible file you already have. It opens a file browser for a Zefania XML module (`.xml` or `.xml.gz`) or a zip of USFM book files (such as eBible.org's `*_usfm.zip`; kept as `<name>.usfm.zip`), checks that it really is a Bible with text in it, copies it into the same user-data `bibles` folder and rebuilds the list. A file whose translation identifier is already installed is refused (the loader would otherwise ignore one of the two), and installing a file with the same name again replaces it.

**Installed Bibles** (the second card on the downloads page) lists every Bible on this computer: its name and identifier (`BSB.local`), language and size. The Bibles included with the app are marked and cannot be removed. Each downloaded Bible has a **Remove** button, which deletes its file, its metadata and its caches after you confirm (a Bible from the library can be downloaded again; one you installed from a file cannot, and the warning says so). A library Bible that eBible has updated shows **Update** here too. A file the app skipped because another Bible already uses its identifier is listed as *not loaded*, so it can be removed. Nothing is removed while a download is running.

**Caches.** Each Bible's source (`.xml`, `.xml.gz` or `.usfm.zip`) has a reading cache beside it (`<name>.json.gz`, plus a `<name>.runs/` folder of Strong's data when it has any), or in the user-data `bibles` folder when the Bible's own folder is read-only. Caches are rebuilt automatically when they are missing, older than their source or built by an older app version, so they are always safe to delete. When the Bible list loads, the app also removes the caches of Bibles that are no longer there (for example one you deleted by hand); it only ever touches real caches, never the catalog, the metadata files or anything else in the folder. **Rebuild caches** (on the Installed Bibles card) deletes all of them and builds them again from the Bibles' files; use it if a Bible will not open or shows old text. Nothing is downloaded or removed.

The list is rebuilt after every download, including the first-run setup and a download that only partly succeeded, so a new Bible appears without restarting the app.

The **ESV** is not a download: it is looked up online with your own API key (see below).

---

<a id="bibletext-local-xml"></a>
## Loading Local XML Bibles

To add local bible XML files:

1. In the app, open the **Plugins** menu.
2. Click **Open Plugins Folder...**
3. Open the `bibletext` plugin folder.
4. Copy your local bible `.xml` files (`.xml.gz` and `.usfm.zip` are also read; the `.json.gz` files and `.runs` folders beside them are caches the app rebuilds itself, and can be deleted) into that plugin's bible storage folder.
5. Restart the app so the new local translations are detected.

Files in the `bibles` folder of the user-data folder (where downloads go, see above) are read too.

Once loaded, local translations appear in the translation list with a `.local` id.

---

<a id="bibletext-esv-api-key"></a>
## ESV API Key Setup

To enable direct ESV online access:

1. Go to [esv.org](https://www.esv.org/) and create/sign in to your account.
2. Visit the ESV API area and generate an API key.
3. Open REVELation app **Settings**.
4. Go to the Bible Text plugin settings.
5. Paste the key into `esvApiKey`.
6. Save settings.

After this, ESV becomes available as an online translation option in the Bible Text dialog.

---

<a id="bibletext-configuration"></a>
## Configuration

Key settings:

- `defaultTranslation` (default `KJV.local`): default translation id
- `bibleAPI` (default `https://bible-api.com`): online API base URL (`none` disables online calls)
- `esvApiKey` (default empty): optional key for ESV API access. It is stored as a secret and is not exposed to the browser.

The plugin also adds a **Bible Text** button (`read.html`, the Bible reader) to the plugin buttons.

### HTTP API

When the local API server is enabled (Settings > Networking), the plugin registers read-only routes under
`/api/bibletext/`: `passage`, `translations`, `books`, `chapter` and `search`. See
[API_REFERENCE.md](../../doc/API_REFERENCE.md) for parameters.
