# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Manifest V3 Chrome extension ("Focus and Recover") implementing the privacy-first browser workbench designed in `workbench-architecture.md` (full architecture doc — read it before making structural changes) and motivated by `MARKET_RESEARCH.md` (competitive analysis and product rationale). There is no build step, no bundler, no test framework, and no npm dependencies — every file is loaded by Chrome as-is. Keep it that way unless there's a concrete reason not to.

## Running / testing

There is no build or CLI test command. To run the extension:

1. Open `chrome://extensions`, enable Developer mode, **Load unpacked** on this directory (or **Reload** after edits — the service worker does not hot-reload on file save).
2. `Ctrl/Cmd+Shift+K` (or the toolbar icon) opens the command menu.

There are no automated test files run by a CLI. Instead, two manual self-test scripts run from the **service worker's own DevTools console** (click "service worker" on the extension's card in `chrome://extensions`):

```js
await self.runStorageSelfTest();     // write/read/delete round-trip for all 4 IndexedDB stores
await self.runToolsContractTest();   // every tool rejects malformed input with a coded error
await self.callTool("getReliabilityStats", {}); // local restore/extraction success rates
```

`self.storage` (the whole storage module) and `self.callTool` (invoke any tool by name) are also exposed on the service worker's global for ad hoc console testing.

## Architecture

The codebase is organized into three strict layers (see `workbench-architecture.md` for the full rationale). **The dependency direction only ever goes one way: UI → tools → storage/chrome APIs.** Nothing above the tool layer touches `chrome.tabs`, `chrome.scripting`, or IndexedDB directly.

- **`popup/` and `reader/`** — UI only. Both are plain ES modules (`<script type="module">`), no framework. Neither imports `chrome.tabs`/`chrome.scripting` directly — every browser action goes through `shared/tool-client.js`'s `callTool(tool, input)`, which sends `{ type: "TOOL_CALL", id, tool, input }` to the service worker and resolves/rejects based on `{ ok, data | error }`.
- **`background/tools.js`** — the tool layer. Every capability (save, search, snapshot, restore, undo, extract, open URL, reliability stats) is a named function in the `TOOLS` registry, gated by a per-tool permission list in `TOOL_PERMISSIONS` that `callTool()` checks via `chrome.permissions.contains()` before the handler runs. Errors always carry a `.code` — an uncoded exception from a handler is normalized to `UNKNOWN_ERROR` by `callTool()` itself. **When adding a new tool: add the handler, add it to `TOOLS`, add its required permissions (even `[]`) to `TOOL_PERMISSIONS`, and throw errors via the local `toolError(code, message)` helper — never a bare `Error`.**
- **`background/service-worker.js`** — the only message router. It also owns two side-effect-only imports: `tabs-tracker.js` (registers `chrome.tabs` listeners for the undo-last-close feature) and exposes debug globals on `self`.
- **`background/tabs-tracker.js`** — maintains an in-memory `Map` of tab metadata (URL/pinned state) because `chrome.tabs.onRemoved` doesn't include the closed tab's URL. Re-seeded from scratch every time the service worker (re)starts — don't assume it survives a worker restart, it's rebuilt instead.
- **`background/reader-content-store.js`** — in-memory only (capped at 20 entries), deliberately never written to IndexedDB. Reader-extracted text is a transient view, not a save; saving is a separate, explicit user action.
- **`storage/db.js` + `storage/storage.js`** — the only code that touches IndexedDB. `db.js` owns the schema (`DB_VERSION`, object stores); `storage.js` exposes plain CRUD functions per entity. **Bump `DB_VERSION` and guard new stores with `if (!db.objectStoreNames.contains(...))` in `onupgradeneeded`** — don't touch existing stores' upgrade logic, since it must stay backward-compatible with installed extensions.

### The five IndexedDB stores

`savedItems`, `tabSnapshots`, `notes`, `undoEntries`, `reliabilityEvents`. `SourceRef` and `ExtractionSpan` (named in the architecture doc's data model) are not separate stores — they're embedded fields (`sourceRef`, `spans[]`) inside a `savedItems` record.

### Tool contract shape

```
Request  = { id, tool: ToolName, input: object }
Response = { id, ok: boolean, data?: object, error?: { code, message } }
```

Reused verbatim by both `popup/command-menu.js` and `reader/reader.js` via `shared/tool-client.js` — don't reimplement the envelope in a new UI surface; import that module.

### Permission model

Manifest declares `tabs`, `activeTab`, `scripting` — all static (no `optional_permissions`, no runtime request flow). `chrome.scripting.executeScript` (used only by `extractReadableContent`) is invoked on-demand, never as a static `content_scripts` entry — there is no always-on content script in this extension. When adding a capability that touches a new browser API, check whether it needs a new manifest permission before wiring it into a tool, and prefer the narrowest permission that works.

### Build phases

The project is being built in the phases defined in `workbench-architecture.md`'s roadmap (1: skeleton, 2: storage, 3: save/search, 4: tab snapshots/undo, 5: reader extraction, 6: tool-contract hardening, 7: reliability logging, 8: AI). Phases 1–7 are done. **Phase 8 (AI summary/extraction) has not been started** — it's the first phase that touches an external provider and requires an explicit consent UI, and should not be added without deliberately designing that consent flow first (see the "Consent & privacy boundary" section of the architecture doc).
