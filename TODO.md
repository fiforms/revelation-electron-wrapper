# TODO

Known work that has been identified and deliberately not done yet. Completed
items move to [CHANGELOG.md](CHANGELOG.md).

---

## Codebase audit follow-ups (2026-10-05)

A whole-codebase read produced three companion documents. Work from them rather
than duplicating their contents here:

* **[doc/dev/KNOWN_ISSUES.md](doc/dev/KNOWN_ISSUES.md)** — outstanding bugs
  and risks with file, severity and suggested fix. Start with its *Priority
  picks* table (H1, U1) and its *Security* section.
* **[doc/dev/REFACTOR_CANDIDATES.md](doc/dev/REFACTOR_CANDIDATES.md)** — duplicated
  implementations to consolidate, in suggested order: path safety → front-matter
  parsing → HTML escaping → URL/window boilerplate → HTTP/ZIP helpers.
* **[doc/dev/ARCHITECTURE.md](doc/dev/ARCHITECTURE.md)** — the wrapper architecture
  map (replaces the thin overview that used to live in AGENTS.md).

Nothing in the audit was runtime-tested; entries marked *(uncertain)* need a
check before fixing. The security findings below (F5–F9) are *design-level* and
stay in this file; the audit's code-level security items are in
KNOWN_ISSUES.md.

Other follow-ups raised by the audit:

* **Commit the submodule.** `revelation/` now has uncommitted comment/doc edits
  (header comments across `vite.plugins.js`, `js/*`, `server/peer-server.js`, scripts;
  rewritten `doc/ARCHITECTURE.md`, corrected `doc/SECURITY.md` rows) and sits at
  `fb5f752` while the wrapper records `61edb1a`.
* **Rewrite `doc/SETTINGS.md`** against the real Settings tabs, and add a
  plugin-author doc for the builder extension host (`RevelationBuilderHost`).
* **Refresh the Spanish docs** and collapse the duplicate `doc/i18n/es/` trees.
* **Finish `revelation/doc/SECURITY.md`**: "namespace" → three Socket.IO servers on
  three paths; endpoint-map gaps (details in KNOWN_ISSUES). `pip.html` is now in the model.

---

## Android app (player + peer master)

In progress: a side-loadable APK that presents, imports zip/`.revel`/URL/QR
presentations and pushes them to peers, by running `revelation/server` in nodejs-mobile
behind a WebView. Plan, phases, risks and dev-environment setup:
**[android/PLAN.md](android/PLAN.md)**.

### Android: libnode is not 16 KB page aligned

nodejs-mobile v18.20.4 (the latest release, Oct 2024) ships a 4 KB-aligned `libnode.so`. Phones
with 4 KB pages (the owner's S23, most phones today) run it fine but show Android's "App
Compatibility" warning at startup; phones with 16 KB pages run it only in Android's compatibility
mode, which is not guaranteed to last. The fix is merged upstream (nodejs-mobile PR #154, Nov 2025)
but unreleased: release PR #155 is open, issue #161 asks for it, and the project has no active
maintainer (Dec 2025). Options, as of 2026-12-18:
- Watch for a release ("18.20.4+16kb-fix" or newer); then update the version and SHA-256 in
  `android/scripts/fetch-nodejs-mobile.js`.
- Or build libnode from nodejs-mobile `main` with the NDK (an hour or more; issue #161 has the
  host-toolchain change a plain build needs) and pin that build instead.
Not an option: re-aligning the shipped `.so` (alignment is fixed at link time).

## Desktop: import media with URL imports

The desktop's "Import from URL" (`lib/importPresentation.js` → `importCore.downloadUrlPresentation`)
copies the presentation folder but adds nothing to the media library: bundled
`_resources/_media` stays inside the presentation and front-matter media the library lacks is
not fetched. The Android app already does both with `importCore.importUrlMedia` (move
`_resources/_media` into the library; fetch missing media, sidecar, thumbnail and large variant
from the source's own `../_media/` without asking; other addresses only after a confirm). Call it
from the desktop's URL import too, with `desktopMediaHooks` (dialog confirm, `downloadToTemp`,
ffmpeg thumbnails for media whose source has no thumbnail). Check it does not disturb
wordpress_publish's sync, which also downloads by URL. Note: a desktop presentation never saved
in the builder may have no `manifest.json`, so URL import of it fails until it is saved once.

---

## Bible Text: LEB through the Biblia API

The Lexham English Bible has no live official bulk download: `lexhamenglishbible.com/download/LEB.xml` is gone and
lexhampress.com now redirects to Baker Book House (checked 2026-10-19). Plan: an online lookup like the ESV one
(`fetchESVPassage` in `plugins/bibletext/plugin.js`, key in the plugin settings) against the Faithlife Biblia API
(api.biblia.com), instead of a downloaded module. Before building it: read the Biblia API terms (caching and
display limits) and the LEB license (the license page was unreachable, so the terms known so far are from secondary
summaries: free to give away but not to sell on its own, "(LEB)" after quotes under 100 verses and the copyright line
beyond that, annual reporting only for commercial distribution; contact copyright@lexhampress.com). Also offer it on
the first-run Bible step and the Bible Downloads page (`bibles.html`) as "enter your Biblia key".

---

## Plugin independence: `lowerthirds`

Core no longer depends on specific plugins by name (other than the `defaultPlugins`
list). Still undecided: whether `lowerthirds` is a core display
mode (it appears as a built-in screen variant in settings, the presentation
bootstrap and the compiler) or a plugin dependency.

---

## Replace the Vite dev server at runtime

**Decided 2026-12-17; all seven steps done the same day.** Until then the app served everything through Vite's *dev* server. The default
`localhost` mode binds it to loopback; the Network setting starts it with `--host` (with `allowedHosts: true`),
which is what LAN viewers, remotes and peers need. Almost every Vite advisory of the last two years
(`server.fs.deny` bypasses, `/__open-in-editor`, the GHSA-p4f5-76q4-ffq7 RCE) applies when the dev server is
reachable from the network, which is exactly what network mode is for. In localhost mode the exposure is smaller
but not zero: any web page the presenter visits can still send requests to loopback (the reason for the Host and
`Origin: null` checks). Vite also serves surface we never use: the whole project root
(`/package.json`, `/vite.config.js`, `/server/*.js`), `/node_modules/*`, `/@fs/*`, `/@vite/client` and its
websocket, `?raw`/`?import`/`?url` transforms, and an HTML fallback that answers **200 + `index.html` for any
missing file**, including a missing `presentation.md`. Vite and its toolchain (rolldown, lightningcss, esbuild and
their native binaries) are roughly 60 MB of `revelation/node_modules` per platform.

What we actually use Vite for is small, and the server logic is already Vite-independent (`revelation/server/*.js`
are connect-style middleware and socket brokers; `vite.plugins.js` only assembles them):

| Vite provides | Used by | Replacement |
|---|---|---|
| HTTP(S) server, middleware chain | everything | `http`/`https.createServer` + express 5 (already a dependency), same middleware in the order documented in the `vite.plugins.js` header |
| Static root (`*.html`, `js/`, `css/`, `reveal-remote.js`), `assets/` as publicDir at `/` | all pages | explicit `serve-static` mounts; **no** mount for the project root, `node_modules`, `server/` or `scripts/` |
| Bare-import resolution (11 imports: `reveal.js` + 4 plugins, `reveal.js-remote` ×2, `socket.io-client`, `js-yaml` ×2, `marked`) | `js/presentations.js`, `handout.js`, `yaml-parse.js`, `compiler/markdown-compiler.js` | esbuild-built ESM files in `dist/vendor/`, mapped by an `<script type="importmap">` in each page. Not rewriting the specifiers, because `js/compiler/` also runs in Node (`lib/exportPresentation.js`, the tests) |
| HMR websocket carrying 3 custom events (`reload-presentations`, `presentations-index-updated`, `reload-media`) | `presentations.js`, `presentationlist.js`, `handout.js`, `media-library.js`, `plugins/mediafx/media-picker.js` | `presentation-watcher.js` already takes a `send(payload)` callback: point it at a Server-Sent Events route (`/events`) or a Socket.IO path on the existing server; replace the five `import.meta.hot.on(...)` blocks with one shared `js/server-events.js` helper |
| `transformIndexHtml` (speaker-view CSP hash) | `presentation.html` | substitute when serving the page (or once at build time); the import map needs a CSP hash the same way |
| `vite build` | `dist/js/offline-bundle.js` only | call esbuild directly (already a devDependency): IIFE, `import.meta` defined as `({})`, same socket.io-client alias |
| `--port`, `--host`, HTTPS from `VITE_HTTPS_CERT`/`VITE_HTTPS_KEY` | `lib/serverManager.js` | same arguments and env names to `revelation/server/main.js` (new); `serverManager` forks it instead of `node_modules/vite/bin/vite.js` (also `lib/appResources.js`) |

### Steps

1. **Pin current behaviour first** (done 2026-12-17): `revelation/tests/server/serving-contract.test.cjs` checks
   pages, the whole module/stylesheet graph of every page, runtime-loaded assets, presentation-file content types,
   caching, validators and Range, reload events from loopback and the LAN, the loopback gates under every Vite query
   suffix, path traversal, and that every inline script is allowed by its page's CSP. Its last section lists the
   Vite-only surface and expects 404 from the plain server.
2. **Build the server beside Vite** (done 2026-12-17): `revelation/server/app.js` is the whole stack as an express
   Router (moved out of `vite.plugins.js`, which now only mounts it); `server/main.js` hosts it in plain Node
   (`--port`, `--host`, `VITE_HTTPS_CERT`/`KEY`, strict port) and serves only the pages, `/js`, `/vendor` and
   `assets/`; `server/public-relay.js` returns a router. `tests/helpers/server.cjs` runs every server suite against
   both (`REVELATION_TEST_SERVER=plain|vite`; `npm run tests` does both). The presentations folder is now mounted
   explicitly in standalone mode too, with the same cache rules.
3. **Vendor bundle + import maps** (done 2026-12-17): `scripts/build-vendor.js` (esbuild, ESM, shared chunks,
   `dist/vendor/importmap.json`); `server/pages.js` inserts the map and its CSP hash when `server/main.js` serves a
   page (not under Vite, not in `pip.html`); `scripts/build-offline.js` replaces `vite build`. esbuild and sass are devDependencies: the packaged
   app ships `revelation/` pre-built (`dist-*` run `npm run build` first) and `scripts/prepackage.js` prunes
   devDependencies; the wrapper's preinstall (developer checkouts only) now does a full `npm install` before
   `npm run build`, instead of `--omit=dev`, which only worked because Vite's optional peers brought sass in.
4. **Events** (done 2026-12-17): `server/server-events.js` (Socket.IO at `/server-events-socket`, same-origin only,
   receive-only) + `js/server-events.js` (`onServerEvent`, websocket transport only, inert in offline/hosted exports)
   replace the five `import.meta.hot` listeners. Not Server-Sent Events: each open stream holds one of Chromium's six
   HTTP/1.1 connections per origin, shared by all the app's windows. `plugins/mediafx/media-picker.html` carries its
   own import map (it is served raw from the plugins folder; its old listener never fired).
5. **Switch the wrapper** (done 2026-12-17): `lib/serverManager.js` forks `revelation/server/main.js`;
   `lib/appResources.js` re-syncs the userData mirror when it lacks `server/main.js` or `dist/vendor/importmap.json`;
   the Settings label is "Server Port"; logs say `[SERVER]`. Internal names (`viteProc`, `requestVite`,
   `onViteMessage`, config key `viteServerPort`) are unchanged: renaming them is churn across ~40 call sites and the
   config file, so do it separately if at all. Tests: `tests/serverLaunch.test.js` (fork, arguments, readiness, the
   CLI as a process, strict port) and `tests/pageModuleGraph.test.js` (raw-served pages must not reach bare imports).
   **Needs a manual run of the app** (not testable here): main window, presentation + speaker view, handout,
   builder preview live reload, media library and picker, a LAN follower reloading on edit, HTTPS mode, export.
6. **Ship less** (done 2026-12-17): `vite` uninstalled, `vite.config.js` and `vite.plugins.js` deleted, the test
   harness runs only `server/main.js` (the contract's last section now checks that what Vite used to serve is a
   404, and an unsatisfiable Range is a 416). The `/__open-in-editor` block went with it (the route only existed in
   Vite). Also dropped the unused top-level `cors` dependency and declared `serve-static`, which `server/` requires
   directly. `revelation/node_modules` went from 185 MB to 147 MB in a developer checkout; the packaged app and
   its userData mirror lose Vite, rolldown and lightningcss.
7. **Docs** (done 2026-12-17): `revelation/doc/SECURITY.md` endpoint map (the pages, `/js`, `/vendor`,
   `/reveal-remote.js`, `/server-events-socket`; no `/@fs`, `/node_modules` or `/__open-in-editor` rows),
   `revelation/doc/ARCHITECTURE.md`, `REVERSE_PROXY.md`, `doc/dev/ARCHITECTURE.md`, `BUILDER.md` (the live-reload
   rule), `PEERING.md`, `PUBLIC_RELAY.md`, `REFACTOR_CANDIDATES.md`, the user docs (Settings label "Server Port"),
   the mediashare and bibletext-live READMEs, and the Spanish translations of each. The WordPress runtime copy
   (`assets/runtime/js`) holds only the offline bundle and translations, with no `import.meta.hot` code; the next
   `scripts/wp-sync-runtime-assets.js` run brings the esbuild-built bundle, whose server-events code is inert in
   hosted decks (`window.__revelationHostedRoute`).

### Behaviour to decide deliberately, not by accident

* **Missing files:** Vite answers 200 + `index.html`; the plain server answers 404 (plain text). Still to check
  by hand: that `presentations.js` / `handout.js` / `imports-loader.js` show a sensible error for a missing
  markdown or `imports:` file (under Vite they received HTML and may have treated it as markdown).
* **Unsatisfiable Range** on presentation media: settled. 416 (Vite answered 500).
* **Standalone mode:** settled. `server/app.js` mounts `presentations_<key>/` explicitly in both modes.
* **Developer loop:** settled. `npm run dev` in the submodule runs `server/main.js` (vendor modules rebuilt by
  `prestart`, ~0.1 s) beside the sass watch; `js/` is served unbundled, so an edit needs only a page reload. No
  module HMR.

---

## Security hardening

Open findings from the 2026-09-20 review of the HTTP/WebSocket surface. The
model these were measured against is
[revelation/doc/SECURITY.md](revelation/doc/SECURITY.md); fixed items (F1–F4
and most of F3) are in the CHANGELOG. Nothing open is rated above Medium.

### F7 — `/plugins_<key>/` serves main-process plugin source over the network

**Medium** · `revelation/server/app.js` (plugins static mount in `buildRouter`)

The mount passes `{}`, so it keeps `serve-static`'s default `index` behaviour
and serves the *entire* plugin directory — including files that only ever run
in the Electron main process (`plugin.js`, `api-server.js`,
`localbiblemanager.js`, `fetch-bibles.js`). Only `client.js`, HTML and locales
are needed by the browser.

The code is open source, so this is disclosure rather than compromise. The
real risk is forward-looking: any future plugin shipping a credential or a
template with an embedded token alongside its client code is published to
every key holder automatically.

**Fix:** mirror the presentations mount (`{ index: false, fallthrough: true }`)
and serve only browser-facing files — either an extension allowlist or a
per-plugin `web/` subdirectory declared in `plugin-manifest.json`.
Estimated ~1 hour.

### F5 — DNS rebinding against the API server

**Low** · `lib/apiServer.js`

The local server's side is fixed: its loopback-only routes (`index.json`, `/admin`,
`/peer/status`) require a `Host` of `localhost`, `127.0.0.1` or `[::1]` as well
as a loopback socket (`isLoopbackRequest` in `revelation/server/network.js`),
so `allowedHosts: true` no longer opens them to rebinding.

The API server is `http.createServer` with no `Host` validation, so a website
the presenter visits can still rebind a hostname to `127.0.0.1` and reach it.
It additionally requires the access key, which is why this is low.

**Fix:** reuse `isLoopbackHost` from `revelation/server/network.js` in
`apiServer` and refuse any other `Host`.

### F9 — Reveal Remote `/socket.io` accepts unauthenticated presenters

**Low** · `revelation/server/reveal-remote-broker.js`

No handshake auth and `cors: { origin: true }`. The channel ids are sound —
`remoteId` and `multiplexId` are UUIDv4, bound by a process-lifetime secret, so
a follower cannot forge a presenter session and a remote cannot reach the
multiplex channel. The residual issue is resource consumption: any client,
including a web page the presenter visits, can send `{type:'presenter'}`
repeatedly, allocating room state and generating two QR images each time.
State is freed on disconnect, so this is a live-connection cost rather than a
leak.

**Fix:** rate-limit `start` per socket and cap concurrent presenter sessions.
Do not set `cors: { origin: '*' }` here. Low priority.

---

## Deliberate non-goals

Recorded so they are not re-filed as bugs on a later pass.

### Publish/subscribe permission split on `/presenter-plugins-socket`

**Deferred, not planned.** Five plugins treat a shared room as a space where
every participant is a peer; holding the room id is the permission. That is
what makes collaborative navigation and the shared whiteboard work. Splitting
publish from subscribe would need a presenter-held token and read-only
viewers, and there is no concrete use case today for a participant who should
see the shared space but not act in it.

Revisit only if a mixed-permission deployment appears — for example a public
broadcast where the audience should watch but not draw. See the collaboration
carve-out in `revelation/doc/SECURITY.md`.

### F8 — hostname disclosure at `/peer/public-key`

**Withdrawn — not a defect.** The original finding claimed `os.hostname()` in
that payload was gratuitous fingerprinting. It overlooked that `/peer/*` is
gated on the same `mdnsPublish` flag that starts the mDNS announcement, whose
TXT record already broadcasts hostname, instance id, mode, version, pairing
port and key fingerprint to the whole subnet. The endpoint discloses close to a
subset of what is already public, and removing `hostname` would not even meet
the stated goal, since `instanceName` sits beside it and is usually more
identifying.

---

## Smaller items

* **`allowControlFromAnyClient` is not exposed in Settings.** An operator who
  wants the collaborative model *off* has to hand-edit `pluginConfigs`.
  Surfacing the toggle would make the sharing guidance actionable rather than
  advisory. Usability, not security.
* **`shareUrl` handling in Reveal Remote.** `initialData.shareUrl` is
  client-supplied, interpolated into `multiplexUrl`, and emitted to
  remote-control clients as `presentation_url`. No server-side risk; the open
  question is whether the reveal.js-remote UI navigates to it. Worth one pass
  through `node_modules/reveal.js-remote/server-ui`.
* **The `index.json` gate parses URLs differently from the handlers behind
  it.** `revelation/server/access-gates.js` uses `new URL(req.url, base)`, which
  reads a request target starting with `//` as a protocol-relative URL:
  `//index.json` has pathname `/` and is not blocked. Nothing is served at that
  path today, so this is not exploitable, and the unit test documents it. If a
  new route is ever mounted where such a path could resolve, parse `req.url`
  without `URL` (as Connect's `parseurl` does) in the gate.

---

## Testing

* The wrapper now has a CLI suite in `tests/` (`npm run tests`, see
  `tests/README.md`). `tests/helpers/electron-stub.js` lets modules that
  `require('electron')` load under plain Node, so function-body extraction is no
  longer needed for `serverManager.js` / `configManager.js`.
* The submodule's server is covered by unit tests of each `revelation/server/`
  module and by real-server tests (`revelation/tests/`, see its README).
  `createRevelationPlugin(options)` lets those tests run several servers in one
  process without touching `process.env`.
* Still untested: the pure port helpers (move into an electron-free
  `lib/portUtils.js`), the security findings above that were verified with
  throwaway harnesses, and anything needing a real window.
* A DOM is needed for the sanitizer and Settings-UI tests; the wrapper has no
  `jsdom` devDependency.
