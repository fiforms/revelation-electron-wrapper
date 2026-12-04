# Presentation Builder Reference

> **For slide content and markdown syntax** see the full **[REVELation Authoring Reference](revelation/doc/AUTHORING_REFERENCE.md)** — open it from the Help button or from the Docs panel inside the app.

---

### Table of Contents

* [Inserting Media](#builder-media)
* [Keyboard Shortcuts](#builder-shortcuts)
  * [Presentation Actions](#builder-shortcuts-presentation)
  * [Slide Navigation](#builder-shortcuts-nav)
  * [Slide Editing](#builder-shortcuts-editing)
  * [Content Creators](#builder-shortcuts-plugins)
  * [Slide Sorter](#builder-shortcuts-sorter)

---

<a id="builder-media"></a>

## Inserting Media

The 🖼️ button (above the slide markdown, and in the Top Matter panel) opens **Insert Media** inside the builder. **Add Content → Images and Media…** and the rich editor's **Insert → Image…** open it too.

1. Under **Insert as**, choose how the media is placed: image, fit to slide, background, background video without looping, sticky background (stays for the following slides), or audio played once or looped.
2. Choose a source:
   - **From this computer**: copies an image, video or audio file into the presentation folder.
   - **Media library**: media shared between your presentations. Click an item, then give it a short name; it is added to the front matter under `media:` and the slide refers to it as `media:<name>`. You can also only add the name, without inserting it.
   - Sources from plugins, such as **Virtual Bible Snapshots**, open their own window.
3. Or add new slides after the selected one:
   - **Several images**: one slide per image. More than three images go into a new `image_import_NN` folder.
   - **PDF or PowerPoint**: one slide per page, rendered as an image, with the speaker notes of a PowerPoint file. Needs Poppler, and LibreOffice for PowerPoint and Keynote files (see [doc/dev/README-PDF.md](dev/README-PDF.md)). The pages go into a `pdf_import_NN` folder. **Add Content → Import PDF or PowerPoint…** opens the same window.
   - **Unused files in this presentation**: a slide for each image or video in the presentation folder that no slide uses yet.

You can also drag image, video and audio files onto the builder. Images are added as `![fit]` slides and videos as `![fill]` slides after the selected slide; audio goes into the selected slide as `:audio:play:`.

Accepted files: images `jpg`, `jpeg`, `png`, `webp`, `gif`, `bmp`, `avif`; video `mp4`, `webm`, `mov`, `m4v`, `ogv`, `mkv`; audio `mp3`, `ogg`, `wav`, `m4a`, `aac`, `opus`, `flac` (and audio-only `webm` from the file picker). Audio file names cannot contain `:`.

---

<a id="builder-shortcuts"></a>

## Keyboard Shortcuts

<a id="builder-shortcuts-presentation"></a>

### Presentation Actions

| Key | Action |
|-----|--------|
| `Ctrl+S` | Save the current presentation |
| `F5` | Show full presentation (presentation must be saved first) |
| `Shift+F5` | Show presentation starting from the currently selected slide |
| `Ctrl+E` | Toggle the editor between **Visual** and **Markdown** views (the Visual / Markdown / Split switch in the header) |

---

<a id="builder-shortcuts-nav"></a>

### Slide Navigation

These shortcuts move the active selection in the slide list. The **Ctrl** variants work everywhere including while editing text; the plain arrow keys work only when no text field is focused.

| Key | Action |
|-----|--------|
| `ArrowLeft` / `ArrowRight` | Previous / next column |
| `ArrowUp` / `ArrowDown` | Previous / next slide in the current column |
| `Ctrl+ArrowLeft` / `Ctrl+ArrowRight` | Previous / next column |
| `Ctrl+ArrowUp` / `Ctrl+ArrowDown` | Previous / next slide in the current column |
| `Ctrl+PageUp` | Jump to the first slide in the current column |
| `Ctrl+PageDown` | Jump to the last slide in the current column |
| `Ctrl+Home` | Jump to the very first slide (column 1, slide 1) |
| `Ctrl+End` | Jump to the very last slide (last column, last slide) |

---

<a id="builder-shortcuts-editing"></a>

### Slide Editing

| Key | Action |
|-----|--------|
| `Ctrl+M` | Add a new slide after the current slide |
| `Ctrl+D` | Duplicate the current slide |
| `Ctrl+H` | Hide or Unhide the current slide |
| `Ctrl+L` | Create a New Column |
| `Ctrl+Enter` | Break the current slide at the cursor position (split into two slides) |
| `Shift+Enter` | Insert a markdown line break (`\`) |

---

<a id="builder-shortcuts-plugins"></a>

### Content Creators (Plugin Shortcuts)

These shortcuts open content-insertion panels. They are only available when the corresponding plugin is enabled.

| Key | Action |
|-----|--------|
| `Ctrl+T` | Open the Bible Text creator |
| `Ctrl+R` | Open the Hymnary song search |
| `Ctrl+W` | Open the Adventist Hymns search |

---

<a id="builder-shortcuts-sorter"></a>

### Slide Sorter

The Slide Sorter is a full-screen drag-and-drop view for reordering slides across columns.

| Key | Context | Action |
|-----|---------|--------|
| `Escape` | Builder (Slide Sorter closed) | Open the Slide Sorter |
| `Escape` | Slide Sorter | Close the Slide Sorter and return to the builder |
| `ArrowLeft` / `ArrowRight` | Slide Sorter | Previous / next column |
| `ArrowUp` / `ArrowDown` | Slide Sorter | Previous / next slide in the current column |
| `Home` | Slide Sorter | Jump to the first slide (column 1, slide 1) |
| `End` | Slide Sorter | Jump to the last slide (last column, last slide) |
| `PageUp` | Slide Sorter | Jump to the first slide in the current column |
| `PageDown` | Slide Sorter | Jump to the last slide in the current column |


