# Snapshot Builder GUI Reference

---

### Table of Contents

* [Overview](#gui-overview)
* [Main Screens](#gui-main-screens)
* [Presentation List and Actions](#gui-presentation-list)
* [Builder and Editing Tools](#gui-builder)
* [Language Variants](#gui-language-variants)
* [Media Library and Import](#gui-media-library)
* [Plugins in the GUI](#gui-plugins)
* [Handout and PDF Workflows](#gui-handout-pdf)
* [Export Workflows](#gui-export)
* [Settings and Networking](#gui-settings-network)
* [API Reference](#api-reference)
* [Debug and Recovery Tools](#gui-debug-recovery)
* [Common Gotchas](#gui-gotchas)
* [Recommended Workflow](#gui-workflow)

---

<a id="gui-overview"></a>

## Overview

This guide covers the desktop GUI experience in `revelation-electron-wrapper`.

Use this document when you want practical, app-level guidance. For markdown syntax and framework internals, use the REVELation framework docs.

---

<a id="gui-main-screens"></a>

## Main Screens

Primary GUI areas include:

- **Presentation List**: browse, open, and manage presentations.
- **Media Library**: manage shared media in `_media`.
- **Presentation Builder**: visual editing and insertion tools.
- **Settings**: app, plugin, media, and network configuration.
- **Handout View**: print-friendly presentation rendering.

---

<a id="gui-presentation-list"></a>

## Presentation List and Actions

From the presentation list you can typically:

- Create a new presentation
- Open/present a presentation
- Open handout view
- Open builder/editor
- Show presentation folder
- Export artifacts (PDF/images/offline package)
- Delete presentation variants or full presentation folders

---

<a id="gui-opening-revel-files"></a>

## Opening `.revel` Files

Double-clicking a `.revel` file (the native REVELation export format; it is a ZIP inside, and older `.zip` exports still import) opens it in the app. You can also use **Presentation → Open Presentation**. The installer registers the `.revel` extension on Windows, Linux (deb/rpm) and macOS; on uninstall the association is removed.

The file is extracted to a temporary, read-only copy and shown in a lightbox over the presentation list. From there you can start the slideshow, open the handout view, export it (for example to PDF or PowerPoint) without importing it, or view it in the Builder, which is read-only. **Import to Library** (in the lightbox or the Builder banner) moves it into your library as a normal, editable presentation.

After importing, changes are saved only in your local presentation library, not back to the original `.revel` file. Export the presentation again to update the file. Closing the lightbox without importing deletes the temporary copy.

For the file layout and MIME type see the [`.revel` format specification](dev/REVEL_FORMAT.md); for how the app opens, imports and registers the files see the [implementation notes](dev/REVEL_IMPLEMENTATION.md).

---

<a id="gui-builder"></a>

## Builder and Editing Tools

The builder is focused on fast authoring workflows:

- Slide/column navigation and structure tools
- Insert content from menus (notes, tables, media, plugin templates)
- Metadata and presentation property editing
- Variant-aware editing support
- Preview and presentation launch shortcuts

Builder insert actions are plugin-extensible, so installed plugins can add custom content creators.

---

<a id="gui-language-variants"></a>

## Language Variants

REVELation supports translated presentation variants that stay linked to a master markdown file.

Quick workflow:

1. Build your master language presentation in Builder.
2. In Builder, open `Variants ▾` and choose `Add Variant…`.
3. Enter a language code (for example `es`) to create a linked hidden variant file.
4. Translate slide content in the variant file.
5. Use peer devices or `Additional Screens (Virtual Peers)` with language settings, then press `Z` while presenting to send the deck to peers.

For full details and YAML syntax, see [revelation/doc/VARIANTS_REFERENCE.md](../revelation/doc/VARIANTS_REFERENCE.md).

---

<a id="gui-media-library"></a>

## Media Library and Import

Media Library helps you:

- Import media files into shared `_media`
- Generate and store metadata sidecars
- Preview media and inspect attribution/origin details
- Delete or manage existing media assets
- Reuse the same media across many presentations

The builder's **Insert Media** lightbox adds media to slides, including PDF and PowerPoint pages (see [Inserting Media](BUILDER_REFERENCE.md#builder-media)).

For PDF import setup details, see [doc/dev/README-PDF.md](dev/README-PDF.md).

---

<a id="gui-plugins"></a>

## Plugins in the GUI

Plugin integration points in the GUI include:

- Plugin pages in the sidebar/menu
- Builder insert actions
- Dialog-based tools (search/import/effects)
- Plugin settings and config in app settings

You can open the plugins folder from the Plugins menu and install additional plugin packages (where supported).

---

<a id="gui-handout-pdf"></a>

## Handout and PDF Workflows

Handout mode provides a print-friendly presentation output with optional controls:

- Show/hide notes
- Show/hide images
- Show/hide attributions
- Slide number link behavior

---

Typical PDF flow:

1. Open handout view.
2. Set desired display toggles.
3. Use print/save-to-PDF.

---

<a id="gui-export"></a>

## Export Workflows

Common export paths from the GUI:

- PDF export
- Slide image export
- Offline/export package workflows

Availability depends on presentation state, plugin support, and local environment/tooling.

---

<a id="gui-settings-network"></a>

## Settings and Networking

Settings include:

- Presentation and media preferences
- Plugin config values
- Localization/language options
- Network mode and remote presentation settings
- Peer presenter pairing/discovery options

In network mode, additional behavior (discovery, remote control, peer command routing) is enabled.

For a field-by-field settings reference, see [doc/SETTINGS.md](SETTINGS.md).

---

<a id="api-reference"></a>

## API Reference

The REVELation Snapshot Builder contains an optional API server to call many common actions
from other programs (including AI Agents, Automation software, StreamDeck etc). You must
enable the API server under the "Networking" tab in settings. All access to the API
server must be from localhost, and requires the "Server Access Key" that is generated
and displayed on this same Network tab. (This is the API Key).

Full API Reference is here: [API_REFERENCE.md](API_REFERENCE.md)


---

<a id="gui-debug-recovery"></a>

## Debug and Recovery Tools

Useful built-in maintenance actions:

- Open debug log
- Clear/reset debug log
- Regenerate documentation presentation
- Regenerate theme thumbnails
- Reset all settings and plugins

For reset/uninstall/log-path details, see [doc/TROUBLESHOOTING.md](TROUBLESHOOTING.md).

---

<a id="gui-gotchas"></a>

## Common Gotchas

- **Wayland display issues**: on some Linux setups, launching with X11 backend is more stable.
- **Missing plugin behavior**: verify plugin is installed/enabled and its settings are complete.
- **Media not resolving**: confirm files exist in `_media` and aliases/paths match markdown/front matter.
- **Export differences**: handout/print/offline outputs may differ from live reveal behavior depending on plugin/runtime constraints.
- **Unexpected reset impact**: reset removes local overrides/settings; back up critical local data first.

Troubleshooting guide: [doc/TROUBLESHOOTING.md](TROUBLESHOOTING.md).

---

<a id="gui-workflow"></a>

## Recommended Workflow

1. Create/open a presentation from the list.
2. Import media into `_media` first.
3. Build slides and metadata in builder.
4. Preview in presentation mode.
5. Validate handout/PDF output.
6. Export/share as needed.
