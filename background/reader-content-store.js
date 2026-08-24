// Holds extracted page content just long enough for the reader tab to
// fetch it once. In-memory only, capped, and never written to
// IndexedDB — a reader view is a transient read, not a save. If the
// user wants to keep it, they use "Save current page" separately.

const store = new Map();
const MAX_ENTRIES = 20;

export function putReaderContent(data) {
  const id = crypto.randomUUID();
  store.set(id, data);

  if (store.size > MAX_ENTRIES) {
    const oldestKey = store.keys().next().value;
    store.delete(oldestKey);
  }

  return id;
}

export function getReaderContent(id) {
  return store.get(id) ?? null;
}
