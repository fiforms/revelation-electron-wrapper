// Prunes the working tree before electron-builder runs (called by package.js, which
// restores everything afterwards via package-stash.js). Steps: strip
// non-distribution plugins, copy the WordPress plugin zip into dist/, stash
// revelation/presentations_* folders and every plugins/bibletext/bibles module except the bundled KJV (plus the
// KJV's regenerated caches), run
// `npm prune --production` in revelation/ (original node_modules is stashed as a
// copy), stash build-only packages (incl. mathjax, which copy-plugins.js already
// copied into plugins/mathjax), zip + stash plugins/popplerpdf. Nothing is deleted
// permanently except dangling node_modules/.bin links.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { stripDistPlugins } = require('./strip-dist-plugins');
const { stashMove, stashCopy, restoreAll, hasPendingStash } = require('./package-stash');
const { popplerPluginDir, detectPopplerPayload, popplerPluginZipName } = require('./popplerpdf-payload');
const { zipDirectory } = require('./dist-popplerpdf');
const { readPluginVersion, buildZipFilename } = require('./lib/wp-plugin');

const rootDir = path.resolve(__dirname, '..');
const revelationDir = path.join(rootDir, 'revelation');
const distDir = path.join(rootDir, 'dist');
const presentationsPrefix = 'presentations_';
const pluginsBibletextDir = path.join(rootDir, 'plugins', 'bibletext', 'bibles');
const wordpressBuildDir = path.join(rootDir, 'WordPress', 'build');

// Pruned items go to the package stash instead of being deleted; package.js restores them.
function stashPath(targetPath) {
  stashMove(targetPath);
}

function safeRemove(targetPath) {
  if (!fs.existsSync(targetPath)) {
    return;
  }
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function copyWordPressPluginZip() {
  const version = readPluginVersion();
  const zipFilename = buildZipFilename(version);
  const wordpressPluginZipSourcePath = path.join(wordpressBuildDir, zipFilename);
  const wordpressPluginZipDistPath = path.join(distDir, zipFilename);

  if (!fs.existsSync(wordpressPluginZipSourcePath)) {
    throw new Error(`WordPress plugin archive not found at ${wordpressPluginZipSourcePath}. Run \`npm run build\` first (the dist-* scripts do), or \`npm run wp:package\` after a build.`);
  }

  fs.mkdirSync(distDir, { recursive: true });
  for (const entry of fs.readdirSync(distDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!/^revelation-presentations-wordpress-plugin-[^/\\]+\.zip$/i.test(entry.name)) continue;
    safeRemove(path.join(distDir, entry.name));
  }
  fs.copyFileSync(wordpressPluginZipSourcePath, wordpressPluginZipDistPath);
  console.log(`📦 Copied WordPress plugin archive to ${wordpressPluginZipDistPath}`);
}

function removePresentationDirs() {
  if (!fs.existsSync(revelationDir)) {
    return;
  }
  const entries = fs.readdirSync(revelationDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (!entry.name.startsWith(presentationsPrefix)) {
      continue;
    }
    stashPath(path.join(revelationDir, entry.name));
  }
}

// The release build bundles only the Bibles named here (file name without extension); every other module is
// stashed. Users download the rest from the app: the first-run setup and the Bible Downloads page
// (plugins/bibletext/bibleDownloader.js). npm install fetches only the KJV too (fetch-bibles.js; --all for the rest).
const BUNDLED_BIBLES = ['KJV'];

// Of the bundled Bibles, ships only the source: a Zefania .xml, or a .usfm.zip with its .info.json. The caches the plugin
// regenerates from the source (localbiblemanager.js: .json, .json.gz and the .runs folders) never ship, and a .xml.gz
// next to an .xml is the same text compressed (the loader would skip it as a duplicate translation id). A .xml.gz with
// no .xml beside it is kept: it is the only copy.
const BIBLE_FILE_SUFFIX = /(?:\.usfm)?\.(?:info\.json|json\.gz|json|runs|xml\.gz|xml|zip)$/i;
function removeBibleDerivedFiles() {
  if (!fs.existsSync(pluginsBibletextDir)) {
    return;
  }
  const entries = fs.readdirSync(pluginsBibletextDir, { withFileTypes: true });
  const names = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  const lower = new Set(names.map((name) => name.toLowerCase()));
  const bundled = new Set(BUNDLED_BIBLES.map((name) => name.toLowerCase()));
  for (const name of BUNDLED_BIBLES) {
    if (!['.xml', '.xml.gz', '.usfm.zip'].some((ext) => lower.has(`${name}${ext}`.toLowerCase()))) {
      throw new Error(`Bundled Bible "${name}" is missing from plugins/bibletext/bibles (run npm run fetch-blobs).`);
    }
  }
  for (const entry of entries) {
    const name = entry.name;
    if (!BIBLE_FILE_SUFFIX.test(name)) continue; // BIBLES.md, make-manifest.js
    const isCache = entry.isDirectory() || /\.json(?:\.gz)?$/i.test(name) && !/\.info\.json$/i.test(name);
    if (!entry.isDirectory() && !entry.isFile()) continue;
    if (entry.isDirectory() && !/\.runs$/i.test(name)) continue;
    if (!bundled.has(name.replace(BIBLE_FILE_SUFFIX, '').toLowerCase()) || isCache) {
      stashPath(path.join(pluginsBibletextDir, name));
      continue;
    }
    if (/\.xml\.gz$/i.test(name) && !lower.has(name.slice(0, -3).toLowerCase())) {
      console.warn(`⚠️  ${name} has no .xml beside it; shipping the .xml.gz.`);
      continue;
    }
    if (/\.xml\.gz$/i.test(name)) {
      stashPath(path.join(pluginsBibletextDir, name));
    }
  }
}

// Entries in removeList match by exact name; a trailing '*' matches by prefix
// (used for per-platform native packages such as lightningcss-win32-x64-msvc).
function matchesRemoveList(name, removeList) {
  return removeList.some((pattern) =>
    pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern);
}

function pruneNodeModulesDir(targetDir, removeList) {
  if (!fs.existsSync(targetDir)) {
    console.warn(`⚠️  Directory not found: ${targetDir}; skipping pruning.`);
    return;
  }
  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  for (const entry of entries) {
    if (matchesRemoveList(entry.name, removeList)) {
      stashPath(path.join(targetDir, entry.name));
    }
  }
}

function pruneDanglingBinLinks(nodeModulesDir) {
  const binDir = path.join(nodeModulesDir, '.bin');
  if (!fs.existsSync(binDir)) {
    return;
  }

  for (const entry of fs.readdirSync(binDir)) {
    const entryPath = path.join(binDir, entry);
    let stats;
    try {
      stats = fs.lstatSync(entryPath);
    } catch {
      continue;
    }

    if (!stats.isSymbolicLink()) {
      continue;
    }

    let linkTarget;
    try {
      linkTarget = fs.readlinkSync(entryPath);
    } catch {
      continue;
    }

    const resolvedTarget = path.resolve(path.dirname(entryPath), linkTarget);
    if (!fs.existsSync(resolvedTarget)) {
      safeRemove(entryPath);
    }
  }
}


function pruneRevelationDevDependencies() {
  const nodeModulesDir = path.join(revelationDir, 'node_modules');
  if (!fs.existsSync(nodeModulesDir)) {
    console.warn('⚠️  revelation/node_modules not found; skipping npm prune.');
    return;
  }
  // prune modifies node_modules in place, so keep a full copy to swap back afterwards.
  console.log('💾 Copying revelation/node_modules to the package stash...');
  stashCopy(nodeModulesDir);
  console.log('🌿 Running npm prune --production in revelation/...');
  const result = spawnSync('npm', ['prune', '--production'], {
    cwd: revelationDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    throw new Error(`npm prune --production failed (exit code ${result.status})`);
  }
}

async function packagePopplerPlugin() {
  const payload = detectPopplerPayload(popplerPluginDir);
  if (payload) {
    const zipPath = path.join(distDir, popplerPluginZipName(payload, popplerPluginDir));
    await zipDirectory(popplerPluginDir, zipPath);
    console.log(`📦 Poppler plugin archive created: ${zipPath}`);
  }

  stashPath(popplerPluginDir);
  console.log(`🗑️  Stashed plugin directory: ${popplerPluginDir}`);
}

async function run() {
  if (hasPendingStash()) {
    console.log('♻️  Restoring items left over from an interrupted package run...');
    restoreAll();
  }
  console.log('🧹 Cleaning packaging artifacts...');
  stripDistPlugins();
  copyWordPressPluginZip();
  removePresentationDirs();
  removeBibleDerivedFiles();
  pruneRevelationDevDependencies();
  pruneNodeModulesDir(path.join(revelationDir, 'node_modules'), [
    '@parcel',
    '@types',
    'chart.js',
    'es-abstract',
    'highlight.js',
    // Copied (trimmed) into plugins/mathjax/mathjax by scripts/copy-plugins.js; nothing loads them at run time.
    'mathjax',
    '@mathjax',
    // Build-only (npm run build ran before packaging). `npm prune --production` already drops these
    // devDependencies; listed again in case a production dependency ever pulls one in.
    '@esbuild',
    'esbuild',
    'npm',
    'node-addon-api',
    'sass',
    'reveal.js-plugins'
  ]);
  pruneDanglingBinLinks(path.join(revelationDir, 'node_modules'));
  await packagePopplerPlugin();

  console.log('✅ Prepackage cleanup complete.');
}

module.exports = { run };

if (require.main === module) {
  run().catch((err) => {
    console.error('❌ Prepackage failed:', err.message);
    console.error('   Run `node scripts/package-stash.js` to restore pruned files.');
    process.exit(1);
  });
}
