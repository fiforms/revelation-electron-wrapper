// lib/mediaApiRoutes.js -- control-API routes for the shared media library (_media), and the helpers that
// turn a library item into a front-matter `media:` entry.
//
// Routes (registered by lib/apiServer.js with the core routes; key-protected like every API route):
//   GET /api/media/search?query=...   matching items: filename, title, mediatype, keywords, description (120 chars)
//   GET /api/media/item?filename=...  text/yaml snippet `<tag>: {entry}` to paste under `media:`
//   /api/addmedia/search and /api/addmedia/item are the same handlers under the names used while this
//   was the Add Media plugin; keep them for API clients written against those names.
// Exports: register(routes, AppContext), mediaTagFor(meta), mediaFrontMatterEntry(meta), mediaYamlSnippet(meta).
// Other callers: plugins/virtualbiblesnapshots/api-server.js (same snippet format for its import route).
// Files: reads <presentationsDir>/_media/*.json sidecars only; `filename` is checked with pathSafety.isSafeBasename.

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { isSafeBasename } = require('./pathSafety');

// All sidecar .json files in _media (the source of truth; index.json is generated from them).
function readAllMedia(mediaDir) {
  if (!fs.existsSync(mediaDir)) return [];
  return fs.readdirSync(mediaDir)
    .filter((f) => f.endsWith('.json') && f !== 'index.json')
    .map((f) => {
      try { return JSON.parse(fs.readFileSync(path.join(mediaDir, f), 'utf8')); } catch { return null; }
    })
    .filter(Boolean);
}

// Deterministic tag: first word of original_filename (≤7 chars) + the first 4 digits of the stored filename.
function mediaTagFor(meta) {
  const base = String(meta.original_filename || meta.filename || 'media')
    .split(/\W+/)[0]
    .slice(0, 7)
    .toLowerCase() || 'media';
  const digits = (String(meta.filename || '').match(/\d/g) || []).slice(0, 4);
  while (digits.length < 4) digits.push('0');
  return `${base}${digits.join('')}`;
}

// Front-matter entry for a library item, leaving out blank optional fields.
function mediaFrontMatterEntry(meta) {
  const fields = {
    filename: meta.filename || '',
    title: meta.title || '',
    mediatype: meta.mediatype || '',
    description: meta.description || '',
    attribution: meta.attribution || '',
    license: meta.license || '',
    url_origin: meta.url_origin || '',
    url_library: meta.url_library || '',
    url_direct: meta.url_direct || ''
  };
  const required = new Set(['filename', 'title', 'mediatype']);
  for (const [k, v] of Object.entries(fields)) {
    if (!required.has(k) && v === '') delete fields[k];
  }
  if (meta.large_variant?.filename) {
    const lv = { filename: meta.large_variant.filename };
    if (meta.large_variant.original_filename) lv.original_filename = meta.large_variant.original_filename;
    if (meta.large_variant.url_direct) lv.url_direct = meta.large_variant.url_direct;
    fields.large_variant = lv;
  }
  return fields;
}

function mediaYamlSnippet(meta) {
  return yaml.dump({ [mediaTagFor(meta)]: mediaFrontMatterEntry(meta) }, { lineWidth: -1 });
}

function register(routes, AppContext) {
  const mediaDir = () => path.join(AppContext.config.presentationsDir, '_media');

  const search = async (sp) => {
    const query = sp.get('query');
    if (!query) throw { status: 400, message: 'Missing query parameter' };
    const lower = query.toLowerCase();
    return readAllMedia(mediaDir())
      .filter((m) => ['title', 'description', 'keywords', 'original_filename']
        .some((k) => String(m[k] || '').toLowerCase().includes(lower)))
      .map((m) => ({
        filename: m.filename || '',
        title: m.title || '',
        mediatype: m.mediatype || '',
        keywords: m.keywords || '',
        description: (m.description || '').slice(0, 120)
      }));
  };

  const item = async (sp, res) => {
    const filename = sp.get('filename');
    if (!filename) throw { status: 400, message: 'Missing filename parameter' };
    if (!isSafeBasename(filename)) throw { status: 400, message: 'Invalid filename' };
    const metaPath = path.join(mediaDir(), `${filename}.json`);
    if (!fs.existsSync(metaPath)) throw { status: 404, message: `Media item not found: ${filename}` };
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const body = Buffer.from(mediaYamlSnippet(meta), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8', 'Content-Length': body.length });
    res.end(body);
    // returns undefined so apiServer does not wrap the response
  };

  routes['GET /api/media/search'] = search;
  routes['GET /api/media/item'] = item;
  routes['GET /api/addmedia/search'] = search;
  routes['GET /api/addmedia/item'] = item;
}

module.exports = { register, mediaTagFor, mediaFrontMatterEntry, mediaYamlSnippet, readAllMedia };
