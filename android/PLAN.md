# REVELation for Android — plan

Status (2026-12-18): **phase 0 done** (the server runs on the owner's Galaxy S23 Ultra, Android 17,
arm64; list and media library work). **Phase 1 works** (show on device + presenter mode with the hidden master, confirmed by the owner).
**Phase 2 works** (import file/URL/QR with media, tap to open; confirmed by the owner).
**Phase 5 (release) set up**: signed release builds, [INSTALL.md](INSTALL.md).
**Phase 3 works** (pairing from a desktop follower, Peer Push / Peer Close, and short app switches mid-presentation confirmed by the owner; long background stretches untested; see [Phase 3 as built](#phase-3-as-built)). Next: phase 5 (signed release APK); phase 4 (follower) is optional.
Pointer from [TODO.md](../TODO.md). Build steps: [Building](#building).

## Goal

A side-loadable Android APK that can:

1. **Present**: list the presentations stored on the phone, open one and run it full screen.
2. **Import** presentations from a `.zip` / `.revel` file or from a URL.
3. **Act as a master**: pair with desktop followers on the LAN and push presentations to them
   (Peer Push / Peer Close), with slides kept in step.

Out of scope: the builder and other authoring tools, media library management, export, the
control API (port 8900), and plugins that need a main-process half. iPhone may come later (see
the end of this file).

## Why it is feasible

- **The server does not depend on Electron.** `revelation/server/main.js` is plain Node + express +
  socket.io, configured through the environment variables in `server/config.js`. The Electron
  hooks can already be swapped out: `parentPort` is an option of `createRevelationApp`
  (`server/app.js`), and the chokidar module is injected into `createPresentationWatcher`
  (`server/presentation-watcher.js`).
- **No compiled native modules on the server.** express, serve-static, socket.io and js-yaml are
  CommonJS and plain JavaScript. `marked` runs only in the browser.
- **ffmpeg is not needed.** It is used only by `/thumbs_<key>/` (`server/thumbnails.js`), the
  builder's thumbnail cache. Imported presentations already carry their list thumbnails, so the
  phone leaves `FFMPEG_BIN` unset and that route is simply unused.
- **chokidar is not needed.** Files on the phone change only when we import. After an import the
  app rebuilds the index and reloads the page. chokidar 5 is ESM-only and needs Node ≥ 20.19,
  which nodejs-mobile may not provide, so dropping it also removes a Node version problem.
- **Pushing to peers already happens over the network.** The master side of the peer protocol
  (`server/peer-server.js`: `/peer/*`, `/peer-commands`, PIN pairing, RSA protocol v2) lives in
  the server. A push sends followers a URL on the master's server
  (`?remoteMultiplexId=…`, built by `getPeerShareUrl()` in `js/contextmenu.js`), and the
  embedded Reveal Remote broker (`/socket.io`) keeps their slides in step. The phone needs only
  mDNS announcing, a way to send commands to the server, and a pairing screen.
- **The pages need only a few calls from the app.** They reach the desktop app through
  `window.electronAPI` (for example `sendPeerCommand` in `js/contextmenu.js`, `js/presentations.js`,
  `js/pip.js`, `js/presentationlist.js`). The Android app can supply a small stand-in with just the
  calls a player needs; the pages already handle the rest being missing.

## App UI (owner's design, 2026-12-18)

- **Main screen**: the list of presentations on the phone, like the desktop main screen.
- Each presentation opens in one of two ways:
  - **Show on device**: the presentation full screen on the phone.
  - **Presenter mode**: the phone shows the **Reveal Remote UI** (`/_remote/ui`), the same screen
    as pressing R on a desktop presentation and scanning the QR code. It already has everything
    needed while presenting: Peer Push / Peer Close, speaker notes, navigation, blank/unblank, an
    optional preview. This removes the laptop from today's setup (laptop presents, phone remotes,
    laptop pushes to the computer that drives the TVs).
- **Why presenter mode needs a hidden master.** In `server/reveal-remote-broker.js` the remote's
  `command`s go to the *presenter page*. That page sends state, notes and buttons back to the
  remote, and the `multiplex` slide state to followers. Without a running presentation there is
  nothing to control and nothing for followers to follow.
- **Design: invisible master.** Presenter mode loads the presentation in a second WebView kept
  behind the visible one at full size (so Reveal lays out slides and reads notes normally; a
  covered WebView keeps running JS and sockets as long as the app does not pause it). The visible
  WebView shows `/_remote/ui` connected to that master's remote id. The master WebView gets the
  `electronAPI` stand-in, so the master page adds its Peer Push / Peer Close buttons to the remote
  (`js/presentations.js` does this when `sendPeerCommand` exists), with no new UI.
  "Show on device" is the same master WebView made visible. A split screen (master + remote) is
  the same two WebViews in another layout, so it can be an option later.
- **As built (phase 1):** the list page stays in its browser (standalone) mode, with no
  `electronAPI`. It opens decks with `window.open()`, which `MainActivity` catches
  (`onCreateWindow`) and answers with a Show on device / Presenter mode dialog; handouts open in the
  list's WebView, other hosts in the browser. `PresentationActivity` runs both modes. The master's
  remote id is learned from a document-start script that wraps `localStorage.setItem` (the plugin
  writes `presentations[<url>] = {remoteId, multiplexId, hash}` on the broker's `init`) and posts it
  through an origin-restricted `RevelationAndroid` message listener (AndroidX WebKit). Reading
  localStorage from outside could return a stale id from an earlier server run. The master's
  media is muted in presenter mode. No shared (submodule) code changed for phase 1.

## Architecture

```
┌──────────────────────── Android app (Kotlin) ─────────────────────────┐
│  MainActivity: full-screen WebView → http://127.0.0.1:8000/…          │
│    • injects window.electronAPI stand-in (addJavascriptInterface)     │
│    • landscape lock / keep-screen-on while presenting                 │
│    • file picker + "Open with" intent filter for .revel / .zip        │
│  ServerService (foreground service while running)                    │
│    • starts nodejs-mobile (libnode) with android-main.js              │
│    • message channel Kotlin ⇄ Node (stands in for Electron parentPort) │
│    • NsdManager: publishes the "_revelation._tcp" service (same TXT   │
│      fields as lib/mdnsManager.js) + MulticastLock                    │
│  Node (nodejs-mobile)                                                 │
│    • android-main.js: sets env (PRESENTATIONS_DIR_OVERRIDE, KEY,      │
│      USER_DATA_DIR, REVELATION_GUI), starts startRevelationServer     │
│      with no watcher, and maps channel messages to parentPort ones    │
│    • import code (zip/.revel/URL), shared with the desktop app        │
│    • unmodified revelation/server/*, js/, dist/, css/                 │
└───────────────────────────────────────────────────────────────────────┘
```

**Runtime: [nodejs-mobile](https://github.com/nodejs-mobile/nodejs-mobile)**, used directly from
a native Kotlin app. Capacitor was considered and is not needed, because the UI is served by the
local server. Rewriting the server in Kotlin would duplicate it, and a PWA cannot host a server or
sockets.

**Storage:** the app's internal files dir: `presentations_<key>/`, `userData/` (config.json with
the keypair and PIN, `peer-followers.json`).

**Where it lives:** this `android/` folder, as a Gradle project (Gradle wrapper, no Android Studio
needed). A build script copies a trimmed set into `app/src/main/assets/nodejs-project/`:
`revelation/server`, `js/`, `dist/`, `css/`, the HTML pages, the runtime `node_modules` (without
chokidar and dev dependencies) and the selected browser-side plugins. The copied tree is
gitignored.

## Changes needed in shared code

Keep the copies down (CLAUDE.md "Reuse before you write"):

- **Submodule (`revelation/server`)**: *done, uncommitted.* `createRevelationApp` option
  `watch: false` (no chokidar), parent message `{type:'rebuild-index'}` / `app.rebuildIndex()`
  (regenerates both indexes and sends `presentations-index-updated`); test in
  `tests/server/modes.test.cjs`. Also `server/reveal-remote-broker.js` uses `crypto.randomUUID()`
  instead of requiring `uuid`, which is ESM-only now, was never a declared dependency (it came in
  through reveal.js-remote), and failed on Node 18. Commit these in the submodule first.
- **Import**: *done, uncommitted.* `lib/importCore.js` is the Electron-free pipeline (zip/.revel
  extraction, URL download, `_resources` media, missing media, plus `importUrlMedia` for URL
  imports); `lib/importPresentation.js` keeps the desktop's dialogs and IPC around it. Tests in
  `tests/importCore.test.js`, which also pass on Node 18. `cheerio` (via undici) needs a global
  `File` on Node 18: `android/node/main.js` sets it from `buffer.File`.
- **Submodule list page**: *done, uncommitted.* `presentations.html?tap=open` opens a
  presentation on a single tap and has no side pane (`js/presentationlist.js`).
- **Peer keypair / PIN generation**: reuse what `lib/configManager.js` does (factor it out if it
  is tied to Electron) so the phone writes a config.json that `peer-server.js` accepts.

## Phases

| # | Phase | Done when |
|---|---|---|
| 0 | **Test build** | nodejs-mobile starts the real server on the Galaxy and the WebView shows the presentation list from a bundled sample presentation. Tests the biggest risks first: Node version, APK assembly, WebView behaviour. |
| 1 | **Player + presenter mode** | Presentations in app storage; per presentation **Show on device** (full screen, swipe or tap through slides, back to the list; videos autoplay) and **Presenter mode** (hidden master WebView + Reveal Remote UI; see [App UI](#app-ui-owners-design-2026-12-18)). `electronAPI` stand-in in the master WebView. |
| 2 | **Import** | Import from the file picker, from "Open with" / share, and from a URL. The index is rebuilt and the list reloads. Delete a presentation. |
| 3 | **Phone as master** | Network mode toggle; keypair + PIN; NsdManager announcing; a pairing PIN screen; `sendPeerCommand` connected through the stand-in to `peer-server`'s fan-out; Peer Push / Peer Close work against a desktop follower. Server kept alive by the foreground service. |
| 4 | *(optional)* **Phone as follower** | Port `lib/peerCommandClient.js` + `lib/peerPairing.js` + browsing to the Node side. |
| 5 | **Release** | Signed release APK (arm64-v8a only), version from the wrapper, release keystore kept outside the repo, side-load instructions. |

## Phase 2 as built

- **List page** loads with `tap=open`: one tap opens the mode chooser; long-press is still the
  context menu.
- **+ button** (bottom right): Import file… (system file picker) / Import from URL… / Import
  from QR code… / Delete a presentation…. "Open with" and Share from other apps (a file, or text with a
  link) import too.
- **Kotlin ↔ Node**: `ControlChannel.kt` talks JSON lines over `filesDir/control.sock`;
  `android/node/import.js` runs the requests one at a time and asks questions back
  (`confirm` → a dialog). After a change it rebuilds the indexes, which refreshes the list.
- **QR code**: Google's code scanner (`play-services-code-scanner`, its own camera screen, so the
  app has no camera permission; needs Play services). Scan the code the desktop shows with **A**
  (share): that is the presentation's own address, imported like a typed URL. The **R** code
  (remote) gets a hint to scan A's instead. Addresses on loopback (a desktop in localhost mode)
  are refused with a hint to switch the desktop to network mode.
- **Media**: a zip/.revel moves its `_resources/_media` into the library and offers to download
  missing media, as on the desktop. A URL import also does both (`importCore.importUrlMedia`):
  missing front-matter media comes from the source's own library (`../_media/`, with its
  sidecar, thumbnail and large variant) without asking; other addresses only after a yes. The
  desktop's URL import does not do this yet (TODO.md). There is no ffmpeg, so media without a
  thumbnail at the source has none.
- **Same presentation again** (added 2026-12-22): when the incoming manifest's `presentationId`
  matches a presentation on the phone, the app asks **Update / Keep both / Cancel**
  (`importCore` hook `chooseExisting`; several matches → the most recently changed is offered).
  Update keeps the folder name. From a .revel it replaces the folder; from a URL or QR code it is
  a one-way sync: built in a hidden `.incoming-*` folder, files whose sha1 matches the old copy
  are copied instead of downloaded, files gone from the source are dropped, then swapped in. For
  the usual edit on computer → re-scan on phone loop. The desktop does not pass the hook yet.
- **Media library delete** (added 2026-12-22): `MediaBridge.kt` gives media-library.html a
  `window.RevelationMediaLibraryHost` (getUsedMedia, deleteMediaItem), which `js/media-core.js`
  uses when there is no electronAPI. Node answers `media-used` / `media-delete`
  (`lib/mediaUsageScanner.js`, `lib/mediaLibraryCore.js`, shared with the desktop) and refuses to
  delete media a presentation still uses. Delete High-res / Download High-res stay desktop-only.
- **Progress**: Node posts `import-progress` (file X of Y, then media X of Y); the busy dialog
  shows it with a bar.
- **Limits**: the source needs a `manifest.json`, which the desktop writes on builder save,
  export and publish, so a deck never saved in the builder can't be imported by URL yet.

## Phase 3 as built

- **+ menu → Peering (master mode)…**: a switch, the name followers see (Rename…), the PIN (New
  PIN…), this phone's address for pairing by IP, and the paired computers (connected or not,
  Forget). Desktop followers pair from their own peer list with that PIN, as with a desktop master.
- **Node** (`android/node/peer.js`): the identity lives in `userData/config.json`, the file
  `peer-server.js` reads (`mdnsPublish`, `mdnsInstanceId`, `mdnsInstanceName`, `mdnsPairingPin`,
  `peerRsaPublicKey`/`PrivateKey`, generated with `peer-protocol.js`; mode 0600). Master mode on
  restarts the server *inside* Node on `0.0.0.0` (off: `127.0.0.1`); Node itself starts only once.
  The protocol, follower store and fan-out are `peer-server.js`, unchanged.
- **PeerService**: a foreground service (type specialUse) while master mode is on. It announces
  `_revelation._tcp` with NsdManager (TXT fields as `lib/mdnsManager.js`) and keeps the process,
  so the server, alive when another app is in front. Its notification shows the PIN (hidden on
  the lock screen).
- **Peer Push / Peer Close**: in presenter mode with master mode on, a document-start script
  gives the hidden master a minimal `window.electronAPI` (`getAppConfig`, `sendPeerCommand`), so
  `js/presentations.js` adds the two buttons to the remote. The app forwards only
  `open-presentation` (a URL of its own server) and `close-presentation` to `peer-server`'s
  fan-out, then toasts how many computers are connected. Followers rewrite the pushed
  `127.0.0.1` URL to the address they reach the phone at (`lib/peerCommandClient.js`).
- **Not done**: no Wi-Fi/wake locks (with the screen off and no presentation open, Android may
  pause the Wi-Fi; followers reconnect when it wakes). HTTPS is off (`httpsEnabled: false`).

## Plugins (as built)

The app ships the browser halves of `credit_ccli`, `highlight` and `mathjax` (`ANDROID_PLUGINS` in
`android/scripts/prepare-node-project.js`). Each plugin's own `offline.js` export (the hook .revel
export uses) decides its files; `main.js` writes `plugins.json` at startup with the run's key.
- **credit_ccli**: the licence number is set from a presentation's long-press menu, **Set Browser
  CCLI License** (localStorage, shared by all the app's WebViews). Presenter mode's `electronAPI`
  stand-in passes it on as `pluginConfigs.credit_ccli`, since the plugin ignores localStorage
  when an electronAPI exists. The CCLI usage log is not recorded on the phone (its recorder is
  the desktop's main process).
- **highlight**: the default stylesheet (`github.min.css`) only; no theme setting on the phone.
- **mathjax**: the full vendored MathJax (about 12 MB unpacked).
- Plugins needing a main-process half (bibletext, mediafx, ...) are not offered.

## Risks and open questions

- **Node version.** nodejs-mobile's latest release is still 18.20.4 (checked 2026-12-18). Server
  tests under Node 18.20.4 with `watch: false`: everything passes except the 3 tests that need
  the watcher, which is expected (peer 21/21, relay 7/7, pip 3/3, modes and custom-gui otherwise
  green). chokidar 5 and `marked` (the compiler tests) need Node 20+; neither runs in Node on the
  phone. Keep new server code within Node 18 APIs, or check it with Node 18 before release.
- **APK size.** Phase 0 debug APK: 67 MB. libnode.so is 49 MB stored uncompressed (so Android
  can load it directly), the server bundle 14 MB zipped (30 MB unpacked: 122 production packages
  minus MathJax, chokidar and the other build-only packages). Release can try
  `useLegacyPackaging` to compress libnode, at the cost of unpacking it on install.
- **No ICU in nodejs-mobile.** Its Node has no `Intl`, and regexes with `\p{...}` fail to compile
  ([nodejs-mobile#20](https://github.com/nodejs-mobile/nodejs-mobile/issues/20)). The first
  phone run crashed in Express's `path-to-regexp`. `prepare-node-project.js` now patches those
  regexes in the phone's copy (`NO_ICU_PATCHES`) and fails the build if they change. A scan of
  every module the server loads (pages, sockets, peer routes, rebuild) found nothing else. Server
  code must not use `Intl` or `\p{}` regexes; `localeCompare` is fine (plain comparison without ICU).
- **16 KB memory pages.** The prebuilt `libnode.so` is 4 KB-aligned. The S23 uses 4 KB pages, so it
  loads, but debug builds show an "Android App Compatibility" warning, and phones running with
  16 KB pages could not load it. Our own `libnative-lib.so` is built 16 KB-aligned. A full fix
  needs libnode rebuilt (or a newer nodejs-mobile release).
- **Plugins.** Only plugins that run entirely in the browser (`client.js` without a needed
  `plugin.js` half) will work. Make a list during phase 1 (candidates: appearance, highlight,
  mathjax, revealchart, markerboard…). Presentations that depend on other plugins lose those
  features. `plugins.json` must be generated for the phone's set.
- **LAN.** mDNS needs a `MulticastLock`. Some guest Wi-Fi networks isolate clients. Followers stream
  media from the phone, so Wi-Fi speed limits large videos.
- **Background limits.** Android kills background work. The foreground service (with a visible
  notification) must run whenever the server is in network mode.
- **Security.** The phone in network mode is a LAN server like the desktop. Keep the same
  access-gates, key-in-path and peer protocol; don't loosen them for convenience.
- **External display (later).** HDMI or Miracast output via Android's `Presentation` API, with the
  phone showing speaker notes.

## Dev environment

On the host (Ubuntu, x86_64), as root:

```
sudo apt install openjdk-21-jdk-headless unzip android-sdk-platform-tools-common
sudo usermod -aG plugdev $USER   # then log out and back in
```

JDK 25 is installed but newer than the Android Gradle Plugin supports, so use JDK 21 for builds
(`JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64`). `adb` is already installed.

Without root, under `~/Android/Sdk`: Google's command-line tools, then via `sdkmanager`:
`platform-tools`, `platforms;android-35` (or current), `build-tools`, `ndk`, `cmake`. Gradle
comes from the project's wrapper.

Phone (Samsung Galaxy): Developer options (tap *Build number* 7 times), turn on **USB debugging**,
plug in and accept the RSA prompt. `adb devices` should list it. Claude installs builds with
`adb install -r` and reads `adb logcat`; the owner launches and tests the UI.

## Building

Layout:

| Path | What |
|---|---|
| `android/node/main.js` | Node entry: config from argv, starts the server (`watch: false`, GUI mode), seeds the sample deck, control socket |
| `android/scripts/fetch-nodejs-mobile.js` | Downloads nodejs-mobile (SHA-256 pinned) into `app/libnode/` |
| `android/scripts/prepare-node-project.js` | Builds `app/src/main/assets/nodejs-project.zip` from `revelation/` (runs before every Gradle build) |
| `scripts/lib/revelation-runtime.js` | Build-only package list shared with the desktop `scripts/prepackage.js` |
| `android/app/src/main/cpp/` | JNI bridge to `node::Start` (stdout/stderr to logcat tag `NODEJS-MOBILE`) |
| `android/app/src/main/java/com/revelation/snapshot/` | `NodeRuntime` (unpack, config, start once), `MainActivity` (WebView) |

Versions: Gradle 9.9.4 (wrapper, SHA-256 pinned), Android Gradle Plugin 9.5.3 (built-in Kotlin),
compileSdk/targetSdk 36, minSdk 26, NDK 27.3.13750724, CMake 3.31.6, JDK 21. The app's version
comes from the wrapper's `package.json`.

From the repo root, `npm run build:android` (signed release) or `npm run build:android:debug` does all of
the steps below (`scripts/build-android.js`: fetch nodejs-mobile if missing, build `revelation/`, Gradle under
JDK 21) and prints the APK path. By hand:

```
# once
node android/scripts/fetch-nodejs-mobile.js
(cd revelation && npm run build)          # dist/vendor, dist/css
echo "sdk.dir=$HOME/Android/Sdk" > android/local.properties
# each build
cd android && JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64 ./gradlew assembleDebug
~/Android/Sdk/platform-tools/adb install -r app/build/outputs/apk/debug/revelation-snapshot-<version>-debug.apk
~/Android/Sdk/platform-tools/adb logcat -s NODEJS-MOBILE RevelationNode   # server log
```

**Release builds** (`./gradlew assembleRelease` →
`app/build/outputs/apk/release/revelation-snapshot-<version>-release.apk`) are signed with the
owner's keystore, which never enters the repo. `~/.gradle/gradle.properties` names it
(`revelationReleaseStoreFile`, `revelationReleaseKeyAlias`), and its password comes from the
desktop keyring (`secret-tool store --label="REVELation release keystore" service
revelation-release`; needs `libsecret-tools`). A release build stops if any of these is missing.
Every update must be signed with the same keystore: back it up with its password. A debug build
and a release build can't update each other (different keys); switching means uninstalling,
which deletes the app's presentations and pairings. Instructions for recipients:
[INSTALL.md](INSTALL.md).

The Android SDK's new `android` CLI replaces `sdkmanager`:
`~/Android/Sdk/cmdline-tools/latest/bin/android --sdk=$HOME/Android/Sdk sdk install <pkg>`.
Debug builds allow WebView remote debugging (chrome://inspect over adb).

## iPhone later

nodejs-mobile also supports iOS, so the Node side and the web pages carry over. It would need a
Swift shell (WKWebView, Bonjour via `NWListener`) and a Mac with Xcode to build and sign.
