// Pages served raw by the local server (http_admin/ at /admin, plugin pages at /plugins_<key>/) get no import
// map added, so every module they load, transitively, must import other modules by path. A bare specifier
// ('js-yaml', 'socket.io-client') only resolves through an import map the page itself carries. Under Vite this
// was hidden: Vite rewrote bare imports in /js/ modules whatever page loaded them. The app's own pages
// (revelation/*.html) get their map from the server and are checked over HTTP in
// revelation/tests/server/serving-contract.test.cjs.
//
// Walks the files on disk: /js/ -> revelation/js, /admin/ -> http_admin, /plugins_<key>/ -> plugins, relative
// paths from the importing file.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const STATIC_IMPORT_RE = /(?:^|[;\n}])\s*(?:import|export)\s*(?:[\w$*{}\s,]*?\s*from\s*)?(['"])([^'"\n]+)\1/g;
const DYNAMIC_IMPORT_RE = /\bimport\(\s*(['"])([^'"\n]+)\1\s*\)/g;

function listHtml(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listHtml(full));
    else if (entry.name.endsWith('.html')) out.push(full);
  }
  return out;
}

function urlToFile(spec, fromFile) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(spec)) return null; // absolute URL: not ours to check
  if (spec.startsWith('/js/')) return path.join(ROOT, 'revelation', spec);
  if (spec.startsWith('/admin/')) return path.join(ROOT, 'http_admin', spec.slice('/admin/'.length));
  const plugin = spec.match(/^\/plugins_[^/]+\/(.*)$/);
  if (plugin) return path.join(ROOT, 'plugins', plugin[1]);
  if (spec.startsWith('/')) return { unserved: spec };
  return path.resolve(path.dirname(fromFile), spec.split('?')[0]);
}

function readImportMap(html) {
  const block = html.match(/<script\b[^>]*type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i);
  return block ? JSON.parse(block[1]).imports || {} : {};
}

function checkPage(htmlFile) {
  const html = fs.readFileSync(htmlFile, 'utf8');
  const importMap = readImportMap(html);
  const problems = [];
  const seen = new Set();
  const queue = [];
  for (const m of html.matchAll(/<script\b[^>]*type=["']module["'][^>]*\bsrc=["']([^"']+)["']|<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*type=["']module["']/gi)) {
    queue.push({ spec: m[1] || m[2], from: htmlFile });
  }
  for (const m of html.matchAll(/<script\b[^>]*type=["']module["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    if (m[1].trim()) queue.push({ inline: m[1], from: htmlFile });
  }
  while (queue.length) {
    const item = queue.shift();
    let file = item.from;
    let source = item.inline;
    if (source === undefined) {
      const target = urlToFile(item.spec, item.from);
      if (!target) continue;
      if (target.unserved) { problems.push(`${rel(item.from)} loads ${target.unserved}, which the server does not serve`); continue; }
      file = target;
      if (seen.has(file)) continue;
      seen.add(file);
      if (!fs.existsSync(file)) {
        // Generated at build time (e.g. plugin bundles): nothing to walk.
        continue;
      }
      source = fs.readFileSync(file, 'utf8');
    }
    for (const re of [STATIC_IMPORT_RE, DYNAMIC_IMPORT_RE]) {
      for (const m of source.matchAll(re)) {
        const spec = m[2];
        if (/^(\.{0,2}\/)/.test(spec) || /^[a-z][a-z0-9+.-]*:/i.test(spec)) queue.push({ spec, from: file });
        else if (importMap[spec]) continue; // resolved by the page's own map
        else problems.push(`${rel(file)} imports "${spec}" by name; ${rel(htmlFile)} has no import map entry for it`);
      }
    }
  }
  return problems;
}

const rel = (file) => path.relative(ROOT, file);

test('admin and plugin pages only reach bare imports their own import map resolves', () => {
  const pages = [...listHtml(path.join(ROOT, 'http_admin')), ...listHtml(path.join(ROOT, 'plugins'))];
  assert.ok(pages.length > 10, 'found the pages');
  const problems = pages.flatMap(checkPage);
  assert.deepStrictEqual(problems, []);
});

test('the media picker\'s import map points at a module the vendor build produces', () => {
  const html = fs.readFileSync(path.join(ROOT, 'plugins', 'mediafx', 'media-picker.html'), 'utf8');
  const { ENTRIES, WEB_PATH } = require(path.join(ROOT, 'revelation', 'scripts', 'build-vendor.js'));
  for (const [spec, url] of Object.entries(readImportMap(html))) {
    assert.ok(ENTRIES[spec], `${spec} is not built into dist/vendor`);
    assert.strictEqual(url, `${WEB_PATH}/${ENTRIES[spec]}.js`, `${spec} maps to the file build-vendor.js writes`);
  }
});
