// Tracks recently seen tab metadata purely so "undo last close" is
// possible. chrome.tabs.onRemoved fires with only a tabId — the tab is
// already gone, so its url/title are not in the event. This module keeps
// a small in-memory cache, updated as tabs are created/navigated, and
// consults it the instant a tab disappears.
//
// This is event-driven (reacts to onRemoved), not scheduled/interval-based,
// so it does not conflict with Phase 4's "no automatic/scheduled
// snapshotting yet" boundary — it never runs on a timer, and it never
// touches the TabSnapshot store.
//
// The cache lives only in memory, so it is rebuilt from scratch every time
// the service worker starts (install, wake from idle, browser restart).
// That's fine: it only needs to know about tabs that are open *right now*.

import * as storage from "../storage/storage.js";

const tabCache = new Map();

async function seedCache() {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    tabCache.set(tab.id, { url: tab.url, pinned: tab.pinned });
  }
}

seedCache();

chrome.tabs.onCreated.addListener((tab) => {
  tabCache.set(tab.id, { url: tab.url, pinned: tab.pinned });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url !== undefined || changeInfo.pinned !== undefined) {
    tabCache.set(tabId, { url: tab.url, pinned: tab.pinned });
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const cached = tabCache.get(tabId);
  tabCache.delete(tabId);

  if (!cached?.url) return;

  await storage.pushUndoEntry({
    action: "reopenTab",
    payload: { url: cached.url, pinned: cached.pinned },
    ttlMs: 30_000,
  });
});
