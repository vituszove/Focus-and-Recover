// ============================================================
// CONNECTIVITY SPIKE — TEMPORARY, NOT PRODUCTION CODE.
// Tests one thing only: can this extension's service worker reach
// https://api.anthropic.com via fetch()? Does not implement
// summarizeText, does not touch the Reader UI or consent flow, does
// not persist any credential anywhere.
//
// The API key is NEVER hardcoded here and never written to storage —
// it exists only as the argument you pass when you call this function
// from the service worker's own DevTools console, for the lifetime of
// that one call.
//
// DELETE THIS FILE (and its two-line wiring in service-worker.js) once
// the spike is done — it is not meant to survive into Phase 8B.
// ============================================================

export async function runAnthropicConnectivitySpike(apiKey) {
  if (!apiKey || typeof apiKey !== "string") {
    console.error(
      '[spike] pass your own API key as an argument, e.g.\n' +
      "  await self.runAnthropicConnectivitySpike('sk-ant-...')\n" +
      "The key is used only in memory for this one call — nothing here stores it."
    );
    return { ok: false, stage: "missing-key" };
  }

  const startedAt = Date.now();
  let response;

  try {
    response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        // Anthropic requires this explicit opt-in header to allow a
        // request whose Origin is a browser context at all (extension
        // origins included) — without it, expect a CORS-shaped failure
        // before any HTTP status is ever returned.
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 16,
        messages: [{ role: "user", content: "Return the word OK." }],
      }),
    });
  } catch (networkErr) {
    // fetch() throwing (not resolving to a Response at all) is the
    // signature of a CORS block, a blocked/missing host permission, or
    // a pure network failure — there is no HTTP status to read here,
    // which is itself diagnostic.
    console.error("[spike] fetch() threw before any response was received:", networkErr);
    return { ok: false, stage: "fetch-threw", errorMessage: String(networkErr) };
  }

  const elapsedMs = Date.now() - startedAt;

  let rawBody;
  try {
    rawBody = await response.text();
  } catch (readErr) {
    console.error("[spike] got an HTTP response but could not read its body:", readErr);
    return { ok: false, stage: "body-unreadable", status: response.status, elapsedMs, errorMessage: String(readErr) };
  }

  let parsedBody = null;
  let parseError = null;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch (err) {
    parseError = String(err);
  }

  console.log("[spike] HTTP status:", response.status, "| elapsed:", elapsedMs, "ms");
  console.log("[spike] raw body:", rawBody);

  return {
    ok: response.ok,
    stage: "got-response",
    status: response.status,
    elapsedMs,
    parsedBody,
    parseError,
    rawBodyPreview: rawBody.slice(0, 500),
  };
}
