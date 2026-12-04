# Wrapper Plugin Development

---

## Table of Contents
* [Overview](#dev-plugins-overview)
* [Packaging and Manifest](#dev-plugins-packaging)
* [Plugin Bootstrap](#dev-plugins-bootstrap)
* [Sidebar Buttons](#dev-plugins-sidebar-buttons)
* [Builder Menu Hooks](#dev-plugins-builder-hooks)
* [Offline Export Hooks](#dev-plugins-offline-hooks)
* [Plugin UI Localization](#dev-plugins-i18n)
* [Plugin-Specific References](#dev-plugins-specific)

---

<a id="dev-plugins-overview"></a>

## Overview

This file documents plugin hooks used by the Electron wrapper builder/export pipeline.

---

<a id="dev-plugins-packaging"></a>

## Packaging and Manifest

Plugin ZIP installs are strict. The ZIP filename is ignored for plugin identity.

Required ZIP layout:
- `plugin-manifest.json` at ZIP root
- `plugin.js` at ZIP root
- any other plugin assets/folders at ZIP root (for example `client.js`, `index.html`, `locales/`)

Required `plugin-manifest.json` fields:
- `id`: canonical plugin id used as install folder name and runtime plugin key (regex: `^[a-z0-9][a-z0-9_-]*$`)
- `plugin_version`: plugin version string. This is the only place the version is declared — do not add `version` to `plugin.js`; the loader sets `plugin.version` from the manifest at startup.
- `min_revelation_version`: minimum REVELation version string

---

Optional fields surfaced in the Settings UI:
- `title`, `description`, `author`, `webpage`
- `collaboration` (boolean) — **set this to `true` if your plugin lets viewers
  act on the shared slide space rather than only watch it.** Any plugin that
  accepts `presenter-plugin:event` messages from other participants and changes
  what is displayed belongs in this category. Settings shows a badge on the
  plugin, a panel describing what viewers can do, and a standing banner while
  any such plugin is enabled.
- `collaboration_detail` (string) — one short paragraph, in plain language,
  naming the specific abilities a viewer gains. Write it for the person
  deciding whether to enable the plugin, not for a developer. If only part of
  a feature set is collaborative, prefer splitting that part into its own
  plugin so the rest can be used without opting into collaboration (see
  `bibletext` / `bibletext-live`: passage search/insert has no collaboration
  flag, and the live-verse push lives in the separate `bibletext-live`
  plugin, which does).

---

**Translating manifest strings.** `title`, `description` and
`collaboration_detail` are shown in Settings and are translated from **your
plugin's own** `locales/translations.json`, not the app-wide file — plugin text
stays in the plugin folder. Write the manifest in English and use that English
text as the lookup key, the same convention as the rest of the project:

```json
// plugins/<id>/locales/translations.json
{
  "es": {
    "Slide Control": "Control de Diapositivas",
    "Allow any connected participant to control slides.": "Permitir que cualquier participante conectado controle las diapositivas.",
    "Any viewer holding the presentation link can drive the deck…": "Cualquier espectador que tenga el enlace…"
  }
}
```

---

A missing file, locale or key falls back to the English text in the manifest,
so translations are optional and can be added later. This is the same file your
client JS registers via `window.translationsources`; manifest strings are read
from it by the main process, so no registration is needed for these.

> **Why this matters.** Holding the room id *is* the permission on the
> presenter-plugins channel — there is no read-only participant and no way to
> eject one. Declaring `collaboration` is how a user finds that out before
> sharing a link rather than afterwards. See the collaboration carve-out in
> `revelation/doc/SECURITY.md` for
> the trust model these flags describe.

---

Installer behavior:
- installs to `plugins/<id>` (never derived from ZIP filename)
- rejects ZIPs without a valid root manifest
- rejects ZIPs without root `plugin.js`
- rejects install when `min_revelation_version` is **higher** than the running app version (`lib/pluginDirector.js`, `compareVersions(minRevelationVersion, currentAppVersion) > 0`)

Example manifest:

```json
{
  "id": "bibletext",
  "plugin_version": "0.2.8",
  "min_revelation_version": "1.0.1beta"
}
```

---

<a id="dev-plugins-bootstrap"></a>

## Plugin Bootstrap and Loader Contract

`lib/pluginDirector.js` is the loader. At startup it `require`s `plugins/<name>/plugin.js`
for every name in `config.plugins`, sets `plugin.version` from `plugin-manifest.json`,
sorts by `priority` (default 100, ascending) and calls `register(AppContext)`.

**Which plugins are enabled on first run** is decided by the hard-coded `defaultPlugins`
array in `lib/configManager.js`. A plugin installed later must be enabled by the user.

> There is no `defaultEnabled` field: to make a plugin default-on, add its id to `defaultPlugins`.

---

Fields the loader and the rest of the wrapper do read on `plugin.js`:

| Field | Consumed by | Purpose |
|-------|-------------|---------|
| `priority` | pluginDirector | Registration order and client load order (lower first) |
| `register(AppContext)` | pluginDirector | Main-process setup: menu items, windows, listeners |
| `configTemplate[]` | Settings UI, pluginDirector | Settings fields (`type`, `default`; dropdowns use `ui: 'dropdown'` + `dropdownsrc`; `secret: true` for credentials) |
| `privateConfigKeys` | pluginConfigView | Config keys that are credentials but have no `configTemplate` field |
| `api{}` | IPC `plugin-trigger` | Main-process methods callable from admin/builder renderers. Called as `api[name](event, data)` — `this` is the `api` object, not the plugin |
| `presentationApi{}` | IPC `presentation-plugin-trigger` | Same, but callable from *presentation* windows (preload_presentation.js). Used by `captions` and `widgets` |
| `api-server.js` (separate file) | `lib/apiServer.js` | Registers HTTP routes on the local control API. Exports `register(routes, callPlugin, AppContext)`. See [API_REFERENCE.md](../API_REFERENCE.md) |
| `clientHookJS` | pluginloader (browser) | Client script loaded into presentation/admin pages |
| `exposeToBrowser` | `writePluginsIndex` | Only plugins with this **and** `clientHookJS` appear in the generated `plugins/plugins.json` (with `secret` config fields removed) |
| `pluginButtons[]` | sidebar | Sidebar entries (see below) |
| `exportFormats[]` | export window | Adds plugin export formats; triggered via `plugin-trigger` as `export_<id>` |
| `pluginPeerCommandHandlers` | peerCommandClient | Handle custom master→follower peer commands (see [PEERING.md](PEERING.md)) |
| `AppContext.openDialogWindow({ event, plugin, page, query, width, height })` | `lib/dialogWindow.js` | Opens a plugin page as a **non-modal child of the calling window** (the builder, not the main window), and refocuses that window when it closes. Use this instead of `new BrowserWindow` for search/insert dialogs |
| `AppContext.pdfToolPathProviders.set(pluginName, () => ({ pdftoppm, pdfinfo }))` | `lib/popplerResolver.js` | Supplies bundled Poppler binaries (`popplerpdf` does this). Used when the Settings paths are empty |

> **Security: keep credentials out of browsers.** `plugins.json` (served at
> `/plugins_<key>/plugins.json`) and the plugin list given to builder pages carry each plugin's
> `config` so client code can read its settings. Mark any credential — an API key, password,
> token, or a record containing one — with **`secret: true`** on its `configTemplate` field. Secret
> fields are removed from those browser-facing views; the main process, which reads
> `plugin.config` directly, still sees them. For a credential with no template field, list its key
> in a `privateConfigKeys: [...]` array on the plugin. Everything else stays visible, because client
> code reads its settings from the config it is given (even keys that have no Settings field). A
> test (`tests/pluginSecrets.test.js`) fails if a `configTemplate` field named like a credential
> (`key`, `token`, `secret`, `password`, `credential`, `auth`) is not marked. Settings is the one
> caller that gets the unfiltered config (`get-plugin-list` with `includeSecrets: true`), because it
> edits and saves the whole object back. See `lib/pluginConfigView.js`.

---

Example:

```js
module.exports = {
  priority: 100,
  configTemplate: [
    { name: 'enabled', type: 'boolean', default: true }
  ]
};
```

`builderHooks` is not a loader concept. Builder integration is client-side (see
"Builder Menu Hooks" and "Builder Extension Host" below).

---

<a id="dev-plugins-sidebar-buttons"></a>

## Sidebar Buttons (`pluginButtons`)

A plugin may declare `pluginButtons` on its `plugin.js` export to add tabs to the
admin sidebar (under *Plugins*). Each entry must provide a `title` plus **one** of:

- `page`: a plugin HTML file (relative to the plugin `baseURL`). Clicking the
  button navigates the admin window to that page (with `?key=…` appended).
- `action`: the name of a plugin `api` method. Clicking the button calls
  `electronAPI.pluginTrigger(pluginName, action, {})` instead of navigating — use
  this when the button should run main-process logic (e.g. open a window) rather
  than load a page.

`action` is a string, not a function: `pluginButtons` are serialized to the
renderer over IPC, so a literal callback cannot live on the main-process plugin
object. Put the logic in an `api` method and reference it by name.

---

```js
// plugin.js
module.exports = {
  pluginButtons: [
    { title: 'My Page',  page: 'index.html' },     // navigates to the page
    { title: 'Do Thing', action: 'do-thing' }      // calls api['do-thing']
  ],
  api: {
    'do-thing': async () => { /* … */ return { success: true }; }
  },
  register(AppContext) { /* … */ }
};
```

---

<a id="dev-plugins-builder-hooks"></a>

## Builder Menu Hooks

Browser-side plugin hooks:
- `getContentCreators(context)` (legacy)
- `getMediaCreators(context)` (extra source cards in the builder's Insert Media lightbox; see [BUILDER_EXTENSIONS.md](BUILDER_EXTENSIONS.md))
- `getBuilderTemplates(context)` (recommended)
- `getBuilderExtensions(context)` (builder UI extension host)
- `getSlideTools(context)` (Slide Markdown Tools menu and Rich Builder right-click menu)

Template items may provide:
- `label` or `title`
- `template` / `markdown` / `content`
- `slides` / `stacks`
- `onSelect(ctx)` or `build(ctx)`

---

Context fields include:
- `slug`, `mdFile`, `dir`, `origin`, `insertAt`
- `insertContent(payload)` helper

If a callback calls `insertContent(...)`, builder insertion is considered complete.

---

### Slide Tools (`getSlideTools`)

`getSlideTools(context)` adds entries to the 🔧 **Slide Markdown Tools** menu, after **Fragment (++)**. The Rich Builder lists the same entries when the user right-clicks text in the rich editor. Its Animation toolbar menu lists entries from `getAnimationTools()` (same shape and `ctx`).

Return `Array<{ label, onSelect(ctx) }>` (synchronously; `onSelect` may be async). Return `[]` when you have nothing to add.

`onSelect` context:
- `slug`, `mdFile`, `dir`
- `appendToCurrentLine(text)`: adds `text` at the end of the line holding the caret, separated by a space (like Fragment (++))
- `appendToSlideEnd(text)`: adds `text` on its own line at the end of the slide markdown, wherever the caret is (for whole-slide settings such as macros)
- `getCurrentLine()`: text of that line

Capture nothing about the caret yourself; the host keeps it while a dialog is open.

---

```js
getSlideTools() {
  return [{
    label: '✨ Animation…',
    onSelect: async (ctx) => {
      const mod = await import('./builder.js');
      return mod.openDialog(ctx); // calls ctx.appendToCurrentLine('==:drop')
    }
  }];
}
```

---

### Rich Builder Block Hooks (`getBlockTools`, `onRichMacroEdit`)

Two hooks let a plugin give its own `:tag:` blocks (YAML or inline) a custom editing UI in the Rich Builder:

- `getBlockTools(context)` returns `Array<{ label, onSelect(ctx) }>` (same shape and `ctx` as `getSlideTools`). Entries appear under **Plugin Blocks** in the Animation toolbar menu; use them to open a dialog and insert a new block with `ctx.appendToSlideEnd(block)`.
- `onRichMacroEdit(payload)` is called when a block's card is clicked (or **Edit…** is chosen). `payload` is `{ tag, raw, body, setRaw(text, { label }), remove() }`. Return `false` unless `payload.tag` is yours; return `true` once handled, otherwise the plain-text macro editor opens.

Both are described in full in [BUILDER_EXTENSIONS.md](BUILDER_EXTENSIONS.md). `credit_ccli` is the reference implementation (`builder.js`, `credits-block.js`).

---

### Builder Extension Host (`getBuilderExtensions`)

`getBuilderExtensions(context)` lets plugins contribute optional UI and behavior to the builder.

Hook context fields:
- `host`: BuilderHost API object
- `slug`: presentation folder name
- `mdFile`: active markdown file
- `dir`: web path prefix for the presentation tree

Expected return value:
- `Array<Contribution>` (or `Promise<Array<Contribution>>`)
- Return `[]` for pages where your plugin has no builder contribution

---

Contribution kinds:
- `kind: "mode"`
- `kind: "panel"`
- `kind: "preview-overlay"`
- `kind: "toolbar-action"`
- `kind: "slide-navigator-renderer"`

Shared contribution fields:
- `id` (required): unique string key for your contribution in this plugin
- `label` (required for `mode` and `toolbar-action`)
- `icon` (optional)
- `mount` / `onClick` / `renderTile` callbacks depending on contribution kind

---

Mode contribution shape:
- `kind: "mode"`
- `id: string`
- `label: string`
- `icon?: string`
- `tooltip?: string` (defaults to `label`)
- `location?: "view-tabs" | "preview-header" | "left-header"` (default: `preview-header`)
- `exclusive?: boolean` (reserved for future mode grouping; currently one active mode globally)
- `mount(ctx): ModeInstance`

---

Mode locations:
- `view-tabs` (API version 2+): adds a tab after **Visual / Markdown / Split** in the builder header. While active, the mode replaces the whole workspace below the header; the host hands it an empty root (`ctx.root`) to render into, shown only while the mode is active. Choosing a built-in view (or `host.setActiveMode('')`) closes it and restores the previous view. Use this for tools that cover the whole builder, such as the validator or slide sorter.
- `preview-header` / `left-header`: adds a toggle button to the Live Preview header or the builder header. The mode gets no root of its own.

Plain header buttons that aren't modes should use a `toolbar-action` contribution.

---

Mode mount context:
- `ctx.host`
- `ctx.id`
- `ctx.root` (`view-tabs` modes only: host-owned container filling the workspace; otherwise `null`)
- `ctx.slug`
- `ctx.mdFile`
- `ctx.dir`

Mount happens lazily on first activation. For `view-tabs` modes the root is already visible when `onActivate()` runs, so the mode can measure it.

Mode instance hooks (all optional):
- `onActivate()`
- `onDeactivate()`
- `onSelectionChanged(payload)`
- `onDocumentChanged(payload)`
- `dispose()`

---

Panel contribution shape:
- `kind: "panel"`
- `id: string`
- `mount(ctx): (() => void) | { dispose(): void } | void`

Panel mount context:
- `ctx.host`
- `ctx.root` (empty container element owned by the host)
- `ctx.slug`
- `ctx.mdFile`
- `ctx.dir`

Preview overlay contribution shape:
- `kind: "preview-overlay"`
- `id: string`
- `mount(ctx): (() => void) | { dispose(): void } | void`

---

Preview overlay mount context:
- `ctx.host`
- `ctx.root` (overlay container attached to preview panel)
- `ctx.slug`
- `ctx.mdFile`
- `ctx.dir`

Toolbar action contribution shape:
- `kind: "toolbar-action"`
- `id: string`
- `label: string`
- `icon?: string`
- `onClick(ctx): void`

---

Toolbar action click context:
- `ctx.host`
- `ctx.slug`
- `ctx.mdFile`
- `ctx.dir`

Slide navigator renderer contribution shape:
- `kind: "slide-navigator-renderer"`
- `id: string`
- `renderTile(ctx): HTMLElement | null`

Slide navigator `renderTile` context:
- `ctx.slide` (`{ top, body, notes }`)
- `ctx.h`
- `ctx.v`
- `ctx.isActive`
- `ctx.hasTopMatter`

---

BuilderHost API:
- `version: string` (current host contract label)
- `apiVersion: number` (current integer API version; `2` added `view-tabs` modes)
- `getDocument(): BuilderDocumentSnapshot`
- `getSelection(): { h: number, v: number }`
- `getUiState(): { columnMarkdownMode: boolean, previewReady: boolean, dirty: boolean }`
- `on(eventName, handler): () => void` unsubscribe function
- `transact(label, fn): void`
- `registerMode(...)`
- `setActiveMode(modeId)` (`''` closes the active mode) / `getActiveModeId()` / `hasMode(modeId)`
- `registerPanel(...)`
- `registerPreviewOverlay(...)`
- `registerToolbarAction(...)`
- `registerSlideNavigatorRenderer(renderer)`
- `getSlideNavigatorRenderer()`
- `openDialog(spec): Promise<any>`
- `notify(message, level?)`

---

Event names:
- `selection:changed`
- `document:changed`
- `preview:ready`
- `preview:slidechanged`
- `preview:dblclick`
- `history:flush`
- `mode:changed`
- `save:before`
- `save:after`

---

Current event payloads:
- `selection:changed`: `{ h, v, source }`
- `document:changed`: `{ dirty, source }` (shape may vary by source)
- `preview:ready`: `{ isOverview }`
- `preview:slidechanged`: `{ indices: { h, v }, isOverview }`
- `preview:dblclick`: `{ indices: { h, v } }` (double-click inside the preview, not on its controls, links or media)
- `history:flush`: `{}` — the undo history is about to snapshot the document. An editor that syncs into the document on a delay should sync its pending edits now, synchronously.
- `mode:changed`: `{ activeModeId, previousModeId, workspace, previousWorkspace }` (`workspace` flags are `true` when that mode is a `view-tabs` mode)
- `save:before`: `{ slug, mdFile }`
- `save:after`: `{ slug, mdFile, success }`

---

Undo/redo:
- The builder keeps one undo history of document snapshots (`http_admin/builder/history.js`). Any change that reaches the document (a `transact(...)` call, or edits synced into the slide textareas) is recorded; plugins don't push entries themselves.
- Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z use this history in the builder's editors and outside text fields. Other text fields keep native undo. Mark a plugin editor that edits the document with `data-builder-history="document"` so its shortcuts use the builder history, and sync its pending edits on `history:flush`.

`getDocument()` snapshot shape:
- `slug`, `mdFile`, `dir`
- `frontmatter` (raw YAML frontmatter text)
- `noteSeparator`
- `stacks` (`Array<Array<{ top, body, notes }>>`)

---

Transaction contract (`transact(label, fn)`):
- `fn(tx)` receives mutation helpers:
  - `setSelection({ h, v })`
  - `moveSlide({ h, v }, { h, v })`
  - `moveColumn(fromH, toH)`
  - `insertSlides({ h, v }, slides)`
  - `splitSlide({ h, v }, { before, after })` — the slide keeps `before` as its body; a new slide with body `after` (even if empty) is inserted below and selected
  - `replaceColumn(h, slides)`
  - `replaceStacks(stacks)`
- Core applies post-transaction normalization, marks document dirty, updates selection, and schedules preview refresh.
- Empty slide/column results are sanitized by core.
- Invalid indices are clamped/ignored safely; no exception should be required for normal bounds checks.

---

Safety and ownership rules:
- Never mutate builder internals directly (`state`, DOM nodes outside your root, etc.).
- Treat `getDocument()` as read-only snapshot data.
- Always mutate content through `host.transact(...)`.
- Always unsubscribe listeners and teardown nodes in returned cleanup/dispose functions.
- Handle errors in plugin code; host isolates failures but does not guarantee retries.

Dynamic loading pattern (recommended):
- Keep builder-only code in `builder.js` (or equivalent).
- In `client.js`, lazy-load from `getBuilderExtensions(...)` only when `context.page === "builder"`.

Example:

---

```js
// client.js
window.RevelationPlugins.example = {
  init(ctx) {
    this.context = ctx;
  },
  async getBuilderExtensions(ctx) {
    if ((this.context?.page || '').toLowerCase() !== 'builder') return [];
    const mod = await import('./builder.js');
    return mod.getBuilderExtensions(ctx);
  }
};
```

---

<a id="dev-plugins-offline-hooks"></a>

## Offline Export Hooks

A plugin may include `offline.js` with optional hooks:
- `build(context)` — run at build time by `scripts/build-offline-plugins.js` (`npm run build`) and again by `lib/exportPresentation.js` just before `export()`; use it for cheap "bundle/asset exists" checks that throw a clear error (it must not do heavy work)
- `export(context)` — run by `lib/exportPresentation.js` when a standalone/offline export is generated

`export(context)` can return:
- `pluginListEntry`
- `headTags`
- `bodyTags`
- `copy` entries in `{ from, to }` format (`from` relative to the plugin folder; `to` relative to the export's `_resources/` folder)

---

Example:

```js
module.exports = {
  async export(ctx) {
    return {
      pluginListEntry: {
        baseURL: './_resources/plugins/example',
        clientHookJS: 'client.js',
        priority: 100,
        config: {}
      },
      copy: [
        { from: 'client.js', to: 'plugins/example/client.js' },
        { from: 'dist', to: 'plugins/example/dist' }
      ]
    };
  }
};
```

---

<a id="dev-plugins-i18n"></a>

## Plugin UI Localization

Plugin UI text should stay inside each plugin, not in the app-wide `translations.json`.

Convention:
- Add plugin locale files under `plugins/<pluginName>/locales/translations.json`
- In plugin pages (`*.html`), push that file onto `window.translationsources` before loading `/js/translate.js`
- Use `data-translate` for static DOM text and `tr('...')` for runtime JS strings
- For builder/runtime hooks (for example `client.js` labels), the plugin can push its own locale source from `ctx.baseURL` and call `loadTranslations()`

This keeps plugin translations self-contained and avoids central translation-file bloat.

---

<a id="dev-plugins-specific"></a>

## Plugin-Specific References

Plugin-specific markdown syntaxes are documented in plugin folders:
- [plugins/revealchart/README.md](../../plugins/revealchart/README.md)
- [plugins/widgets/README.md](../../plugins/widgets/README.md)
