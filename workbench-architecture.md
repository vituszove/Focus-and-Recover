# Focus and Recover — system architecture

*Architecture · Pre-implementation*

A layered design for the privacy-first browser workbench defined in the market research: a deterministic core that works with no account and no network, a set of typed tool contracts, and an AI agent that is deferred, thin, and never trusted with direct browser access.

**Governing rule:** the deterministic core must be able to ship, work, and earn trust with Layer 3 deleted entirely. Every design decision below is checked against that — if a feature only makes sense because "the AI will need it later," it does not belong in the MVP.

**Legend**
- Layer 1 — deterministic core
- Layer 2 — tool contracts
- Layer 3 — AI agent (deferred)

## Contents

1. [Architecture overview](#01-architecture-overview)
2. [System diagram](#02-system-diagram)
3. [Execution contexts](#03-execution-contexts)
4. [Layer responsibilities](#04-layer-responsibilities--the-service-worker-vs-content-script-split)
5. [Logic vs tool vs agent](#05-application-logic-vs-tool-vs-agent)
6. [Tool contract](#06-initial-tool-contract)
7. [Message passing](#07-message-passing-design)
8. [Consent boundary](#08-consent--privacy-boundary)
9. [Data model](#09-minimal-data-model)
10. [Testing strategy](#10-testing-strategy)
11. [Implementation roadmap](#11-phased-implementation-roadmap)
12. [Future agent evolution](#12-future-agent-evolution)
13. [Decisions & trade-offs](#13-architectural-decisions--trade-offs)
14. [What not to build yet](#14-what-not-to-build-yet)
15. [Recommended next step](#recommended-next-step)

---

## 01 Architecture overview

Three layers, one direction of dependency. The core never imports the agent. The agent never touches the browser except through tools. Application logic is intentionally the largest, least glamorous layer — it is the product.

- **L1 — Deterministic browser core.** Command menu, snapshot engine, storage, reader extraction, search, import/export. No LLM calls anywhere in this layer. Fully unit- and integration-testable without a network connection.
- **L2 — Tool contracts.** A narrow, typed API surface in front of a subset of Layer 1's capabilities. Tools are boring on purpose — same input, same output, every time. They are called by the UI today and, later, by the agent — never the reverse.
- **L3 — AI agent.** A single-purpose reasoning step that receives already-extracted text from a tool call and returns a cited result. It cannot read the DOM, call browser APIs, or open storage. It does not exist in the MVP build.

The dependency direction is the whole point: `L3 → L2 → L1`. Deleting L3 leaves a complete product. Deleting L2 would break nothing today, since the UI could theoretically call L1 directly — L2 exists as a seam we cut *now*, while it's cheap, so the agent has somewhere safe to stand later.

## 02 System diagram

High-level shape of the extension. Solid arrows are calls that exist in the MVP; the amber path is inactive until Phase 8.

```mermaid
flowchart TB
  U["User"] --> UI["Extension UI<br/>popup · command menu · options"]
  UI --> SW["Service worker<br/>(background)"]
  SW --> CS["Content script<br/>(per tab, on demand)"]
  CS --> PAGE["Web page DOM"]
  SW --> STORE[("Local storage<br/>IndexedDB")]
  UI -.opt-in, consent gate.-> AGENT["AI agent<br/>(Phase 8, off by default)"]
  AGENT -."tool calls only".-> SW

  classDef l1 fill:#e4e8ea,stroke:#3b4a54,color:#1b201d;
  classDef l2 fill:#dcede8,stroke:#1f7a68,color:#1b201d;
  classDef l3 fill:#f2e5d2,stroke:#a86420,color:#1b201d,stroke-dasharray: 4 3;
  classDef neutral fill:#fbfbf9,stroke:#b9bcb2,color:#1b201d;

  class SW,CS,STORE,PAGE l1
  class UI neutral
  class AGENT l3
```

The agent box is dashed and reachable only through the service worker's tool surface — never directly to storage or the page.

## 03 Execution contexts

Chrome extensions force this separation whether you design for it or not. The question is where each responsibility *should* sit, given each context's lifetime and privileges.

| Context | Lifetime | Owns | Does not own |
|---|---|---|---|
| **Popup / command menu** | Open only while visible; destroyed on close | Rendering, keyboard nav, dispatching user intents, displaying results already computed elsewhere | Any persistent state — a closed popup must never be where "the truth" lives |
| **Background service worker** | Event-driven, can be killed and woken by the browser at any time | Snapshot engine, storage reads/writes, search index, tool dispatch, message routing, tab/window lifecycle events | DOM access — service workers have none |
| **Content script** | Injected per tab, only when a page-level action is invoked | Reader extraction, selection capture — anything that requires the live DOM | Storage, cross-tab state, decisions about *whether* to act — it executes, the service worker decides |
| **Storage layer** | Persistent, origin-scoped to the extension | Saved items, snapshots, notes, undo history — accessed only through the service worker | Business logic — it is a data store, not a place to put decisions |
| **Options / settings page** | Open only when visited | Local-only-mode toggle, provider disclosure, permission review, export/import UI | Runtime behavior — it configures state the other contexts read, it doesn't act itself |

The pattern across every row: **content script and popup are transient and untrusted with truth; the service worker is the only long-lived authority.** This is not a stylistic choice — it's forced by the platform (popups and content scripts are killed constantly), but it also happens to be exactly the shape that keeps the deterministic core coherent once an agent shows up later, since the agent will talk to that same single authority.

## 04 Layer responsibilities & the service-worker vs. content-script split

The split is not "background vs. page" — it's **"needs the live DOM" vs. "doesn't."** That single question routes every capability correctly.

| Capability | Context | Why |
|---|---|---|
| `searchLibrary()` | Service worker | Reads an index built from already-stored data. No page involved at all. |
| `saveItem()` | Service worker | Writes to IndexedDB. The content it saves was already extracted and handed over — it doesn't reach back into the page itself. |
| `getSnapshot()` / `restoreSnapshot()` | Service worker | Operates on `chrome.tabs` / `chrome.sessions` APIs and storage — both background-only APIs, no DOM needed. |
| `extractReadableContent()` | Content script (invoked by SW) | Requires the live, rendered DOM of a specific tab. Cannot be done from the background. |
| `getSelection()` | Content script (invoked by SW) | Selection state exists only inside the page's rendering context. |

**Reasoning.** A content script is expensive and risky to keep resident: it's per-tab, it multiplies with every open tab, and it's the closest thing the extension has to "running inside someone else's page." So it should do exactly one job — reach into the DOM when explicitly asked — and hand the result back immediately. Everything that *doesn't* strictly need the DOM should be pulled back into the service worker, where there's one instance, one source of truth, and no per-page attack surface. This is also why the agent (Layer 3) is designed to never talk to a content script directly: one fewer context that has to reason about consent and injection safety.

## 05 Application logic vs. tool vs. agent

The determining question for each row is: *is this deterministic, is it reused by more than one caller, and does it require judgment on unstructured input?*

| Capability | App logic | Tool | Agent |
|---|---|---|---|
| Command menu UI, keyboard routing | ✅ | | |
| Undo stack management | ✅ | | |
| Tab snapshot capture / restore | ✅ (orchestration) | ✅ (as `getSnapshot`/`restoreSnapshot`) | |
| Reader-mode DOM extraction | | ✅ `extractReadableContent` | |
| Text selection capture | | ✅ `getSelection` | |
| Save / search local library | | ✅ `saveItem`, `searchLibrary` | |
| Import / export formatting | ✅ | | |
| Permission request flow | ✅ | | |
| Consent / provider-disclosure UI | ✅ | | |
| Summarize extracted text with citations | | | ✅ (deferred) |
| Extract facts / tables from text | | | ✅ (deferred) |
| Deciding *whether* to call the agent | ✅ (the user decides, via UI) | | |

- **App logic** — orchestrates and renders; deterministic but not reusable enough to warrant a contract (e.g. no one but the command menu will ever call "route keyboard input").
- **Tool** — deterministic *and* reusable across callers (UI today, agent later); worth the overhead of a typed input/output contract and independent tests.
- **Agent** — only for steps that require interpreting unstructured natural-language content and cannot be specified as a fixed input→output rule.

**Notice what's absent.** Nothing in the MVP row set is an agent. That's the research talking, not caution for its own sake — the whole "Focus and Recover" scope is deterministic by definition.

## 06 Initial tool contract

Seven tools — the minimum that covers the MVP's application logic and gives Layer 3 something to call later without adding a single tool "for the AI."

| Tool | Purpose | Input | Output | Errors | Permission | Context | Agent-exposable? |
|---|---|---|---|---|---|---|---|
| `getSelection` | Capture current selection in a tab | `tabId` | `{ text, spans[] }` | `NO_SELECTION`, `TAB_NOT_FOUND` | `activeTab` | Content script | Yes — read-only, user-invoked |
| `extractReadableContent` | Parse a page into clean article content with a fallback to raw page | `tabId` | `{ text, title, sourceUrl, excerptSpans[], extractionOk: bool }` | `EXTRACTION_FAILED` (non-fatal, falls back), `TAB_NOT_FOUND` | `activeTab` | Content script | Yes — this is the primary agent input path |
| `saveItem` | Persist a page, selection, or note to local library | `{ content, sourceUrl, type, spans? }` | `{ itemId, savedAt }` | `STORAGE_FULL`, `INVALID_CONTENT` | None beyond storage | Service worker | No — write action stays user-initiated only |
| `searchLibrary` | Query saved items, tabs, notes by text | `{ query, filters? }` | `{ results[] }` | `INDEX_UNAVAILABLE` | None | Service worker | Deferred — only if a future agent needs "find related saved items" |
| `getSnapshot` | Read a saved tab/session snapshot | `sessionId` | `{ tabs[], windowLayout, capturedAt }` | `SNAPSHOT_NOT_FOUND` | None beyond storage | Service worker | No — out of agent scope entirely |
| `restoreSnapshot` | Reopen a saved tab/session snapshot | `sessionId` | `{ restoredTabIds[] }` | `SNAPSHOT_NOT_FOUND`, `PARTIAL_RESTORE` | `tabs` | Service worker | No — mutates browser state; never agent-callable |
| `captureSnapshot` | Create a snapshot of current tabs/window on demand or on interval | `{ scope: "window" \| "all" }` | `{ sessionId, tabCount }` | `NO_TABS` | `tabs` | Service worker | No |

**Why these seven and not more.** Every tool here backs a capability already listed in the MVP scope. There is no `summarize()` tool — summarization is an agent behavior that *consumes* the output of `extractReadableContent`, it isn't a tool itself. Notice also that the two most powerful mutating tools — `saveItem` and `restoreSnapshot` — are marked non-agent-callable by design, not by omission: an agent should never be the thing that writes to storage or reopens tabs.

## 07 Message-passing design

One request shape, one response shape, used for every hop. The service worker is always the router — UI and content scripts never talk to each other directly.

```mermaid
sequenceDiagram
  participant UI as Command menu / popup
  participant SW as Service worker
  participant CS as Content script
  participant PG as Web page

  UI->>SW: TOOL_CALL { tool: "extractReadableContent", input: { tabId } }
  SW->>SW: check permission + tab validity
  SW->>CS: inject (if not present) + EXTRACT_REQUEST
  CS->>PG: read DOM
  PG-->>CS: rendered content
  CS-->>SW: EXTRACT_RESULT { text, spans, extractionOk }
  SW-->>UI: TOOL_RESULT { ok: true, data }
  Note over UI,SW: on failure at any hop
  SW-->>UI: TOOL_RESULT { ok: false, error: { code, message } }
```

Contract shape (structure, not implementation):

```text
// Every message on every hop follows this envelope
Request  = { id, tool: ToolName, input: object }
Response = { id, ok: boolean, data?: object, error?: { code, message } }

// The service worker is the only context allowed to originate
// a content-script message; UI never messages a content script directly.
```

**Why route everything through the service worker.** Three reasons. First, permission and consent checks need exactly one enforcement point — put it anywhere else and it can be bypassed by a caller that doesn't know to check. Second, content scripts come and go per tab; the service worker is the only context that reliably knows which tab is valid right now. Third, this is the exact chokepoint the agent will later be forced through — designing the message contract around "one router, one envelope shape" now means Layer 3 in Phase 8 is just another caller of an interface that already exists, not a redesign.

## 08 Consent & privacy boundary

The tool boundary controls *what* can be called. It does not, by itself, control *whether the user agreed*. Those are enforced at different points on purpose.

```mermaid
flowchart LR
  A["User clicks<br/>'Summarize with AI'"] --> B["Disclosure UI:<br/>shows exact text + provider"]
  B --> C{"User confirms?"}
  C -- No --> X["Nothing sent.<br/>No tool call made."]
  C -- Yes --> D["extractReadableContent()<br/>tool call"]
  D --> E["Agent receives text<br/>+ marks processing state"]
  E --> F["Summary + source spans<br/>returned to UI"]

  classDef l2 fill:#dcede8,stroke:#1f7a68,color:#1b201d;
  classDef l3 fill:#f2e5d2,stroke:#a86420,color:#1b201d;
  classDef gate fill:#fbfbf9,stroke:#b9bcb2,color:#1b201d;
  class D l2
  class E,F l3
  class A,B,C,X gate
```

| Enforcement point | Lives in | Enforces |
|---|---|---|
| Explicit user action | App logic (UI) | No code path reaches the agent without a direct click — never a side effect of navigation, save, or search |
| Content disclosure | App logic (UI) | The exact text and character count about to be sent is shown before confirmation, not after |
| Provider disclosure | App logic (UI) + settings | Which external provider (or "local model") is named, every time, not buried in settings |
| Local-only mode | App logic (global setting, checked in service worker) | When on, the service worker refuses to route any `AGENT_CALL` message at all — the switch lives above the agent, not inside it |
| Permission boundary | Tool layer (service worker) | A tool call fails closed if the required browser permission isn't granted, regardless of who's calling it |
| Processing status | App logic (UI), sourced from tool/agent state | Visible "sending / processed / failed" state — never a silent background call |

**Structural, not disciplinary.** The reason to spread this across *two* layers (app logic gates the decision, the tool layer gates the capability) instead of trusting the agent to "behave" is that an agent's behavior is a prompt away from changing. A UI gate and a service-worker permission check are not. If Layer 3 is ever swapped, extended, or misconfigured, the worst case is a failed tool call — not a silent leak.

## 09 Minimal data model

Six entities, all local, all in IndexedDB (or equivalent). No vector store, no auth table, no sync metadata — none are required by the MVP scope.

| Entity | Key fields | Notes |
|---|---|---|
| **SavedItem** | `id, type (page\|selection\|note), title, content, sourceRef, createdAt, tags[]` | The unit returned by `searchLibrary` |
| **SourceRef** | `url, capturedAt, extractionOk` | Embedded in SavedItem — this is what makes results "source-preserving" |
| **ExtractionSpan** | `start, end, text` | Offsets into the original extracted text; lets a later summary point back to an exact passage |
| **TabSnapshot** | `id, capturedAt, scope, tabs[] {url, title, pinned, groupId}, windowLayout` | One row per capture; restore reads this directly |
| **Note** | `id, itemId?, text, createdAt` | Optionally attached to a SavedItem, or standalone |
| **UndoEntry** | `id, action, payload, createdAt, expiresAt` | Short-lived ring buffer, not permanent history — enough to reverse the last N destructive actions |

Every entity above already exists to satisfy Layer 1 requirements from the research (source-preserving, reversible, portable). `ExtractionSpan` is the only field set that's also exactly what a future cited-summary needs — it's shared infrastructure, not AI-specific infrastructure.

## 10 Testing strategy

Mapped to the research's own validation thresholds (90% restore, 85% extraction, zero confusion about data flow).

| Test type | Layer | Validates | Example |
|---|---|---|---|
| **Unit** | L1 | Pure functions: undo stack transitions, snapshot diffing, search ranking | Given a stored snapshot, restoring twice produces idempotent tab state |
| **Integration** | L1 + L2 | Tool contracts against real storage / real (headless) tabs | `saveItem` → `searchLibrary` round-trip returns the saved item |
| **Browser-extension (e2e)** | All L1 contexts together | Real Chrome behavior: pinned tabs, tab groups, incognito, restart | Close window with 20 tabs (5 pinned, 2 grouped) → restore → assert exact layout |
| **Extraction corpus** | L2 | Reader extraction success rate across page archetypes | Fixed set of saved article/table/SPA/paywall pages, scored against the 85% threshold |
| **Agent evaluation** | L3 (Phase 8 only) | Summary faithfulness, citation accuracy — *not* browser behavior | Given fixed extracted text, does the returned span actually contain the claim? |

The important separation: agent evaluation never needs a real browser (it consumes tool output, not pages), and browser-extension tests never need the agent. They can be built, run, and gated in CI completely independently — which is the payoff of the layering, not just a nice side effect.

## 11 Phased implementation roadmap

Eight phases. Each one should be shippable and demoable on its own — none depend on a phase that comes after them.

### Phase 01 — Extension skeleton
- **Build:** Manifest, empty popup, command-menu shell, background service worker that logs lifecycle events
- **Not:** Any real feature logic, any storage schema yet
- **Test:** Extension loads unpacked, popup opens, service worker survives a reload
- **Milestone:** Ctrl/Cmd+Shift+K opens an empty command menu

### Phase 02 — Local storage
- **Build:** IndexedDB schema for the six entities above, a thin storage access module in the service worker
- **Not:** Any UI for it yet, no sync, no encryption
- **Test:** Unit tests: write/read/delete round-trip for each entity
- **Milestone:** Data survives a service-worker restart and a browser restart

### Phase 03 — Save / search
- **Build:** `saveItem`, `searchLibrary` as real tool contracts; command-menu UI for both
- **Not:** Reader extraction yet — save raw selected text or URL+title only
- **Test:** Integration: save 50 items, search returns correct subset under 100ms
- **Milestone:** User can save a selection and find it again by keyword

### Phase 04 — Tab snapshot / restore / undo
- **Build:** `captureSnapshot`, `getSnapshot`, `restoreSnapshot`, undo stack for close/save actions
- **Not:** Automatic/scheduled snapshotting yet — manual trigger only
- **Test:** e2e: pinned tabs, tab groups, multi-window restore fidelity
- **Milestone:** Close a 15-tab window, restore it exactly, undo an accidental close

### Phase 05 — Reader extraction
- **Build:** `extractReadableContent` content script, fallback-to-original-page path, reader view UI (typography, contrast)
- **Not:** Site-specific selector overrides — plain heuristic extraction only
- **Test:** Extraction corpus run across article/table/SPA/paywall archetypes
- **Milestone:** 85%+ extraction success on the article-page test set; graceful fallback on the rest

### Phase 06 — Tool contracts finalized
- **Build:** Formalize all 7 tools behind one message envelope; error codes standardized; permission checks centralized in the service worker
- **Not:** No new capabilities — this phase is a refactor/hardening pass on Phases 2-5
- **Test:** Contract tests: every tool rejects malformed input and missing permissions identically
- **Milestone:** Every existing feature routes through a named tool call, none bypass it

### Phase 07 — Testing & reliability
- **Build:** Full e2e suite against the research's own thresholds; telemetry-free reliability logging (local only)
- **Not:** No new features — this phase exists to hit the launch bar
- **Test:** Run the validation plan's own four scenarios with real testers
- **Milestone:** ≥90% restore success, ≥85% extraction success, zero destructive-action complaints

### Phase 08 — AI summary / extraction *(Layer 3 begins here)*
- **Build:** Consent UI, one agent call (summarize-with-citations) wired to `extractReadableContent` output, local-only-mode switch
- **Not:** No multi-step agent, no autonomous browsing, no second agent yet
- **Test:** Agent evaluation corpus: citation accuracy against fixed extracted text
- **Milestone:** User can opt in, see exactly what's sent, and get a cited summary — or turn it off entirely with no functional loss elsewhere

## 12 Future agent evolution

Not built now — shown only to confirm the current design doesn't box the future in.

```mermaid
flowchart TB
  U["User"] --> UI["Command / UI"]
  UI --> CONSENT["Consent gate"]
  CONSENT --> AGENT["Summarizer agent"]
  AGENT --> TOOLS["Tool contracts"]
  TOOLS --> CORE["Deterministic browser core"]
  CORE --> RESULT["Source-preserving result"]

  classDef l3 fill:#f2e5d2,stroke:#a86420,color:#1b201d;
  classDef l2 fill:#dcede8,stroke:#1f7a68,color:#1b201d;
  classDef l1 fill:#e4e8ea,stroke:#3b4a54,color:#1b201d;
  class AGENT l3
  class TOOLS l2
  class CORE l1
```

A second agent — say, a Critic that checks the Summarizer's citations actually appear in the source spans before showing the result to the user — slots in *beside* the Summarizer, not inside the core:

```mermaid
flowchart LR
  AGENT["Summarizer agent"] --> DRAFT["Draft summary + claimed spans"]
  DRAFT --> CRITIC["Critic agent"]
  CRITIC -- "spans verified" --> RESULT["Shown to user"]
  CRITIC -- "spans don't match" --> RETRY["Flagged / discarded"]
  TOOLS["Tool contracts"] -.same interface.-> AGENT
  TOOLS -.same interface.-> CRITIC

  classDef l3 fill:#f2e5d2,stroke:#a86420,color:#1b201d;
  classDef l2 fill:#dcede8,stroke:#1f7a68,color:#1b201d;
  class AGENT,CRITIC l3
  class TOOLS l2
```

Because both agents consume the same tool contracts and neither touches the browser core directly, adding the Critic is purely additive — Layer 1 and Layer 2 don't change at all. That's the payoff of paying the seam cost now.

## 13 Architectural decisions & trade-offs

| Decision | Trade-off accepted | Why it's worth it |
|---|---|---|
| Service worker as single router for all messages | Extra hop vs. letting UI talk to content scripts directly | One enforcement point for permissions/consent; the seam the agent will use later already exists |
| Tool layer exists before any agent does | More upfront structure than a "just call storage directly" MVP | Refactoring app logic into tool contracts *after* an agent depends on ad hoc internals is much more expensive than building the seam first |
| Consent enforced in app logic, not inside the agent | Duplicate-feeling checks (UI gate + service-worker permission check) | Privacy holds even if the agent's prompt or provider changes; it isn't the agent's job to remember to ask |
| No vector DB / RAG for Phase 8 | Summarization only works on the currently-open page's extracted text, not "search across my whole library semantically" | Not in the MVP scope at all; adding one now would be infrastructure built for a feature that doesn't exist yet |
| Single-agent, single-call design (no loop, no autonomy) | Agent can't do multi-step research or navigate on its own | Directly matches the research's warning against "another AI sidebar"; a bounded call is also far easier to make trustworthy and testable |

## 14 What not to build yet

- Any agent, agent loop, or multi-agent orchestration
- Autonomous page navigation or browsing by AI
- Direct DOM/storage/browser-API access from anything called "agent"
- Cloud sync, accounts, or authentication
- Vector database or embedding-based retrieval
- Site-specific extraction overrides (progressive, post-MVP per the research)
- Firefox/cross-browser support
- Any UI surface for AI settings beyond a single local-only-mode toggle

## Recommended next step

Build Phase 1 only: the extension skeleton. Manifest v3, an empty command-menu popup that opens on Ctrl/Cmd+Shift+K, and a background service worker that does nothing but log its own install/wake/sleep lifecycle to the console.

*Why this and nothing more:* it's the smallest slice that proves the two load-bearing execution contexts (popup, service worker) actually exist and communicate, before a single byte of storage schema or feature logic depends on that being true.

---

Based on `MARKET_RESEARCH.md` (2026-08-23). No implementation code included by design — this document is the seam plan for the phases above.
