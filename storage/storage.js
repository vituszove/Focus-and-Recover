// Thin storage access module.
// Phase 2 responsibility: read/write the four object stores. No tool
// contracts, no permission checks, no UI — this is called directly from
// the service worker for now.

import { openDatabase, STORES } from "./db.js";

function withTransaction(storeName, mode, work) {
  return openDatabase().then((db) => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const result = work(store);

      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
    });
  });
}

function put(storeName, record) {
  return withTransaction(storeName, "readwrite", (store) => {
    store.put(record);
    return record;
  });
}

function get(storeName, id) {
  return openDatabase().then((db) => {
    return new Promise((resolve, reject) => {
      const request = db.transaction(storeName, "readonly").objectStore(storeName).get(id);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  });
}

function getAll(storeName) {
  return openDatabase().then((db) => {
    return new Promise((resolve, reject) => {
      const request = db.transaction(storeName, "readonly").objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  });
}

function remove(storeName, id) {
  return withTransaction(storeName, "readwrite", (store) => {
    store.delete(id);
  });
}

// ---------------------------------------------------------------------
// SavedItem
// ---------------------------------------------------------------------

export function saveItem({ type, title, content, sourceRef, tags = [], spans = [] }) {
  const record = {
    id: crypto.randomUUID(),
    type,
    title,
    content,
    sourceRef,
    spans,
    tags,
    createdAt: Date.now(),
  };
  return put(STORES.savedItems, record);
}

export function getSavedItem(id) {
  return get(STORES.savedItems, id);
}

export function listSavedItems() {
  return getAll(STORES.savedItems);
}

export function deleteSavedItem(id) {
  return remove(STORES.savedItems, id);
}

// ---------------------------------------------------------------------
// TabSnapshot
// ---------------------------------------------------------------------

export function captureTabSnapshot({ scope, tabs, windowLayout }) {
  const record = {
    id: crypto.randomUUID(),
    scope,
    tabs,
    windowLayout,
    capturedAt: Date.now(),
  };
  return put(STORES.tabSnapshots, record);
}

export function getTabSnapshot(id) {
  return get(STORES.tabSnapshots, id);
}

export function listTabSnapshots() {
  return getAll(STORES.tabSnapshots);
}

export function deleteTabSnapshot(id) {
  return remove(STORES.tabSnapshots, id);
}

// ---------------------------------------------------------------------
// Note
// ---------------------------------------------------------------------

export function addNote({ itemId = null, text }) {
  const record = {
    id: crypto.randomUUID(),
    itemId,
    text,
    createdAt: Date.now(),
  };
  return put(STORES.notes, record);
}

export function listNotes() {
  return getAll(STORES.notes);
}

export function deleteNote(id) {
  return remove(STORES.notes, id);
}

// ---------------------------------------------------------------------
// UndoEntry
// ---------------------------------------------------------------------

export function pushUndoEntry({ action, payload, ttlMs = 30_000 }) {
  const now = Date.now();
  const record = {
    id: crypto.randomUUID(),
    action,
    payload,
    createdAt: now,
    expiresAt: now + ttlMs,
  };
  return put(STORES.undoEntries, record);
}

export function listUndoEntries() {
  return getAll(STORES.undoEntries);
}

export function deleteUndoEntry(id) {
  return remove(STORES.undoEntries, id);
}

// ---------------------------------------------------------------------
// ReliabilityEvent (Phase 7 — local-only, never transmitted anywhere)
// ---------------------------------------------------------------------

export function recordReliabilityEvent({ event, outcome, meta = {} }) {
  const record = {
    id: crypto.randomUUID(),
    event,
    outcome,
    meta,
    createdAt: Date.now(),
  };
  return put(STORES.reliabilityEvents, record);
}

export function listReliabilityEvents() {
  return getAll(STORES.reliabilityEvents);
}

// ---------------------------------------------------------------------
// Settings (Phase 8A — just the local-only-mode flag, no options UI yet)
// ---------------------------------------------------------------------

export async function getLocalOnlyMode() {
  const row = await get(STORES.settings, "localOnlyMode");
  return row?.value === true;
}

export function setLocalOnlyMode(enabled) {
  return put(STORES.settings, { key: "localOnlyMode", value: !!enabled });
}
