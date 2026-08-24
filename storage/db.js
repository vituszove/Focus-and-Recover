// IndexedDB schema for the six entities defined in the architecture doc.
// SourceRef and ExtractionSpan are not separate stores — they are embedded
// inside a SavedItem record (sourceRef and spans[] fields).
//
// Phase 7 adds a fifth store, reliabilityEvents: a local-only, append-only
// log of restore/extraction attempts, used to compute the success rates
// the research doc sets as launch thresholds. Nothing in it ever leaves
// the device — there is no telemetry, no network call, just a store you
// can already read the same way as everything else.

// Phase 8A adds a sixth store, settings: a tiny key/value store for local
// extension settings (currently just localOnlyMode). Not an options page —
// there isn't one yet — just somewhere durable to keep the flag that
// gates whether AI summarization is offered at all.

const DB_NAME = "focus-and-recover";
const DB_VERSION = 3;

export const STORES = {
  savedItems: "savedItems",
  tabSnapshots: "tabSnapshots",
  notes: "notes",
  undoEntries: "undoEntries",
  reliabilityEvents: "reliabilityEvents",
  settings: "settings",
};

let dbPromise = null;

export function openDatabase() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(STORES.savedItems)) {
        const store = db.createObjectStore(STORES.savedItems, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt");
      }

      if (!db.objectStoreNames.contains(STORES.tabSnapshots)) {
        const store = db.createObjectStore(STORES.tabSnapshots, { keyPath: "id" });
        store.createIndex("capturedAt", "capturedAt");
      }

      if (!db.objectStoreNames.contains(STORES.notes)) {
        const store = db.createObjectStore(STORES.notes, { keyPath: "id" });
        store.createIndex("itemId", "itemId");
      }

      if (!db.objectStoreNames.contains(STORES.undoEntries)) {
        const store = db.createObjectStore(STORES.undoEntries, { keyPath: "id" });
        store.createIndex("expiresAt", "expiresAt");
      }

      if (!db.objectStoreNames.contains(STORES.reliabilityEvents)) {
        const store = db.createObjectStore(STORES.reliabilityEvents, { keyPath: "id" });
        store.createIndex("event", "event");
      }

      if (!db.objectStoreNames.contains(STORES.settings)) {
        db.createObjectStore(STORES.settings, { keyPath: "key" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}
