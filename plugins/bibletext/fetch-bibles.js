// plugins/bibletext/fetch-bibles.js  (developer/build CLI, not loaded by the app)
// Fetches the bundled KJV into ./bibles/. Run by scripts/fetch-blobs.js (npm install), so a checkout has only the KJV,
// like a release build (scripts/prepackage.js BUNDLED_BIBLES); users download the rest from the app (first-run setup
// and the Bible Downloads page, bibleDownloader.js, which this script shares its download code with).
// The KJV is eBible.org's USFM zip, fetched once (KJV.usfm.zip + KJV.info.json) and refreshed with --refresh.
// --all also downloads every module in https://www.pastordaniel.net/bigmedia/bibles/manifest.json (sha256-verified)
// and the recommended eBible Bibles:  node plugins/bibletext/fetch-bibles.js --all
// A failure is a warning, never an error: the install or build goes on without Bibles.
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

  if (!process.argv.includes('--all')) {
    console.log('ℹ️ Other translations: download them in the app, or run node plugins/bibletext/fetch-bibles.js --all');
    return;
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
