// Background service worker.
// Phase 1: exist, survive being killed/woken by the browser, log its own
// lifecycle, and answer a basic message from the popup.
// Phase 2: read/write local storage (IndexedDB) through storage.js.
// Phase 3: route TOOL_CALL messages to the tool layer (saveItem, searchLibrary).
// Phase 4: tab snapshots, restore, and undo-last-close (tabs-tracker.js).
// Phase 5: reader extraction (on-demand script injection, no persistent
// content script).
// Phase 6: centralized permission checks + standardized errors in
// tools.js; nothing new here except exposing the contract-test helper.
// Phase 7: no new features — restoreSnapshot/extractReadableContent now
// log a local-only success/failure event (storage/db.js's
// reliabilityEvents store), inspectable via callTool("getReliabilityStats").
// Phase 8A: consent UI + state flow only, in reader.js. summarizeText is a
// stub that never calls a provider (see tools.js). No routing changes
// needed here — TOOL_CALL already handles any registered tool generically.

import * as storage from "../storage/storage.js";
import { runStorageSelfTest } from "../storage/storage.self-test.js";
import { callTool } from "./tools.js";
import { runToolsContractTest } from "./tools.contract-test.js";
import "./tabs-tracker.js";
// SPIKE — TEMPORARY, see spike-anthropic-test.js. Remove this import and
// the self.runAnthropicConnectivitySpike line below once the connectivity
// question is answered; this is not part of Phase 8B.
import { runAnthropicConnectivitySpike } from "./spike-anthropic-test.js";

// Exposed on `self` only so the four stores (and the self-test) can be
// exercised manually from this worker's DevTools console
// (chrome://extensions -> "service worker"). Nothing else in the
// extension reads `self.storage` or `self.runStorageSelfTest`.
self.storage = storage;
self.runStorageSelfTest = runStorageSelfTest;
self.callTool = callTool;
self.runToolsContractTest = runToolsContractTest;
self.runAnthropicConnectivitySpike = runAnthropicConnectivitySpike; // SPIKE — TEMPORARY

chrome.runtime.onInstalled.addListener((details) => {
  console.log("[service-worker] onInstalled:", details.reason);
});

chrome.runtime.onStartup.addListener(() => {
  console.log("[service-worker] onStartup: browser has started");
});

self.addEventListener("activate", () => {
  console.log("[service-worker] activate: worker instance is running");
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log("[service-worker] received message:", message);

  if (message?.type === "PING") {
    sendResponse({ type: "PONG", receivedAt: Date.now() });
    return true;
  }

  if (message?.type === "TOOL_CALL") {
    const { id, tool, input } = message;
    callTool(tool, input)
      .then((data) => sendResponse({ id, ok: true, data }))
      .catch((err) =>
        sendResponse({ id, ok: false, error: { code: err.code ?? "UNKNOWN_ERROR", message: err.message } })
      );
    return true;
  }

  return false;
});
