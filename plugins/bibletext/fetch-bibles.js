// plugins/bibletext/fetch-bibles.js  (developer/build CLI, not loaded by the app)
// Downloads the Bible modules listed in https://www.pastordaniel.net/bigmedia/bibles/manifest.json into ./bibles/,
// verifying sha256 against the manifest. Run by scripts/fetch-blobs.js (npm install) so a dev checkout has every
// translation; a release build bundles only the KJV (scripts/prepackage.js) and users download the rest from the app
// (bibleDownloader.js, which this script shares its download code with). Network access happens only when this script
// is run by hand or from a build script (the recommended eBible Bibles are fetched too, so a dev checkout has them all). The bundled KJV is not in the manifest: it is eBible.org's USFM zip, fetched
// here once (KJV.usfm.zip + KJV.info.json) and refreshed with --refresh. A failure is a warning, never an error: the build goes on without Bibles.
const path = require('path');
const fs = require('fs');
const { installCollection, installKjv } = require('./bibleDownloader');

(async function main() {
  const destDir = path.join(__dirname, 'bibles');
  console.log('📥 Fetching the KJV…');
  try {
    if (!process.argv.includes('--refresh') && fs.existsSync(path.join(destDir, 'KJV.usfm.zip')) && fs.existsSync(path.join(destDir, 'KJV.info.json'))) {
      console.log('✓ KJV up-to-date (use --refresh to download it again)');
    } else {
      const kjv = await installKjv({ destDir });
      console.log(`✔ Saved KJV (${kjv.verseCount} verses)`);
    }
  } catch (e) {
    console.warn('⚠️ Could not fetch the KJV:', e.message);
  }

  console.log('📥 Fetching Bible manifest…');
  try {
    const result = await installCollection({ destDir, log: console.log, ebible: true });
    if (result.failed.length) console.warn(`⚠️ ${result.failed.length} Bible file(s) failed.`);
    console.log('✔ Bible module sync complete.');
  } catch (e) {
    console.warn('⚠️ Could not load manifest:', e.message);
  }
})();
