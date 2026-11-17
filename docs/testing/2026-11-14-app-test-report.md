# Proread app test pass, 2026-11-14

Branch `epub_engine`. Nothing is committed: all changes sit in the working tree. Screenshots and driver scripts
are in the session scratchpad below. That folder is temporary, so copy anything worth keeping.

- Scratchpad: `/private/tmp/claude-501/-Users-keshavag-projects-proread-reader/d91d6a9e-8db4-428c-9a12-5f95de656601/scratchpad/`
- Screenshots: `/private/tmp/claude-501/-Users-keshavag-projects-proread-reader/d91d6a9e-8db4-428c-9a12-5f95de656601/scratchpad/shots/`

Screenshot names in the tables are files in that `shots/` folder. Every other path is absolute.

## 1. What was tested and how

**Fixture library.** It is built by `/private/tmp/claude-501/-Users-keshavag-projects-proread-reader/d91d6a9e-8db4-428c-9a12-5f95de656601/scratchpad/make-fixtures.js` and has no network dependency.
- `Books/The Lighthouse Keeper.epub`, an EPUB 3 built for this pass:
  - five spine items, `nav.xhtml` (including one nested entry) and `toc.ncx`;
  - a stylesheet with a drop cap, small-caps headings, a blockquote style and table borders;
  - PNG figure + figcaption and a cover image;
  - `epub:type` noterefs → endnotes with back-links;
  - a cross-chapter link with a fragment, a list, a table, a `<br>` poem and one long chapter.
- `Books/Proread Test Book.epub`, the repo's own `e2e/helpers/build-epub.js` fixture.
- `Papers/Sparse Attention for Long Documents.pdf`, a 5-page academic-style PDF with headings, body text and a table.
  Electron's `printToPDF` renders it (`/private/tmp/claude-501/-Users-keshavag-projects-proread-reader/d91d6a9e-8db4-428c-9a12-5f95de656601/scratchpad/make-pdf.js`).
- `Papers/tiny.pdf`, from the `build-pdf.js` helper.
- Hand-written sidecars for the EPUB and the PDF, with quote-only highlights and a note.
- `Notes/Reading notes.md`, which holds inline and display KaTeX, a GFM table with column alignment, a fenced Python
  block, nested ordered lists, task lists, a blockquote link and a very long URL.
- `Notes/Daily/2026/2026-11-14.md` (nested folders) and `Notes/script.py`.
- `Artifacts/syllabus.html`, an HTML artifact that uses `proread-state` and a `prefers-color-scheme` style.
- `lighthouse.kmap` and `README.md`.
- Over-cap EPUBs, built by `/private/tmp/claude-501/-Users-keshavag-projects-proread-reader/d91d6a9e-8db4-428c-9a12-5f95de656601/scratchpad/make-bad-epubs.js`:
  a real 1025 MB file, and a 486-byte zip whose central directory declares a 3 GB entry.

**Driver.** `/private/tmp/claude-501/-Users-keshavag-projects-proread-reader/d91d6a9e-8db4-428c-9a12-5f95de656601/scratchpad/driver.js` is a persistent Playwright-for-Electron REPL.
- It launches `out/` with `LOCAL_READER_E2E=1`, `LOCAL_READER_E2E_ROOT_DIR` set to a fixture copy, and
  `LOCAL_READER_E2E_USER_DATA` pointing at its own temp userData. Real libraries and the real profile were never touched.
- Snippets go in through `/private/tmp/claude-501/-Users-keshavag-projects-proread-reader/d91d6a9e-8db4-428c-9a12-5f95de656601/scratchpad/run.sh`.
- Each session logs to `/private/tmp/claude-501/-Users-keshavag-projects-proread-reader/d91d6a9e-8db4-428c-9a12-5f95de656601/scratchpad/s*/console.log`:
  renderer `console`, `pageerror`, `requestfailed` and main-process stdout/stderr.
- `/private/tmp/claude-501/-Users-keshavag-projects-proread-reader/d91d6a9e-8db4-428c-9a12-5f95de656601/scratchpad/driver-any.js`
  runs the same driver against a pristine `git archive HEAD` build in
  `/private/tmp/claude-501/-Users-keshavag-projects-proread-reader/d91d6a9e-8db4-428c-9a12-5f95de656601/scratchpad/head/`.
  That build gave the "before" baselines, the pre-existing e2e failures, and the watcher-churn comparison.

**Coverage.**
- **Themes:** Dark, Soft Light (the default), Light, Soft Dark and Ghostty. Solarized was not toured.
- **Widths:** 1100, 1400 and 1600.
- **Shell and tree:**
  - first launch and the agent chooser;
  - file tree (nesting, `.proread`, index dots, sidecars);
  - ⌘P and ⌘⇧P palettes, sidebar search (⌘⇧F) and the settings modal;
  - theme switching, split view, tabs (new, close via ×, palette "Restore Tabs");
  - zen mode: `proread-zen-mode=true` was set, and 6 `.zen-faded` elements appeared after idling;
  - terminal hide/show (⌘L) and fullscreen (⌘⇧J).
- **PDF:**
  - zoom, fit, page nav and goto, invert, and the More menu at narrow widths;
  - selection toolbar, highlight, note popover and region select;
  - j/k reading mode and quote-only sidecar highlights.
- **EPUB:**
  - chapter nav, TOC, images, internal and footnote links, Back after a link, and reading-position restore;
  - highlight + note, j/k reading mode, and arrow keys while typing.
- **Markdown:** editor and preview, math, tables, lists, code, and the editor's ⌘F panel.
- **Other viewers:** HTML artifact (render, dark scheme) and kmap.
- **Indexing:** the over-cap EPUBs and watcher churn.
- **Not exercised:** the AI agents themselves (by instruction) and the read-aloud audio.

**Regression check (existing e2e scenarios).** Passed on the build with all fixes:
`epub-highlight-flow`, `epub-internal-links`, `notes-sidecar`, `notes-pane`, `highlight-rendering`,
`annotation-capture`, `reading-mode`, `markdown-editor`, `html-artifact`, `pdf-invert-colors`, `epub-indexing`,
`stale-index-rebuild`, `region-highlights` and `pdf-cross-page-highlight`.
- After the last two edits (the hand-written-highlight guard, and reverting the F1 block per §3), these were re-run on
  the final build and pass: `markdown-editor`, `highlight-rendering`, `reading-mode`, `html-artifact`,
  `annotation-capture`, `notes-pane` and `epub-highlight-flow`.
- `pdf-toolbar-responsive` and `pdf-toolbar-not-clipped` fail on the final build **and** on pristine HEAD, so they
  predate this work (L15).

**Type check.** `npx tsc --noEmit -p tsconfig.web.json` gives 8 errors and `-p tsconfig.node.json` gives 18. Both counts
are unchanged from before any edit. All of them are pre-existing (TS2802 downlevelIteration, implicit any, the
`<webview>` ts-expect-error) and on lines this pass did not touch.

## 2. Issues fixed

| id | area | sev | theme/width | description | status | files touched |
|---|---|---|---|---|---|---|
| F2 | PDF selection | High | Dark | Text selection on a PDF page was invisible: a 30% wash of Dark's near-white `--primary` over a paper-white page. The text layer now uses pdf.js's default selection colour, which also survives invert. | fixed | `src/renderer/src/styles/globals.css` |
| F3 | Note popover | **High (data loss)** | all | Note or tags typed into the highlight popover were lost on Escape or click-away. The fields save on blur, and unmounting doesn't blur. Dismiss now blurs the focused field first. | fixed | `src/renderer/src/components/ViewerPanel.tsx` |
| F4 | Note popover | Med | all | "Note" (toolbar button, `N` key, reading-mode `n`) opened the popover without focusing the textarea. It now autofocuses on that path only; clicking an existing highlight does not steal focus. | fixed | `src/renderer/src/components/ViewerPanel.tsx` |
| F5 | EPUB | Med | all | ←/→ flipped the chapter while typing in any text field. Repro: sidebar search with a book open — moving the caret changed chapters. The window keydown handler now ignores editable targets and modifier chords. | fixed | `src/renderer/src/components/viewers/EpubViewer.tsx` |
| F6 | EPUB | Low | all | Each book-relative `<img src="../images/x.png">` fired a failed `file://…/out/renderer/images/…` request against the app's index.html (console `ERR_FILE_NOT_FOUND`) before the data-URI swap. The src is now parked in `data-epub-src` before insertion. | fixed | `src/renderer/src/components/viewers/EpubViewer.tsx` |
| F7 | Markdown editor | Med | dark themes | CodeMirror used `defaultHighlightStyle` (#00f definitions, #708 keywords, #404740 markers) on dark backgrounds, which was near-unreadable. Dark themes now get a `themeType:'dark'` HighlightStyle. It reuses the One Dark hues that the markdown preview's code blocks already use, with markers and comments on `--muted-foreground`. `EditorView.darkTheme` follows the app theme live, so the ⌘F panel turns dark too. Light themes are unchanged. | fixed | `src/renderer/src/components/viewers/CodeEditor.tsx` |
| F8 | PDF highlights | Med | all | Hand-written and quote-only sidecar entries (no `[cite:]`) were painted in EPUBs but silently dropped in PDFs. `blocksForAnnotation` now places them by quote through its existing relocation path. Such entries have no id, so their popover is also suppressed (in EPUB as well): before, it opened but could not save edits. Edits were checked not to land on other entries. | fixed | `src/renderer/src/lib/annotations.ts`, `src/renderer/src/components/ViewerPanel.tsx` |
| F9 | Palette | Low | all | A long command label collided with its hint ("Add Web Article or YouTube VideoSave a URL…"). Rows now have a gap, and the hint truncates with an ellipsis. | fixed | `src/renderer/src/App.tsx` |
| F10 | Settings | Med | Dark | The "Match app theme" and "Auto-hide tabs" toggles hard-coded a white knob, which vanished on Dark's white "on" track. They now use the Vim toggle's `--primary-foreground` / `--muted-foreground`. | fixed | `src/renderer/src/App.tsx` |
| F11 | Settings | Low | all | Escape didn't close the settings modal; it does now. An Escape inside the API-key editor still only cancels the edit. | fixed | `src/renderer/src/App.tsx` |
| F12 | Terminal | Low | all | The fullscreen exit chip said "⌘⇧F to exit", but ⌘⇧F opens sidebar search; the toggle is ⌘⇧J. Corrected. | fixed | `src/renderer/src/App.tsx` |
| F13 | PDF toolbar | Low | all | Prev/next page and zoom −/%/+ buttons had no tooltip or accessible name. Added `title`s. | fixed | `src/renderer/src/components/viewers/PDFViewer.tsx` |
| F14 | Watcher (known defect a) | Med | n/a | Two problems: the comment said `.proread` internals were skipped while the condition let them through, and hidden files were only skipped at the root (`Books/.DS_Store` passed). Every event re-renders the tree and re-walks the library for ⌘P. New `isIgnoredWatchPath()` skips hidden segments at any depth, and the indexer's own writes (`.proread/indexes/**`, `search.db*`, `chat.db*`, `index_state.json*`). Other `.proread` paths (snips, pins) still notify, because the tree shows them. Grep check: no renderer `fs:changed` consumer reads anything under `.proread/indexes` or the DBs. Trade-off: an expanded `.proread/indexes` folder in the tree no longer live-updates. | fixed | `src/main/index.ts` |
| F15 | EPUB indexer (known defect b) | Med | n/a | `JSZip.loadAsync(readFile(...))` had no cap. It now rejects archives over 1 GB on disk (via `stat`, before reading) and archives that **declare** more than 2 GB of uncompressed content in total. JSZip reads the 32-bit size field as signed, so sizes of 2 GB and up come back negative; this is handled. Both cases throw a clear `Error`, are cached as permanent failures (no retry on every folder open), and count in the status bar as "N failed". This is not a full zip-bomb guard: an entry that under-declares its size is still inflated in memory (see §4, item 14). | fixed | `src/main/epub-indexer.ts`, `src/main/indexer.ts` |

**Before/after evidence** (screenshot files are in the `shots/` folder):
- **F2:** before `07b-pdf-sel-zoom.png`; after `07b-AFTER-pdf-sel-zoom-dark.png`.
- **F3 / F4:** driver output.
  - Before the fix: `{afterEsc:false, afterOutside:false}`, and focus stayed on `DIV`.
  - After: `{afterEsc:true, afterOutside:true}`; focus lands on `annotation-note` from the Note button, and is `null` when clicking an existing highlight.
- **F5:** driver output. Before, `2 / 5` became `1 / 5` after ArrowLeft in the search box; after, `2 / 5` stays `2 / 5`.
- **F6:** driver output.
  - Before: `requestfailed: file:///Users/keshavag/projects/proread/reader/out/renderer/images/harbour.png`.
  - After: no failed requests, and the image still renders (`w=480`).
- **F7:**
  - before: `25-md-editor-dark.png`;
  - after: `25-AFTER-md-editor-dark.png`, `25b-AFTER-md-editor-search-dark.png`, `25c-AFTER-md-editor-softdark.png`;
  - light themes unchanged: `25d-md-editor-softlight.png`.
- **F8:**
  - before: `11-pdf-dark-1600.png` ("Dense attention…" unpainted);
  - after: `08-AFTER-pdf-quote-only-highlight-dark.png`;
  - popover guard: driver output `{popoverHandwritten:0, popoverAppCreated:1}`.
- **F9:** before `04-palette-commands.png`; after `04-AFTER-palette-commands-dark.png`.
- **F10:** before `settings-after-escape.png` (Match-app-theme knob invisible); after `h-AFTER-settings-dark-toggles.png` and `N1100-ghostty-h-settings.png`.
- **F11 / F12:** driver output `{settingsOpen:false, hint:"⌘⇧J to exit"}`.
- **F14:** writes probed into `.proread`.
  - Before (pristine HEAD): `[".proread/indexes/probe.txt", ".proread/search.db-journal", ".proread/snips | .proread/snips/probe.png"]`, and `Notes/Daily/.DS_Store` appears in a burst.
  - After: `[".proread/snips | .proread/snips/probe.png"]`, with no `.DS_Store`.
- **F15:**
  - main log: `EPUB too large to index (1025 MB; limit 1024 MB)` and `EPUB expands to 3072 MB uncompressed (limit 2048 MB) — refusing to index`;
  - `index_state.json`: `{"failed": true, "failureReason": "EPUB expands to 3072 MB…"}`.

**Judgment calls inside fixes (please review):**
- **Literal colours.** F2 uses `rgb(0 0 255 / .25)` (pdf.js's default) and F7 hard-codes the six One Dark hues the preview
  already uses. Neither is a theme token, though neither is a new colour to the app.
- **Undeclared import.** F7 imports `@lezer/highlight`, which comes in as a dependency of `@codemirror/language`. It is
  hoisted and works, but it is not declared in `package.json`. It is left undeclared so the lockfile stays untouched (L16).

## 3. Issues logged (not fixed)

| id | area | sev | theme/width | description / recommendation | status | files touched |
|---|---|---|---|---|---|---|
| F1 | Theming (app-wide) | **High** | all | **Tailwind v4 generates no colour utilities for the theme tokens.** `globals.css` has no `@theme` block, so about 400 usages compile to nothing, as confirmed in the built CSS: `text-muted-foreground` ×104, `text-foreground` ×84, `bg-secondary` ×79, `bg-accent` ×21, `border-border` ×14, `bg-muted`, `bg-border`, `bg-primary`, `bg-card` and others. As a result, active toggles show no state (Markdown/Preview, Map/JSON, the split-view button, the PDF TOC toggle), "muted" text renders at full strength, toolbar dividers (`bg-border`) are invisible, and hover backgrounds do nothing. This is the real cause behind CLAUDE.md's "bg-popover can render transparent". The orchestrator applied the fix after reviewing before/after screenshots: the change is subtle (muted text dims, disabled controls dim, active toggles show state), it matches what the components were written to render, and the e2e set passes. | **fixed** (applied after review) | `src/renderer/src/styles/globals.css` |
| L1 | Sidecar writer | Med | n/a | Highlights created in the app pass no `section`, so `addAnnotation` appends them at EOF, under whatever `## heading` is last. A Chapter II highlight was filed under `## Chapter I. The Harbour` once the sidecar had headings (from the CLI's `--section`, or by hand), and parsing then attributes it to the wrong section. Fix: pass the chapter title (EPUB) or page (PDF) as `section`, or insert unsectioned blocks before the first heading. Change both writers (`src/main/annotations.ts` and `resources/proread.cjs`) together. | logged | — |
| L2 | EPUB viewer | Med | all | A book the indexer refuses (an F15 cap, or any cached permanent failure) shows "Not indexed yet. Indexing may be in progress..." forever. The failure reason appears only in the log, the status-bar count and `index_state.json` (`42-bomb-epub-viewer.png`). The viewer should show the recorded `failureReason`. Folded into the engine work (§4, item 9). | logged | — |
| L3 | First run | Med | all | On every new library, the "Added CLAUDE.md…" notice toast (bottom-right) sits on top of the terminal's "Start your agent" card and hides its preset buttons (`05-tree-dark.png`). Move it, or defer it while the chooser is visible. Left alone because placement is a product call. | logged | — |
| L4 | Tree | Low | all | Closing sidebar search collapses every expanded folder: the tree remounts and loses expansion state. Also, the first × click only clears the query; a second click closes the panel. | logged | — |
| L5 | Sidebar search | Low | 240px sidebar | The placeholder "Search in files…  (path:folder restricts)" is clipped mid-word ("(path:folder]"). Shorten it or move the hint into a tooltip. | logged | — |
| L6 | Reading highlight | Low | all | The `.highlight-chunk` / `.reading-cursor` inset 3px accent bar is drawn over the first glyph of the block (`21-epub-footnote-dark.png` "1.", `39-pdf-reading-mode-softlight.png` "A."). This is deliberate, to avoid layout shift. Drawing the bar in the gutter instead (an outline or pseudo-element) would keep that property. | logged | — |
| L7 | Reading hint | Low | 1100 | At narrow widths the "j k read by block" chip overlaps body text, though chapter ends stay reachable (`N1100-light-c-epub.png`). | logged | — |
| L8 | Settings copy | Low | all | "Used by the Agent tab" in API Keys is stale; there is no Agent tab (terminal agents only). | logged | — |
| L9 | Console noise | Info | n/a | Every launch (and some file opens) logs `Error occurred in handler for 'fs:readTextFile': File not found`. These are expected-missing probes (e.g. `pins.json`, `handleFileReferenceClick`'s probe-by-reading) going through an invoke that rejects. Returning `null` for expected-missing reads would keep the log meaningful. The CSP "unsafe-eval" warning is dev-only. | logged | — |
| L10 | Terminal | Info | resize | Resizing re-prints or garbles the long wrapped shell prompt (`36-terminal-fullscreen.png`). This is normal xterm reflow with bash/zsh, not app logic. | logged | — |
| L11 | Tabs/shortcuts | Info | n/a | ⌘W and ⌘⇧N are claimed in main via `before-input-event`. Playwright's synthetic keys don't pass through it, so the harness can't drive them; use the tab ×. "Restore Tabs" restores the previous session, not the tab you just closed. That may be intended, but users may expect browser-style ⌘⇧T. | logged | — |
| L12 | Harness gotcha | Info | n/a | `page.setViewportSize()` makes Playwright emulate `prefers-color-scheme: light` in every frame, which masks the artifact iframe's app-driven dark scheme. Call `page.emulateMedia({ colorScheme: null })` afterwards. The app is correct (`28b-artifact-dark-no-emulation.png`). | logged | — |
| L13 | Indexer | Low | n/a | A sparse file (blocks=0) is classified as a cloud-only placeholder and skipped. That is right for iCloud, but a genuinely sparse local file is treated the same way. | logged | — |
| L14 | Selection toolbar | Low | all | The toolbar can overhang the sidebar edge when a selection starts at the reading column's left edge (`22-epub-selection-dark.png`). | logged | — |
| L15 | e2e | Low | n/a | `pdf-toolbar-not-clipped` expects the toolbar at top < 10, but the tab strip now puts it at 32. `pdf-toolbar-responsive` times out because the terminal resize handle and xterm viewport intercept the More-menu click after its 700px drag. Both fail identically on pristine HEAD. The tests need updating. | logged | — |
| L16 | Dependencies | Low | n/a | Declare `@lezer/highlight` in `package.json` (F7). | logged | — |

**F1: ready-to-apply fix.** Paste this right after `@custom-variant dark (...)` in
`/Users/keshavag/projects/proread/reader/src/renderer/src/styles/globals.css`:

```css
@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-sidebar: var(--sidebar);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-popover: var(--popover);
  --color-popover-foreground: var(--popover-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--accent-foreground);
  --color-destructive: var(--destructive);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);
}
```

`inline` makes each utility reference the live variable, so the theme classes on `<html>` keep switching it.

**F1: what testing it showed.**
- **Preview.** Screenshots taken with the block applied:
  - the `T-after-dark-*.png` and `T-after-softlight-*.png` series (home, PDF, EPUB, MD preview, MD editor, artifact, kmap, settings);
  - `N1100-light-*.png` and `N1100-ghostty-*.png` (1100px);
  - `30-split-view-softlight-1600.png` and `31-split-view-two-docs.png`.
- **Comparison.** For the same screens without it, see `06-pdf-dark-1400.png` and `25-md-editor-dark.png`.
- **Visual result.** Every screen looked like the components' intended design, with nothing broken in Dark, Soft Light,
  Light or Ghostty at 1100 and 1600. Solarized and Soft Dark were not toured with it.
- **e2e.** The full regression list in §1 passed with the block applied.
- **Why not applied.** Every screen shipped over 46 releases rendered with these utilities inert, so turning them on is a
  product-wide visual decision.
- **CLAUDE.md follow-up.** Once F1 is applied, the advice to prefer inline styles for floating UI because "Tailwind
  classes can render transparent" no longer has a basis.

## 4. EPUB findings for the foliate-js engine replacement

These come from the current "index-then-render-chunks" design. Most go away with a real EPUB renderer, so treat them as
acceptance criteria.

1. **Content reordering.** In Chapter I the `<figure>` (image + caption) rendered after the following paragraph and the
   blockquote, not in source order (`15-epub-dark-ch1.png`). Chunking by `CHUNK_TAGS` (`p, li, blockquote, h1–h6`)
   plus `MIN_WORDS=50` merging moves non-chunk elements around.
2. **Blocks merged across elements.** The blockquote text was merged into the previous paragraph's index block. The
   search snippet reads "…See the storm in Chapter III. "The sea gives…", which means citations and highlights anchor
   to the wrong unit. Both endnotes (`<aside epub:type="footnote">`) became a single block and highlight together.
3. **Book CSS is dropped deliberately**, so it can't leak into the app DOM. The drop cap, small caps, blockquote style,
   poem indent and table borders are all lost, and the figcaption runs into the next paragraph. A sandboxed renderer
   (foliate's iframe) brings them back safely.
4. **The TOC is the spine, not the nav document.** Nested nav entries (e.g. "The Storm begins" under Chapter III) are
   missing, and titles come from chapter `<h1>`s.
5. **Back doesn't return within the book.** Internal links and footnote jumps push no history; PDFs use `onJump`.
   Back after following "the storm" or a noteref left the book for the previous file. The new engine needs per-book
   history (or `onJump` with a CFI/location).
6. **Footnotes navigate away** to the Notes chapter. There is no popup footnote, even with `epub:type="noteref"`.
7. **OPF discovery** is `names.find(n => n.endsWith('.opf'))`, not `META-INF/container.xml`. Books with several
   renditions, or a stray `.opf`, get the wrong package.
8. **Image path sanitising** in `index:epub-image` strips everything except `[A-Za-z0-9_./\-]`, so images whose names
   contain spaces or non-ASCII characters won't load. Output image names are deduplicated by basename only, against
   whatever already sits in the images directory.
9. **The renderer depends on indexing.** A book can't be read until it is indexed, and cloud or sparse files are
   skipped. Refused books (F15, L2) show a perpetual "Not indexed yet" instead of the reason. The new engine should
   render without the index and surface index failures.
10. **Hand-written sidecar quotes** (no cite) are painted by quote. Keep that, and keep PDF parity (F8).
11. **Arrow-key handling** lives on `window` (now guarded, F5). The new engine should scope keys to the reader.
12. **Escape doesn't close** the TOC panel.
13. **The selection toolbar** can overhang the sidebar (L14).
14. **Zip handling.** The F15 caps trust declared sizes. The new engine (or indexer) should inflate as a stream with a
    byte budget, so archives that under-declare their sizes can't exhaust memory.

## 5. Remaining recommendations

- Decide on F1 and apply the snippet above. It is the biggest visual win in this report.
- Fix L1 (section attribution) in both writers, with an e2e round-trip.
- Decide on L3 toast placement; it affects every first run.
- Update the two stale PDF-toolbar e2e scenarios (L15).
- Feed §4 into the foliate-js plan as acceptance checks, especially items 1, 2, 5 and 9.
- F3 (note data loss) and F5 (arrow keys) would each make a small, worthwhile e2e scenario. No scenario was added in
  this pass: the scratchpad driver is an exploratory REPL, not written in the repo's e2e style.

## 6. Files changed (working tree, uncommitted)

All paths are under `/Users/keshavag/projects/proread/reader/`.

- `src/renderer/src/styles/globals.css`: PDF text-layer selection colour (F2).
- `src/renderer/src/components/ViewerPanel.tsx`:
  - the note popover blurs before dismissing (F3);
  - it autofocuses on the Note path (F4);
  - it is suppressed for id-less entries (F8).
- `src/renderer/src/components/viewers/EpubViewer.tsx`: editable-target guard for arrow keys (F5) and parked image srcs (F6).
- `src/renderer/src/components/viewers/CodeEditor.tsx`: dark highlight style plus a live `darkTheme` compartment (F7).
- `src/renderer/src/lib/annotations.ts`: quote-only annotations resolve in PDFs (F8).
- `src/renderer/src/App.tsx`: palette row layout (F9), settings toggle knobs (F10), settings Escape (F11) and the fullscreen exit hint (F12).
- `src/renderer/src/components/viewers/PDFViewer.tsx`: toolbar button titles (F13).
- `src/main/index.ts`: `isIgnoredWatchPath()` for the library watcher (F14).
- `src/main/epub-indexer.ts`: archive and declared-uncompressed size caps (F15).
- `src/main/indexer.ts`: size-cap errors cached as permanent failures (F15).

## 7. Follow-up after code review

`/code-review` ran on the diff. Fixed in response:
- **Short uncited quotes in PDFs:** a quote with no `[cite:]` now needs at least 24 normalized characters before it is placed, so a short phrase can't paint an arbitrary block. (`lib/annotations.ts`)
- **Hand-written PDF highlights:**
  - they get a unique synthetic highlight id, so React keys no longer collide;
  - a click on one is a no-op instead of arming an empty popover. (`ViewerPanel.tsx`)
- **EPUB size caps:**
  - total uncompressed size lowered to 1 GB;
  - a per-entry cap of 256 MB added, below V8's string limit;
  - checks run before the index folder is created, so a refused book leaves nothing behind;
  - failures throw a typed `EpubUnreadableError` (checked by name across the worker boundary), replacing the message-regex coupling;
  - the comment now states that declared sizes don't stop an archive that lies about them. (`epub-indexer.ts`, `indexer.ts`)
- **Watcher scope narrowed:**
  - root-level dotfiles are skipped, as before, plus `.DS_Store` and `.git` at any depth;
  - nested dot-folders such as `notes/.drafts` and `.claude/skills` live-reload again;
  - the `.proread` internals filter now also applies to nested libraries. (`index.ts`)
- **Dark-theme helper:**
  - `appIsDark` / `useAppIsDark` moved to `lib/app-theme.ts`, shared by ArtifactViewer and CodeEditor;
  - CodeEditor reconfigures only when dark/light actually flips.

Kept as-is: Escape on the note popover saves the draft. Notes autosave on blur by design, and the previous behaviour silently lost typed notes (F3).

Verified on a fresh build. Type checks match baseline: 8 web errors and 18 node errors, all pre-existing. These e2e scenarios pass: `annotation-capture`, `highlight-rendering`, `pdf-highlight-tight-bbox`, `epub-highlight-flow`, `epub-indexing`, `epub-internal-links`, `markdown-editor`, `html-artifact`, `notes-pane`, `reading-mode`.

Also changed: `src/renderer/src/lib/app-theme.ts` (new), `src/renderer/src/components/viewers/ArtifactViewer.tsx`.
