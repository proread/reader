---
title: EPUB Engine - Plan
type: feat
date: 2026-11-14
topic: epub-engine
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-brainstorm
execution: code
deepened: 2026-11-14
---

# EPUB Engine - Plan

## Goal Capsule

- **Objective:** EPUBs in Proread render as the real book through a maintained engine, with no loss of the highlights, citations, and agent features users already depend on.
- **Authority:** the Product Contract defines what to build (R/F/AE IDs). The Planning Contract defines how (KTDs). If they conflict, the Product Contract wins and the conflict is surfaced rather than resolved silently. Repo conventions in `CLAUDE.md` override both on style and process.
- **Seeded from:** `docs/ideation/2026-11-14-reader-roadmap-ideation.html` (ideas 1, 2, 3).
- **Open blockers:** none.
- **Execution profile:** Deep, 10 units in four phases (foundations, isolated engine, parity, cutover). U1–U3 can land independently of the engine.
- **Stop conditions:**
  - If the U4 spike can't serve or isolate the reader frame (scheme serving, dev proxy, CSP), evaluate the alternative isolation mechanism inside the spike: an opaque-origin sandboxed frame like `ArtifactViewer`. Stop and surface only if neither works.
  - Stop and surface if foliate-js itself fails inside a working isolated frame. The fallback is Readium ts-toolkit, a scope change.
  - Stop and surface if the U6 headless placement count is lower than the classic viewer's on the corpus (fixture sidecars, excluding fixed-layout per KTD11).
  - Stop and surface if any requirement can only be met by keeping book scripts executable.
- **Tail ownership:** the classic EPUB path is deleted only in U10, after the scorecard gate in R27 passes. Until then both paths coexist behind the `epub.engine` setting.
- **Product Contract preservation:** requirements, flows and scope are unchanged in intent. Changes: Outstanding Questions now points to the Planning Contract. R22 and the corpus dependency are reworded to match KTD8 (manifest in repo, books fetched). R27 now reads "matches or beats" to agree with Success Criteria. AE4 now targets a passage outside the first chapter.

---

## Product Contract

### Summary

Replace Proread's hand-built EPUB renderer with an embedded EPUB engine that displays the original book: its own styling and images, scroll and page-turn modes, a real table of contents, in-place footnotes, and a remembered reading position.
Before the swap, add a corpus of difficult books with a measured scorecard, a single location model that every highlight and citation resolves through, and one shared writer for annotation sidecars, so the swap can't silently orphan existing annotations.

### Problem Frame

Proread does not have an EPUB engine.
The indexer unzips each book and rewrites every chapter into its own chunk HTML, and the viewer injects that HTML into the live React DOM.
The consequences show up as unrelated bugs, but they share one cause.
The book's stylesheets are stripped, so every book looks the same and loses its typography.
React re-applies the chapter HTML on re-render, wiping highlight marks and collapsing the reader's selection; a MutationObserver repaints them after the fact.
The table of contents is guessed from the first heading of each chapter file rather than read from the book's navigation document, so it is flat and often wrong.
Cross-chapter links match by file basename, and a footnote click jumps to a different chapter, losing the reader's place.
Reading position is a pixel offset held in memory, so it drifts when the window or font changes and resets on restart.
There is no page-turn mode, no fixed-layout or right-to-left support, and no in-book search.

Annotations make fixing this risky.
Highlights and agent citations point at block ids the current indexer invents. Several schemes are live today: `b-<hash>` with an optional `~N` suffix, `epub-block-N` and its pdf, html and youtube variants, and `zoom-original-p-N`.
Two separate writers produce the sidecar format (the app and the bundled CLI agents use), kept consistent only by an end-to-end round-trip.
A renderer that does not produce those ids would break every existing highlight unless anchoring is unified first.
There is no unit-test layer to catch that regression.
The 45 end-to-end scripts are hand-run and need real books.

### Key Decisions

- **Adopt an engine; don't patch the custom viewer.** Every visible EPUB defect traces to Proread owning the book's DOM, so fixing them one at a time would preserve the cause. foliate-js (MIT, used in production by Foliate 3 and Readest) is the default choice. Readium's TypeScript toolkit (BSD-3) is the fallback if planning finds a blocker.
- **The original book is what the reader sees; the index becomes a sidecar.** The background indexer keeps producing the text index for `proread search` and agent citations, but it no longer sits between the reader and the page. Opening a book never waits on indexing.
- **EPUB only.** The current viewer also renders saved web articles and YouTube transcripts, and those keep using it unchanged. Moving them to a shared engine is a separate decision.
- **The quote is the anchor.** Highlights, citations, position, and back/forward history all resolve through one location model built on the quoted text plus its surrounding context. Indexer block ids become hints. This matches what the code already does when an id goes stale, and it lets anchors survive re-indexing and a renderer change.
- **Old annotations are migrated, never dropped.** Existing citations and highlights keep resolving. Any highlight that can't be relocated in the real book stays in its sidecar, is flagged for the user, and is never deleted or rewritten automatically.
- **Prove before switching.** A corpus scorecard gates the default: the engine ships behind a flag and becomes the default only when it beats the current viewer on the corpus with zero lost annotations. The old EPUB path is then deleted, not kept as a fallback setting.
- **Scroll is the default mode; page-turn is a per-book toggle.** Scroll matches PDF, markdown, and keyboard reading mode, so the app behaves consistently. Readers who prefer pages get them with one control.
- **The book's styling is respected under the app's theme.** Publisher typography stays. The app theme still controls background and text colours so dark themes remain dark, and ⌘+/⌘− scales text.
- **Retire the Original/Brief "zoom" control for EPUB.** Summaries are already agent-written files, and the header slot should mean text size, consistent with PDF. Existing summary files stay on disk and old `zoom-brief` citations still resolve.

### Actors

- A1. Reader: opens, reads, navigates, highlights, and annotates books.
- A2. Terminal agent (Claude Code, Codex, Gemini): searches the library, cites passages, and adds notes through the bundled CLI.
- A3. Background indexer: produces the text index that search and citations use.

### Requirements

**Rendering fidelity**

- R1. An EPUB opens and displays from the original file, with its own stylesheets, fonts, and images, without waiting for indexing.
- R2. The reader can switch between continuous scroll and page-turn without losing their place, and the choice is remembered per book.
- R3. App themes (dark, soft-dark, light, solarized-light) apply to book content so that text and background follow the theme, even where the book declares its own colours.
- R4. ⌘+ and ⌘− change EPUB text size, and the reading position holds across the change.
- R5. Fixed-layout and right-to-left or vertical-text books render as their format intends.
- R6. A book's styles can't affect the rest of the app, and book content can't run scripts against the app.

**Navigation**

- R7. The table of contents comes from the book's own navigation document, keeps its nesting, and highlights the current section.
- R8. Internal links, including cross-chapter links and links with fragments, land on the exact target.
- R9. Footnote and endnote references open in place as a popover, without moving the reader's position; following a note's back-link returns to the reference.
- R10. In-book search finds text across the whole book, and each result opens at the match.
- R11. Back and forward history covers in-book jumps (TOC, links, citations, search results).

**Position**

- R12. Reopening a book, including after an app restart, returns the reader to the same passage, independent of window size, font size, or reading mode.
- R13. The reader can see where they are in the book: the current chapter and progress through it.

**Annotations and agent features (parity)**

- R14. Highlight, Note, Ask, and Quick Explain work on EPUB selections as they do today, and write to the same plain-markdown sidecar.
- R15. Existing highlights and notes made with the current viewer appear in the right place in the new view.
- R16. A highlight that can't be relocated is kept unchanged in its sidecar and surfaced to the reader as unplaced, with its quote and note visible.
- R17. Clicking an agent citation (`[cite:HASH:BLOCK]`) in the terminal or in a markdown note opens the book at the cited passage and briefly marks it, for all existing citation schemes.
- R18. Keyboard reading mode (block cursor, window, and its actions including snips) works on EPUB.
- R19. Read-aloud works on EPUB, following the passage being spoken.
- R20. An agent edit to a book's sidecar shows up in the open book without a reload, as it does today.

**Search and agent index**

- R21. `proread search` and agent citations keep working for EPUBs, and citations an agent produces from the index open at the right passage in the new view.

**Foundations**

- R22. A corpus of public-domain or openly licensed EPUBs is defined in the repo as a hash-pinned manifest, fetched into a git-ignored cache, with synthetic edge cases committed, covering nested contents, footnote-heavy nonfiction, fixed layout, right-to-left and CJK text, very large books, embedded fonts, and malformed packaging.
- R23. A scorecard rates the current viewer and the new engine against the corpus on fidelity, navigation, footnotes, position, annotation placement, and open time, and records the results.
- R24. Every highlight, citation, position, and history entry resolves through a single location model that is anchored on the quoted text with surrounding context, carries indexer block ids only as hints, and still accepts all legacy citation schemes.
- R25. The app and the bundled CLI read and write sidecars through one shared implementation, so the format has a single writer.
- R26. Fast automated tests cover the location model (including legacy schemes), sidecar read and write, navigation-document parsing, and corpus annotation placement, and run without a real agent or a hand-run script.

**Rollout**

- R27. The new engine ships behind a switch and becomes the EPUB default only when it matches or beats the current viewer on every scorecard category and loses zero corpus annotations.
- R28. After the default switch, the old EPUB rendering path is removed, and web articles and YouTube transcripts keep rendering as they do today.

### Key Flows

- F1. Reading a book
  - **Trigger:** The reader clicks an EPUB in the file tree.
  - **Actors:** A1, A3
  - **Steps:** The book opens at the reader's last passage, or at the start of the main text for a new book. The reader scrolls or turns pages, uses the contents or a footnote popover, and closes the tab. Indexing continues in the background if it hasn't finished.
  - **Outcome:** Reopening later, at any window or text size, lands on the same passage.
  - **Covered by:** R1, R2, R7, R9, R12, R13
- F2. Following an agent citation
  - **Trigger:** An agent's answer in the terminal contains `[cite:HASH:BLOCK]`, and the reader clicks it.
  - **Actors:** A1, A2, A3
  - **Steps:** Proread resolves the citation to a location, opens or focuses the book, scrolls to the passage, and marks it briefly.
  - **Outcome:** The reader sees the exact passage the agent quoted, whichever citation scheme produced the link.
  - **Covered by:** R17, R21, R24
- F3. First open after upgrading
  - **Trigger:** The reader opens a book that already has highlights made with the old viewer.
  - **Actors:** A1
  - **Steps:** Each existing highlight is resolved by its quote and context. Placed highlights paint in the book. Any that can't be placed are listed as unplaced, with their quotes and notes.
  - **Outcome:** No highlight is lost and the sidecar file is unchanged.
  - **Covered by:** R15, R16, R24

```mermaid
flowchart TB
  B[Original .epub] --> E[EPUB engine view]
  B --> I[Background indexer]
  I --> S[Search index and agent citations]
  L[Location model: quote + context, block id as hint] --> E
  S --> L
  SC[Markdown sidecar: highlights and notes] --> L
  E --> R[What the reader sees]
```

### Acceptance Examples

- AE1. **Covers R4, R12.** Given a reader halfway through chapter 7 in scroll mode, when they press ⌘+ twice and then restart the app, the book reopens at the same paragraph in chapter 7 at the larger size.
- AE2. **Covers R9.** Given a footnote reference in the middle of a page, when the reader clicks it, the note appears in a popover and the page doesn't move. Pressing Escape closes it.
- AE3. **Covers R15, R16.** Given a sidecar with ten highlights from the old viewer, one of whose quoted text no longer appears in the book, when the reader opens the book, nine paint in place, one is listed as unplaced with its note, and the sidecar file is byte-identical afterwards.
- AE4. **Covers R17, R24.** Given terminal output with an old-style `[cite:<hash>:zoom-original-p-42]` and a new-style `[cite:<hash>:b-<id>]`, both pointing at passages in chapter 5, when the reader clicks each, both open chapter 5 at their passages.
- AE5. **Covers R3, R6.** Given a book whose stylesheet sets `body { background: white; color: black; font-family: … }`, when the reader uses the dark theme, the page renders dark with light text, and the file tree, terminal, and app chrome are unaffected.
- AE6. **Covers R2.** Given a reader in page-turn mode on page 3 of chapter 2, when they switch to scroll, chapter 2 shows with the same passage at the top.
- AE7. **Covers R27.** Given a scorecard where the engine wins on every category but places one fewer corpus highlight than the current viewer, the default does not switch.

### Success Criteria

- On the corpus, the engine matches or beats the current viewer on every scorecard category and places 100% of the annotations the current viewer places.
- Opening a book shows its first page in under a second for typical books, whether or not it has been indexed.
- Every existing EPUB e2e scenario (highlight flow, internal links, highlight rendering, reading mode, read-aloud, citation scroll) passes against the new view, rewritten where the old one depended on viewer internals.
- After the switch, a reader can't tell that the old viewer ever existed: no setting, no "classic mode", no lost notes.

### Scope Boundaries

**Deferred for later**

- Moving saved web articles and YouTube transcripts onto the engine.
- Other ebook formats the engine can read (MOBI/AZW3, FB2, CBZ).
- App-wide typography (one reading style across formats) and durable reading state for PDF and markdown (roadmap ideas 4 and 5). This plan covers position and text size for EPUB only.
- Highlighting web articles or HTML artifacts.
- Read-along word highlighting during read-aloud, beyond following the current passage.
- Publishing a distribution-ready "export highlights" feature.

**Outside this work's identity**

- A publisher-style or per-book CSS editor, font marketplace, or theme builder.
- An in-app AI panel. Agents stay in the terminal, per the repo's terminal-agents-only decision.
- Keeping the old renderer as a user-selectable fallback.

### Dependencies / Assumptions

- foliate-js has no tagged releases and one main maintainer, so it is vendored at a pinned commit, and the project accepts maintaining a fork. Readest's code is AGPL and is not copied; only foliate-js (MIT) is used.
- The engine's own position, search, and footnote features cover R2, R7–R10, and R12 without Proread re-implementing them. This is unverified until planning spikes it.
- The quote-plus-context anchoring already used for re-indexed highlights is robust enough to place essentially all existing annotations in the real book's text. The corpus scorecard tests this.
- Every corpus book must be license-clean (public domain or CC) and hash-pinned. Synthetic fixtures fill any gaps, such as malformed packaging and hostile scripts.

### Outstanding Questions

Planning resolved the questions this section originally deferred; see the Planning Contract (KTD1–KTD12). The questions below can only be settled during implementation.

**Deferred to Implementation**

- Whether upstream foliate-js scrolled mode, which shows one chapter at a time, feels continuous enough, or whether the `readest/foliate-js` fork's cross-chapter scrolling is worth its larger surface (KTD2 revisit point).
- The exact quote-matching tolerance (normalization, maximum edit distance) that places 100% of corpus annotations without false placements.
- Whether the U4 spike's fixed-layout overlayer patch is small enough to ship. KTD11 defines both outcomes.

### Sources / Research

- `src/renderer/src/components/viewers/EpubViewer.tsx`: chapter HTML injected into the live DOM, book CSS dropped, MutationObserver repainting marks, pixel-offset position, Brief summary mode.
- `src/main/epub-indexer.ts`: chunking, block-id schemes, no navigation-document parsing, whole-archive load.
- `src/renderer/src/components/ViewerPanel.tsx`: EpubViewer also renders `web-article` and `youtube` transcripts; keyboard reading mode and Highlight/Note gating to pdf/epub.
- `src/renderer/src/lib/annotations.ts`: "The quote is the durable anchor". This is re-location by content when ids go stale.
- `src/main/annotations.ts` and `resources/proread.cjs`: the two sidecar writers.
- `src/renderer/src/lib/scroll-memory.ts`: in-memory per-file positions.
- e2e scenarios to preserve: `e2e/epub-highlight-flow.js`, `e2e/epub-internal-links.js`, `e2e/highlight-rendering.js`, `e2e/reading-mode.js`, `e2e/read-aloud.js`, `e2e/citation-scroll-test.js`, `e2e/epub-indexer-diff.js`, `e2e/moved-file-citation.js`.
- `src/renderer/src/components/viewers/MarkdownViewer.tsx:47` and `src/renderer/src/components/TextWithReferences.tsx:136`: the citation patterns all legacy schemes must keep matching.
- foliate-js (github.com/johnfactotum/foliate-js): MIT, modular ES modules, paginator with scroll and page modes, overlayer for highlights, search, TTS hooks, fixed layout, RTL/vertical, CFI.
- Readium ts-toolkit (github.com/readium/ts-toolkit): BSD-3. Its Locator (href, progression, text before/highlight/after) informs the location model.
- Third-party engine evaluation (textstack `docs/01-architecture/reader-engine-evaluation.md`, Oct 2026): React-owned chapter DOM breaks Ranges and loses place on font change.
- `docs/testing/2026-11-14-app-test-report.md` (when present): EPUB findings from hands-on testing feed the scorecard.

---

## Planning Contract

### Key Technical Decisions

- **KTD1. Host the engine in a cross-origin reader frame, never in the app document.**
  - **Decision:** the book renders inside an iframe loaded from a new privileged scheme, `proread-reader://app/reader.html`. That origin differs from the app's, has no preload and no `electronAPI`, and is served with a strict `script-src 'self'` CSP header. The app talks to it only through a validated `postMessage` bridge.
  - **Why:** foliate-js renders sections in `allow-same-origin allow-scripts` blob iframes. Its README says the sandbox is ineffective (WebKit bug 218086) and makes a CSP mandatory. Proread has no CSP today, and its renderer exposes `electronAPI.ptyTabWrite`. A hostile EPUB loaded into the app's origin could therefore type into the user's terminal. A separate origin closes that path structurally. The bridge is needed anyway, because every selection and highlight feature must cross a frame boundary.
  - **Prior art:** `ArtifactViewer.tsx` already validates `e.source` on a sandboxed-iframe `postMessage` bridge.
  - **Reader CSP header (every response):** `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:; media-src blob: data:; connect-src 'none'; frame-src blob:; form-action 'none'; base-uri 'none'; frame-ancestors` limited to the app origin. The policy blocks remote images, fonts and `@import` beacons, and blocks `fetch('proread-file://…')` even if a script runs. foliate's section `blob:` documents inherit it; the U4 spike verifies that inheritance.
  - **The bridge is untrusted in the reader → app direction.** foliate's section frames share the reader origin, so a script that escapes KTD3 can post messages with a valid `e.source`. The app therefore treats every reader message as untrusted input:
    - validate each message against a strict per-type schema;
    - forward `key` only for an allowlist (j/k/J/K, a/e/h/n/s/c, ⌘+/⌘−, ⌘K, ⌘J, Escape);
    - strip control characters and newlines from any book-derived text before it reaches the PTY;
    - rate-limit messages, and drop and log anything malformed.
  - **Scheme handler confinement:** `proread-reader` serves only an allowlist (`reader.html` plus the reader entry's emitted assets) and rejects `..` and encoded traversal after decoding. In dev it proxies only the reader entry's module paths, never vite's `/@fs/`.
  - **Defense in depth on the app side:** the reader `<iframe>` gets `sandbox="allow-scripts allow-same-origin"` (no top navigation, popups or forms). `allow-same-origin` here refers to the reader's own origin, which foliate needs for its blob sections.
  - **Links from book content:** the host intercepts every link activation and resolves internal targets itself. It forwards external ones as `open-external {url}`. The app accepts only `http`, `https` and `mailto` through the existing `shell.openExternal` path and drops everything else, including `javascript:`, `file:` and custom schemes.
- **KTD2. Vendor upstream foliate-js at commit `78914ae`; don't use npm.**
  - **Layout:** copy only the modules used into `src/reader/vendor/foliate-js/`, with its `LICENSE` and a `VENDORED.md` recording the source commit and any local patches. Modules: `view.js`, `paginator.js`, `fixed-layout.js`, `overlayer.js`, `epub.js`, `epubcfi.js`, `footnotes.js`, `tts.js`, `text-walker.js`, `progress.js`, `search.js`, and `vendor/zip.js` (BSD-3).
  - **Opening books:** construct `EPUB` directly rather than calling `makeBook`, so foliate's bundled pdf.js is never imported (it breaks under vite dev, issue #55).
  - **Build-time stubs:** `view.js` dynamically imports `./pdf.js`, `./mobi.js`, `./fb2.js`, `./comic-book.js`, and `./vendor/fflate.js` inside `makeBook`. Rollup resolves static-string dynamic imports even when they never run, so ship stub modules for each that throw "unsupported format", recorded as local patches in `VENDORED.md`.
  - **Why upstream:** upstream is smaller (1,130-line paginator, against the fork's 4,651) and documented.
  - **Revisit point:** the `readest/foliate-js` fork is MIT and active, and adds cross-chapter continuous scrolling. If U5 finds one-chapter-at-a-time scrolling unacceptable, swap the vendored source; the bridge isolates the rest of the app from that choice.
- **KTD3. Strip book scripts as a second layer.**
  - Hook `book.transformTarget`, and refuse script resources on `load` (`detail.isScript → allow = false`).
  - On `data`, parse each section document and sanitize the parsed DOM, not by regex. Remove `<script>` (including SVG script), `on*` attributes, `javascript:` URLs, `<object>`, `<embed>`, nested `<iframe>`, and `srcdoc`.
  - Prepend a `script-src 'none'` meta as the first child of `<head>`.
  - The KTD1 header CSP is what enforces blocking when the sanitizer misses a vector; this layer keeps scripts from running at all in the common case.
- **KTD4. Hand book bytes to the frame by transfer, with explicit limits.**
  - **Transfer:** the app reads the `.epub` with the existing `fs:readFile` IPC and transfers the ArrayBuffer to the reader frame, which wraps it in a `File` for zip.js random access. The reader origin never gets disk or `proread-file://` access.
  - **Limits, added in U4:**
    - main checks file size before reading (250 MB cap);
    - the host checks entry count (10,000), per-entry uncompressed size (200 MB), total uncompressed size (1 GB), and compression ratio (100:1) before inflating;
    - any breach produces a readable "book too large or malformed" error in the reader.
  - The indexer's own cap (`epub-indexer.ts`, added during app testing) is separate. A streaming loader for very large books is deferred.
- **KTD5. The location model is a quote anchor with hints, and the `[cite:HASH:BLOCK]` grammar doesn't change.**
  - **Shape:** `{ docHash, quote: { exact, prefix, suffix }, href?, cfi?, blockHint?, progression? }`.
  - **Resolution:** the quote is always the authority. A stored CFI is a cached position, accepted only when the text at that position matches `exact`. Otherwise use quote matching within `href`, then across the whole book. `blockHint` is used only to fetch the quote text from the index.
  - **Normalization:** matching compares letters and digits only, following the existing anchor normalization in `ViewerPanel.tsx`. Indexer block text joins blocks with newlines that the real section DOM may lack, so whitespace collapsing alone would not reconcile the two.
  - **Known ambiguity:** `zoom-original-p-N` ids restart in every chapter, and `index:resolve-cite` returns the first match. That is wrong for any passage outside chapter 1. The bug exists today in the classic viewer. U7 fixes it for new citations by having generated agent instructions cite the globally unique `b-<hash>` block id for EPUBs. Existing `zoom-original-p-N` citations remain best-effort.
  - **Citations:** existing citations resolve through the existing `index:resolve-cite`, which returns the block's text. That text becomes the quote, so every legacy scheme works without rewriting a single sidecar or agent instruction.
  - **Highlights:** new ones store `cfi`, `href`, and `quote` in the `pr:{…}` meta JSON.
- **KTD6. One sidecar core as a plain ES module in `resources/`.**
  - **Contents:** `resources/sidecar-core.mjs` holds parse, render, splice-guard, id and hash functions, the citation grammars, and comment-safe meta serialization. It has JSDoc types and a hand-written `.d.ts`.
  - **Why ESM:** vite applies its CommonJS transform only to `node_modules`, and the dev renderer would serve a raw `.cjs` file to the browser. ESM works natively in the main bundle, the renderer bundle and the dev server.
  - **Consumers:**
    - `resources/proread.cjs` loads the core with a dynamic `import()` at command start, so the CLI still needs no build step.
    - `src/main/annotations.ts` and `src/renderer/src/lib/annotations.ts` import it directly.
  - **Packaging:** the core ships via `extraResources`.
  - **Why one core:** it removes the two-writer divergence and the three copies of the citation regex.
  - **Comment-safe serialization:** meta JSON goes inside an HTML comment, and for the first time it holds book text (`quote`). A quote containing `-->` would end the comment early. The core escapes `<`, `>` and `-` as `<`, `>` and `-` when serializing. Older parsers read the escaped JSON unchanged.
- **KTD7. vitest for fast tests.** Node environment by default, with jsdom (already a dependency) for DOM-dependent units such as quote matching against parsed section documents. Tests live beside their subject as `*.test.ts`, and `npm test` runs them. The Playwright e2e scripts stay as they are for UI flows.
- **KTD8. Use a pinned download manifest for the corpus, not committed binaries.**
  - **Format:** `e2e/fixtures/epub-corpus/manifest.json` lists each book's source URL, SHA-256, license, and what it exercises. Sources are Standard Ebooks, Project Gutenberg, and the IDPF/W3C `epub-test` suite.
  - **Fetching:** a fetch script downloads the books into a git-ignored cache and verifies their hashes.
  - **Edge cases:** small synthetic EPUBs built with `e2e/helpers/build-epub.js` are committed. They cover malformed packaging, a decompression bomb, and the hostile-script book. The hostile book contains inline `<script>`, `on*` handlers, `<script src>`, SVG script, `javascript:` and `file:` hrefs, a remote `<img>`, a CSS `@import`, `fetch('proread-file://…')`, forged bridge messages, and a canary global.
- **KTD9. Reading state lives in the library, keyed by content hash.** `.proread/reading/<docHash>.json` stores `{ locator, flow, fontScale, updatedAt }`. It sits next to `pins.json`, travels with the library, and survives file moves because it is keyed by hash. Writes are debounced and atomic, following `writeAtomic` (temp file plus rename) in `src/main/annotations.ts`. They go through main-process IPC that accepts only a 16-hex `docHash`, bounds payload size, and resolves under the opened library's `.proread/reading/`.
- **KTD10. Rollout switch in `settings.json`.** `epub.engine` takes `"classic"` or `"foliate"` and defaults to `"classic"` until U10, which flips the default and then deletes the classic EPUB branch. There is no Settings-modal UI for it: it is a developer and dogfood switch, consistent with "no classic mode" after the cutover.

- **KTD11. Fixed-layout books render now; their highlights are scored separately.**
  - **Gap:** upstream's fixed-layout renderer has no overlay layer (`// TODO: index, overlayer`, PR #138 unmerged). The classic viewer flattens fixed-layout books into chunk text rather than rendering them as designed.
  - **Spike:** U4 tries painting one highlight on a fixed-layout corpus book. If a small local patch adds an overlayer, it ships with full parity.
  - **Otherwise:** fixed-layout books are excluded from the annotation-placement category of the scorecard (they stay in every other category). Their existing highlights appear in the unplaced list (R16), so none are lost. Fixed-layout highlighting moves to Deferred to Follow-Up Work.
- **KTD12. Highlights saved before indexing carry an explicit quote-only id.** Today such a highlight is written as `[cite:<hash>:region]`, which marks it as a PDF region. For EPUBs the core writes the sentinel id `quote` instead, and the resolver and agents resolve it by the stored quote. The sidecar id grammar accepts both `region` and `quote`.

### High-Level Technical Design

The app document and the reader frame are separate origins. Everything crosses the bridge as a message.

```mermaid
flowchart TB
  subgraph App["App renderer (app origin, has electronAPI)"]
    VP[ViewerPanel: toolbar, notes, reading mode, speech]
    FV[FoliateEpubView component]
    CORE[sidecar-core: parse, cite grammar, Locator]
  end
  subgraph Reader["Reader frame (proread-reader:// origin, strict CSP, no electronAPI)"]
    RH[reader host script: bridge + matcher]
    VIEW[foliate-view: paginator / fxl]
    SEC[section iframes: book content, scripts stripped]
  end
  MAIN[Main process: fs:readFile, annotations IPC, index:resolve-cite, reading state]
  VP --> FV
  FV <-->|postMessage commands and events| RH
  RH --> VIEW --> SEC
  FV --> MAIN
  CORE --> FV
  MAIN --> CORE
```

Bridge protocol (directional; exact payloads are settled in U4 and U6):

| Direction | Message | Purpose |
|---|---|---|
| app → reader | `open {bytes, locator?, prefs}` | Load the book and restore the position |
| app → reader | `prefs {theme, fontScale, flow}` | Theme CSS through `setStyles`, size, scroll or page-turn |
| app → reader | `goTo {locator}`, `flash {locator}` | Citations, TOC, history, search results |
| app → reader | `paint {annotations[]}` | Draw highlights through the overlayer |
| app → reader | `cursor {op}`, `speak {op}` | Keyboard reading mode and read-aloud |
| reader → app | `ready`, `toc {items}`, `relocate {locator, fraction, tocItem}` | Navigation state and position persistence |
| reader → app | `selection {locator, rect}` / `selection-cleared` | Selection toolbar placement and capture |
| reader → app | `annotation-click {id, rect}` | Note popover |
| reader → app | `key {key, mods}` | Forwarded shortcuts (j/k, ⌘K, ⌘J, ⌘+/−) |
| reader → app | `placement {placed[], unplaced[]}` | Unplaced-highlight list for R16 |
| app → reader | `search {query}` | In-book search for unindexed books (foliate `view.search` across all sections) |
| reader → app | `search-results {results[]}` | Progressive results; each opens through a Locator |
| reader → app | `open-external {url}` | External link; the app allows only http, https and mailto |

Citation resolution sequence:

```mermaid
sequenceDiagram
  participant T as Terminal / markdown cite
  participant A as App (handleCitationClick)
  participant M as Main (index:resolve-cite)
  participant R as Reader frame
  T->>A: [cite:HASH:BLOCK]
  A->>M: resolve HASH + BLOCK
  M-->>A: file path + block text
  A->>A: build Locator {quote from block text, blockHint}
  A->>R: goTo + flash Locator
  R->>R: CFI? else quote match in section, else whole book
  R-->>A: relocate (pushes history)
```

### Assumptions

- Electron's `protocol.handle` can serve the second renderer entry from `out/renderer/` in production, and can proxy to the vite dev server in development, under a distinct origin. U4 confirms this first.
- Playwright's `frameLocator` reaches the reader page in the cross-origin iframe. Section documents sit inside foliate's closed shadow roots, so selectors can't reach them. e2e reaches them through `page.frames()` filtered to `blob:` frames under the reader frame, using a shared helper in `e2e/helpers/`.
- Under the reader CSP, the dev server's injected React refresh preamble is blocked and logs a violation. The reader page has no React, so this is harmless, but security assertions should ignore that one known message.
- Quote-plus-context matching over whitespace-normalized section text places every annotation the classic viewer places. The corpus scorecard (U9) measures this, and the stop condition covers failure.
- foliate-js's `relocate`, `footnotes.js`, and `tts.js` behave as their source reads (research at commit `78914ae`). U4/U5/U8 exercise each one before relying on it.

### Sequencing

```mermaid
flowchart TB
  U1[U1 test runner + corpus] --> U2[U2 sidecar core]
  U1 --> U3[U3 Locator + cite grammar]
  U2 --> U3
  U1 --> U4[U4 reader frame spike + host]
  U4 --> U5[U5 FoliateEpubView: nav, TOC, footnotes, prefs, state]
  U3 --> U6[U6 annotation bridge + migration]
  U5 --> U6
  U3 --> U7[U7 citation routing]
  U5 --> U7
  U6 --> U8[U8 reading mode, snips, read-aloud]
  U5 --> U9[U9 scorecard + e2e migration]
  U6 --> U9
  U7 --> U9
  U8 --> U9
  U9 --> U10[U10 cutover + classic removal]
```

### System-Wide Impact

- **Security posture:** adds a new privileged scheme with its own origin and CSP. The app origin's missing CSP is not fixed here (see Deferred to Follow-Up Work), but book content never reaches the app origin.
- **Agent surface:** CLI output and the citation grammar don't change. One generated-instruction line changes in U7: EPUB citations use the unique `b-<hash>` id, fixing a wrong-chapter bug. `proread notes add` gains optional quote context through the shared core.
- **Data on disk:** sidecar files gain optional `cfi`, `href`, and `quote` fields inside existing `pr:{…}` comments. Older Proread builds ignore unknown keys because parsing is tolerant by design (`resources/proread.cjs` "anything it doesn't recognise is left alone"). The new `.proread/reading/` directory is additive.
- **Indexer:** unchanged in this plan. The indexer keeps feeding search, agents, and citation text.
- **Web articles and YouTube transcripts:** `EpubViewer.tsx` keeps its zoom and summary behaviour unchanged for them. U10 only removes epub-only props.
- **Read-aloud cost:** U8 moves EPUB read-aloud from per-block to per-sentence synthesis. That changes the number of speech calls and how the speech cache keys entries. U8 must keep sentence chunks large enough not to multiply billed requests.

---

## Implementation Units

### Unit Index

| U-ID | Phase | Title | Key files | Depends on |
|---|---|---|---|---|
| U1 | Foundations | Test runner and EPUB corpus | `package.json`, `vitest.config.ts`, `e2e/fixtures/epub-corpus/` | none |
| U2 | Foundations | Shared sidecar core | `resources/sidecar-core.mjs`, `src/main/annotations.ts`, `resources/proread.cjs` | U1 |
| U3 | Foundations | Locator model and single cite grammar | `src/shared/locator.ts`, `resources/sidecar-core.mjs` | U1, U2 |
| U4 | Isolated engine | Isolated reader frame (spike, then host) | `src/main/index.ts`, `src/reader/`, `electron.vite.config.ts` | U1 |
| U5 | Isolated engine | FoliateEpubView: navigation, TOC, footnotes, prefs, reading state | `src/renderer/src/components/viewers/FoliateEpubView.tsx`, `src/main/reading-state.ts` | U4 |
| U6 | Parity | Annotation bridge and legacy migration | `src/reader/annotations.ts`, `ViewerPanel.tsx` | U3, U5 |
| U7 | Parity | Citation routing to the new view | `App.tsx`, `FoliateEpubView.tsx` | U3, U5 |
| U8 | Parity | Keyboard reading mode, snips, read-aloud | `src/reader/cursor.ts`, `src/reader/speech.ts`, `ViewerPanel.tsx` | U6 |
| U9 | Parity | Scorecard and e2e migration | `e2e/epub-scorecard.js`, EPUB e2e scripts | U5–U8 |
| U10 | Cutover | Cutover and classic EPUB removal | `ViewerPanel.tsx`, `EpubViewer.tsx`, settings default | U9 |

### U1. Test runner and EPUB corpus

**Goal:** fast tests run with one command, and a reproducible corpus of hard EPUBs exists.

**Requirements:** R22, R26.

**Dependencies:** none.

**Files:**
- `package.json` (add `vitest` dev dependency and a `test` script)
- `vitest.config.ts`
- `e2e/fixtures/epub-corpus/manifest.json`
- `e2e/fixtures/epub-corpus/fetch.js`
- `e2e/fixtures/epub-corpus/synthetic/` (generated malformed cases)
- `.gitignore` (corpus cache)
- `e2e/fixtures/epub-corpus/manifest.test.ts`

**Approach:**
- The manifest lists 15–25 books, each with `id`, `url`, `sha256`, `license`, and `exercises[]`. The categories to cover: nested TOC, footnote-heavy nonfiction, fixed-layout, RTL, CJK vertical, a 5MB+ book, embedded fonts, heavy CSS, and images with spaces in their paths.
- Prefer Standard Ebooks and the W3C `epub-tests` suite.
- Synthetic cases: two OPFs, missing nav, a broken href, an entry-name Zip Slip attempt, an oversized entry, a decompression bomb, and the hostile-script book described in KTD8.

**Patterns to follow:** `e2e/helpers/build-epub.js` for synthetic books.

**Test scenarios:**
- Happy path: the manifest validates (every entry has a license from an allowed list and a 64-hex SHA-256).
- Error path: the fetch script refuses a file whose SHA-256 mismatches and leaves nothing in the cache.
- Edge: with the cache already populated, the fetch script makes no network calls.

**Verification:** `npm test` runs green on a clean checkout, and the corpus fetch populates the cache with hash-verified books.

### U2. Shared sidecar core

**Goal:** the app and the CLI read and write sidecars through one implementation.

**Requirements:** R25, R20.

**Dependencies:** U1.

**Files:**
- `resources/sidecar-core.mjs` (new)
- `resources/sidecar-core.d.ts` (new)
- `resources/proread.cjs`
- `src/main/annotations.ts`
- `src/renderer/src/lib/annotations.ts`
- `package.json` (`extraResources`)
- `resources/sidecar-core.test.ts`

**Approach:**
- Move parse, render, splice-guard (`assertSingleBlockSpan`), `fileHash`, colour defaults, and section handling into the core.
- Replace the `<!--\s*pr:(\{.*?\})\s*-->` regex with a scanner that finds the comment terminator and `JSON.parse`s the body. Serialize meta with KTD6's comment-safe escaping.
- Confirm that `npm run dev` and `electron-vite build` both load the ESM core in main and the renderer, and that the packaged CLI loads it via `import()`.
- `src/main/annotations.ts` becomes a thin file-IO wrapper. The CLI keeps its commands and output byte-for-byte.
- The renderer parser imports the core's pure functions.

**Execution note:** add characterization tests that capture today's parse and render output for existing sidecars, including hand-edited ones, before moving any code.

**Patterns to follow:** existing tolerant-parse comments in `resources/proread.cjs` and `src/main/annotations.ts`; the `e2e/annotation-capture.js` round-trip expectations.

**Test scenarios:**
- Happy path: parsing then rendering a sidecar with mixed machine blocks and user prose yields byte-identical output.
- Edge: a `pr:{…}` meta with a nested object, such as a region bbox or a `quote` object, parses, edits, and deletes correctly.
- Edge: unknown meta keys survive an edit round-trip unchanged.
- Edge: a quote containing `} -->` is serialized escaped, and the sidecar still parses in both the new core and the old regex-based parser.
- Error path: an edit whose span covers two annotation blocks throws, and the file is left untouched.
- Integration: an annotation added through the CLI module appears identically when read by the app module, and vice versa.

**Verification:** `e2e/annotation-capture.js` and `e2e/notes-sidecar.js` pass unchanged, and no other file defines sidecar parsing.

### U3. Locator model and single cite grammar

**Goal:** one Locator type and one citation grammar shared by the terminal, markdown, viewers, and CLI.

**Requirements:** R24, R17.

**Dependencies:** U1, U2.

**Files:**
- `src/shared/locator.ts` (new: types, serialize, quote normalization)
- `resources/sidecar-core.mjs` (cite grammar exports)
- `src/renderer/src/components/TerminalPanel.tsx`
- `src/renderer/src/components/TextWithReferences.tsx`
- `src/renderer/src/components/viewers/MarkdownViewer.tsx`
- `src/shared/locator.test.ts`

**Approach:**
- Define the Locator per KTD5.
- Export two grammars, because a clickable link and a stored sidecar id need different breadth:
  - The **link grammar** accepts every clickable scheme live today: `b-<hex>(~N)?`, `(pdf|epub|html|youtube)-block-N`, and `zoom-original-p-N`.
  - The **sidecar id grammar** keeps today's permissive id class, including `region` and the new `quote` sentinel (KTD12).
- Replace the three link-regex copies and the three sidecar-parser copies with imports.
- Add the quote normalizer the matcher shares: collapse whitespace, unify quotes and dashes, and strip soft hyphens.
- The matcher itself lives in U6, because it needs section documents.

**Patterns to follow:** the letters-and-digits anchor normalization in `ViewerPanel.tsx` (see `lib/annotations.ts` re-location comments).

**Test scenarios:**
- Happy path: each legacy citation form parses to `{hash, block}` and round-trips.
- Edge: after the swap, the terminal, markdown, and `TextWithReferences` call sites match exactly the same token set as before.
- Edge: a `[cite:<hash>:region]` sidecar entry (PDF region) and a `[cite:<hash>:quote]` entry parse and round-trip.
- Edge: Locator serialization is stable (key order) so sidecar diffs stay minimal.
- Error path: malformed tokens (non-hex hash, unknown scheme) don't match.

**Verification:** grep finds exactly one definition of each grammar, and `e2e/md-preview-citation.js` and `e2e/citation-scroll-test.js` still pass on the classic viewer.

### U4. Isolated reader frame (spike, then host)

**Goal:** a cross-origin reader frame opens an EPUB from transferred bytes, with book scripts unable to run or reach the app.

**Requirements:** R1, R6.

**Dependencies:** U1.

**Files:**
- `src/main/index.ts`: register the `proread-reader` scheme and its handler, with the KTD1 CSP, allowlist and traversal checks; add the main-side size cap.
- `electron.vite.config.ts`: add a second renderer input, `src/renderer/reader.html`, beside `index.html`. It must sit inside the renderer root, because rollup rejects `..` output names and the page has to land in `out/renderer/`.
- `src/renderer/reader.html` (new; loads `../reader/host.ts`)
- `tsconfig.reader.json` (new: DOM lib, strict, includes `src/reader/**` and `src/shared/**`, with `.d.ts` shims for the vendored modules), referenced from `tsconfig.json`
- `src/reader/host.ts` (bridge, open, script stripping)
- `src/reader/vendor/foliate-js/` (vendored modules, LICENSE, VENDORED.md)
- `src/reader/bridge.ts` (message schema shared with the app side)
- `src/reader/host.test.ts`

**Approach:**
- Spike first, and stop to evaluate (Goal Capsule stop conditions). The spike must prove six things:
  - the scheme serves the reader page in dev (proxied to the vite server) and prod (from `out/renderer`);
  - the page loads foliate under the CSP, and foliate's blob section documents inherit that CSP;
  - a book opens from a transferred ArrayBuffer;
  - the hostile-script book runs nothing and reaches nothing;
  - one highlight can be painted on a fixed-layout book (KTD11);
  - Playwright reaches section documents through `page.frames()`.
- Then harden:
  - message validation on both sides (origin, `e.source`, schema);
  - `transformTarget` stripping per KTD3;
  - theme and font CSS through `setStyles` (before and after the book CSS) so dark themes override book colours;
  - `color-scheme` set from the app theme, not the OS.

**Execution note:** start with the hostile-EPUB test failing; the spike is not done until it passes.

**Technical design:** reader page = `foliate-view` + bridge. No React, to keep the reader origin's attack surface and bundle small.

**Patterns to follow:**
- `ArtifactViewer.tsx` (sandboxed iframe, `e.source` validation, theme `colorScheme`);
- the existing `proread-file` scheme registration and root checks in `src/main/index.ts`.

**Test scenarios:**
- Happy path: opening a corpus book emits `ready` then `toc` with nested items matching the book's nav document.
- Error path (security): the hostile-script book runs no script, makes no network request, fetches no `proread-file://` URL, and mutates nothing outside its section. A canary global stays unset.
- Error path (security): a forged reader → app `key` message for a non-allowlisted key, and a `selection` message carrying control characters, are rejected or sanitized before reaching any shortcut or the PTY.
- Error path (security): `javascript:` and `file:` links do nothing; an `https:` link opens externally only after the app validates it.
- Error path: an archive over any KTD4 limit opens with a readable "book too large or malformed" error and never inflates.
- Error path: a request to `proread-reader://app/../index.html` or any path outside the allowlist returns 404.
- Error path: a message from any source other than the expected parent window is ignored.
- Error path: a corrupt zip produces an `error` message with a readable reason, and the frame stays responsive.
- Covers AE5. Dark theme plus a book stylesheet that forces white backgrounds renders dark, and app chrome is unaffected.

**Verification:** a hostile EPUB fixture is part of the corpus and passes, and the reader page loads in both `npm run dev` and a built app.

### U5. FoliateEpubView: navigation, TOC, footnotes, prefs, reading state

**Goal:** reading an EPUB end to end in the new view, behind the switch.

**Requirements:** R2, R3, R4, R5, R7, R8, R9, R10, R11, R12, R13. Flow F1.

**Dependencies:** U4.

**Files:**
- `src/renderer/src/components/viewers/FoliateEpubView.tsx` (new)
- `src/renderer/src/components/viewers/EpubToc.tsx` (new)
- `src/renderer/src/components/ViewerPanel.tsx` (mount for `file.type === 'epub'` when `epub.engine === 'foliate'`)
- `src/main/reading-state.ts` (new) plus IPC triple (`src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src/env.d.ts`), validated per KTD9
- `src/renderer/src/App.tsx` (`HistoryLoc` gains an optional serialized `locator`; `onJump` is wired to the new view)
- `src/reader/host.ts` (relocate, footnotes, search wiring)
- `src/main/reading-state.test.ts`
- `e2e/epub-foliate-reading.js` (new)

**Approach:**
- **Navigation chrome:**
  - TOC panel driven by `toc`, highlighting the current item from `relocate.tocItem`.
  - Footnote popovers through `FootnoteHandler` on the `link` event; the note's mini-view renders in a popover inside the reader frame, so book content stays in the reader origin.
  - In-book search always covers the whole book (R10).
    - When the book is indexed, query Proread's FTS index filtered to this book's `docHash`; each result opens through a quote Locator.
    - When it isn't indexed yet, fall back to foliate `view.search` across all sections, with results shown progressively.
    - Library-wide search is out of scope for this view.
- **Reading state and history:**
  - `relocate` builds a Locator (CFI plus quote from the visible range), shows chapter and progress, and debounces reading-state writes (KTD9).
  - foliate's `relocate` doesn't say whether a jump or plain scrolling caused it. So the host pushes a history entry, through the app's existing `HistoryLoc` stack, whenever it issues a `goTo` or handles a `link`. Restoring an entry sends `goTo {locator}`.
  - Prefs: ⌘+/⌘− → `fontScale`; a flow toggle in the viewer header switches scroll and page-turn per book. Default scroll per the Product Contract.
- **Shortcuts:** forwarded `key` messages re-dispatch app shortcuts.
- **Mounting:** the classic `EpubViewer` stays mounted for `web-article`, `youtube`, and for `epub` when the switch says classic.

**Patterns to follow:**
- `writeAtomic` in `src/main/annotations.ts` for atomic per-library state;
- overlay and popover styling per `CLAUDE.md` (inline CSS variables);
- `PDFViewer.tsx` header controls for layout consistency.

**Test scenarios:**
- Covers AE1. After ⌘+ twice and an app restart, the book reopens at the same paragraph and size.
- Covers AE2. Clicking a noteref shows a popover; the underlying position (relocate fraction) is unchanged; Escape closes it.
- Covers AE6. Switching from page-turn to scroll keeps the same passage at the top.
- Happy path: clicking a nested TOC entry lands on its target and marks it current.
- Edge: a book whose saved CFI no longer resolves falls back to its quote, then to the start of the main text, without an error.
- Edge: a fixed-layout corpus book renders spreads and navigates. RTL and vertical books page in the right direction.
- Error path: a missing or corrupt reading-state file is ignored and rewritten on the next relocate.
- Error path: the reading-state IPC rejects a non-hex `docHash` or an oversized payload.
- Happy path: searching an unindexed book returns matches from every chapter, and selecting one opens at the match. Searching an indexed book uses the FTS index.
- Integration: in-book link jumps create back/forward entries that return to the exact prior passage.

**Verification:** with the switch on, every F1 step works on the corpus, and the `classic` setting still shows the old viewer.

### U6. Annotation bridge and legacy migration

**Goal:** highlights, notes, Ask, and Quick Explain work in the new view, and every legacy highlight is placed or listed.

**Requirements:** R14, R15, R16, R20, R26 (corpus placement). Flow F3.

**Dependencies:** U3, U5.

**Files:**
- `src/reader/annotations.ts` (new: quote matcher, overlayer painting, selection capture)
- `src/reader/host.ts`
- `src/renderer/src/components/ViewerPanel.tsx` (selection toolbar, note popover, Ask/Explain prefix sourced from bridge events when the active view is foliate)
- `src/renderer/src/components/UnplacedHighlights.tsx` (new, small list in the notes pane)
- `src/main/annotations.ts` (accept optional locator fields; quote-only sentinel per KTD12)
- `e2e/fixtures/epub-corpus/highlights/<book-id>.epub.md` (new, committed fixture sidecars)
- `e2e/epub-fixture-highlights.js` (new: generates the fixtures through the classic viewer)
- `src/reader/annotations.test.ts`
- `src/reader/placement.corpus.test.ts` (new: headless placement over the corpus)

**Approach:**
- **Matching:** the matcher runs inside the reader frame over each section's normalized text (`textWalker`) and maps character offsets back to a Range. It prefers prefix and suffix agreement, then exact quote, then the earliest match.
- **Selection:**
  - Selection capture sends a Locator plus a rect offset by the frame position.
  - The toolbar renders in the app document at that rect.
  - Ask and Explain prefixes need a `[cite:…]` token: map the selection's quote to its indexer block through `blocks.json`, reusing the existing quote-to-block logic. Fall back to a quote-only prefix when the book isn't indexed yet.
- **Painting and edits:**
  - Painting uses `Overlayer.highlight` with the sidecar colour.
  - Clicks on a highlight emit `annotation-click` to open the existing note popover.
  - Sidecar changes from agents repaint through the existing watcher path.
- **Migration:** legacy highlights resolve through quote matching only. Unplaced ones go to the notes pane list with quote and note. The sidecar is never written during placement.
- **Placement baseline:**
  - Each non-fixed-layout corpus book gets a fixed, seeded set of about 20 highlights. The set includes sub-sentence spans, spans across inline markup and noterefs, and a repeated phrase.
  - Each highlight is created through the classic viewer's real selection-to-`annotationAdd` path, and the results are committed as fixture sidecars.
  - A vitest test runs the matcher under jsdom over each book's sections, parsed with the vendored `epub.js`, and counts placements against the fixtures. This is R26's fast placement test, and the number the stop condition checks.

**Patterns to follow:**
- re-location logic and caps in `src/renderer/src/lib/annotations.ts` (port, don't fork);
- the note popover in `ViewerPanel.tsx`.

**Test scenarios:**
- Covers AE3. Nine of ten legacy highlights paint, one is listed as unplaced with its note, and the sidecar's bytes are unchanged afterwards.
- Happy path: select → Highlight writes a sidecar entry with `cfi`, `href`, and `quote`, and reopening paints it at the same words.
- Edge: a quote that occurs twice in a chapter places on the occurrence whose prefix and suffix match.
- Edge: a selection that crosses a section boundary is clamped to the first section, and the user sees the clamped highlight.
- Error path: highlighting before indexing finishes saves as `[cite:<hash>:quote]` with its quote. The Ask prefix is quote-only. Both the app and CLI parsers round-trip it, and it resolves by quote.
- Integration: the corpus placement test places at least as many fixture highlights as the classic viewer did, per book.
- Integration: an agent's `proread notes add` while the book is open paints the new highlight without a reload.

**Verification:** `src/reader/placement.corpus.test.ts` passes, with placement ≥ classic on every non-fixed-layout book. `e2e/epub-highlight-flow.js` and `e2e/highlight-rendering.js` (rewritten in U9) pass against the new view.

### U7. Citation routing to the new view

**Goal:** every citation scheme opens the right passage in the new view.

**Requirements:** R17, R21, R11. Flow F2.

**Dependencies:** U3, U5.

**Files:**
- `src/renderer/src/App.tsx` (`handleCitationClick` builds a Locator from `index:resolve-cite` text)
- `src/renderer/src/components/viewers/FoliateEpubView.tsx`
- `src/renderer/src/components/ViewerPanel.tsx`
- `src/main/indexer.ts` (`generateAgentInstructions` EPUB citation example)
- `src/renderer/src/lib/citation-locator.test.ts` (new)

**Approach:**
- When the target is an EPUB and the switch says foliate, convert the resolved block text into a Locator (quote, with the block id as a hint) and send `goTo` plus `flash`.
- `index:resolve-cite` returns `chunkFile` but no in-book href. Map it through the index's `metadata.json` `chunks[].original_source` to the section href, and set that as the Locator's `href`. This keeps matching in one chapter and gives the "not found" fallback a section to open.
- Change generated agent instructions in `src/main/indexer.ts` to cite EPUB passages by the globally unique `b-<hash>` block id instead of the chapter-repeating `zoom-original-p-N` (KTD5 known ambiguity). This fixes wrong-chapter citations going forward.
- Moved-file self-healing in `index:resolve-cite` is unchanged.
- Citations into web articles and transcripts keep the classic path.

**Patterns to follow:** existing `setEpubCitationTarget` request-id pattern to retrigger repeated clicks.

**Test scenarios:**
- Covers AE4. `zoom-original-p-42` and `b-<id>` citations into chapter 5 each open chapter 5 at their passage and flash it.
- Happy path: freshly generated agent instructions tell agents to cite EPUB blocks by `b-<hash>`.
- Edge: clicking the same citation twice re-flashes the passage, using the request-id behaviour.
- Edge: a citation into a book that isn't open opens a tab, then lands on the passage once the book is ready.
- Error path: a citation whose text can't be matched opens the book at the chapter of its `chunkFile` and shows a non-blocking "passage not found" toast.

**Verification:** `e2e/citation-scroll-test.js` and `e2e/moved-file-citation.js` pass for EPUB targets on the new view.

### U8. Keyboard reading mode, snips, read-aloud

**Goal:** reading mode, snips, and read-aloud work on the new view.

**Requirements:** R18, R19.

**Dependencies:** U6.

**Files:**
- `src/reader/cursor.ts` (new: block cursor over section block elements)
- `src/reader/speech.ts` (new: `tts.js` sentence marks plus CSS Highlight API in-frame)
- `src/renderer/src/components/ViewerPanel.tsx`
- `src/renderer/src/lib/speech.ts`
- `src/reader/cursor.test.ts`

**Approach:**
- **Reading mode:**
  - The block cursor walks block-level elements in the current section (paragraphs, headings, list items).
  - It is driven by j/k/J/K, forwarded by key listeners attached to each section document on `load`, because events in nested frames don't reach the reader document.
  - The cursor's window becomes a Locator for Ask, Note, and Highlight.
  - Snips use the cursor's rect offset by both the section-frame and reader-frame positions, then the existing main-process capture.
- **Read-aloud:**
  - `initTTS('sentence')` yields SSML per block.
  - The app sends text to the existing speech pipeline in passage-sized chunks of several sentences, so per-sentence highlighting doesn't multiply synthesis calls or fragment the speech cache.
  - The reader highlights the current sentence with the CSS Highlight API inside the section document.
  - It re-initializes on section change.

**Patterns to follow:** `reading-mode` and speech logic in `ViewerPanel.tsx` and `src/renderer/src/lib/speech.ts`.

**Test scenarios:**
- Happy path: j/k move the cursor block by block across a chapter boundary, and `a` sends an Ask prefix with a citation.
- Happy path: read-aloud highlights each sentence in order and advances to the next chapter at the end.
- Edge: changing font size mid-reading keeps the cursor on the same block.
- Error path: read-aloud on a section with no text, such as an image-only page, skips to the next section.

**Verification:** `e2e/reading-mode.js` and `e2e/read-aloud.js` (rewritten in U9) pass on the new view.

### U9. Scorecard and e2e migration

**Goal:** a recorded, repeatable comparison that gates the cutover, and EPUB e2e coverage that targets the new view.

**Requirements:** R23, R27. Success Criteria.

**Dependencies:** U5, U6, U7, U8.

**Files:**
- `e2e/epub-scorecard.js` (new)
- `e2e/helpers/reader-frames.js` (new: reader page via `frameLocator`, section documents via `page.frames()` under the reader frame)
- `docs/testing/epub-scorecard.md` (results; the committed classic baseline)
- `e2e/epub-highlight-flow.js`, `e2e/epub-internal-links.js`, `e2e/highlight-rendering.js`, `e2e/reading-mode.js`, `e2e/read-aloud.js`, `e2e/citation-scroll-test.js` (frame-aware assertions)

**Approach:**
- The scorecard opens every corpus book in both engines through the switch.
- For each book it records:
  - open time;
  - TOC depth and correctness against the nav document;
  - internal-link and footnote landing;
  - position restore after resize, font change, and restart;
  - annotation placement count against U6's committed fixture sidecars, with fixed-layout books excluded from this category per KTD11;
  - console errors.
- Results are written as a table, and the classic engine's results are committed as the baseline.
- The scorecard has a `--foliate-only` mode that scores against that committed baseline. U10 uses it after the switch is gone.
- e2e scripts move their book assertions onto the `reader-frames` helper.

**Test scenarios:**
- Covers AE7. A run where foliate places one fewer annotation reports "gate: fail" even when other categories win.
- Happy path: the scorecard completes on the full corpus and writes the table.
- Error path: a book that crashes one engine is recorded as a failure for that engine, and the run continues.

**Verification:** the scorecard shows foliate ≥ classic in every category with zero lost annotations. That result is the R27 gate.

### U10. Cutover and classic EPUB removal

**Goal:** the new engine is the only EPUB renderer, with no leftover mode.

**Requirements:** R27, R28. Success Criteria.

**Dependencies:** U9.

**Files:**
- `src/renderer/src/components/ViewerPanel.tsx` (remove the switch and the classic epub mount)
- `src/renderer/src/components/viewers/EpubViewer.tsx` (drop epub-only props: annotations, speech, notes, chapter change, history; keep web-article and youtube behaviour and zoom layer)
- reading-mode and speech code paths that only served classic EPUB
- settings handling for `epub.engine`
- `CLAUDE.md` (key files table)
- `README.md`

**Approach:**
- Flip the default and run the scorecard once more on the built app.
- Delete the classic EPUB branch and the switch.
- Run the scorecard in `--foliate-only` mode against the committed classic baseline.
- The indexer and the `epub-chunk`, `epub-image`, and summary IPC stay, because web articles and transcripts use them.

**Test scenarios:**
- Happy path: opening an EPUB with no setting present uses the new engine.
- Integration: web-article and YouTube transcript views, including the zoom summary for articles, behave exactly as before (`e2e/browser-feature.js`, transcript open).
- Edge: a stale `epub.engine: "classic"` value in an old `settings.json` is ignored without error.

**Verification:** no epub-specific code remains in `EpubViewer.tsx`, the full e2e suite passes, and the README describes EPUB reading as it now works.

---

## Verification Contract

| Gate | Command / method | Applies to |
|---|---|---|
| Type check | `npx tsc --noEmit -p tsconfig.node.json`, `npx tsc --noEmit -p tsconfig.web.json`, and (from U4) `npx tsc --noEmit -p tsconfig.reader.json` | Every unit |
| Unit tests | `npm test` (vitest), including `src/reader/placement.corpus.test.ts` from U6 | U1–U8 |
| Build | `npx electron-vite build`. `CLAUDE.md` forbids builds unless asked, so request the user's go-ahead once at the start of U4; it covers U4–U10 | U4 onward (needed for e2e) |
| Security fixture | hostile-EPUB corpus entry: no script execution, no messages, canary unset | U4, re-run at U10 |
| e2e | `node e2e/<scenario>.js` for each EPUB scenario listed in U9, plus `e2e/epub-foliate-reading.js`, `e2e/md-preview-citation.js`, `e2e/annotation-capture.js`, `e2e/notes-sidecar.js`, `e2e/search-cli.js`, and `e2e/browser-feature.js` | U2, U3, U5–U10 |
| Scorecard gate | `node e2e/epub-scorecard.js` → `docs/testing/epub-scorecard.md` shows foliate ≥ classic everywhere, zero lost annotations | U9, U10 |
| Manual dogfood | open three real books from the user's library type mix (nonfiction with notes, a novel, a technical book) and check AE1–AE6 by hand | U10 |

Do not run `npm run pack` or `npm run dist` as part of verification (repo rule).

---

## Definition of Done

- Every R1–R28 is satisfied, or explicitly deferred with a reason recorded in this plan's Scope Boundaries.
- AE1–AE7 each have a passing automated test or a recorded manual check (AE5 and AE6 may be manual).
- The scorecard gate (R27) passed on a built app, and the results file is committed.
- The hostile-EPUB fixture passes on the final build.
- No classic EPUB rendering code, `epub.engine` switch, or dead experiment code from abandoned approaches remains in the diff.
- `src/reader/vendor/foliate-js/VENDORED.md` records the upstream commit and every local patch.
- Per unit: its Verification line holds, its test scenarios exist and pass, and type checks pass.

---

## Scope Boundaries (planning additions)

The Product Contract's Scope Boundaries stand. Planning adds:

### Deferred to Follow-Up Work

- A Content-Security-Policy for the main app origin (it has none; the inline theme script in `src/renderer/index.html` must move first). This plan isolates book content without it, but the app should still get one.
- A streaming or IPC-backed zip loader for very large books (KTD4).
- Indexer reading the navigation document so search results and agent instructions show real chapter titles.
- Highlights on fixed-layout books, if the U4 spike can't add an overlayer (KTD11).
- Removing `Access-Control-Allow-Origin: *` from the `proread-file` scheme for origins other than the app's. The reader CSP already blocks the reader origin from fetching it.
- Disabling persistent storage (localStorage, IndexedDB) for the reader origin, so books can't keep state across opens.
- Re-resolving existing `zoom-original-p-N` citations by chapter. New citations avoid the ambiguity after U7.
- Moving web articles and YouTube transcripts onto the reader frame.

---

## Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| foliate-js upstream stalls (no releases, single maintainer, open fix PRs) | Medium | Medium | Vendored at a pinned commit with patch log. The bridge confines it, so swapping to the readest fork or Readium touches only `src/reader/`. |
| Cross-origin frame complicates dev or e2e (scheme proxy, frame access) | Medium | Medium | `ArtifactViewer` proves only the `postMessage`/`e.source` bridge pattern. Scheme serving, the dev proxy and frame access are de-risked solely by the U4 spike, which has an alternative-isolation fallback. |
| Fixed-layout highlights unsupported upstream | High | Medium | U4 spikes an overlayer on a fixed-layout book. If it fails, KTD11 excludes fixed-layout from the placement score and lists their highlights as unplaced, never lost. |
| Fixture highlights too easy to place | Medium | High | U6 seeds sub-sentence, cross-markup and repeated-phrase spans created through the real selection path, not whole index blocks. |
| Quote matching misplaces or drops legacy highlights | Medium | High | Unplaced highlights are listed, never written. Scorecard gate on zero lost annotations. Prefix/suffix disambiguation. |
| Script stripping misses a vector | Low | High | KTD1 isolates by origin even if stripping fails. The hostile-EPUB fixture covers inline, attribute, and external scripts. |
| CSS multicolumn slowness on very long chapters in page-turn mode | Medium | Low | Scroll is the default. The scorecard measures open and turn time on the large corpus book. |
| Shortcut and focus regressions from iframe key capture | High | Low | `key` forwarding message plus e2e checks for j/k and ⌘K inside the book. |

---

## Sources & Research (planning)

- `src/main/index.ts:111-118`: privileged scheme registration pattern (`proread-file`, `proread-tts`). The window runs `sandbox: true`, `contextIsolation: true`, webSecurity on, and no CSP.
- `src/renderer/src/components/viewers/ArtifactViewer.tsx`: sandboxed iframe with `postMessage` bridge and `e.source` validation.
- `src/main/index.ts` `index:resolve-cite`: resolves any citation to file plus block text, including moved-file self-healing. This is the seam KTD5 relies on.
- `src/main/epub-indexer.ts`: `INDEXER_VERSION` 3, block ids are content hashes of 50–200-word chunks, and `divId` repeats per chapter.
- `electron.vite.config.ts`: renderer has a single entry today; U4 adds `reader.html`.
- foliate-js at `78914ae`:
  - `view.js` defines the `relocate`, `load`, `create-overlay`, `draw-annotation`, `show-annotation`, and `link` events, plus `getCFI`, `search`, and `initTTS`.
  - `paginator.js` takes `flow` and `max-inline-size` attributes and `setStyles([before, after])`.
  - `footnotes.js` provides `FootnoteHandler`.
  - `epub.js` provides `transformTarget`.
  - The README says the sandbox is ineffective (WebKit 218086) and a CSP is required.
- `readest/foliate-js`: MIT fork with cross-chapter scrolling (KTD2 revisit point).
- Electron `protocol.handle` and `registerSchemesAsPrivileged` docs. These are needed for the reader scheme serving `out/renderer` in production and proxying in dev.
