// Tool layer (Layer 2).
// Wraps storage and chrome.tabs/chrome.scripting in the fixed
// request/response contract from the architecture doc: a tool call takes
// one input object and returns one output object, or throws an error
// carrying a fixed `code`.
//
// Phase 6 hardening pass (no new product capabilities, only refactor):
//   - every tool declares the permission(s) it needs; callTool checks
//     them centrally before the handler ever runs
//   - malformed input is rejected with INVALID_INPUT for tools that have
//     no more specific code of their own (tools the architecture doc
//     already assigns a specific code — saveItem, captureSnapshot,
//     getSnapshot/restoreSnapshot, extractReadableContent — keep that
//     code for the failure it specifically names)
//   - any handler that throws a plain, uncoded error is normalized to
//     { code: "UNKNOWN_ERROR" } rather than leaking a raw exception
//   - getActiveTab / openUrl are new tools, but not new capabilities:
//     they replace direct chrome.tabs calls the popup was making itself,
//     so every browser API access now goes through this one layer

import * as storage from "../storage/storage.js";
import { putReaderContent, getReaderContent } from "./reader-content-store.js";

function toolError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function requireString(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw toolError("INVALID_INPUT", `${field} must be a non-empty string`);
  }
  return value;
}

// ---------------------------------------------------------------------
// Phase 3 — save / search
// ---------------------------------------------------------------------

async function saveItemTool(input) {
  const { content, sourceUrl, type, title, spans } = input ?? {};

  if (typeof content !== "string" || content.trim().length === 0) {
    throw toolError("INVALID_CONTENT", "content must be a non-empty string");
  }
  if (typeof type !== "string" || type.trim().length === 0) {
    throw toolError("INVALID_CONTENT", "type is required");
  }

  let saved;
  try {
    saved = await storage.saveItem({
      type,
      title: title || content.slice(0, 60),
      content,
      sourceRef: sourceUrl ? { url: sourceUrl, capturedAt: Date.now(), extractionOk: true } : null,
      spans: spans ?? [],
    });
  } catch (err) {
    throw toolError("STORAGE_FULL", err.message);
  }

  return { itemId: saved.id, savedAt: saved.createdAt };
}

async function searchLibraryTool(input) {
  const query = (input?.query ?? "").trim().toLowerCase();

  let items;
  try {
    items = await storage.listSavedItems();
  } catch (err) {
    throw toolError("INDEX_UNAVAILABLE", err.message);
  }

  const matches = query
    ? items.filter((item) => {
        const haystack = `${item.title} ${item.content} ${(item.tags ?? []).join(" ")}`.toLowerCase();
        return haystack.includes(query);
      })
    : items;

  const results = matches
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 20)
    .map((item) => ({
      itemId: item.id,
      title: item.title,
      sourceUrl: item.sourceRef?.url ?? null,
      createdAt: item.createdAt,
    }));

  return { results };
}

// ---------------------------------------------------------------------
// Phase 4 — tab snapshot / restore / undo
// ---------------------------------------------------------------------

async function captureSnapshotTool(input) {
  const scope = input?.scope === "all" ? "all" : "window";

  const tabs = scope === "all"
    ? await chrome.tabs.query({})
    : await chrome.tabs.query({ currentWindow: true });

  if (tabs.length === 0) {
    throw toolError("NO_TABS", "no tabs found for the requested scope");
  }

  const tabRecords = tabs.map((t) => ({
    url: t.url ?? "",
    title: t.title ?? "",
    pinned: !!t.pinned,
    groupId: t.groupId ?? -1,
  }));

  const windowLayout = { windowIds: [...new Set(tabs.map((t) => t.windowId))] };

  const snapshot = await storage.captureTabSnapshot({ scope, tabs: tabRecords, windowLayout });
  return { sessionId: snapshot.id, tabCount: tabRecords.length };
}

async function getSnapshotTool(input) {
  const sessionId = requireString(input?.sessionId, "sessionId");

  const snapshot = await storage.getTabSnapshot(sessionId);
  if (!snapshot) {
    throw toolError("SNAPSHOT_NOT_FOUND", `no snapshot with id ${sessionId}`);
  }
  return { tabs: snapshot.tabs, windowLayout: snapshot.windowLayout, capturedAt: snapshot.capturedAt };
}

async function restoreSnapshotTool(input) {
  const sessionId = requireString(input?.sessionId, "sessionId");

  const snapshot = await storage.getTabSnapshot(sessionId);
  if (!snapshot) {
    throw toolError("SNAPSHOT_NOT_FOUND", `no snapshot with id ${sessionId}`);
  }

  const restoredTabIds = [];
  for (const tab of snapshot.tabs) {
    try {
      const created = await chrome.tabs.create({ url: tab.url, pinned: tab.pinned });
      restoredTabIds.push(created.id);
    } catch (err) {
      // One bad URL should not discard the tabs that did open.
      console.warn("[tools] failed to restore a tab from snapshot:", tab.url, err);
    }
  }

  // Local-only reliability signal for the research doc's launch threshold
  // (>=90% restore success). "full" means every tab in the snapshot came
  // back; "partial" means some did not.
  await storage.recordReliabilityEvent({
    event: "restoreSnapshot",
    outcome: restoredTabIds.length === snapshot.tabs.length ? "full" : "partial",
    meta: { expected: snapshot.tabs.length, restored: restoredTabIds.length },
  });

  return { restoredTabIds };
}

// Not in the original 7-tool contract — added because the command menu
// needs a way to list past snapshots before the user picks one to
// restore, the same way searchLibrary lists saved items before a click.
async function listSnapshotsTool() {
  const snapshots = await storage.listTabSnapshots();
  return {
    snapshots: snapshots
      .sort((a, b) => b.capturedAt - a.capturedAt)
      .slice(0, 5)
      .map((s) => ({ sessionId: s.id, tabCount: s.tabs.length, capturedAt: s.capturedAt })),
  };
}

// Not in the original 7-tool contract either — same reasoning: the popup
// needs to know whether an undo entry exists before offering the button.
// Also opportunistically garbage-collects expired entries, since nothing
// else does.
async function listUndoEntriesTool() {
  const now = Date.now();
  const all = await storage.listUndoEntries();

  const expired = all.filter((e) => e.expiresAt <= now);
  await Promise.all(expired.map((e) => storage.deleteUndoEntry(e.id)));

  const valid = all
    .filter((e) => e.expiresAt > now)
    .sort((a, b) => b.createdAt - a.createdAt);

  return { entries: valid };
}

async function undoLastActionTool() {
  const { entries } = await listUndoEntriesTool();

  if (entries.length === 0) {
    throw toolError("NOTHING_TO_UNDO", "no undo entries available");
  }

  const entry = entries[0];

  if (entry.action !== "reopenTab") {
    await storage.deleteUndoEntry(entry.id);
    throw toolError("UNSUPPORTED_UNDO_ACTION", `no handler for action "${entry.action}"`);
  }

  const created = await chrome.tabs.create({ url: entry.payload.url, pinned: entry.payload.pinned });
  await storage.deleteUndoEntry(entry.id);

  return { undone: true, action: entry.action, tabId: created.id };
}

// ---------------------------------------------------------------------
// Phase 5 — reader extraction
// ---------------------------------------------------------------------

// Runs inside the target page via chrome.scripting.executeScript. Must be
// fully self-contained (no closures over anything in this module) since
// Chrome re-serializes and executes it in the page's own context.
// Plain heuristic only: no site-specific selectors, no external parsing
// library (e.g. Readability). Scores ancestors up to a few levels above
// each paragraph, not just the direct parent — sites that wrap every
// paragraph in its own individual <div> (Medium being a common example)
// would otherwise never accumulate a shared "winning" container, and only
// a single paragraph's wrapper would be picked.
function extractHeuristic() {
  try {
    const paragraphs = Array.from(document.querySelectorAll("p"))
      .filter((p) => p.innerText.trim().length > 0)
      .filter((p) => !p.closest("nav, footer, aside, header"));

    if (paragraphs.length === 0) {
      return { text: "", title: document.title, extractionOk: false };
    }

    const MAX_ANCESTOR_DEPTH = 6;
    const scoreByAncestor = new Map();

    for (const p of paragraphs) {
      const len = p.innerText.trim().length;
      let node = p.parentElement;
      let depth = 0;
      while (node && depth < MAX_ANCESTOR_DEPTH) {
        scoreByAncestor.set(node, (scoreByAncestor.get(node) || 0) + len);
        node = node.parentElement;
        depth += 1;
      }
    }

    let bestAncestor = null;
    let bestScore = 0;
    for (const [ancestor, score] of scoreByAncestor.entries()) {
      if (score > bestScore) {
        bestScore = score;
        bestAncestor = ancestor;
      }
    }

    const container = bestAncestor || document.body;
    const text = Array.from(container.querySelectorAll("p"))
      .map((p) => p.innerText.trim())
      .filter((t) => t.length > 0)
      .join("\n\n");

    return { text, title: document.title, extractionOk: text.length > 200 };
  } catch {
    return { text: "", title: document.title, extractionOk: false };
  }
}

async function extractReadableContentTool(input) {
  const tabId = input?.tabId;
  if (typeof tabId !== "number") {
    throw toolError("INVALID_INPUT", "tabId must be a number");
  }

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw toolError("TAB_NOT_FOUND", `no tab with id ${tabId}`);
  }

  // Extraction failure is non-fatal: it degrades to extractionOk:false
  // rather than throwing, so the caller always gets a usable result and
  // the reader view can fall back gracefully.
  let extraction = { text: "", title: tab.title ?? "", extractionOk: false };
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractHeuristic,
    });
    if (result) extraction = result;
  } catch (err) {
    console.warn("[tools] extraction injection failed, falling back:", err.message);
  }

  const output = {
    text: extraction.text,
    title: extraction.title || tab.title || "",
    sourceUrl: tab.url ?? "",
    excerptSpans: [],
    extractionOk: !!extraction.extractionOk,
  };

  // Local-only reliability signal for the research doc's launch threshold
  // (>=85% extraction success on supported article pages).
  await storage.recordReliabilityEvent({
    event: "extractReadableContent",
    outcome: output.extractionOk ? "success" : "failure",
    meta: { url: output.sourceUrl },
  });

  output.readerId = putReaderContent(output);
  return output;
}

// Not in the original 7-tool contract — the reader tab is a separate
// extension page and needs its own way to fetch the extraction result
// handed to it by the command menu.
async function getReaderContentTool(input) {
  const readerId = requireString(input?.readerId, "readerId");

  const data = getReaderContent(readerId);
  if (!data) {
    throw toolError("READER_CONTENT_NOT_FOUND", `no reader content for id ${readerId}`);
  }
  return data;
}

// ---------------------------------------------------------------------
// Phase 6 — getActiveTab / openUrl
// Not new capabilities: these replace chrome.tabs calls the popup was
// making directly, so nothing in the UI touches a browser API anymore
// except through a named tool.
// ---------------------------------------------------------------------

async function getActiveTabTool() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    return { tabId: null, title: null, url: null };
  }
  return { tabId: tab.id, title: tab.title ?? "", url: tab.url ?? "" };
}

async function openUrlTool(input) {
  const url = requireString(input?.url, "url");
  const created = await chrome.tabs.create({ url });
  return { tabId: created.id };
}

// ---------------------------------------------------------------------
// Phase 7 — reliability stats (read-only view over the events above)
// Not a new product feature — a way to inspect the local-only log that
// restoreSnapshot/extractReadableContent already write to.
// ---------------------------------------------------------------------

async function getReliabilityStatsTool() {
  const events = await storage.listReliabilityEvents();

  function rateFor(eventName, successOutcomes) {
    const matching = events.filter((e) => e.event === eventName);
    const successes = matching.filter((e) => successOutcomes.includes(e.outcome));
    return {
      attempts: matching.length,
      successes: successes.length,
      rate: matching.length === 0 ? null : successes.length / matching.length,
    };
  }

  return {
    restoreSnapshot: rateFor("restoreSnapshot", ["full"]),
    extractReadableContent: rateFor("extractReadableContent", ["success"]),
  };
}

// ---------------------------------------------------------------------
// Phase 8A — consent UI and state flow only. summarizeText is a stub:
// it deliberately never calls an external provider. It exists so the
// reader view's consent flow (disclosure -> confirm -> processing ->
// result) can be wired end-to-end now, in its final shape, without
// waiting on a provider decision. Swapping the stub body for a real
// fetch later is the only change needed to make it live — see the
// comment on summarizeTextTool below.
// ---------------------------------------------------------------------

async function getLocalOnlyModeTool() {
  return { enabled: await storage.getLocalOnlyMode() };
}

async function setLocalOnlyModeTool(input) {
  if (typeof input?.enabled !== "boolean") {
    throw toolError("INVALID_INPUT", "enabled must be a boolean");
  }
  await storage.setLocalOnlyMode(input.enabled);
  return { enabled: input.enabled };
}

// STUB — never sends anything anywhere. When a provider is chosen, this
// function's body is the only thing that changes: validate input stays
// the same, the TOOLS/TOOL_PERMISSIONS registration stays the same, and
// nothing in reader.js's consent flow needs to change at all.
async function summarizeTextTool(input) {
  const text = requireString(input?.text, "text");
  requireString(input?.title, "title");

  throw toolError(
    "PROVIDER_NOT_IMPLEMENTED",
    "AI provider integration has not been implemented yet (Phase 8A is consent-flow only)."
  );
}

// ---------------------------------------------------------------------

const TOOLS = {
  saveItem: saveItemTool,
  searchLibrary: searchLibraryTool,
  captureSnapshot: captureSnapshotTool,
  getSnapshot: getSnapshotTool,
  restoreSnapshot: restoreSnapshotTool,
  listSnapshots: listSnapshotsTool,
  listUndoEntries: listUndoEntriesTool,
  undoLastAction: undoLastActionTool,
  extractReadableContent: extractReadableContentTool,
  getReaderContent: getReaderContentTool,
  getActiveTab: getActiveTabTool,
  openUrl: openUrlTool,
  getReliabilityStats: getReliabilityStatsTool,
  getLocalOnlyMode: getLocalOnlyModeTool,
  setLocalOnlyMode: setLocalOnlyModeTool,
  summarizeText: summarizeTextTool,
};

// Declares which chrome.permissions each tool needs, checked centrally in
// callTool before the handler runs — the same check applies no matter who
// calls the tool (UI today, an agent later), so nothing can bypass it by
// calling a handler directly instead of going through this function.
const TOOL_PERMISSIONS = {
  saveItem: [],
  searchLibrary: [],
  captureSnapshot: ["tabs"],
  getSnapshot: [],
  restoreSnapshot: ["tabs"],
  listSnapshots: [],
  listUndoEntries: [],
  undoLastAction: ["tabs"],
  extractReadableContent: ["activeTab", "scripting"],
  getReaderContent: [],
  getActiveTab: ["activeTab"],
  openUrl: [],
  getReliabilityStats: [],
  getLocalOnlyMode: [],
  setLocalOnlyMode: [],
  summarizeText: [],
};

export async function callTool(tool, input) {
  const handler = TOOLS[tool];
  if (!handler) {
    throw toolError("UNKNOWN_TOOL", `No such tool: ${tool}`);
  }

  const required = TOOL_PERMISSIONS[tool] ?? [];
  if (required.length > 0) {
    const granted = await chrome.permissions.contains({ permissions: required });
    if (!granted) {
      throw toolError("PERMISSION_DENIED", `tool "${tool}" requires permission(s): ${required.join(", ")}`);
    }
  }

  try {
    return await handler(input);
  } catch (err) {
    if (err.code) throw err;
    throw toolError("UNKNOWN_ERROR", err.message ?? String(err));
  }
}
