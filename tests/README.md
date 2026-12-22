# Wrapper Tests

`npm run tests` runs everything here from the command line. It never launches Electron or opens a window.
`npm run tests:all` also runs the submodule's compiler suite (`revelation/tests`).

Uses Node's built-in test runner (`node:test`), so there are no extra dependencies. Needs Node 22.7+ (the submodule suite imports ES modules directly; 22.12+ is the documented build requirement anyway).
The submodule's own suite, including its real-server tests, is described in `revelation/tests/README.md`.

```
npm run tests                                  # everything
npm run tests -- tests/revelFormat.test.js     # one file
npm run tests -- --test-name-pattern="zip"     # tests whose name matches
```

## What is covered

| File | Checks |
|------|--------|
| `static.test.js` | `node --check` on all main-process JS; browser JS parses; all JSON valid; `lib/` header comments; every `ipcRenderer.invoke` channel in a preload has an `ipcMain` handler |
| `modules-load.test.js` | Every `lib/*.js` and `plugins/*/plugin.js` can be `require()`d (catches load-time errors) |
| `plugins.test.js` | Manifest fields, id matches folder, hook files exist, `api{}` members are functions, `defaultPlugins` exist |
| `revelFormat.test.js` | `.revel` rules: prohibited types, content sniffing, zip-slip, SVG sanitizing, size limits, pack/extract round trip |
| `offlineBuildHook.test.js` | Standalone export runs each plugin's `offline.js` `build()` before `export()`; a failing `build()` fails the export |
| `yamlParse.test.js` | `lib/yamlParse.js` tolerant parser: empty/comment-only YAML gives `{}`, malformed still throws |
| `frontMatter.test.js` | `lib/frontMatter.js` split/parse (LF and CRLF, malformed flagged, `---` inside values), the scanner regression it fixed, and a cross-check that it splits identically to `revelation/js/frontmatter.js` |
| `versionUtil.test.js` | `lib/versionUtil.js` note-separator version rule and `normalizeNoteSeparators`, cross-checked against `revelation/js/compiler/compiler-utils.js` |
| `escapeHtml.test.js` | `lib/escapeHtml.js` (all five characters encoded, null/undefined to `""`), cross-checked against `revelation/js/escape.js` |
| `browserCache.test.js` | `lib/browserCache.js`: Settings cache-size choices map to Chromium's `--disk-cache-size` (0/invalid leaves it automatic) |
| `creditCcliUsage.test.js` | `credit_ccli` CCLI usage log: `data-ccli-*` markers on the credits cite, song ranges and dwell in `usage-tracker.js`, snapshot validation, one use per song across windows, report filters (pre-service, minimum seconds, role, dates, unticked uses), CSV escaping, and `lib/peerPushTracker.js` role classification |
| `peerAuth.test.js` | Peer signatures and domain separation |
| `peerProtocol.test.js` | Contract: `lib/peerAuth.js` is the submodule's `peer-protocol.js` (not a copy), and runs pair -> signed request -> socket grant against the real `revelation/server/peer-server.js` |
| `revelationModules.test.js` | How lib/ finds code shared from the submodule: checkout and packaged layouts, never the userData mirror |
| `syncPlan.test.js` | Three-way sync planning and the per-machine peer store |
| `wordpressSync.test.js` | wordpress_publish against a fake WordPress on loopback: `fetchJson` idle timeout and message, no-base sync backups, keep-server on non-pullable paths |
| `manifest.test.js` | `manifest.json` contents, presentationId, hash cache, exclusions |
| `apiServer.test.js` | Control API over loopback HTTP: auth, methods, formats, input validation |
| `mediaImport.test.js` | Core media import: unused-file scan, slide markdown per placement, visual/audio/drop imports (name checks, read-only slug refused), PDF folder names, page-size parser, Poppler path order, `addmedia` config migration, `/api/media` routes, dialog URLs |
| `mdvalidate.test.js` | The Markdown Validator plugin against small temp presentations |
| `mainSplit.test.js` | Modules split out of `main.js` load against the Electron stub; `AppContext.translate`/zoom clamping; the downloadable-plugin catalog in `lib/downloadablePlugins.json` is well-formed (URL under the release tag, 64-hex SHA-256) |
| `gnomeWindowHelper.test.js` | `lib/gnomeWindowHelper.js` `placeWindow` against a fake `gdbus`: a successful placement is repeated (same token and bounds), the title token is restored afterwards, failures are not repeated |
| `mainProcessFixes.test.js` | Single-instance lock before any startup work (loads the real `main.js` against the stub), ffmpeg path never persisted, additional-screen `displayId` kept, settings reset/delete reload config or relaunch |
| `mainProcessSmallFixes.test.js` | Overlapping fade-to-black, waiting on a dead server process, config defaults not shared, in-memory docs plugin index, export timeouts, splash timer, builder single-window answer, peer refresh re-entrancy, update-check errors |
| `backgroundWindows.test.js` | Hidden capture windows don't block closing the main window; second launch reopens the main window unless `before-quit` already ran |
| `createFormCore.test.js` | Pure helpers of the Create / Edit Metadata form (`http_admin/create/metadata-form-core.js`): slugify, coerceType, countMediaUsage, getValidatedStructure, t/tf, field-builder registry |
| `pluginCorrectness.test.js` | infopanel login handler (repeat challenge cancelled, no stacked listeners), test-plugin echo, compactor job pruning |
| `bibletextDownloads.test.js` | Bible Text downloads: `usfm.js` (plain and word-aligned USFM, psalm titles, verse ranges/gaps, out-of-sequence refusal), `bibleDownloader.js` against a loopback server (one download at a time, the NET zip kept as `NET.usfm.zip`), `installBibleFile` (checks, copies, replaces by name, refuses clashes) and the `install-bible-file` API with a stubbed file dialog, reloading the list after a failed or first-run download, `bibleGroups.js` language groups, `bibles/make-manifest.js` (titles, sizes, groups, .gz preferred, `groups.json`), the eBible catalog (`ebibleCatalog.js`: CSV parsing, filtering, the recommended rows, cache and offline fallback), `installEbible`/Door43 installs, superseded files, old identifiers kept as aliases, `installRecommended` (all, one language category, only what is missing or outdated, one failure not stopping the rest, mirror files checked against their hash, batch progress totals), the first-run language groups built from the recommended Bibles, word alignment and `strongKey`, `usfmSource.js`, `\w` word runs, paragraph flow, explicit verse numbers (ranges, gaps, psalm titles as verse 0), `getVerse` with bare chapters and the heading above verse 1, `fetch-passage` slides, the gzipped text cache + per-book runs files (`bibleCache.js`), schema-versioned cache rebuilds, orphaned caches removed on load (and `removeCaches` never touching non-caches), `rebuildCaches`, queued reloads, `removeInstalledBible` (hostile names, symlinks, siblings kept) and the Installed Bibles APIs (list, remove, rebuild), `localbiblemanager.js` loading two folders, `lib/firstRunBibles.js` state |
| `bundledBinaries.test.js` | `bin/effectgenerator` and the bundled `bin/ffmpeg` (macOS/Windows) start and print a version on this platform. Skips if absent; fails if absent under `tests:ci` |
| `updateInstaller.test.js` | Which builds get Update Now (packaged Windows/Linux with `app-update.yml`; never macOS or dev runs); unsupported builds get Download and the release page without loading `electron-updater` |
| `pageModuleGraph.test.js` | Pages served raw (`http_admin/`, plugin pages) reach only bare imports their own import map resolves (the server adds maps only to revelation's own pages); the media picker's map points at a file `build-vendor.js` produces |
| `serverLaunch.test.js` | How the wrapper starts the local server: `startServers` forks `revelation/server/main.js` (not Vite) with the GUI environment and arguments the server parses as intended (localhost / every interface); `waitForServer` accepts a real plain server; the userData mirror is re-synced when it lacks the server or `dist/vendor`; the CLI as a child process serves the wrapper configuration from the environment and exits non-zero on a taken port |
| `misc-lib.test.js` | URL building, config helpers and `loadConfig`, origin marks |

## Not covered

Anything that needs a real window or the Electron runtime: BrowserWindow behavior, IPC round trips, menus, the server
running as an Electron utility process, mDNS, ffmpeg/LibreOffice/Poppler conversions, and the admin pages' DOM. Test those by hand.

## Writing tests

- Name files `*.test.js`; the runner picks them up automatically.
- A test that loads anything under `lib/` or a plugin must call `installElectronStub()` from `helpers/electron-stub.js`
  **before** the first `require`. Its `app.getPath()` points at a throwaway temp directory, so tests never touch the real
  user profile. `helpers/raw-zip.js` builds hostile ZIPs (real zip libraries normalise `../` names away).
- Use `tmpDir()` from `helpers/paths.js` and remove what you create.
- Prefer injecting dependencies (see `originMark.js`) or env overrides (`REVELATION_SYNC_STORE_PATH`) over mocking.

## Before packaging

`npm run tests:ci` (`scripts/run-tests-for-build.js`) runs this suite and the submodule's, always both, and exits non-zero
if either fails. The `dist-win`, `dist-linux`, `dist-mac` and `dist-mac-intel` scripts run it first, so a failing test
stops the build before anything is packaged. Output goes to `test-results/` (`wrapper.log`, `wrapper-junit.xml`,
`revelation.log`, `revelation-actual/` on a fixture mismatch, `summary.txt`). The GitHub workflow uploads that folder as the
`test-results-*` artifact even when tests fail, and sets `SKIP_BUILD_TESTS=1` on the build step so the suite is not run twice.

Neither suite ships: `tests/` and `test-results/` are excluded by `build.files` in `package.json`, and the submodule's
`tests/` by the `extraResources` filter for `revelation`.
