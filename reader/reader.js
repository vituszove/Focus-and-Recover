// Reader view. Fetches the extraction result the command menu handed
// off (by readerId) and renders it with adjustable typography/contrast.
// If extraction failed, shows a plain fallback with a link back to the
// original page — the original tab was never touched, so nothing is lost.

import { callTool } from "../shared/tool-client.js";

const params = new URLSearchParams(location.search);
const readerId = params.get("id");

const contentEl = document.getElementById("reader-content");
const originalLinkEl = document.getElementById("original-link");
const fontDecreaseEl = document.getElementById("font-decrease");
const fontIncreaseEl = document.getElementById("font-increase");
const themeToggleEl = document.getElementById("theme-toggle");

// AI consent panel elements (Phase 8A)
const summarizeBtn = document.getElementById("summarize-btn");
const aiPanel = document.getElementById("ai-panel");
const aiStateDisclosure = document.getElementById("ai-state-disclosure");
const aiStateProcessing = document.getElementById("ai-state-processing");
const aiStateResult = document.getElementById("ai-state-result");
const aiProviderNameEl = document.getElementById("ai-provider-name");
const aiWordCountEl = document.getElementById("ai-word-count");
const aiPreviewEl = document.getElementById("ai-preview");
const aiCancelBtn = document.getElementById("ai-cancel-btn");
const aiSendBtn = document.getElementById("ai-send-btn");
const aiCloseBtn = document.getElementById("ai-close-btn");
const aiResultTextEl = document.getElementById("ai-result-text");

// Fixed for now — Phase 8A never actually contacts a provider, so this
// names the provider the disclosure describes sending to once a real
// call is wired up, not one that receives anything today.
const PROVIDER_NAME = "AI provider (not yet connected)";

let fontSize = 18;
const THEMES = ["theme-light", "theme-sepia", "theme-dark"];
let themeIndex = 0;

function applyFontSize() {
  document.documentElement.style.setProperty("--reader-font-size", `${fontSize}px`);
}

fontDecreaseEl.addEventListener("click", () => {
  fontSize = Math.max(14, fontSize - 2);
  applyFontSize();
});

fontIncreaseEl.addEventListener("click", () => {
  fontSize = Math.min(28, fontSize + 2);
  applyFontSize();
});

themeToggleEl.addEventListener("click", () => {
  document.body.classList.remove("theme-sepia", "theme-dark");
  themeIndex = (themeIndex + 1) % THEMES.length;
  if (THEMES[themeIndex] !== "theme-light") {
    document.body.classList.add(THEMES[themeIndex]);
  }
});

function renderFallback(sourceUrl) {
  contentEl.innerHTML = "";
  const msg = document.createElement("p");
  msg.className = "reader-fallback";
  msg.textContent = "We couldn't build a clean reading view for this page. The original page is still open in its own tab, or use the link above.";
  contentEl.appendChild(msg);
  if (sourceUrl) originalLinkEl.href = sourceUrl;
}

function renderContent(data) {
  contentEl.innerHTML = "";
  originalLinkEl.href = data.sourceUrl || "#";

  if (!data.extractionOk) {
    renderFallback(data.sourceUrl);
    return;
  }

  const h1 = document.createElement("h1");
  h1.textContent = data.title || "Untitled";
  contentEl.appendChild(h1);

  const paragraphs = data.text.split("\n\n").filter((p) => p.trim().length > 0);
  for (const para of paragraphs) {
    const p = document.createElement("p");
    p.textContent = para;
    contentEl.appendChild(p);
  }
}

// ---------------------------------------------------------------------
// AI consent state machine (Phase 8A)
//
// States: idle -> disclosure -> processing -> result
//                      ^-------- cancel --------|
//
// "idle" is just the button being visible/hidden; there is no state
// object beyond which panel div is un-hidden. Every transition is a
// direct user click — nothing here can move forward on its own.
// ---------------------------------------------------------------------

let readerData = null; // set once getReaderContent resolves

function showAiState(stateEl) {
  aiPanel.hidden = false;
  for (const el of [aiStateDisclosure, aiStateProcessing, aiStateResult]) {
    el.hidden = el !== stateEl;
  }
}

function closeAiPanel() {
  aiPanel.hidden = true;
}

function openDisclosure() {
  const text = readerData.text;
  const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
  const preview = text.length > 200 ? `${text.slice(0, 200)}…` : text;

  aiProviderNameEl.textContent = PROVIDER_NAME;
  aiWordCountEl.textContent = `${wordCount} words`;
  aiPreviewEl.textContent = preview;

  showAiState(aiStateDisclosure);
}

async function sendToProvider() {
  showAiState(aiStateProcessing);

  try {
    // This call is expected to fail — summarizeText is a stub in
    // Phase 8A. Nothing has been sent anywhere by the time this
    // rejects; the tool throws before doing anything with the input.
    await callTool("summarizeText", { text: readerData.text, title: readerData.title });
    // Unreachable while the stub is in place, kept for when a real
    // provider call replaces the stub and can actually resolve.
    aiResultTextEl.textContent = "Unexpected: provider call succeeded but Phase 8A has no result renderer for it.";
  } catch (err) {
    if (err.code === "PROVIDER_NOT_IMPLEMENTED") {
      aiResultTextEl.textContent =
        "Provider not implemented yet — nothing was sent. This build only wires up the consent flow (Phase 8A); the actual AI call comes later.";
    } else {
      aiResultTextEl.textContent = `Could not summarize: ${err.message}`;
    }
  }

  showAiState(aiStateResult);
}

summarizeBtn.addEventListener("click", openDisclosure);
aiCancelBtn.addEventListener("click", closeAiPanel);
aiSendBtn.addEventListener("click", sendToProvider);
aiCloseBtn.addEventListener("click", closeAiPanel);

async function updateSummarizeAvailability() {
  if (!readerData?.extractionOk) {
    summarizeBtn.hidden = true;
    return;
  }

  let localOnly = false;
  try {
    ({ enabled: localOnly } = await callTool("getLocalOnlyMode", {}));
  } catch {
    // If the check itself fails, fail closed: do not offer AI summarization.
    localOnly = true;
  }

  summarizeBtn.hidden = localOnly;
}

// ---------------------------------------------------------------------

applyFontSize();

if (!readerId) {
  renderFallback(null);
} else {
  callTool("getReaderContent", { readerId })
    .then((data) => {
      readerData = data;
      renderContent(data);
      updateSummarizeAvailability();
    })
    .catch(() => renderFallback(null));
}
