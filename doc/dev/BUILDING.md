# Building REVELation Snapshot Presenter

## Prerequisites

- **Node.js** 22.12+ and npm (required by Electron 44; the macOS CI workflow uses Node 20 for installs, which is below this)
- **Git** (with submodule support)
- **Python** (for native module compilation)
- Platform-specific build tools (see platform sections below)

---

## Initial Setup

### 1. Clone the Repository with Submodules

```bash
git clone --recurse-submodules https://github.com/fiforms/revelation-electron-wrapper.git
cd revelation-electron-wrapper
```

If you already cloned without submodules, initialize them:

```bash
git submodule update --init --recursive
```

---

### 2. Install Dependencies

Standard installation:

```bash
npm install
```

This will (via `scripts/preinstall.js` and `scripts/postinstall.js`):
- Run `npm install --omit=dev` and `npm run build` inside the `revelation/` submodule
- Install all npm packages
- Download remote assets (Bibles, ffmpeg on macOS/Windows only, effectgenerator, theme thumbnails, oldcss, mediafx gallery)
- Download WordPress plugin PHP dependencies from GitHub

Plugin bundles (highlight, mathjax, revealchart, appearance) are *not* copied at install time; `npm run build` does that.

---

## Remote Assets and Offline Installation

The project downloads several pre-built resources during `npm install`:

---

### Assets from www.pastordaniel.net

- **Bibles** — Bible translation XML files
  - Alternatively, download translations from https://sourceforge.net/projects/zefania-sharp/files/Bibles/ or another XMLBIBLE source
  - Place the extracted XML files in `plugins/bibletext/bibles`
- **effectgenerator** — Native binary for effect generation
  - Alternatively, download the latest release from https://github.com/fiforms/effectgenerator
  - Place `effectgenerator` or `effectgenerator.exe` binary for your platform in `bin/`
- **Theme thumbnails** — Preview images for available themes
  - Stored in source folder: `revelation/css/theme-thumbnails/`
  - Copied into dist during build (survives rebuilds)
  - Alternatively, generate by launching the application and choosing "Help → Debug → Generate Theme Thumbnails" (saves to source folder)
- **oldcss** — Legacy CSS assets
  - Safe to ignore if full backwards compatibility is not a priority
  - Alternatively, extract from a previous release
- **mediafx gallery** — MediaFX effect preview videos
  - Alternatively, generate by running `./generate_gallery.sh` inside `plugins/mediafx/gallery/` (Linux/Mac only)

---

### PHP Libraries from GitHub

- **WordPress plugin dependencies** — Composer libraries for the WordPress plugin
  - Downloaded from GitHub releases (league/commonmark, symfony components, nette utilities, etc.)
  - Extracted into `WordPress/revelation-presentations/vendor/`
  - **Download**: `npm run fetch-wordpress-libs` — Downloads only the GitHub PHP dependencies for the WordPress plugin

---

### Skipping Downloads During Install

If you want to install dependencies manually or www.pastordaniel.net is unreachable

```bash
SKIP_BLOBS=true npm install
```

This will complete the installation without downloading any remote resources (both www.pastordaniel.net assets and GitHub-hosted WordPress libraries).

---

### Downloading Assets Later

If you skipped downloads and want to fetch them later:

- `npm run fetch-blobs` — Downloads the KJV Bible (others: `node plugins/bibletext/fetch-bibles.js --all`), ffmpeg (macOS/Windows only), effectgenerator, theme thumbnails, oldcss, the mediafx gallery and the WordPress PHP libraries (the same list `npm install` runs)

If specific downloads fail, the process continues with others (they are non-critical for development).

### How Caching Works

Theme thumbnails are cached in the **source folder** (`revelation/css/theme-thumbnails/`) rather than the build output folder (`revelation/dist/css/theme-thumbnails/`). During `npm run build`:

1. The Revelation build process rebuilds `revelation/dist` from scratch
2. Theme thumbnails are fetched (or checked) in the source folder
3. They are then copied from source to dist

This approach ensures:
- Files are only downloaded once and cached persistently
- Rebuilds don't require re-downloading from the network
- The generate script naturally writes to the source folder for consistency

---

## Building on macOS

Before building, make sure you have Homebrew, Node.js and Git installed. From a terminal:

```shell
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"

# Make sure it's available
brew --version

# Install Node:
brew install node

# Verify:
node -v
npm -v

# Install Git
brew install git

# Verify
git --version
```

---

### Building the Application (Apple Silicon)

```shell
git clone --recurse-submodules https://github.com/fiforms/revelation-electron-wrapper.git
cd revelation-electron-wrapper

npm install

# Testing the app
npm start

# Optional: build the PopplerPDF plugin for this Mac (see plugins/popplerpdf/README.md)
npm run build-popplerpdf-mac

npm run dist-mac
```

`dist-mac` also writes `dist/PopplerPDF.Plugin.<ver>.for.REVELation.macOS-<arch>.zip`
when a Poppler payload was built first.

### Building on macOS (Intel, cross compiling from arm64)

- Install Rosetta
- Set the Terminal app to open using Rosetta
- Follow build instructions above in a fresh directory

---

## Building on Windows

First install [Git](https://gitforwindows.org/) and [Node](https://nodejs.org/en/download)

Open a PowerShell window

```shell
git clone --recurse-submodules https://github.com/fiforms/revelation-electron-wrapper.git
cd revelation-electron-wrapper
npm install

# Testing the app
npm start

# Build Poppler Plugin
npm run build-popplerpdf-win
npm run dist-popplerpdf

# Building Package
npm run dist-win
```

---

## Building on Linux

Setup environment (Ubuntu):

```shell
sudo apt install git npm libnspr4 libnss3 ffmpeg
sudo npm install -g node@latest
sudo npm install -g npm@latest
```

Build:

```shell
git clone --recurse-submodules https://github.com/fiforms/revelation-electron-wrapper.git
cd revelation-electron-wrapper
npm install
npm start
npm run dist-linux
```

---

## Publishing a Release (auto-update files)

The app checks GitHub's latest release weekly (`lib/updateChecker.js`). On packaged Windows (NSIS) and Linux (`.deb`/`.rpm`) builds the dialog offers **Update Now**, which downloads and installs the new version through `electron-updater` (`lib/updateInstaller.js`). macOS builds are ad-hoc signed, which the macOS updater can't use, so they keep the **Download** button that opens the release page.

`build.publish` in `package.json` makes electron-builder write `resources/app-update.yml` into each build and update metadata into `dist/`. **Upload these to the GitHub release next to the installers**, or Update Now reports that the release has no update files:

- Windows: `latest.yml` and `<installer>.exe.blockmap`
- Linux: `latest-linux.yml` (and `latest-linux-arm64.yml` for arm64 builds)
- macOS: nothing extra while macOS uses the Download fallback

Also:

- Tag releases `vX.Y.Z`, matching `version` in `package.json`, and **publish** the release. Drafts and prereleases aren't served as "latest".
- `npm run dist-<platform>` never uploads anything (`scripts/package.js` adds `--publish never`), so uploading each platform's files by hand works. To upload automatically, run e.g. `npm run dist-win -- --publish always` with a `GH_TOKEN`; it uploads to a draft release for that version.
- Installs from before 1.0.18 have no installer support and must update by hand once.
- Turning on macOS later needs a Developer ID certificate and notarization, a `zip` target next to `dmg`, and a single `latest-mac.yml` covering both architectures (the two CI jobs in `build-macos.yml` would otherwise each write their own). Then remove the `darwin` exception in `getAutoUpdateSupport()`.

---

## File Association for `.revel` Files

The installers register the `.revel` extension (MIME type `application/vnd.revelation.presentation+zip`). The configuration is in the `build` section of `package.json`:

- `fileAssociations` registers the extension for NSIS (Windows), deb/rpm (Linux) and macOS.
- `mac.extendInfo` adds the macOS `UTExportedTypeDeclarations` entry (`com.revelation.snapshot.presentation`).
- Icons are in `build-resources/`: `file-icon.ico` (Windows), `file-icon.icns` (macOS) and `file-icon.png` (1024px master). electron-builder falls back to the application icon if the platform file is missing. electron-builder cannot set a file icon on Linux, so the app installs one per user at startup (see [REVEL_IMPLEMENTATION.md](REVEL_IMPLEMENTATION.md#linux-file-icon)); `file-icon.png` is shipped as an extra resource for that.

AppImage builds have no install step and do not register the extension. The `build-macos.yml` workflow needs no changes; both jobs pick up the configuration from `package.json`.

To check a build: install it, double-click a `.revel` file, and confirm it opens in the lightbox; uninstall and confirm the association is gone. See [REVEL_IMPLEMENTATION.md](REVEL_IMPLEMENTATION.md#os-registration) for the registration details and [REVEL_FORMAT.md](REVEL_FORMAT.md) for the file format.

---

## Development

### Running in Dev Mode

```bash
npm run dev
```

Starts the Electron app with hot-reload for theme development.

---

### Building Assets Only

```bash
npm run build
```

Runs, in order: the `revelation/` build, `revelation/scripts/fetch-oldcss.js`, `fetch-theme-thumbnails.js`
(both skip if already present), `copy-theme-thumbnails.js`, `copy-plugins.js`,
`build-offline-plugins.js`, `wp:sync-runtime` and `wp:package`. The last two copy runtime
assets into `WordPress/revelation-presentations/` and write
`WordPress/build/revelation-presentations-wordpress-plugin-<version>.zip`
(both locations are gitignored). It does not download Bibles or other blobs.

---

### Packaging pipeline (`npm run dist-<platform>`)

`dist-win`, `dist-linux`, `dist-mac` and `dist-mac-intel` run `npm run build`, then
`node scripts/package.js --<platform>`, which:

1. `prepackage.js` prunes the tree: strips non-distribution plugins, copies the WordPress plugin zip into `dist/`, stashes `revelation/presentations_*`, Bible `.json` files, dev-only `revelation/node_modules` packages and `plugins/popplerpdf` (zipped to `dist/PopplerPDF.Plugin.*.zip` first if a Poppler payload exists).
2. Runs `electron-builder` (config is the `build` section of `package.json`; installers land in `dist/`).
3. Restores everything from `.package-stash/` (also on Ctrl+C). If a run was killed, the next run restores automatically, or run `node scripts/package-stash.js`.

### Building Offline Plugins

```bash
npm run build:offline-plugins
```

---

## Troubleshooting

### "Revelation submodule not found"

Ensure submodules are initialized:

```bash
git submodule update --init --recursive
npm install
```

### Missing Blobs

If some resources fail to download during install:

1. Try downloading again: `npm run fetch-blobs`
2. Specific resources may fail silently; the app may work without them but with reduced functionality

### Native Module Compilation Issues

If you see errors building native modules, ensure you have platform-specific build tools installed:

- **macOS**: Xcode Command Line Tools (`xcode-select --install`)
- **Windows**: Visual Studio Build Tools for C++
- **Linux**: `build-essential` and other dev tools

---

## Project Structure

- `revelation/` — REVELation core framework submodule (Reveal.js; its browser modules, offline bundle and theme CSS are built with esbuild and sass)
- `plugins/` — Plugin modules (BibleText, MediaFX, etc.)
- `WordPress/` — WordPress plugin source
- `scripts/` — Build and utility scripts
- `gnome-extension/`, `kwin-script/` — Wayland window-placement helpers used by `lib/gnomeWindowHelper.js` and `lib/kwinWindowHelper.js`
- `http_admin/` — Server administration interface

See [AGENTS.md](../../AGENTS.md) for detailed architecture documentation.
