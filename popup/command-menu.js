// Command menu (popup) script.
// Phase 3: save the current tab + search saved items as you type.
// Phase 4: undo the last closed tab, save/restore a tab-set snapshot.
// Phase 5: open a reader view for the current page.
// Phase 6: the popup no longer calls chrome.tabs directly — activeTab
// comes from the getActiveTab tool and every new tab is opened via the
// openUrl tool, so all browser API access goes through the tool layer.
// "Save current page" still stores only title + URL, not the reader text —
// saving extracted article content is a later, separate decision.

import { callTool } from "../shared/tool-client.js";

const inputEl = document.getElementById("command-input");
const listEl = document.getElementById("command-list");
const statusEl = document.getElementById("status-line");

let activeTab = null;
let searchDebounce = null;

inputEl.focus();

chrome.runtime.sendMessage({ type: "PING" }, (response) => {
  if (chrome.runtime.lastError) {
    statusEl.textContent = `service worker unreachable: ${chrome.runtime.lastError.message}`;
    return;
  }
  statusEl.textContent = `service worker responded: ${response.type} at ${new Date(
    response.receivedAt
  ).toLocaleTimeString()}`;
});

callTool("getActiveTab", {}).then((tab) => {
  activeTab = tab.tabId ? tab : null;
  renderIdleList();
});

async function renderIdleList() {
  listEl.innerHTML = "";

  await renderUndoEntry();
  renderReadCurrentPage();
  renderSaveCurrentPage();
  renderSaveTabSet();
  await renderRecentSnapshots();

  const hint = document.createElement("li");
  hint.className = "command-empty";
  hint.textContent = "Type to search saved items…";
  listEl.appendChild(hint);
}

function addItem(text, onClick) {
  const li = document.createElement("li");
  li.className = "command-item";
  li.textContent = text;
  if (onClick) li.addEventListener("click", onClick);
  listEl.appendChild(li);
  return li;
}

async function renderUndoEntry() {
  try {
    const { entries } = await callTool("listUndoEntries", {});
    if (entries.length === 0) return;

    const entry = entries[0];
    addItem(`↩️ Undo last close — ${entry.payload.url}`, handleUndo);
  } catch (err) {
    console.warn("[command-menu] listUndoEntries failed:", err);
  }
}

function renderReadCurrentPage() {
  if (!activeTab?.tabId) return;
  addItem("📖 Read this page", handleReadCurrentPage);
}

async function handleReadCurrentPage() {
  if (!activeTab?.tabId) return;

  try {
    const result = await callTool("extractReadableContent", { tabId: activeTab.tabId });
    await callTool("openUrl", { url: chrome.runtime.getURL(`reader/reader.html?id=${result.readerId}`) });
    statusEl.textContent = result.extractionOk ? "opened reader view" : "opened reader view (fallback)";
  } catch (err) {
    statusEl.textContent = `read failed: ${err.message}`;
  }
}

function renderSaveCurrentPage() {
  addItem(
    activeTab ? `💾 Save current page — ${activeTab.title}` : "💾 Save current page (no active tab found)",
    handleSaveCurrentPage
  );
}

function renderSaveTabSet() {
  addItem("📸 Save current tab set", handleCaptureSnapshot);
}

async function renderRecentSnapshots() {
  try {
    const { snapshots } = await callTool("listSnapshots", {});
    for (const snap of snapshots) {
      const when = new Date(snap.capturedAt).toLocaleString();
      addItem(`🗂 Restore tab set — ${snap.tabCount} tabs, ${when}`, () => handleRestoreSnapshot(snap.sessionId));
    }
  } catch (err) {
    console.warn("[command-menu] listSnapshots failed:", err);
  }
}

async function handleUndo() {
  try {
    const result = await callTool("undoLastAction", {});
    statusEl.textContent = `undone: reopened tab ${result.tabId}`;
  } catch (err) {
    statusEl.textContent = `undo failed: ${err.message}`;
  }
  renderIdleList();
}

async function handleSaveCurrentPage() {
  if (!activeTab?.url) {
    statusEl.textContent = "no active tab to save";
    return;
  }

  try {
    const result = await callTool("saveItem", {
      type: "page",
      title: activeTab.title,
      content: activeTab.title,
      sourceUrl: activeTab.url,
    });
    statusEl.textContent = `saved at ${new Date(result.savedAt).toLocaleTimeString()}`;
  } catch (err) {
    statusEl.textContent = `save failed: ${err.message}`;
  }
}

async function handleCaptureSnapshot() {
  try {
    const result = await callTool("captureSnapshot", { scope: "window" });
    statusEl.textContent = `saved tab set — ${result.tabCount} tabs`;
  } catch (err) {
    statusEl.textContent = `capture failed: ${err.message}`;
  }
  renderIdleList();
}

async function handleRestoreSnapshot(sessionId) {
  try {
    const result = await callTool("restoreSnapshot", { sessionId });
    statusEl.textContent = `restored ${result.restoredTabIds.length} tabs`;
  } catch (err) {
    statusEl.textContent = `restore failed: ${err.message}`;
  }
}

inputEl.addEventListener("input", () => {
  const query = inputEl.value.trim();

  if (searchDebounce) clearTimeout(searchDebounce);

  if (!query) {
    renderIdleList();
    return;
  }

  searchDebounce = setTimeout(() => runSearch(query), 150);
});

async function runSearch(query) {
  try {
    const { results } = await callTool("searchLibrary", { query });
    renderResults(results);
  } catch (err) {
    statusEl.textContent = `search failed: ${err.message}`;
  }
}

function renderResults(results) {
  listEl.innerHTML = "";

  if (results.length === 0) {
    const empty = document.createElement("li");
    empty.className = "command-empty";
    empty.textContent = "No saved items match.";
    listEl.appendChild(empty);
    return;
  }

  for (const item of results) {
    const when = new Date(item.createdAt).toLocaleString();
    addItem(`${item.title} — ${when}`, item.sourceUrl ? () => callTool("openUrl", { url: item.sourceUrl }) : null);
  }
}
