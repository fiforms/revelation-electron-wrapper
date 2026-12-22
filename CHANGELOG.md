# CHANGELOG

# REVELation Snapshots Presenter 1.0.17

## New

* **Android app (side-loaded APK).** Runs the REVELation server inside the
  phone app (nodejs-mobile) behind WebViews. It lists and plays presentations,
  has a **Presenter mode** (the Reveal Remote UI driving a hidden master
  view), and can act as a peer master (pairing PIN, network announcement,
  Peer Push and Peer Close). Import from a file, Open with/Share, a URL or a
  QR code, with media. Re-importing a presentation that is already on the
  phone asks **Update / Keep both / Cancel**; from a URL, Update is a one-way
  sync that only downloads changed files. Import shows file-by-file progress,
  the media library can delete unused items, and the CCLI, Highlight and
  MathJax plugins work on the phone. Release builds are signed; see
  `android/INSTALL.md` for install and update steps.
* **Update Now (Windows and Linux).** The weekly update dialog can download
  and install a new release in the app (NSIS, .deb and .rpm builds), with
  progress, then offers **Restart Now** or **Install When I Quit**. Restart
  Now is only offered when no presentation window or transcode would be cut
  off. macOS builds keep the Download button.
* **CCLI usage log.** The `credit_ccli` plugin records which CCLI songs were
  shown, for how long and on how many slides, on the main window, extra
  screens and peer/follower windows, into a local log. A **Pre-service /
  Performance** mode (per profile) is shown on the presentation list and
  followers adopt the master's mode. The report window filters by date, role
  and minimum seconds, lets you untick individual uses, and exports CSV.
  Pre-service uses are left out by default.
* **Linux:** windows now match their `.desktop` entry (`desktopName`), so
  they group and show the right icon under Wayland and X11.

## Changes

* **The local server no longer uses Vite.** One plain Node/Express process
  serves the presentation app, the four Socket.IO servers and the media. Start
  up is lighter and the Vite dev-server attack surface is gone. The setting is
  now labelled **Server Port**.
* **Peer reload on builder re-link.** Re-linking the builder saves if needed,
  waits for the server to notice the change, then forces peers to reload before
  slide sync resumes, so followers always show current content. Saving a file
  that did not change still announces it, so a second Ctrl+S reloads a live
  presentation, and Ctrl+S no longer drops the last keystroke typed in the rich
  editor.
* **Legacy `/oldcss` theme snapshots are removed.** Older presentations render
  with the current themes. Exports no longer include the snapshots.
* **Smaller installs.** `npm install` fetches only the KJV (other Bibles are
  downloaded in the app, as in release builds). Packaged builds leave out
  source maps, minified plugin bundles, build-only MathJax, internal developer
  docs, and ffmpeg build output.
* **Peer Push carries plugin parameters** (the CCLI licence), so a pushed page
  behaves like the master's.
* **Media library:** deleting a media item works from the host API, also
  removes the high-resolution variant, and refuses media still in use.
* The Import pipeline moved into an Electron-free module shared with the
  Android app. Desktop behaviour is unchanged.

## Fixes

* **Security:** the server checks the `Host` header on loopback-only routes,
  no longer answers `null`-origin CORS requests, blocks `/__open-in-editor`
  and hardens the `index.json` gate.
* **mediashare:** audio is rendered as `<video>`, so core media sync reaches
  peers.
* **mediafx:** the media picker listens for server events, so its list
  refreshes again.
* The library buttons no longer land under the heading at startup.
* Remote left/right arrows on the Android presenter act as previous/next
  (the hidden master is laid out at 1280x720 so Reveal does not switch to its
  scroll view).

## Plugins

* `credit_ccli`, `mediafx` and `mediashare` are 1.0.17.
* PopplerPDF is unchanged (26.11 downloads, still published with the 1.0.16
  release).

## Build and dependencies

* `ws` 8.23.3 (GHSA-37g9-w4hg-h9qr). Vite is no longer a dependency, which also
  closes GHSA-p4f5-76q4-ffq7.
* `electron-updater` added for Update Now. Packaging defaults to
  `--publish never`; upload `latest.yml`, `latest-linux.yml` and the blockmap
  with each release (see `BUILDING.md`).
* `preinstall` runs a full `npm install` in `revelation/` before the build,
  since the build needs devDependencies; packaging still prunes them.

# REVELation Snapshots Presenter 1.0.16

*There was no 1.0.15 release. Everything developed under 1.0.15 ships here.*

## New

* **Add Media is now part of core.** It no longer lives in a plugin, so the
  builder's media buttons, drag-and-drop, PDF/PowerPoint import and the Import
  Presentation page keep working when plugins are disabled. The builder gets an
  **Insert Media** lightbox. Plugins can contribute media sources through
  `getMediaCreators`, and use `openDialogWindow` and the Poppler providers.
* **eBible library in Bible Text.** Browse eBible.org's catalog (about 1,300
  Bibles in about 1,000 languages), install recommended Bibles by language
  group, and add unfoldingWord's ULT/UST (Door43) and the Open Translation
  Bibles for Finnish, Icelandic and Norwegian. Installed Bibles can be managed
  (including removal). Each Bible is downloaded to your disk; nothing is
  redistributed.
* **Bible sources keep their detail.** Bibles are kept as USFM zips and read for
  verse numbers (ranges, gaps), paragraphs and word tags. Psalm titles appear
  above verse 1, and whole-chapter references are accepted. A **Copyright**
  button shows a Bible's own rights information. New Septuagint (Swete) and
  deuterocanon support; **Install XML Bible Module** and a language-grouped
  download list.
* **KJV is eBible's 1769 text with Strong's numbers**, and it is the only Bible
  bundled with the app. Release builds ship Bible sources, not caches.
* **Browser cache size setting** (Settings, Folders & Paths: automatic, 512 MB
  to 8 GB) with a **Clear cache** button and a "currently using" readout.
* **Illuminated theme.**
* **Static-IP peering.** Followers reach a master by a verified IP address
  instead of its `.local` name, and the master picks its LAN address from the
  default route. This fixes blank presentation windows and images failing with
  `ERR_NAME_NOT_RESOLVED` on networks with unreliable multicast.
* **macOS:** Settings reminds you to turn on "Displays have separate Spaces".
* **Electron 45.3.4.**

## Fixes

* **Plugins failing to load in packaged builds** ("Cannot find module
  ...\lib\pathSafety"): addmedia, adventisthymns, bibletext, compactor, hymnary,
  mdvalidate, mediafx and immich showed as unchecked in Settings.
* **Video and media performance:** media is served with real `Cache-Control`
  lifetimes (one year, immutable, for the shared `_media` library; one hour for
  media beside a presentation), so Chromium stops revalidating on every seek or
  loop.
* **Theme backgrounds:** patterned themes paint their pattern on each slide
  background layer, so it no longer shows through crossfades between image and
  video backgrounds; the pattern stays static between plain slides; the Style
  Editor background overrides a theme pattern.
* **macOS:** a port held by another app (for example Bitfocus Companion) is now
  detected, so the port fallback triggers.
* **Bible Text:** the just-installed ULT/UST is no longer deleted on
  case-insensitive filesystems.
* **mediafx:** fixed the Posterize effect and the Opus/Vorbis audio encoders.
* **Security:** fixed CodeQL alerts (a double-unescape in `make-manifest`;
  prototype-key guard in the chart block). `.revel` SVG sanitizing keeps
  embedded `data:` fonts and returns untouched SVGs byte for byte. PDF import
  validates renderer folder names and refuses the read-only opened `.revel`.

## PopplerPDF plugin

* Poppler **26.11** on macOS (Apple Silicon and Intel). Windows stays on the
  upstream 26.09 build, which is the newest available. The plugin requires
  REVELation 1.0.16.

## Build and dependencies

* **ffmpeg:** new scripts to build a static, RIST-capable ffmpeg for macOS and
  Windows (`npm run build:ffmpeg-*`), a GitHub Action for the macOS builds, and
  a Poppler-only macOS Action that prints the plugin zips' SHA-256. Dependency
  pins refreshed (opus 1.6.1, libvpx v1.17.0, libaom v3.15.3, librist v0.2.20,
  mbedtls 3.6.8, ogg 1.3.6).
* **Dependencies:** archiver 8 behind a shared `lib/zipWriter` helper; `ws`
  8.23.1; overrides move `tar` to 8 and archiver's `readdir-glob` to 4.
  `npm audit` reports no runtime vulnerabilities.
* CI workflows moved to Node 24 action versions.

# REVELation Snapshots Presenter 1.0.14

*There was no 1.0.13 release. Everything developed under 1.0.13 ships here.*

## New

* **Overlay Widgets plugin.** Place a live calendar, clock or weather widget on
  top of a slide with a `:widget:` block. Widgets on neighboring slides are
  pre-rendered.
* **Screen Stream plugin.** Streams this computer's screen (and audio) to peers
  over RIST using ffmpeg, with per-stream bitrate, keyframe interval and audio
  delay for lip-sync.
* **MathJax plugin** replaces the old Math plugin: bundled MathJax 4, a
  `:mathjax:` block, TeX markup and a formula editor in the Rich Builder.
* **`.revel` files.** Opening a `.revel` file shows it read-only in a lightbox,
  with Export and a close button; the format and its content rules are now
  specified. The file icon is installed on Linux at startup.
* **Keynote import** (`.key`) through LibreOffice.
* **Inline colors:** `[text]{.color}` spans with themed palettes, with text color
  controls in the rich and notes editors. `![fill:background]` makes a
  slide-contained background.
* **New themes:** Starter, Gold Serif, Pastel, Bonbon, Amethyst, Forge and
  Garrison. Theme fonts are bundled, so themes work fully offline, and the
  theme picker shows four sample slides per theme.
* **Slide transition registry** with custom transitions, named auto-animate
  easing presets, and Background Transition and Shuffle in Setup.
* Phone remote: **Peer Push** and **Peer Close** buttons.

## Presentation Builder

* **Style tab** in Presentation Properties: italic, uppercase, slide
  background and gradient text colors, and an info slide box background.
  Properties are split into Setup and Advanced, and the metadata editor has a
  Theme tab.
* **Rich Editor:** ribbon-style toolbar, List and Table icon menus, Quote and
  Code blocks, an Insert menu with embed cards, clipboard and Smart Paste, a
  Slide Animation dialog with live preview, and a return symbol at hard line
  breaks.
* **Plugin blocks are editable in the Rich Builder**: `:chart:`, `:table:`,
  `:widget:`, `:bibleverse:`, `:mathjax:` and the CCLI credits dialog.
* Slide sorter and sidebar: multi-select, hide/delete, drop indicators,
  cut/copy/paste (including media copied across presentations), linked tiles
  for `:animate:` runs, and shortcut hints in context menus.
* Notes editor: table-of-contents menu and font size controls.
* Push to peers: fixed the link, added **unpush**, smoother re-link.
* Settings asks before discarding unsaved changes.
* Plugin UI localized (Rich Builder, Appearance, Divide Slides, Slide Sorter,
  admin pages) and Spanish docs updated.

## Plugins

* **Appearance:** `++:preset:keep` emphasis for text already visible.
* **Hymnary:** the shortcut is now Ctrl+R and focuses the search box.
* **Bible Text:** only `.xml` Bibles ship, which makes builds smaller.
* **Chart:** chart canvas is wrapped in a sized container so height and width
  apply.
* Plugin correctness fixes; the WordPress plugin reads its version from one
  place.
* Downloadable plugins (PopplerPDF) are driven by a catalog, not hard-coded
  plugin names, and core no longer depends on `credit_ccli` by name.
* Plugin versions are now 1.0.14 (Appearance, Highlight, MathJax, PopplerPDF
  keep their bundled library's version; Bible Text is 1.2.1).

## Security

* Renderer-supplied slugs, `mdFile` paths and media filenames are confined to
  the presentations and media directories.
* Downloads and the control API are streamed, bounded and vetted.
* Plugin credentials stay out of browsers (secret config fields), and remote
  text in plugin search windows is escaped.
* CSPs added to the presentation list, handout and picture-in-picture pages;
  `/thumbs_<key>` is hardened with a capped work queue; `?p=` in the handout is
  validated.
* Overrode `shell-quote` and fixed `http-cache-semantics` and other `npm
  audit` findings.

## Fixes

* Fixed main-process startup and settings-reset bugs, empty or comment-only
  YAML, import/export/media correctness issues, and plugin API routes
  returning 404 in packaged builds.
* Hidden capture windows no longer block closing the main window; captures
  wait for fade-ins and are deterministic (no transitions, overlays or
  shuffle).
* Fixed last-slide finalization (no auto-appended blank slide), the speaker view
  CSP block, and widgets in picture-in-picture.
* Offline export runs plugin `build()` hooks.
* The user-data resource mirror re-syncs when bundled content changes.
* Ad-hoc signed macOS builds, with install instructions.

## Developer Notes

* `lib/pathSafety.js`, `lib/frontMatter.js`, `lib/escapeHtml.js` and
  `/js/escape.js` consolidate path checks, front-matter parsing and HTML
  escaping. See [doc/dev/REFACTOR_CANDIDATES.md](doc/dev/REFACTOR_CANDIDATES.md).
* `main.js` is split into focused `lib/` modules.
* New developer docs: architecture map, known-issues list, refactor candidates;
  file header comments across `lib/`, plugins and the framework.
* Builder plugin hooks for editing and creating `:tag:` blocks, and
  `onBuilderSmartPasteSplit` for Smart Paste.
* Plugin-contributed presentation URL params in the framework.
* **Automated tests.** `npm run tests` runs a CLI suite for the wrapper and
  the submodule's compiler fixtures plus real-server tests of the Vite plugin
  (routes, trust gates, media tokens, thumbnails, both Socket.IO brokers, public
  relay mode and the peer protocol). The `dist-*` scripts and the GitHub
  workflow run it before packaging. See [tests/README.md](tests/README.md).
  The submodule compiler tests now import the modules directly instead of
  rewriting their source, which needs Node 22.7 or newer.
* **The Vite server is split into modules.** `revelation/vite.plugins.js` is now
  a thin composer over `revelation/server/*.js` (config, presentation index and
  watcher, media share, thumbnails, access gates, the two Socket.IO brokers,
  public relay). `require('./vite.plugins.js')()` still works unchanged;
  `createRevelationPlugin(options)` takes the same settings as explicit options,
  so several servers can run in one process. Each plugin instance now releases
  its file watcher, sockets and parent-port listener when the server closes.
  Unused code in `vite.plugins.js` was removed. Behavior is unchanged.
* **One implementation of the peer signature protocol.** `peer-server.js` moved
  into `revelation/server/`, with its crypto in `server/peer-protocol.js` and
  the loopback helpers in `server/network.js`. The wrapper's `lib/peerAuth.js`
  no longer carries a hand-kept copy: it re-exports `peer-protocol.js`, loaded
  by the new `lib/revelationModules.js` from the bundled `revelation/` folder
  (never from the `userData` mirror, which can be stale at startup). The third
  copy of the socket payload format in `peerCommandClient.js` is gone too.
  Signature verification now returns `false` instead of throwing on a malformed
  key or signature. Known-answer tests pin the wire format.

---

# REVELation Snapshots Presenter 1.0.12

*There was no 1.0.11 release. Everything developed under 1.0.11 ships here.*

## ⚠️ BREAKING CHANGES - Backward Compatibility Notes

* **New peer protocol (v2): every existing pairing must be made again once.**
  Peer pairing now has its own signing key, separate from the WordPress
  publishing key, and the pairing PIN is used only once, when you pair. After
  that the follower sends its own public key and proves who it is by signing
  each connection request. Before, a follower stored the master's PIN and sent
  it again, in plain text, on every reconnect. Changing the PIN cut off every
  follower without warning, and each one kept retrying the old PIN until the
  master filled up with lockout warnings.
  * **Update masters and followers together.** v2 does not work with the old
    protocol. After updating, each paired master shows **Pair Again** once.
  * Changing the PIN now affects new pairings only.
  * **Settings → Peer Pairing** on the master lists paired followers and shows
    which are connected. You can **Forget** one or all of them, which
    disconnects them at once. A forgotten or rejected follower stops retrying
    and offers **Pair Again**.
  * Other implementations of the protocol need the changes described in the
    migration guide in [doc/dev/PEERING.md](doc/dev/PEERING.md). Recovery steps
    are in [doc/TROUBLESHOOTING.md](doc/TROUBLESHOOTING.md).
* **Live features use this computer's server by default.** Remote control, the
  markerboard, live captions, live Bible verses and shared video no longer go
  through the public relay at `revealremote.fiforms.org` unless you turn on
  **Settings → Networking → Route Live Features Through the Public Server**.
  Remote controls or viewers outside your LAN (a phone on cellular data, for
  example) need that switch. See *Security* below.
* **Live Bible verses moved into their own plugin, `bibletext-live`, which is
  off by default.** Pushing live verses lets anyone with the presentation link
  change what is on screen, so it is now opt-in. If you use `:bibleverse:`
  slides, enable **Live Bible Text** in Settings. Passage search, insert and
  the chapter reader stay in **Bible Text**.
* **WordPress pairing needs the desktop's one-time code.** The WordPress admin
  now approves a pairing request by typing the code shown on the desktop; the
  site no longer displays it. **Allow Shared Presentation Updates** is now
  off by default. Two-way sync needs the updated WordPress plugin (1.0.12);
  older plugins keep the previous push-only publish.
* **Default API port moved from 8001 to 8900.** Existing configs keep their
  port. StreamDeck or other controller setups on a new install should use
  8900. See [doc/API_REFERENCE.md](doc/API_REFERENCE.md).
* **Debug output is off by default.** The app no longer writes to the console
  or creates `debug.log`, and **Help → Debug** is hidden. Start the app with
  `--enable-debug` to turn them back on. See
  [doc/TROUBLESHOOTING.md](doc/TROUBLESHOOTING.md).

## Presentation Builder Redesign

The builder has a new layout, a new header, a much more capable Rich Editor,
and a single undo history that covers every kind of edit.

### Layout and header

* **Visual / Markdown / Split views.** Visual and Markdown are two-column
  layouts; Split keeps the classic three-column layout. **Ctrl+E** switches
  between Visual and Markdown, and the app remembers your choice on this
  machine.
* **Compact ribbon header.** Content, Variants, Presentation and Save sit in
  the top-left with icons, followed by Undo/Redo and Push to Peers. The view
  tabs, Re-parse, Properties, Help and plugin buttons sit on the right. The
  file name is now the Save button's tooltip. "Add Content" is renamed
  **Content**.
* **Plugin tools open as view tabs.** Slide Sorter and Validate open in their
  own tab after Visual / Markdown / Split instead of covering the window.
* The builder opens on the slide preview. **Double-click the preview to edit**
  (a hint shows the first time).
* The Overview button is gone, since the Slide Sorter tab replaces it.
* Fixed a strip of blank space at the bottom of the builder.

### Notes bar and rich notes editor

* In Visual view, speaker notes are a compact bar under the preview. It starts
  collapsed and shows the first line of the slide's notes, so you can see at a
  glance which slides have them. Drag the divider to resize it.
* The expanded notes bar is a rich text editor with bold, italic, bulleted and
  numbered lists, and links (Ctrl+B, Ctrl+I, Ctrl+K, Tab/Shift+Tab, Shift+Enter).
  The notes are still stored as Markdown.

### Slide Properties

* A **Properties** button shows whether the slide sets, inherits, clears, or
  has no top-matter properties. It follows the same "sticky" inheritance rules
  as the compiler.
* The popover shows properties as tokens (background, tint, layout,
  transition, …) that you can edit or remove. On slides that inherit them you
  can **Go to that slide**, **Copy to this slide**, or **Clear from here**.
* While the Rich Editor is open, Properties is in its toolbar.

### Rich Editor

* **Image placement picker.** Images and videos on their own line get a
  Default / Fill / Fit / Background dropdown, with an optional Fit percentage.
* **Slide Markdown menus in the toolbar.** Tools, format, media, audio, image
  and table inserts are available while rich editing, and insert after the
  block you are in.
* **Right-click menus.** On cards (macros, HTML blocks, fragments, images,
  links) you get Edit and Delete, plus Remove Link for links. On text you get
  Cut/Copy/Paste and plugin slide tools. The Edit Macro, HTML and Fragment
  dialogs also get a Delete button.
* **Ctrl+Enter splits the slide at the caret**, as in the Markdown editor.
* **Esc** leaves the Rich Editor and returns to the preview.
* The "R Rich" button is renamed **Rich Editor**.
* Fixed line breaks: Shift+Enter at the end of a line now works on the first
  press. Text typed after select-all + delete is no longer lost, and
  verse-style (`<cite>`) lines survive the round trip.

### Undo and redo

* **One undo history for the whole document** covers typing, the Rich Editor,
  column Markdown mode, menus, slide and column operations, and plugin
  changes. Typing is grouped into sensible steps, and the last 200 steps are
  kept.
* Undo and redo return you to the slide and caret where the change happened.
* Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z, the Edit menu, the right-click menu and
  the new ribbon buttons all use it, including while the preview has focus.
  Undoing back to the saved state clears the "unsaved" flag.

### Column Markdown mode

* The left column widens to half the screen. The preview follows the slide
  the caret is in, and updates 4 seconds after you stop typing.

### Accuracy fixes

* The slide sorter and Rich Editor now work out backgrounds the same way the
  compiler does. Sticky backgrounds carry across columns, `:clearbg:` affects
  only its own slide, `{{}}` clears inheritance, and other sticky macros
  (including user macros) replace the inherited set.
* Older media library items with only a `.webp` thumbnail show thumbnails
  again.

## PowerPoint and PDF Import and Export

* **Import a PowerPoint or PDF as a new presentation.** The Import
  Presentation window has a new **PDF / PowerPoint** tab. It accepts `.pptx`,
  `.ppt`, `.ppsx`, `.pps`, `.odp` and `.pdf`, and creates the presentation
  with slide size matched to the source. The window has been restyled.
* **Speaker notes come along.** Notes are read from `.pptx`/`.ppsx` directly,
  and from `.ppt`/`.pps`/`.odp` through LibreOffice. Slide-number, header,
  footer and date placeholders are skipped.
* **LibreOffice conversion.** PowerPoint files are converted through
  LibreOffice, which the app finds on its own (standard install paths, `/opt`,
  Snap, Flatpak, PATH). You can also set it in **Settings → Folders & Paths →
  Path to LibreOffice**. If it is missing, the app shows an install notice
  with a download link.
* The builder's **Import PDF/PPTX** dialog was rebuilt the same way: one file
  picker, a resolution dropdown (1080p / 2160p), and advanced options.
* **Export to PowerPoint (.pptx)** with speaker notes. Each slide step becomes
  a full-bleed image. Notes come from the rendered deck, so macros, variants
  and language apply.
* **Redesigned Export screen** with format cards, grouped options and a
  progress bar. Results show in the status bar and the window stays open.
* **Fixed exports cutting off decks with fragments.** Capture now runs to the
  real end of the deck.
* **ZIP export: new "Create Standalone Presentation" option**, off by default.
  When it is off, the ZIP holds only the Markdown and media, without the
  embedded JavaScript/HTML that email security scanners flag.

## WordPress Two-Way Sync

* **Publishing is now a two-way sync** with a sync-capable site (WordPress
  plugin 1.0.12). The app compares local files, the server copy and the last
  sync. It uploads local changes and downloads server changes. When a file
  changed on both sides, you choose **Keep mine** or **Keep server**, and the
  other version is saved under `.sync-conflicts/`. Nothing is deleted on
  either side yet.
* **One hosted copy per presentation.** Presentations get a persistent
  `presentationId`. Copies imported from a WordPress URL, or published from
  several desktops, update the same hosted copy instead of creating new ones.
* **Presentation → WordPress Sync…** lists every presentation on a paired
  site. Green rows are linked to a local copy and can be synced. Blue rows
  exist only on the server and can be imported.
* Upload chunks now fit the server's request size limit, so a site with PHP's
  2 MB default no longer blocks images just under 2 MB.
* Publishing reports files the site refused instead of skipping them
  silently.
* `.thumbs` and other dot-folders are left out of manifests, ZIP exports and
  publishing.
* WordPress plugin: inline notes and slide text restyled (info icon,
  "Show notes"/"Hide notes").

## Main Screen

* **Tidier sidebar.** The selected presentation shows only Slideshow…,
  Handout View, Presentation Builder and More Options…. Details (description,
  slug, author, language variants, additional presentations) are in an **(i)**
  fly-out on the thumbnail.
* **The presentation list updates in place** when files change, so scroll
  position, selection and open menus are kept. Cloud-sync churn no longer
  reloads the page over and over.
* **Startup splash screen**, plus a load watchdog that reloads windows stuck
  on a white screen. This helps slow or busy machines, especially fresh
  Windows installs, and peer-pushed presentations. The "Server did not start"
  page now shows the error and has a **Retry** button.
* **First-run setup page.** After you pick a language, a second screen lists
  what to install for PDF import and for PowerPoint import. On Windows and
  macOS (Apple Silicon and Intel), **Download and Install** fetches the
  PopplerPDF plugin, installs it and turns it on without a restart. Linux
  gets the package manager command. For PowerPoint import it points to
  LibreOffice. It also suggests turning on plugins such as Adventist Hymns
  and CCLI / Credits. **Open Plugin Settings...** goes straight to
  Settings → Plugins once the app starts.
* **PDF import on macOS finds Homebrew's Poppler.** An app opened from Finder
  does not see Homebrew's folders on its PATH, so Add Media now also looks in
  `/opt/homebrew/bin` and `/usr/local/bin`.

## Screens and Variants

* **Notes (Teleprompter)** screen type shows only the speaker-notes
  teleprompter with a small next-slide preview. **Notes (Slide Preview)** is
  now offered in the screen-type selectors too.
* **`:hide:` for each output.** Use `:hide:confidence:`, `:hide:notes:` or
  `:hide:lowerthirds:` to hide a slide on one output, or `:hide:not:<target>:`
  to show it only there.
* **Wayland window placement.** On GNOME Wayland, a bundled GNOME Shell
  extension (install it from **Settings → Screens**) puts presentation,
  additional-screen and notes windows on the right monitor. You no longer need
  `--ozone-platform=x11`, so hardware acceleration stays on. KDE Plasma works
  through a KWin script with nothing to install. See
  [doc/TROUBLESHOOTING.md](doc/TROUBLESHOOTING.md).
* Fixed: hiding the first slide of a column merged that column into the
  previous one, and a heading right after a hidden slide could be swallowed.
* Fixed `fit` images not filling the slide at zero margin, and `fit`/`fill`
  media running off the bottom of lower-third slides.
* Fixed Appearance animations not playing with reveal.js-appearance 1.4.1.

## Plugins

* **New: Divide Slides.** Splits long slides (song verses, pasted paragraphs)
  by maximum lines or words per slide. It can break at punctuation and avoids
  orphan lines, and has a preview before you apply. Enabled by default for new
  installs.
* **Markerboard:** reorganized toolbar (Eraser on the main bar; Open, Save and
  Export in the Tools menu). The width slider gives finer control at small
  sizes. Color and widths are remembered, and the default pen is blue, 3px.
  Fixed drawings not syncing to followers.
* **Slide Control:** the control bar can be minimized.
* **Appearance:** animations are inserted from **✨ Animation…** in the Slide
  Tools (wrench) menu and apply to the current line.
* **Adventist Hymns:** fixed the scraper for the redesigned adventisthymns.com.
* **Collaboration plugins are labelled in Settings** (see *Security*).

## Security

A security review of the HTTP/WebSocket surface (`revelation/vite.plugins.js`
and the wrapper modules around it) produced nine findings, `F1`–`F9`. The
security model they were measured against is documented in
[revelation/doc/SECURITY.md](revelation/doc/SECURITY.md); the items still open
are listed in [TODO.md](TODO.md). Fixed in this release:

* **Live presentation traffic now stays on your network (F3).** Remote control,
  the markerboard, live captions, live Bible verses and shared video connected
  through the public relay at `revealremote.fiforms.org` by *default*, with no
  setting to change it. They now use this computer's own server. A new
  **Settings → Networking → Route Live Features Through the Public Server**
  switch moves both the remote-control channel and the plugin channel to the
  public relay when you actually need it — a phone on cellular data, for
  example. Exported standalone presentations continue to use the public relay,
  because they have no local server to talk to.
* **The server access key is no longer used as a socket room name (F3).** The
  Bible Text live-verse feature named its Socket.IO room after the install's
  access key — the key that protects the whole presentation library — and sent
  it to the relay on every deck open. Rooms now use a random per-session id.
  This supersedes the note in 1.0.10 that described embedding the key in the
  room name. As a side effect, restarting the app now ends a shared session,
  where previously that required resetting the key and breaking every shared
  link.
* **Live verse content is sanitized before display (F3).** Markup arriving on
  the shared plugin channel was written straight into the slide. It now passes
  an allowlist sanitizer that permits only the tags and classes the feature
  actually emits.
* **The server access key and mDNS pairing PIN use a secure random source
  (F1).** Both were generated with `Math.random()`, which is predictable.
  They now use `crypto`. Existing installs keep their current key; reset it in
  Settings if you want a new one.
* **Peer pairing has its own signing key (F2).** Pairing and WordPress
  publishing shared one RSA keypair, and the pairing endpoint would sign any
  data presented to it — so a paired peer could obtain signatures a WordPress
  site would honour. Pairing now uses a separate key, and peer signatures are
  domain-separated so they mean nothing to any other protocol. This is part of
  the peer protocol v2 change under *Breaking Changes*.
* **Pairing fails closed when no PIN is set (F4).** If the pairing PIN were
  missing or empty, the check was skipped entirely and any machine on the
  network could pair. It now refuses.
* **The pairing PIN is no longer sent on every reconnect (peer protocol v2).**
  See *Breaking Changes*. Fixes in the same area: follower names in the Info
  panel are shown as plain text rather than HTML, and the peer endpoints now
  use the active settings profile's PIN and keys (they used the Default
  profile's).
* **Web pages can no longer push presentations to your followers.** The
  master's screens sent commands to followers through a local HTTP endpoint,
  `POST /peer/command`, that only checked the request came from this computer.
  A web page open in a browser on the master also counts as "this computer",
  so any site could open a page of its choosing on every follower screen. The
  endpoint is gone; the app now passes commands to its server internally.
* **New public relay mode.** The server can run as a socket-only relay with
  `REVELATION_PUBLIC_SERVER=1` (`npm run relay`), serving just the two
  Socket.IO namespaces and the remote-control UI — no presentations, plugins,
  thumbnails, admin UI, peer endpoints or static file serving. This is the
  supported way to host a public relay; see
  [doc/dev/PUBLIC_RELAY.md](doc/dev/PUBLIC_RELAY.md).
* **Collaboration plugins are now labelled in Settings.** Five plugins
  (Slide Control, Markerboard, Bible Text live verse, Live Captions, Video
  Stream) let anyone holding a presentation link act on the shared slide space.
  That is by design, but it was invisible. Settings now badges them, explains
  per plugin what a viewer can do, and shows a banner while any is enabled.
  Plugin authors declare this with `collaboration` and `collaboration_detail`
  in `plugin-manifest.json`.
* **SVG animation XSS blocked.** The slide HTML sanitizer now removes
  `<animate>`/`<set>` elements that rewrite `href`, `src`, `style` or event
  handlers at runtime, which could smuggle a `javascript:` URL past the
  per-attribute checks.

### WordPress plugin hardening

* **Stored XSS in presentations.** Inline shortcode output is now filtered
  through `wp_kses()` before the existing pass, which parser tricks such as
  `<svg><style>…` could get around. Hosted `/_revelation/` pages send a
  Content-Security-Policy that blocks inline handlers and `javascript:` URLs.
* **Pairing.** The admin must enter the desktop's one-time code to approve a
  request. Requests and paired clients are matched by RSA key rather than the
  mDNS-broadcast instance ID, so a forged request can't replace another
  desktop's pairing. Anonymous pairing endpoints are rate-limited and
  size-capped, keys must be RSA 2048 bits or more, and stale requests expire.
* **Uploads.** Each chunk's SHA-256 is signed and checked. Server-executable
  and script/markup extensions (PHP, HTML, JS, …, including `file.php.png`)
  are always refused, whatever the allowed-extensions setting says. SVGs are
  accepted only after content validation. A guard `.htaccess` disables PHP and
  sandboxes directly opened SVGs in the storage folder.
* **Replay protection.** Two copies of one signed publish request sent at the
  same moment could both be accepted; each request's nonce is now claimed
  atomically. Timestamps must be strict ISO-8601.
* Slugs starting with `_` are reserved, and dot-prefixed paths are refused in
  uploads and media sync.

## Fixes

* Plugins installed from a ZIP on macOS and Linux keep their executable
  files executable.
* **Fixed the app failing to start with "Not Found" on the main screen.** If
  the Vite server's port was already taken, it fell back to the next free port
  — which was the API server's — and the two collided, leaving the main window
  loading the API server. The fallback port was also written back to the
  config, so once it happened it kept happening. The two servers can no longer
  land on the same port, the default API port moved from 8001 to 8900 (existing
  configs keep theirs), and a fallback port is no longer saved over the port
  you configured.
* Fixed HTTPS masters falling back to `http://` after a restart (the paired
  master's HTTPS flag was not being saved).
* Settings: the self-signed certificate warning shows only when HTTPS is on,
  and HTTPS is marked experimental. The mDNS Master Mode and Pairing PIN
  fields are hidden in localhost mode.
* Faster, more reliable first load: Vite now pre-bundles dependencies at
  startup instead of reloading the page on the first request.

## Packaging and Dependencies

* Upgraded to **Electron 44.3**, js-yaml 5 and csv-parse 7, and patched
  dependency advisories. Added pptxgenjs and jszip for PowerPoint export.
* **Packaging no longer deletes files from your working tree.** Pruned files
  are stashed in `.package-stash/` and restored after electron-builder
  finishes, even if the build fails or is interrupted.
* Smaller builds: fixed the Bible JSON prune path, removed the dev-only `test`
  plugin, and pruned esbuild and lightningcss.
* Removed outdated dependencies (about 110 fewer packages). This also clears
  the brace-expansion DoS advisories reported by `npm audit`.
  * `npm-run-all`, which was unmaintained: the revelation scripts now use
    `concurrently` and plain `npm run` chains.
  * `node-fetch`: the update check and the hymn plugins now use Electron's
    built-in `fetch`.
  * `gray-matter`: the presentation list reads front matter with js-yaml,
    using the same rule as the slide renderer.
  * `tree-kill`, which nothing used.
* macOS CI moved to `macos-15` and `macos-15-intel` runners.
* **PopplerPDF plugin for macOS.** `npm run build-popplerpdf-mac` bundles
  conda-forge's Poppler for Apple Silicon or Intel into the popplerpdf plugin.
  The macOS CI builds both and uploads them as artifacts. Plugin ZIPs are now
  named for their platform and architecture, e.g.
  `PopplerPDF.Plugin.26.09.for.REVELation.macOS-arm64.zip`, instead of
  `dist/popplerpdf.zip`.
* Fixed the splash screen missing from packaged builds.

## Developer Notes

* **Builder extension API version 2** ([doc/dev/PLUGINS.md](doc/dev/PLUGINS.md)):
  * `registerMode({ location: 'view-tabs' })` gives a mode its own tab and a
    host-owned workspace (`ctx.root`). `mode:changed` now reports
    `previousModeId`, and modes accept a `tooltip`.
  * New `getSlideTools(context)` hook adds entries to the Slide Tools menu
    (`window.RevelationSlideTools`).
  * New `preview:dblclick` and `history:flush` events. Plugin editors opt into
    the undo history with `data-builder-history="document"`.
  * New `tx.splitSlide()` transaction op.
* Plugin manifests accept `collaboration` and `collaboration_detail`. Manifest
  title, description and collaboration text are translated from the plugin's
  own `locales/translations.json`.
* Peer master code moved out of `vite.plugins.js` into `peer-server.js`, and
  followers use `lib/peerHttp.js` for signed requests. The protocol is
  documented in [doc/dev/PEERING.md](doc/dev/PEERING.md).
* The security model moved to
  [revelation/doc/SECURITY.md](revelation/doc/SECURITY.md); open findings are
  in [TODO.md](TODO.md).
* Fixed six broken links in the AGENTS.md doc index.

---

# REVELation Snapshots Presenter 1.0.10

## New Plugins

* **BibleWorld.ai media-import plugin**: Opens an embedded browser to bibleworld.ai with a persistent session so logins and OAuth flows stay in-app. Downloads are captured into the media library with scraped title, attribution, and description metadata (CC0 license).
* **Flickr media-import plugin**: Opens flickr.com/explore with a persistent session. Unlike CC0-only sources, Flickr licenses vary per photo — the plugin scrapes the license (CC0, CC BY, CC BY-SA, All Rights Reserved, etc.) from each page along with title, photographer attribution, and description from JSON-LD/OpenGraph metadata.
* **Plugin action hooks**: Plugin sidebar buttons may now specify an `action` (plugin API method name) instead of a `page`, allowing plugins to trigger behavior directly without navigating to a page.
* Began work on new experimental plugins such as a Video Streaming plugin.

## Bible Text Plugin Enhancements

* Added a **live "magic" Bible verse slide** (`:bibleverse:` marker). During a live service, any verse selected in the Bible reader is instantly pushed to all connected screens via Socket.IO — no slide rebuild or window reload needed. The access key is embedded in the Socket.IO room name to prevent LAN drive-by injection.
* **Present buttons on individual verses** in the Bible reader, with keyboard support: Enter presents the highlighted verse, Up/Down walk consecutive verses across chapter boundaries, and a Clear Screen button blanks the slide.
* Changed Bible text insert shortcut to **Ctrl+T** to avoid breaking "bold" shortcut.

## Display Management

* Added **stable display identifiers** to prevent displays from shuffling positions between sessions.

## Packaging and Distribution

* **Replaced bundled ffmpeg-static/ffprobe-static** with CDN-downloaded binaries fetched at build time.
* **Significantly reducing installation size by removing duplicate ffmpeg binaries, removing ffprobe dependency, and removing or prunine other dependencies from the build, including remiving the dependency on the `sharp` module.
* Upgraded to **Electron 42.4** and **electron-builder 26.15.3**.

## HTTPS Support

* Added **HTTPS support for the Vite dev server** with self-signed certificate generation and management (OpenSSL-based) in order to faciliate plugins that rely on https-only technologies such as WebRTC.
* **Protocol-aware URL building** throughout the app via a new `serverUrl.js` utility.
* **mDNS TXT records** now advertise HTTPS status so peers can auto-detect the correct protocol.
* Supports all protocol combinations (HTTP↔HTTP, HTTPS↔HTTPS, HTTP↔HTTPS) with automatic protocol detection when connecting to peers.
* Electron certificate validation is disabled for private IP ranges to accommodate self-signed certs.
* New Settings > Networking checkbox to enable/disable HTTPS.

## API and StreamDeck Integration

* **API Hooks for StreamDeck and external controllers**: Added `presentationControlRoutes.js` with HTTP endpoints covering overview, blank, goto, status, and other navigation commands.
* Expanded `API_REFERENCE.md` with full documentation of all control endpoints and added a `GUI_REFERENCE.md`.
* Fixed the `status` and `goto` API commands and the overview/blank commands that were not working.

## Poppler Tools

* Added **smarter path resolution for Poppler tools** to better handle different installation locations across platforms.

## Bug & Security Fixes

* **Fixed XSS**: Escaped `ffmpegInfo.version` before `innerHTML` insertion in `about.html`.
* **Fixed XSS**: Used `textContent`/DOM methods instead of `innerHTML` in `add-media.html`.
* **Fixed XSS**: Used `textContent` instead of `innerHTML` for error display in `create.js`.
* **Fixed path traversal and hash forwarding** in the resources locale redirect handler.
* **Fixed incomplete string escaping** in IPC handler (carried from security audit).
* **Validated scheme before `shell.openExternal`** to block non-http(s) links from being opened by the OS.
* **Rejected non-http(s) presentation URLs** and escaped the sidebar title to prevent injection.
* **Bumped ws, engine.io, and socket.io-adapter** to clear known npm audit advisories.
* **Cleared all npm audit advisories** and dropped the `ip` package.
* **Limited GitHub Actions permissions** to reduce CI attack surface.
* Handled partial load failures in the VirtualBibleSnapshots plugin gracefully.
* Added documentation and warnings regarding self-signed HTTPS certificates.
* Fixed many `cmd` and `ctrl` shortcuts on Mac OS.
* Fixed gradient rewriting logic to work correctly with non-standard gradient values.

## WordPress Plugin

* Lowerthirds and OnTime plugins now work correctly in the WordPress integration.
* Disabled broken/incompatible plugins in the WordPress plugin bundle.
* Fixed a bug where some presentations redirected to a post due to a `p=` parameter name conflict.

## Bug Fixes and Refinements

* Fixed double-triggering of navigation events.
* Fixed saving of presentations with external front matter (was flattening imports into the presentation YAML).
* Fixed `mdvalidate` false positives with imported media.
* Fixed documentation generation in packaged environments.
* Fixed bad URL introduced by an AI-assisted edit.
* Improved merging of imported verses with locally defined media.
* Fixed macOS keyboard shortcuts: cut, copy, paste, and `cmd+enter`.
* Fixed builder closing immediately and allowing thumbnail regeneration to run async.
* Fixed temp file write ordering so the validation plugin works on fresh data.

## Developer Notes

* `reveal.js-appearance` dependency moved into the revelation submodule.
* Added plugin index generator and updated documentation builder to use TEMPLATE files.
* Added a link to the Visual C++ Redistributable in Windows setup notes.

---

# REVELation Snapshots Presenter 1.0.8

## ⚠️ BREAKING CHANGES - Backward Compatibility Notes

* **Thumbnail Filename Change**: Default thumbnail filename is now **derived from the presentation markdown filename** (e.g., `sermon.md` → `sermon.thumbnail.jpg`) instead of a generic `presentation.thumbnail.jpg`. Thumbnail filename is no longer added to YAML by default, but is honored when present, so existing presentations should not be broken.
* **Imported Media & Macros**: The new YAML structure allows `macros` and `media` elements to be imported from an external file. New presentations using this feature may not work on older software versions.
* **Thumbnail Regeneration**: The manual "Regenerate Thumbnails" menu option has been removed in favor of automatic regeneration. Thumbnails are now automatically regenerated when presentations are modified or closed in the builder.
* **New ![fill]()** Magic media syntax mirroring *fit* media syntax for items to fill the screen regardless of margins.

## External Resource Management

* Added support for **external macro and media imports** in presentations, allowing resource management via the Imports tab in presentation properties.
* Implemented **macro editor** integrated into the builder window with proper dirty flag tracking.
* Added **media alias management** to presentation properties for flexible media referencing.

## Rich Builder Enhancements

* Added **HTML block pills** to rich builder editor for better content organization.
* Implemented **in-slide fragment tokens** to rich builder editor for reveal.js animation support.
* Implemented **in-slide macro tokens** to rich builder editor for template-based content.
* Improved builder UI and thumbnail management with automatic regeneration on builder close.
* Changed default thumbnail filename to be derived from presentation markdown filename.

## Media and Audio

* Implemented **audio drag-and-drop** support with intelligent media combination and ordering.
* Fixed audio file name URL encoding and character validation issues.
* Improved default video drag-and-drop to use `![fill]()` syntax instead of `![fit]()`.
* Added **audio icons to slide sorter** for better media visibility.

## Presentation Properties and Metadata

* Integrated **presentation properties editor** into builder window.
* Added metadata editor with save/import for presentation resources.
* Improved layout and organization of presentation properties UI.

## Rendering and Display

* Fixed **SVG filter IDs** not rendering correctly in slides.
* Made **SVG rendering aware of view distance** for better performance.
* Added **colorful_elegant style** with glow effects for elegant theme variants.

## Plugins and Extensions

* Added **Media Share plugin** for playing local media to peers.
* Added **Lowerthirds plugin** for on-screen graphics with green-screen optimization and placeholder management.
* Added **OnTime Countdown plugin** with countdown timer and integration with OnTime scheduling system (getontime.no).
* Added **InfoPanel plugin** for timers, counters, and other presenter information.
* Added **Immich plugin** for integration with Immich photo management.
* Added **Slide-labels plugin** to WordPress integration.
* Enhanced **CCLI plugin** for streaming license number support.
* Added plugin hooks for custom peer command handlers.

## Validation and Error Handling

* Added **validation API** for presentation markdown.
* Implemented **markdown validation plugin** with save-anyway option.
* Auto-validate on save with detailed slide index in error messages.
* Added checks for safe path links and SHA1 checksum validation on import.

## Slide Sorter Improvements

* Added **slide titles** to slide sorter for better organization.
* Added **slide background previews** from thumbnail cache.
* Added **audio icons** to slide sorter.
* Added **ability to select folder name** for PDF/PPTX import.

## Settings and Configuration

* Added **multiple-profile support** for managing different presentation workflows.
* Improved **confidence monitor** with separate width and height configuration.
* Disabled appearance animations in confidence monitor mode.
* Added **API server for local LLM agent access** with plugin info endpoints.
* Allow selecting folder name for PDF/PPTX import.
* Fixed settings for local API server.

## Presentation Generation and Import/Export

* Added **variable expansion syntax** with Caption variable support.
* Fixed **CCLI line formatting** with proper spacing and italicization.
* Auto-generate title slide at end of imported content.
* Fixed title slide creation logic for presentations.
* Fixed image drag-and-drop to not create folders if less than 3 images.
* Added validation for difficult filenames and special characters.
* Made export work with legacy presentation CSS.

## Window and UI Management

* **Restricted builder** to allow only one instance at a time.
* Added **extra window options** for main window and peers for better single-station management.
* Fixed bug that focused main window when adding Bible verse.
* Fixed window ownership on PDF import.
* Allow "Q" key in text input (changed button caption from "Slideshow (Default)" to just "Slideshow").

## Media Library API

* Added **media library API** for programmatic access to presentation media.
* Added **API to load media** from Virtual Bible Snapshot projects.
* Changed default API output format from JSON to YAML.

## Reveal.js Framework Enhancements (Revelation Submodule)

### Macro System

* **External macro paths support** with full documentation for macro chaining and recursion.
* **Macro recursive expansion** with support for custom sticky macros and built-in macro chaining.
* **Macro security tests** added to validate macro behavior and prevent injection vulnerabilities.
* **Imports file structure** now supports both `macros` and `media` sections, with inline definitions taking precedence over imported ones.
* Improved macro documentation in AUTHORING_REFERENCE.md and METADATA_REFERENCE.md.

### Media and Display

* **`![fill]()` magic image syntax** for full-screen media display (counterpart to existing `![fit]()` syntax).
* **`data-imagefill` attribute** for implementation-level image fill control.
* Improved **video progress bar** and **audio progress bar** with timer functionality working across different views (presenter, confidence monitor).
* **Video control improvements** keeping controls hidden when video automatically pauses.
* Fixed image fit behavior to prevent unintended stretching of fitted images.

### Validation and Documentation

* **Validation rules** for presentation markdown with comprehensive documentation.
* Added validation check documentation to AGENTS.md developer reference.

### Confidence Monitor Enhancements

* Gentle color scheme optimization for confidence monitor view.
* Transition disabled (`transition: none`) in confidence monitor mode for cleaner presenter experience.
* Enhanced notes-based headings visibility in confidence monitor.
* Selective visual element suppression based on text presence.

### Other Framework Improvements

* **Slide-labels plugin** added to showcase feature for displaying labels from notes in overview.
* Fixed Commonmark URL handling issues.
* Fixed slide height calculation in notes display mode.
* Fixed "scramble" visual glitch on overview close with fade transitions.
* Added Great Vibes font for presentation styling.
* Hardened thumbnail processing.
* Upgraded marked.js and Reveal.js to latest versions with vite integration.

## Build and Infrastructure

* Upgraded Electron and various dependencies.
* Added build scripts to fetch oldcss assets.
* Improved path handling for FFmpeg in Vite development server.
* Updated internal Revelation submodule multiple times with upstream improvements.
* More X11 on Wayland troubleshooting options.

## Bug Fixes and Refinements

* Fixed false positive character validation in audio filenames.
* Fixed special characters in image URLs in rich builder.
* Fixed drag-and-drop filename encoding for special characters (particularly %).
* Sanitized URLs containing ) character.
* Fixed relative path drag-and-drop bug.
* Fixed filter ID rendering in SVG presentations.
* Better detection of sticky macros in YAML front matter.

# REVELation Snapshots Presenter 1.0.6beta

## Main Interface Changes

* Added a **Peer Screens menu** for managing connected peer display targets.
* Moved **Peer Presenter Pairing** into the Settings screen for a more unified configuration experience.
* Improved layout of the Settings screen and made the **Apply Settings button** dynamically enabled/disabled based on unsaved changes.
* Made settings screen **tabbed** for better organization.
* Software detects Network and IP address changes seamlessly

## Plugins and Ecosystem

* Built a **richer and safer plugin ecosystem** with an updated interface for discovering plugin info.
* Improved plugin descriptions and the plugin settings interface.
* Added the **Math reveal.js plugin** for rich equation rendering and the **Appearance plugin** for slide animations and effects.
* Added a proof-of-concept **Live Captions presentation plugin** for real-time speech-to-text captions using whisper.cpp.

## Rich Builder Improvements

* Added a **table editor** to the Rich Builder.
* Implemented **2-column layout** support in the Rich Builder.
* Implemented **links** in the Rich Editor.
* Added **blockquote support** and fixed alignment of lists and editing of task lists.
* Refactored the Rich Builder into modular JS files.
* Implemented **Ctrl+Arrow key navigation** in the builder preview.

## Export

* Added a limited (proof-of-concept) **FreeShow export** functionality.
* Added hooks for export plugin features.
* General export improvements.

## WordPress Plugin

* Added many more basic features

## Media and Content

* Added **audio support to the media library** and implemented adding audio from the media library in the builder.
* Added **avif** to safe allowed file extensions.
* Polished the Adventist Hymns plugin and modularized its scraping logic.
* Added test presentation installer.

## Presentation Features

* Implemented the **:hide: feature** for slides.
* Implemented image captions with :caption:: syntax.
* Fixed bugs with paragraph and component animation and fragments.
* Added slide scroll features to settings.

## Networking and Infrastructure

* Combined the RevealRemote server into the same Vite server to reduce port usage.
* Made more explicit option to use RevealRemote.
* Built a **reverse proxy builder** tool.
* Fixed socket path resolution.
* Made pairing more resilient; fixed stale cache pairing bug.

## Localization and Documentation

* Added **default LLM docs** for LLM-assisted presentation authoring.
* Added roadmap and comparison chart.
* Improved translation switching; fixed bug where translation selection did not update Bible view.
* Added a simple credits line.

# REVELation Snapshots Presenter 1.0.4beta3

## WordPress Publishing and Web Delivery

* Added a full **WordPress publish workflow** for pairing the desktop app with a WordPress site and publishing presentations remotely.
* Introduced a companion `revelation-presentations` WordPress plugin with admin approval for pairing, presentation hosting, shortcode/template support, and server-side storage management.
* Added **incremental publish** so only changed presentation files are uploaded during updates.
* Added **shared media library sync** to mirror the desktop `_media` library to WordPress shared storage.
* Hardened pairing and publishing with RSA challenge-response verification, publish tokens, timestamp/nonce checks, and clearer HTTPS warnings.

## Builder and Authoring Workflow

* Added **Smart Paste** for turning copied song lyrics and structured text into slides more automatically, including SongSelect-oriented handling.
* Added the **Slide Sorter** plugin for drag-and-drop slide reordering, quick duplicate/delete actions, and faster deck restructuring.
* Added the experimental **Rich Builder** mode for direct rich-text editing inside the builder preview area.
* Improved builder media workflows with image/video drag-and-drop, thumbnails, smarter slide reparsing, and better handling of directives, citations, and underline formatting.
* Added a global zoom factor option and several builder layout/navigation refinements.

## Presentation Features and Plugins

* Added the **CCLI credit plugin** for license-number macros, YAML-based credits blocks, and better copyright handling in song presentations.
* Added the **Markerboard** plugin for live on-slide annotation with pen/highlighter/eraser tools, undo/clear actions, and optional peer sync.
* Added the **Slide Control** plugin for presentation navigation overlays and optional remote control from connected peers.
* Added a **Bible Reading** page and **Bible verse search** improvements in the Bible Text plugin.
* Expanded plugin coverage by shipping new default plugins including **WordPress Publish**, **Slide Sorter**, and **Rich Builder**.
* Simplified plugin bootstrapping

## Remote, Sync, and Runtime Improvements

* Added web synchronization support required by the WordPress publishing workflow.
* Improved plugin-side socket handling so remote features work more reliably across shared sessions and browser tabs.
* Improved markerboard synchronization behavior and added options for public or presenter-only control modes.
* Added configurable presenter socket endpoint support for more flexible deployment setups.

## Localization, Docs, and Maintenance

* Expanded plugin documentation for new features including WordPress Publish, Markerboard, Slide Control, and CCLI credits.
* Added more Spanish localization coverage, including plugin docs and user-facing strings.
* Updated Electron, npm dependencies, and the internal `revelation` submodule to pull in upstream fixes and improvements.

# REVELation Snapshots Presenter 1.0.2beta2

## Localization and Language Onboarding

* Added a **first-run language selection screen**.
* Expanded Spanish localization coverage across the app and added missing translations.
* Localized multiple plugins and pages, including **Bible Text**, **Virtual Bible Snapshots**, **MediaFX**, **Resources**, and plugin tab labels.
* Updated handout loading to use the appropriate language variant.
* Added plugin-localization documentation and a machine-translated Spanish documentation set.

## Bible Module and Plugin Improvements

* Delivered major improvements to the Bible module.
* Added UI enhancements in the Bible Text plugin.
* Fixed copyright reference text on the reference slide.

## Presentation and Workflow Enhancements

* Added support for storing presentation markdown in subfolders.
* Improved reliability of thumbnail refresh after presentation import.
* Added an option to navigate back in relevant UI flows.
* Added feature to enable global hotkeys for certain actions
* Added "always open screens" feature
* Added compactor plugin to reduce presentation size
* Improvements to PDF Export

## Help, Debug, and Maintenance

* Added a menu option for opening help contents.
* Added a startup flag to launch with `--enable-devtools`.
* Updated the internal Revelation submodule several times to pull in upstream fixes and features.
* Improved lower-third chroma key rendering
* Fixed some NAT-related bugs in peering (for instances running in VM)

# REVELation Snapshots Presenter 1.0.0beta1

## Peering, Pairing, and Multi-Screen

* Added **multi-master peering** and support for **virtual peers / additional screens**.
* Improved pairing reliability with race-condition fixes, clearer PIN flow, hostname/friendly instance display, and pairing event toast messages.
* Simplified peering enable/disable behavior and gated pairing UI when mDNS browse is disabled.

## Builder and Authoring Workflow

* Added **slide timing recording**, a **gradient builder**, transition markdown support, and countdown command support.
* Added context menu actions for slides (**add / delete / duplicate**) and fixed snap-back issues when adding slides/columns at the end.
* Improved markdown parsing and editing stability, including robust handling of `:note:` delimiters and better slide-break behavior.
* Added teleprompter scroll speed controls, notes mode options, variant-aware spellcheck, and font-size shortcuts in speaker notes.

## Media, Charts, and Content Features

* Integrated and expanded **reveal-chart** support, including `:table:` support, column summarization, style attributes, and animation data IDs.
* Upgraded **MediaFX** with multi-effect processing, preset gallery/load-save workflow, backend-aligned UI, and improved output resolution controls.
* Added CCLI attribution handling and license macro support.
* Added PPTX notes import and non-looping background behavior.

## Packaging, Security, and Platform Reliability

* Upgraded Electron/Electron Builder and reduced package size by removing duplicate payloads.
* Added and packaged **Poppler PDF** support for Windows with packaging fixes, plus resilient handling for system `node_modules`.
* Hardened preview and presentation-window security (reduced preload attack surface and tighter builder preview hardening).
* Improved upgrade/export stability, including complete manifest regeneration and cleaner startup/debug behavior.

## Documentation and UX Polish

* Expanded documentation for every aspect of the software including plugin READMEs.
* Added contextual help links/buttons across builder and plugin/admin workflows.
* Improved handout formatting/behavior and multiple builder UX refinements.

# REVELation Snapshots Presenter 0.2.6beta

## Slideshow Builder UI Improvements

* Added a **one-click button to launch presentations directly from the builder**, reducing friction between editing and presenting.
* Reorganized the **builder top bar**, consolidating menus and adding **external edit** and **Open Presentation** buttons
* Introduced **keyboard shortcuts** for common functions
* Improved **slide and column management UI**, including:

  * Reordering slides
  * Moving columns left/right

* Tweaked UI visuals:

  * Editor boxes are different colors to avoid confusion

* Improved Spanish translation

## Builder Architecture & Maintainability

* Refactored and documented `builder.js` for clarity and long-term maintainability.

## Presentation & Preview Behavior

* Fixed an issue where the **preview jumped back to the start unexpectedly**.
* Adjusted debounce/bounce timing and **disabled preview updates while editing notes**, improving performance and editing stability.
* Reduced default presentation size so **default text appears larger and more readable**

## Macros & Text Styling

* Added new macros:
  * `shiftleft`
  * `shiftright`
  * `lighttext`
  * `darktext`
* Added :AI: tag to show AI icon on slide

## VRBM (Media Browser) Improvements

* Reworked image insertion from VRBM, adding **attribution and AI metadata handling**.

# Media Library
 * Repaired high-bitrate loading logic
 * Added option to auto-convert high-bitrate videos to H.264 for older hardware

## Reliability & Infrastructure

* Fixed server startup behavior to **dynamically select a port if the default is already in use**, preventing launch failures.
* Updated the Revelation submodule (twice; consolidated here).


# REVELation Snapshots Presenter 0.2.4beta

### 🧱 Presentation Builder & Markdown Tools

* **New Presentation Builder (beta)**: Introduced a builder-oriented workflow with presentation properties, slide markdown tools, and builder-first defaults.
* **Markdown editing upgrades**: Added a formatting toolbar, column editing (combine/break), and a dedicated markdown column edit mode.
* **Quality-of-life fixes**: Intercepted link opens inside the builder, improved handling of speaker notes screens, and resolved layout glitches with collapsed panels.
* **Defaults for modern screens**: Tuned widescreen-friendly defaults and adjusted slide-number visibility for speaker view.

### 🖼️ Media Creation & Library Workflows

* **Bulk media add**: Added a bulk image importer plus direct wiring to the VRBM plugin for fast image ingest.
* **Media picker evolution**: Enabled selecting existing media and inserting it into slides; added tag-name customization and “None” insert type.
* **Presentation management**: Added presentation deletion and an “Open Folder” button for quick file access.

### 📄 PDF Import/Export Enhancements

* **In-app PDF export**: Export to PDF now works directly in the app.
* **PDF import feature**: Added PDF import with improved conversion flow (now outputting `.jpg`), plus better UI handling.
* **Docs update**: Added README guidance for installing `poppler` to support PDF operations.

### 🎬 MediaFX & Rendering Pipeline

* **MediaFX plugin shipped**: Added MediaFX as a default plugin with rendering UI, progress, logging, and concurrency controls.
* **FFmpeg/ffprobe improvements**: Better detection, configurable paths, new filters, and a bundled fetcher for the `effectgenerator` binary.

### 🌐 Remote Pairing, mDNS & Security

* **New peer system**: Built peer pairing infrastructure with improved UI, manual pairing by IP, and unpair support.
* **Security upgrades**: Added PIN requirements, RSA challenge validation, and localhost-only page access hardening.
* **mDNS resilience**: Cached peer discovery and enabled browsing even when publishing is disabled.

### 🎨 Themes, Thumbnails & UI Polish

* **Theme thumbnail picker**: Added a rich picker, automated thumbnail generation, and updated build steps for theme thumbnails.
* **UI polish**: Cleaned up menu items, improved settings reset behavior, and made builder UX tweaks throughout.

### 🧰 Platform, Build & Packaging

* **Dependency updates**: Upgraded Electron/Vite and refreshed internal `revelation` submodule snapshots.

# REVELation Snapshots Presenter 0.2.0

### 🔌 Plugin System Enhancements

* **Plugin Installation**: Added "Install Plugin from ZIP" menu option for easy plugin management
* **Plugin Settings UI**: Removed empty configuration boxes for plugins without settings
* **Plugin Versions**: Updated all core plugins to version 0.2.0

### 📖 Bible Text Plugin Major Update (v0.2.0a)

* **Offline Bible Support**: Added support for local Bible translations in XMLBIBLE format (.xml and .xml.gz)
* **Automatic Bible Download**: New post-install script automatically fetches default Bible translations from remote server
* **Bible Format Compatibility**: Enhanced XML parser to support multiple XMLBIBLE formats including Hebrew text with Strong's numbers
* **Configurable Options**: 
  - Added option to disable online Bible API
  - Added default translation selection (defaults to KJV.local)
  - Improved translation list with language indicators
* **Memory Optimization**: Bible data now loaded on-demand rather than kept in memory
* **Translation Management**: Bibles automatically converted from XML to JSON for faster loading

### 🎵 Hymnary Plugin (v0.1.1)

* **New Feature**: Search and import public domain hymn lyrics from Hymnary.org
* **Smart Formatting**: Automatic verse and refrain detection with proper slide breaks
* **Language Support**: Search hymns in multiple languages
* **Copy & Insert**: Copy lyrics to clipboard or insert directly into presentations
* **Attribution**: Automatic title, author, and source attribution

### 📦 Media Library Improvements

* **Batch Import**: Added ability to load multiple media files simultaneously
* **Metadata Enhancement**: Expanded metadata fields to match full library schema
* **Temporary File Cleanup**: Fixed /tmp space leak by properly deleting temporary files
* **Sticky Backgrounds**: Added support for persistent background images across slides

### 🎨 Add Media Plugin Updates

* **Enhanced Options**: Added "Sticky Background" and "Fit Image" insertion modes
* **Improved Workflow**: Simplified media picker interface
* **macOS Compatibility**: Fixed modal dialog issues on macOS
* **Better Formatting**: Improved Markdown insertion with cleaner slide breaks

### 🖼️ Virtual Bible Snapshots Plugin

* **Lightbox Preview**: Click images to preview in fullscreen lightbox before importing
* **Menu Cleanup**: Removed redundant menu entries for cleaner interface

### 🌍 Localization

* **Translation System**: New centralized translation framework with `translations.json`
* **Spanish Support**: Partial Spanish (es) localization throughout application
* **Dynamic Language Loading**: `translate.js` automatically applies translations to UI elements
* **Menu Translation**: Main menu now automatically translates based on selected language
* **Setting Interface**: Added language selector to settings with Chromium language integration

### ⚙️ Core Application Changes

* **Settings Window**: Language preference now persists and applies throughout app
* **Plugin Framework**: Plugins now default to enabled on first run (addmedia, bibletext, hymnary, virtualbiblesnapshots)
* **Version Management**: All plugin versions synchronized to 0.2.0

### 🛠️ Bug Fixes

* **Thumbnail Format**: Changed default thumbnail format from `.webp` to `.jpg` for better compatibility
* **Export Improvements**: Added background tint overlay support to exported presentations
* **Import/Export**: Updated to handle new `.thumbnail.jpg` format
* **Translation Scripts**: Offline HTML bundles now include translation support

### 📚 Resources Plugin (NEW)

* **Resource Hub**: New plugin providing curated links to:
  - Free stock photo and video sites
  - Biblical imagery resources
  - Audio and music sources
  - Markdown editor recommendations
* **Tabbed Interface**: Organized resources by category (About, Media, Editors)

### 🏗️ Developer Notes

* **Build Instructions**: Updated with Bible JSON cleanup steps for all platforms
* **Dependencies**: Added `xml2js` for Bible XML parsing
* **Revelation Framework**: Updated internal framework to latest commit (e514547)

---

# REVELation Snapshot Presenter 0.1.6


### 🌐 Localization and Translations

* Added a partial **Spanish (es)** localization across admin and settings windows.
* Implemented a new **translation system** with `translations.json` and dynamic language loading in `translate.js`.
* Added `AppContext.translate()` and menu auto-translation in the Electron main process.
* Each admin HTML file now references `translate.js` and `data-translate` attributes.
* Added localized labels and documentation for all presentation schema fields (`presentation-schema.json`).

### 🧰 Core Features and Enhancements

* **Settings Window**

  * Added language selector (`English`, `Español`).
  * Localized UI labels and confirmation dialogs.
  * Now respects Chromium language setting (`app.commandLine.appendSwitch('lang', ...)`).
* **New Presentation Window**

  * Added option to disable automatic title slide creation.
  * Improved styling and localization.
* **Media Handling**

  * Renamed default thumbnail format from `.webp` → `.jpg` for better compatibility.
  * Adjusted all export, import, and cleanup logic accordingly.
  * Thumbnail delay increased from 2s → 3s for more reliable slide rendering.

### 🎵 Hymnary Plugin (v0.1.1)

* New plugin to **import public domain hymns** directly from [Hymnary.org](https://hymnary.org).
* Supports **search by title or text**, language selection, and **Markdown lyric insertion**.
* Automatically structures verses and refrains with Markdown slides.
* Added **Copy Lyrics** button, improved UI layout, and proper title/author attribution.

### 🖼️ Add Media Plugin

* Simplified **media picker** (removed unnecessary buttons, cleaner flow).
* Added “Sticky Background” and “Fit Image” options.
* Fixed macOS modal dialog issue by removing `modal: true` flag.
* Adjusted Markdown insertion format for cleaner slide breaks.

### 📦 Export & Import Improvements

* `exportPresentation`:

  * Added **automatic inclusion of translation scripts** and JSON into offline bundles.
  * Added support for new background tint overlay (`#fixed-tint-wrapper`).
* `importPresentation`:

  * Adjusted to look for `.thumbnail.jpg` instead of `.webp`.

### 🧩 Presentation Creation and Schema

* Expanded `presentation-schema.json` to include bilingual (`en`/`es`) labels and tooltips.
* Added documentation fields for Reveal.js options.
* Integrated translation-aware form builder that dynamically switches labels and tooltips based on selected language.

### 🪶 Other Improvements

* Updated internal submodule `revelation` to latest commit (`e514547`).
* General cleanup of developer console and improved load logging.
* Consistent naming and spacing fixes across plugins.

***

# REVELation Snapshot Presenter 0.1.4a

* Fixed bugs including one preventing adventisthymns plugin from working in packaged env

# REVELation Snapshot Presenter 0.1.4

## Highlights
* Added an in-app plugin manager that lets you enable, disable, and configure packaged or user-installed plugins while exposing them to the renderer and browser-facing sidebar UI.【F:lib/pluginDirector.js†L2-L168】【F:http_admin/settings.html†L82-L136】【F:http_admin/settings.js†L140-L177】【F:http_admin/sidebar.js†L14-L83】
* Expanded the plugin catalog with Adventist Hymns fetching, a revamped Virtual Bible Snapshots experience, reworked Add Media tooling, Bible Text translation support, and packaged highlight.js themes.【F:plugins/adventisthymns/plugin.js†L1-L139】【F:plugins/virtualbiblesnapshots/plugin.js†L1-L194】【F:plugins/virtualbiblesnapshots/search.html†L1-L98】【F:plugins/addmedia/plugin.js†L1-L144】【F:plugins/addmedia/add-media.js†L1-L74】【F:plugins/addmedia/media-picker.js†L1-L55】【F:plugins/bibletext/plugin.js†L1-L205】【F:scripts/copy-plugins.js†L1-L41】【F:plugins/highlight/plugin.js†L1-L31】【F:plugins/highlight/client.js†L1-L23】
* Streamlined media workflows with hashed storage, metadata capture, usage tracking, deletion, and high-bitrate variants, plus richer admin tools for managing assets.【F:lib/mediaLibrary.js†L1-L226】【F:lib/mediaUsageScanner.js†L1-L77】【F:http_admin/add-media.html†L1-L87】
* Delivered new import/export paths including offline ZIP bundles with media, slide image export, and safer presentation ZIP import cleanup.【F:lib/exportPresentation.js†L1-L210】【F:lib/exportWindow.js†L1-L104】【F:http_admin/export.html†L1-L43】【F:http_admin/export.js†L1-L62】【F:lib/importPresentation.js†L1-L156】
* Improved packaging and deployment by bundling static ffmpeg binaries, adding cross-platform build targets, defaulting to the documents folder, and mirroring resources to writable locations when packaged.【F:package.json†L1-L92】【F:lib/configManager.js†L1-L84】【F:main.js†L200-L301】

## Plugin ecosystem
* `pluginDirector` now resolves plugin folders for both development and packaged builds, exposes plugin metadata/config templates to renderers, writes a browser-readable index, and reloads plugins with preserved configuration defaults; preload bridges the new `getPluginList` and `pluginTrigger` APIs.【F:lib/pluginDirector.js†L2-L168】【F:preload.js†L28-L58】
* Settings gained a “Plugin Manager” section that toggles plugins, edits config fields, and persists the draft back through IPC, while the sidebar dynamically lists plugin-provided buttons ordered by priority.【F:http_admin/settings.html†L82-L136】【F:http_admin/settings.js†L140-L177】【F:http_admin/sidebar.js†L14-L83】
* The highlight integration now bundles the reveal.js highlight plugin and all highlight.js themes during `npm install`, allowing users to pick a stylesheet per presentation via plugin configuration.【F:scripts/copy-plugins.js†L1-L41】【F:plugins/highlight/plugin.js†L1-L31】【F:plugins/highlight/client.js†L1-L23】
* New Adventist Hymns plugin scrapes hymn slides, converts them to markdown, and can append them directly to a presentation file.【F:plugins/adventisthymns/plugin.js†L1-L139】
* Virtual Bible Snapshots adds menu entries, configurable API endpoints, multiple insertion modes (remote, inline, media library), and respects high-bitrate downloads with YAML media tagging.【F:plugins/virtualbiblesnapshots/plugin.js†L1-L194】【F:plugins/virtualbiblesnapshots/search.html†L1-L98】
* The Add Media plugin now offers dialogs for manual selection, scanning missing assets, and an electron-powered media picker that feeds YAML metadata into front matter via the plugin trigger API.【F:plugins/addmedia/plugin.js†L1-L211】【F:plugins/addmedia/add-media.js†L1-L74】【F:plugins/addmedia/media-picker.js†L1-L55】
* The Bible Text plugin can fetch translations from bible-api.com, prioritise KJV/ESV, call the ESV API when a key is provided, and insert formatted markdown with cite tags and copyright notices.【F:plugins/bibletext/plugin.js†L1-L205】

## Media management
* Media ingestion hashes files into a shared `_media` directory, records metadata/thumbnail sidecars, links optional high-bitrate variants, and falls back to ffmpeg when sharp fails while supporting deletion and usage scans.【F:lib/mediaLibrary.js†L1-L226】【F:lib/mediaUsageScanner.js†L1-L77】
* The Add Media admin form captures license, attribution, and source URLs before invoking the hashing pipeline so web downloads and metadata travel together.【F:http_admin/add-media.html†L1-L87】

## Presentation import & export
* Exporting a presentation now builds offline HTML per markdown file, copies Reveal resources, optionally packages referenced media (including large variants), and zips everything for distribution.【F:lib/exportPresentation.js†L1-L210】
* A dedicated export window provides ZIP, PDF, and JPEG image workflows, including headless slide capture with delay/size controls and thumbnail-only mode.【F:lib/exportWindow.js†L1-L104】【F:http_admin/export.html†L1-L43】【F:http_admin/export.js†L1-L62】
* Importing a REVELation ZIP cleans existing folders, extracts content, moves embedded media into the shared library, and prunes generated HTML and `_resources` artifacts.【F:lib/importPresentation.js†L1-L156】

## UI and administration
* Admin pages share a fixed sidebar that links presentations, the media library, settings, and plugin-specific tabs, highlights the current section, and surfaces the active presentation summary with clear/reset controls.【F:http_admin/sidebar.css†L1-L58】【F:http_admin/sidebar.js†L4-L137】
* Settings expose networking, Reveal Remote, FFmpeg path, plugin toggles, and plugin-specific fields, persisting them via the preload IPC surface.【F:http_admin/settings.html†L88-L136】【F:http_admin/settings.js†L151-L169】【F:preload.js†L28-L58】
* The main menu adds shortcuts for importing REVELation ZIPs, opening the plugins folder, and debugging (copy URL, open DevTools, log management).【F:lib/mainMenu.js†L10-L135】

## Packaging & deployment
* Electron Builder configuration now copies the `revelation`, `plugins`, `http_admin`, and bundled `ffmpeg-static` assets into packaged builds with platform-specific targets including Linux deb/rpm.【F:package.json†L10-L92】
* On startup the app mirrors bundled resources into the user data directory when the system install path is read-only and keeps them in sync on version changes without overwriting user-added plugins.【F:main.js†L240-L299】
* Default configuration picks a `REVELation Presentations` folder inside the user’s Documents directory, initialises it if missing, and preserves plugin configuration data in `config.json`.【F:lib/configManager.js†L12-L84】
* Server management launches Vite with presentation/plugin overrides, optionally hosts the Reveal Remote server for network mode, and guards against port conflicts while updating the resolved host address.【F:lib/serverManager.js†L1-L200】
