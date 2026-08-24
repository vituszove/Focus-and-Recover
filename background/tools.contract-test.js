// Manual contract test for the tool layer. Not a test framework — same
// reasoning as storage.self-test.js. Verifies the Phase 6 milestone:
// every tool rejects malformed input (and an unknown tool name) with a
// coded error, uniformly, regardless of which specific code it uses.

import { callTool } from "./tools.js";

async function expectError(label, run) {
  try {
    await run();
    console.error(`[tools contract-test] FAIL  ${label} (expected an error, got a result)`);
    return { label, passed: false };
  } catch (err) {
    if (!err.code) {
      console.error(`[tools contract-test] FAIL  ${label} (error missing .code)`, err);
      return { label, passed: false };
    }
    console.log(`[tools contract-test] PASS  ${label} -> ${err.code}`);
    return { label, passed: true };
  }
}

export async function runToolsContractTest() {
  const results = [];

  results.push(await expectError("unknown tool name", () => callTool("notARealTool", {})));
  results.push(await expectError("saveItem missing content", () => callTool("saveItem", { type: "note" })));
  results.push(await expectError("saveItem missing type", () => callTool("saveItem", { content: "x" })));
  results.push(await expectError("getSnapshot missing sessionId", () => callTool("getSnapshot", {})));
  results.push(
    await expectError("restoreSnapshot unknown sessionId", () =>
      callTool("restoreSnapshot", { sessionId: "does-not-exist" })
    )
  );
  results.push(
    await expectError("extractReadableContent missing tabId", () => callTool("extractReadableContent", {}))
  );
  results.push(await expectError("getReaderContent missing readerId", () => callTool("getReaderContent", {})));
  results.push(await expectError("openUrl missing url", () => callTool("openUrl", {})));
  results.push(await expectError("undoLastAction with nothing to undo", () => callTool("undoLastAction", {})));

  const passed = results.filter((r) => r.passed).length;
  console.log(`[tools contract-test] ${passed}/${results.length} passed`);
  return results;
}
