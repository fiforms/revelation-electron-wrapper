#!/usr/bin/env node
// android/scripts/prepare-node-project.js: builds the Node bundle the Android app runs, as
//   android/app/src/main/assets/nodejs-project.zip   (+ nodejs-project.zip.sha256, used by the app to
//   decide whether to unpack again after an update)
// from a staging copy in android/build/nodejs-project/:
//   main.js, import.js         android/node/*.js (the entry point and the import handler)
//   wrapper/lib/               lib/importCore.js, mediaUsageScanner.js, mediaLibraryCore.js and the wrapper modules they require (found by
//                              following require() calls), so imports run the desktop's own code
//   wrapper/node_modules/      the npm packages those modules require, with their dependencies
//   revelation/                server/, js/, dist/ (minus legacy dist/oldcss), the HTML pages,
//                              reveal-remote.js.default, package.json, README.md
//   revelation/node_modules/   production dependencies only, minus BUILD_ONLY_REVELATION_PACKAGES
//                              (scripts/lib/revelation-runtime.js, shared with the desktop packaging)
//                              and chokidar (the app runs the server with watch: false)
//   plugins/                   the browser halves of ANDROID_PLUGINS, staged by each plugin's own
//                              offline.js export() (the hook .revel export uses, so the file list is
//                              the plugin's, not a copy here), plus plugins-android.json: their
//                              plugins.json entries without baseURL; main.js writes plugins.json
//                              with /plugins_<key>/<name> at startup
//   sample/                    the README deck from revelation/presentations_*/readme, seeded into
//                              an empty library on first run (skipped with a warning if missing)
// nodejs-mobile's Node is built without ICU: no `Intl`, and regexes with Unicode property escapes
// (\p{...}) are a SyntaxError when the file is loaded. NO_ICU_PATCHES rewrites the few that the
// server loads in Node (browser-side code runs in the WebView, which has ICU); the build fails if a
// pattern is no longer found, so a dependency update cannot slip past unpatched.
// The staging folder sits inside the repo, so a module missing from it would still load here from
// the repo's own node_modules, and fail only on the phone. checkSelfContained() loads the entry
// points and every wrapper package in a child Node where a require() that resolves outside the
// staging folder throws MODULE_NOT_FOUND, as it would on the phone, and fails the build if that
// breaks a load. (Optional requires inside try/catch, like debug's supports-color, pass.)
// It is one zip rather than an asset tree because Android's asset packaging silently drops
// dotfiles and directories whose names start with '_'.
// Needs revelation/ built (`npm run build` there: dist/vendor, dist/css). Called by the Gradle
// build (preBuild) and runnable by hand: node android/scripts/prepare-node-project.js
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { BUILD_ONLY_REVELATION_PACKAGES } = require('../../scripts/lib/revelation-runtime');
const { writeZipFile } = require('../../lib/zipWriter');

const androidDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(androidDir, '..');
const revelationDir = path.join(rootDir, 'revelation');
const stageDir = path.join(androidDir, 'build', 'nodejs-project');
const assetsDir = path.join(androidDir, 'app', 'src', 'main', 'assets');
const zipPath = path.join(assetsDir, 'nodejs-project.zip');
// Wrapper modules the phone runs, followed through their require() calls.
const WRAPPER_ENTRY_MODULES = ['lib/importCore.js', 'lib/mediaUsageScanner.js', 'lib/mediaLibraryCore.js'];

const REVELATION_ENTRIES = [
  'server', 'js', 'dist', 'package.json', 'README.md', 'reveal-remote.js.default',
  'presentation.html', 'presentations.html', 'handout.html', 'pip.html', 'index.html', 'media-library.html'
];
const EXCLUDED_DIST = new Set(['oldcss']);
const EXCLUDED_PACKAGES = new Set([...BUILD_ONLY_REVELATION_PACKAGES, 'chokidar', 'readdirp']);
const SKIP_FILE = (name) => name.endsWith('.map') || name === '.bin';

// file (relative to the staged revelation/), exact text, replacement.
// Plugins whose browser half works without Electron (no main-process half needed on the phone).
// credit_ccli: the licence number comes from its "Set Browser CCLI License" menu (localStorage);
// its usage log needs the desktop's main process and is not recorded on the phone.
const ANDROID_PLUGINS = ['credit_ccli', 'highlight', 'mathjax'];

const NO_ICU_PATCHES = [
  // Express 5's router validates route parameter names (`:slug`) with these. The server's names
  // are ASCII, so ASCII identifier classes are equivalent here.
  ['node_modules/path-to-regexp/dist/index.js', 'const ID_START = /^[$_\\p{ID_Start}]$/u;', 'const ID_START = /^[$_A-Za-z]$/;'],
  ['node_modules/path-to-regexp/dist/index.js', 'const ID_CONTINUE = /^[$\\u200c\\u200d\\p{ID_Continue}]$/u;', 'const ID_CONTINUE = /^[$\\u200c\\u200d\\w]$/;'],
  ['node_modules/path-to-regexp/dist/index.js', 'const ID = /^[$_\\p{ID_Start}][$\\u200c\\u200d\\p{ID_Continue}]*$/u;', 'const ID = /^[$_A-Za-z][$\\u200c\\u200d\\w]*$/;']
];

function applyNoIcuPatches(revelationOut) {
  for (const [file, from, to] of NO_ICU_PATCHES) {
    const target = path.join(revelationOut, file);
    const text = fs.readFileSync(target, 'utf8');
    if (!text.includes(from)) throw new Error(`no-ICU patch no longer applies to revelation/${file}: ${from}`);
    fs.writeFileSync(target, text.replace(from, to));
  }
}

function copy(from, to) {
  fs.cpSync(from, to, {
    recursive: true,
    dereference: true,
    filter: (src) => !SKIP_FILE(path.basename(src))
  });
}

// Top-level directories under node_modules (scoped: '@scope/name') of the production dependency tree.
function productionPackages() {
  const res = spawnSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], { cwd: revelationDir, encoding: 'utf8' });
  if (!res.stdout) throw new Error(`npm ls failed: ${res.stderr}`);
  const prefix = path.join(revelationDir, 'node_modules') + path.sep;
  const names = new Set();
  for (const line of res.stdout.split('\n')) {
    if (!line.startsWith(prefix)) continue;
    const rel = line.slice(prefix.length);
    if (rel.includes(`${path.sep}node_modules${path.sep}`)) continue; // nested copies come with their parent
    names.add(rel);
  }
  return [...names].filter((name) => !EXCLUDED_PACKAGES.has(name) && !EXCLUDED_PACKAGES.has(name.split('/')[0]));
}

function stageRevelation() {
  const out = path.join(stageDir, 'revelation');
  for (const entry of REVELATION_ENTRIES) {
    const src = path.join(revelationDir, entry);
    if (!fs.existsSync(src)) throw new Error(`missing revelation/${entry} (run \`npm run build\` in revelation/?)`);
    if (entry === 'dist') {
      for (const sub of fs.readdirSync(src)) {
        if (!EXCLUDED_DIST.has(sub)) copy(path.join(src, sub), path.join(out, 'dist', sub));
      }
    } else {
      copy(src, path.join(out, entry));
    }
  }
  for (const required of ['dist/vendor/importmap.json', 'dist/css']) {
    if (!fs.existsSync(path.join(out, required))) throw new Error(`missing revelation/${required}: run \`npm run build\` in revelation/`);
  }
  const packages = productionPackages();
  for (const name of packages) {
    copy(path.join(revelationDir, 'node_modules', name), path.join(out, 'node_modules', name));
  }
  applyNoIcuPatches(out);
  return packages.length;
}

// Wrapper lib modules reachable from WRAPPER_ENTRY_MODULES, and the npm packages they require.
// Only static require('...') calls are followed (zipWriter's dynamic import('archiver') is for
// writing archives, which the phone never does).
function wrapperModuleClosure() {
  const files = new Set();
  const packages = new Set();
  const pending = WRAPPER_ENTRY_MODULES.map((rel) => path.join(rootDir, rel));
  while (pending.length) {
    const file = pending.pop();
    if (files.has(file)) continue;
    files.add(file);
    const source = fs.readFileSync(file, 'utf8');
    for (const [, spec] of source.matchAll(/require\(\s*'([^']+)'\s*\)/g)) {
      if (spec.startsWith('.')) {
        const resolved = require.resolve(path.resolve(path.dirname(file), spec));
        if (!resolved.startsWith(path.join(rootDir, 'lib') + path.sep)) throw new Error(`${file} requires ${spec} outside lib/`);
        pending.push(resolved);
      } else if (!require('module').builtinModules.includes(spec.replace(/^node:/, ''))) {
        packages.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);
      }
    }
  }
  return { files: [...files], packages: [...packages] };
}

// Top-level node_modules packages needed by `names`, with all their dependencies. Each dependency
// is resolved as Node does (the nearest node_modules walking up from the package that needs it). A
// nested copy is shipped with its parent, but its own dependencies are followed too: they are often
// hoisted to the top level (duplexer2's nested readable-stream needs top-level process-nextick-args).
function packageClosure(nodeModulesDir, names) {
  const root = path.resolve(nodeModulesDir);
  const found = new Set();
  const seenDirs = new Set();
  const pending = names.map((name) => path.join(root, name));
  while (pending.length) {
    const dir = pending.pop();
    if (seenDirs.has(dir)) continue;
    seenDirs.add(dir);
    const rel = path.relative(root, dir);
    if (!rel.includes(`${path.sep}node_modules${path.sep}`)) found.add(rel.split(path.sep).join('/'));
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    for (const dep of Object.keys(pkg.dependencies || {})) pending.push(resolvePackageDir(root, dir, dep));
  }
  return [...found];
}

// The directory Node would load `dep` from when required inside package `fromDir` (under root).
function resolvePackageDir(root, fromDir, dep) {
  let dir = fromDir;
  while (true) {
    const candidate = path.join(dir, 'node_modules', dep);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (dir === path.dirname(root) || !dir.startsWith(path.dirname(root))) break;
    dir = path.dirname(dir);
  }
  throw new Error(`missing package ${dep} (needed by ${path.relative(root, fromDir)})`);
}

function stageWrapper() {
  const out = path.join(stageDir, 'wrapper');
  const { files, packages } = wrapperModuleClosure();
  for (const file of files) copy(file, path.join(out, path.relative(rootDir, file)));
  const all = packageClosure(path.join(rootDir, 'node_modules'), packages);
  for (const name of all) copy(path.join(rootDir, 'node_modules', name), path.join(out, 'node_modules', name));
  return { modules: files.length, packages: all.length };
}

async function stagePlugins() {
  const pluginsRoot = path.join(rootDir, 'plugins');
  const out = path.join(stageDir, 'plugins');
  const entries = {};
  for (const name of ANDROID_PLUGINS) {
    const pluginDir = path.join(pluginsRoot, name);
    const hooks = require(path.join(pluginDir, 'offline.js'));
    const log = (...args) => console.log(`[plugin ${name}]`, ...args);
    const build = hooks.build || hooks.onBuild;
    if (build) await build({ pluginName: name, pluginDir, rootDir, pluginsDir: pluginsRoot, revelationDir, log });
    const result = await (hooks.export || hooks.onExport)({ pluginName: name, plugin: {}, pluginDir, pluginConfig: {} });
    if (result?.headTags?.length || result?.bodyTags?.length) {
      throw new Error(`plugin ${name}: offline export adds page tags, which the app does not support`);
    }
    const { baseURL, ...entry } = result.pluginListEntry; // baseURL is set at runtime (needs the key)
    entries[name] = entry;
    for (const item of result.copy || []) {
      const to = String(item.to || '').replace(/\\/g, '/');
      if (!to.startsWith(`plugins/${name}/`) || to.split('/').includes('..')) {
        throw new Error(`plugin ${name}: unexpected copy destination ${to}`);
      }
      copy(path.join(pluginDir, item.from), path.join(stageDir, to));
    }
  }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'plugins-android.json'), JSON.stringify(entries, null, 2));
  return Object.keys(entries).length;
}

function stageSample() {
  const folder = fs.readdirSync(revelationDir).find((name) => name.startsWith('presentations_'));
  const readme = folder && path.join(revelationDir, folder, 'readme');
  if (!readme || !fs.existsSync(path.join(readme, 'presentation.md'))) {
    console.warn('⚠️  No revelation/presentations_*/readme deck; the app starts with an empty library.');
    return;
  }
  copy(readme, path.join(stageDir, 'sample', 'readme'));
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(p) : fs.statSync(p).size;
  }
  return total;
}

// Loads the bundle's entry modules and wrapper packages in a child Node in which a require() that
// resolves outside stageDir (Node built-ins excepted) throws. Other load errors are ignored (some
// packages cannot load outside their host); only a load broken by a missing module fails the build.
function checkSelfContained() {
  const probe = `
    const Module = require('module');
    const path = require('path');
    const stage = ${JSON.stringify(stageDir + path.sep)};
    const MARK = 'BUNDLE-ESCAPE ';
    const resolve = Module._resolveFilename;
    Module._resolveFilename = function (request, parent, ...rest) {
      const file = resolve.call(this, request, parent, ...rest);
      if (path.isAbsolute(file) && !file.startsWith(stage)) {
        const err = new Error(MARK + request + ' (from ' + path.relative(stage, parent?.filename || stage) + ')');
        err.code = 'MODULE_NOT_FOUND';
        throw err;
      }
      return file;
    };
    const escapes = new Set();
    globalThis.File ??= require('buffer').File;
    const targets = [path.join(stage, 'import.js'), path.join(stage, 'revelation/server/main.js')];
    const nm = path.join(stage, 'wrapper/node_modules');
    for (const name of require('fs').readdirSync(nm)) {
      const names = name.startsWith('@') ? require('fs').readdirSync(path.join(nm, name)).map((n) => name + '/' + n) : [name];
      for (const n of names) targets.push(path.join(nm, n));
    }
    for (const target of targets) {
      try { require(target); } catch (err) {
        if (String(err?.message).startsWith(MARK)) escapes.add(err.message.slice(MARK.length));
      }
    }
    process.stdout.write(JSON.stringify([...escapes]));
    process.exit(0);
  `;
  const res = spawnSync(process.execPath, ['-e', probe], { cwd: stageDir, encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } });
  let escapes;
  try { escapes = JSON.parse(res.stdout); } catch { throw new Error(`bundle self-check did not run: ${res.stderr || res.stdout}`); }
  if (escapes.length) throw new Error(`bundle is missing modules (they load from outside it): ${escapes.join(', ')}`);
}

async function main() {
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  for (const name of fs.readdirSync(path.join(androidDir, 'node'))) {
    if (name.endsWith('.js')) fs.copyFileSync(path.join(androidDir, 'node', name), path.join(stageDir, name));
  }
  const packageCount = stageRevelation();
  const wrapper = stageWrapper();
  const pluginCount = await stagePlugins();
  stageSample();
  checkSelfContained();

  fs.mkdirSync(assetsDir, { recursive: true });
  await writeZipFile(zipPath, (archive) => archive.directory(stageDir, false), { zlib: { level: 6 } });
  const hash = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
  fs.writeFileSync(`${zipPath}.sha256`, `${hash}\n`);
  const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
  console.log(`nodejs-project: ${packageCount} revelation packages, ${wrapper.modules} wrapper modules + ${wrapper.packages} packages, ${pluginCount} plugins, ${mb(dirSize(stageDir))} staged, ${mb(fs.statSync(zipPath).size)} zipped -> ${path.relative(rootDir, zipPath)}`);
}

main().catch((err) => {
  console.error(`prepare-node-project: ${err.message}`);
  process.exit(1);
});
