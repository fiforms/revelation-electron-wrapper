// lib/popplerResolver.js -- finds the Poppler tools (pdftoppm, pdfinfo) used by PDF / PowerPoint import.
//
// Exports: resolvePopplerBinary(toolName, configuredPath), resolvePopplerTools(AppContext),
//   providedPopplerPaths(AppContext).
// Callers: lib/pdfImport.js (every PDF import resolves afresh, so a path saved in Settings or a
//   provider registered after startup is picked up without a restart).
//
// Resolution order, per tool:
//   1. AppContext.config.pdftoppmPath / pdfinfoPath (Settings -> Folders & Paths; blank = automatic)
//   2. AppContext.pdfToolPathProviders: Map<pluginName, () => { pdftoppmPath, pdfinfoPath }>, filled by
//      plugins that bundle Poppler (plugins/popplerpdf). A provider may return null or omit a tool.
//   3. config.pluginConfigs.addmedia.{pdftoppmPath,pdfinfoPath}: written by popplerpdf builds made
//      before Add Media moved into core (its ZIPs are released separately). Read-only; drop once no
//      supported popplerpdf release writes it.
//   4. PATH (which), then on macOS the Homebrew bin folders
//   5. The bare tool name, so the caller's execFile fails with ENOENT and reports "Poppler not found".

const fs = require('fs');
const path = require('path');
const which = require('which');

// A macOS app opened from Finder or the Dock gets a minimal PATH without
// Homebrew's folders, so `brew install poppler` would not be found through PATH.
const MAC_HOMEBREW_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];

const TOOL_KEYS = { pdftoppm: 'pdftoppmPath', pdfinfo: 'pdfinfoPath' };

/**
 * Resolves one Poppler binary: configuredPath if given, else PATH, else (macOS) Homebrew,
 * else the bare tool name (the caller then gets ENOENT and reports Poppler missing).
 *
 * @param {string} toolName - 'pdftoppm' or 'pdfinfo'
 * @param {string} configuredPath - an explicit path; used as-is when not blank
 * @returns {Promise<string>}
 */
async function resolvePopplerBinary(toolName, configuredPath = '') {
  if (configuredPath && String(configuredPath).trim()) {
    return String(configuredPath).trim();
  }

  const binaryName = process.platform === 'win32' ? `${toolName}.exe` : toolName;
  try {
    return await which(binaryName);
  } catch (_err) {
    if (process.platform === 'darwin') {
      for (const dir of MAC_HOMEBREW_BIN_DIRS) {
        const candidate = path.join(dir, binaryName);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
    return toolName;
  }
}

// Paths offered by plugins (steps 2 and 3 above), first provider wins per tool.
function providedPopplerPaths(AppContext) {
  const out = {};
  const providers = AppContext?.pdfToolPathProviders;
  if (providers && typeof providers.forEach === 'function') {
    providers.forEach((provider, name) => {
      if (typeof provider !== 'function') return;
      let paths = null;
      try {
        paths = provider();
      } catch (err) {
        AppContext.warn?.(`[poppler] path provider '${name}' failed: ${err.message}`);
      }
      for (const key of Object.values(TOOL_KEYS)) {
        if (!out[key] && typeof paths?.[key] === 'string' && paths[key].trim()) out[key] = paths[key].trim();
      }
    });
  }
  const legacy = AppContext?.config?.pluginConfigs?.addmedia;
  for (const key of Object.values(TOOL_KEYS)) {
    if (!out[key] && typeof legacy?.[key] === 'string' && legacy[key].trim()) out[key] = legacy[key].trim();
  }
  return out;
}

/**
 * Resolves both tools for this AppContext (see the order in the header).
 * @returns {Promise<{ pdftoppmPath: string, pdfinfoPath: string }>}
 */
async function resolvePopplerTools(AppContext) {
  const config = AppContext?.config || {};
  const provided = providedPopplerPaths(AppContext);
  const pick = (tool) => {
    const key = TOOL_KEYS[tool];
    const configured = String(config[key] || '').trim();
    return configured || provided[key] || '';
  };
  const [pdftoppmPath, pdfinfoPath] = await Promise.all([
    resolvePopplerBinary('pdftoppm', pick('pdftoppm')),
    resolvePopplerBinary('pdfinfo', pick('pdfinfo'))
  ]);
  return { pdftoppmPath, pdfinfoPath };
}

module.exports = {
  resolvePopplerBinary,
  resolvePopplerTools,
  providedPopplerPaths
};
