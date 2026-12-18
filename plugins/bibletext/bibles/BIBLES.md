You can copy in any bible translations (XMLBIBLE) format into this folder.
The plugin will automatically convert the .xml format (or a zip of USFM files named *.usfm.zip) into a gzipped .json.gz cache (plus a .runs folder of
word-level data such as Strong's numbers) for quicker processing; the caches can be deleted and are rebuilt.

Where the Bibles come from:
- **eBible.org** (USFM, public domain or redistributable): the app downloads these itself from eBible's catalog (`ebibleCatalog.js`, `bibleDownloader.js installEbible`). The hand-picked recommended set is `RECOMMENDED` in `ebibleCatalog.js`; each row has its eBible id, the identifier the app uses (`BSB.local`), old identifiers it must keep answering to (`aliases`), and the older files it replaces (`supersedes`). `fetch-bibles.js` (run by `npm install`) fetches only the KJV into this folder; `--all` adds the manifest modules and the recommended Bibles.
- **unfoldingWord ULT/UST** (CC BY-SA 4.0, word-aligned): from Door43's latest release, the same way (`installDoor43Bible`).
- **NET**: its own offer (`installNet`).
- **Open Translation Bible** (CC BY-SA 4.0), only Finnish, Icelandic and Norwegian, which eBible has no Bible for: `node ../import-otb.js <open-bible checkout> --lang fi-FI,is-IS,nb-NO` (one-off tool, see its header), then upload to the CDN and run `make-manifest.js` there. They are the `source: 'cdn'` rows of `RECOMMENDED`; the app downloads each by its fixed file name and checks it against the sha256 in the mirror's `manifest.json`.
- Anything else, a Zefania XML file (https://sourceforge.net/projects/zefania-sharp/files/Bibles/) or a zip of USFM files: copy it in here or use **Install XML Bible Module** on the downloads page.
`make-manifest.js` (run it in the folder you upload to the CDN) writes `manifest.json` with each file's sha256, title and size. The app now reads
it only to get the hash of the three mirror files above, so everything else on the CDN (the old BSB, WEB, French, German, Spanish,
Greek NT, OSHB, LXX, ULT/UST, KJV and the other Open Translation Bibles) is unused and can be removed whenever you like.
USFM parsing is `../usfm.js` and `../usfmSource.js`. A release build bundles only the KJV
(`scripts/prepackage.js` BUNDLED_BIBLES), which is eBible.org's USFM (1769 text with Strong's numbers) fetched by `fetch-bibles.js`
into `KJV.usfm.zip` + `KJV.info.json` (`node fetch-bibles.js --refresh` downloads it again); users download the rest from the app
into their user-data folder.
