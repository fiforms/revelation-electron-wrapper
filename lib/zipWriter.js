// Single place that creates zip archives with the `archiver` package, so its import style and
// constructor API (which changed between major versions) are not repeated at each call site.
//
// Callers: lib/revelFormat.js (writeRevelArchive), lib/exportPresentation.js (zip export),
//   lib/exportWindow.js (slide-image zip), and tests that build zip fixtures.
// Gotchas: archiver 8 is ESM-only, so it is loaded with dynamic import() (works from CommonJS).
//   writeZipFile resolves on the output stream's 'close' (data flushed to disk), not on finalize().
const fs = require('fs');

async function newZipArchive(options = { zlib: { level: 9 } }) {
  const mod = await import('archiver');
  return new mod.ZipArchive(options);
}

// Write a zip to outPath. `populate(archive)` adds entries (append/file/directory/glob); this
// function pipes and finalizes. Rejects on archive or output errors.
async function writeZipFile(outPath, populate, options) {
  const archive = await newZipArchive(options);
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outPath);
    output.on('close', resolve);
    output.on('error', reject);
    archive.on('error', reject);
    archive.pipe(output);
    Promise.resolve(populate(archive)).then(() => archive.finalize(), reject);
  });
}

module.exports = { newZipArchive, writeZipFile };
