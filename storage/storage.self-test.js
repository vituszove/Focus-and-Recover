// Manual self-test for the storage layer.
// Not a test framework — there's no bundler/runner in this project yet.
// This is a callable check you run from the service worker's DevTools
// console to verify a write/read/delete round trip for every entity,
// which is the Phase 2 test criterion from the architecture doc.

import * as storage from "./storage.js";

async function check(name, run) {
  try {
    await run();
    console.log(`[storage self-test] PASS  ${name}`);
    return { name, passed: true };
  } catch (err) {
    console.error(`[storage self-test] FAIL  ${name}`, err);
    return { name, passed: false, error: err };
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export async function runStorageSelfTest() {
  const results = [];

  results.push(
    await check("SavedItem round trip", async () => {
      const saved = await storage.saveItem({
        type: "note",
        title: "self-test item",
        content: "hello from the self-test",
        sourceRef: null,
      });
      const fetched = await storage.getSavedItem(saved.id);
      assert(fetched && fetched.title === "self-test item", "saved item did not round-trip");

      await storage.deleteSavedItem(saved.id);
      const afterDelete = await storage.getSavedItem(saved.id);
      assert(afterDelete === null, "saved item was not deleted");
    })
  );

  results.push(
    await check("TabSnapshot round trip", async () => {
      const snapshot = await storage.captureTabSnapshot({
        scope: "window",
        tabs: [{ url: "https://example.com", title: "Example", pinned: false, groupId: -1 }],
        windowLayout: {},
      });
      const fetched = await storage.getTabSnapshot(snapshot.id);
      assert(fetched && fetched.tabs.length === 1, "snapshot did not round-trip");

      await storage.deleteTabSnapshot(snapshot.id);
      const afterDelete = await storage.getTabSnapshot(snapshot.id);
      assert(afterDelete === null, "snapshot was not deleted");
    })
  );

  results.push(
    await check("Note round trip", async () => {
      const note = await storage.addNote({ text: "self-test note" });
      const all = await storage.listNotes();
      assert(
        all.some((n) => n.id === note.id && n.text === "self-test note"),
        "note did not round-trip"
      );

      await storage.deleteNote(note.id);
      const afterDelete = await storage.listNotes();
      assert(!afterDelete.some((n) => n.id === note.id), "note was not deleted");
    })
  );

  results.push(
    await check("UndoEntry round trip", async () => {
      const entry = await storage.pushUndoEntry({ action: "self-test", payload: { ok: true } });
      const all = await storage.listUndoEntries();
      assert(
        all.some((e) => e.id === entry.id && e.action === "self-test"),
        "undo entry did not round-trip"
      );

      await storage.deleteUndoEntry(entry.id);
      const afterDelete = await storage.listUndoEntries();
      assert(!afterDelete.some((e) => e.id === entry.id), "undo entry was not deleted");
    })
  );

  const passed = results.filter((r) => r.passed).length;
  console.log(`[storage self-test] ${passed}/${results.length} passed`);
  return results;
}
