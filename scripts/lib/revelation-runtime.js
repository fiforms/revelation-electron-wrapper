// What of revelation/node_modules the packaged apps leave out: build-time and browser-bundled
// packages that nothing loads at run time. Used by scripts/prepackage.js (desktop) and
// android/scripts/prepare-node-project.js (the Android app's copy of the server).
//   BUILD_ONLY_REVELATION_PACKAGES  top-level package (or @scope) names under revelation/node_modules
const BUILD_ONLY_REVELATION_PACKAGES = [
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
];

module.exports = { BUILD_ONLY_REVELATION_PACKAGES };
