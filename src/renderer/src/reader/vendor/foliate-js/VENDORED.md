# foliate-js (vendored)

- Source: https://github.com/johnfactotum/foliate-js
- Commit: `78914ae` (2026-05-01)
- License: MIT (see `LICENSE` in this directory). `vendor/zip.js` is zip.js, BSD-3-Clause (see `vendor/LICENSE-zip.txt`).

foliate-js publishes no releases and declares its API unstable, so it is
copied here at a pinned commit rather than installed. Only the modules Proread
uses are present:

`view.js`, `paginator.js`, `fixed-layout.js`, `overlayer.js`, `epub.js`,
`epubcfi.js`, `footnotes.js`, `tts.js`, `text-walker.js`, `progress.js`,
`search.js`, `vendor/zip.js`.

Everything outside this directory talks to foliate only through
`src/renderer/src/reader/host.ts`, so replacing the vendored source (for
example with the `readest/foliate-js` fork, also MIT, which adds continuous
scrolling across chapters) is contained to the reader folder.

## Local patches

One upstream file is modified, in three places:

| File | Change |
|---|---|
| `paginator.js` | `focusin` scrolls the focused element into view only when focus did not come from a pointer press in the last second. A click on an in-chapter link focuses the link; upstream then scrolled back to it on the next frame, undoing the jump whenever the target was on a different page. Keyboard (Tab) focus still scrolls. |
| `paginator.js` | `visibleAnchor()`: when the anchor to scroll to is an element with no box of its own (an empty `<a id>`, a page-break marker), the first character of the text after it is used to pick the page. Upstream used the element's zero-size rect, which sits at the end of the preceding text and so on the previous page when that text ends a page. |
| `paginator.js` | `Paginator.render` returns early when the section document has no `documentElement`/`body` yet. A `ResizeObserver` callback (for example when the contents panel opens) can fire while the next section is still loading, and upstream then throws (`Cannot destructure property 'style' of 'el' as it is null`, or `Cannot read properties of null (reading 'createTreeWalker')`). |

Added files:

| File | Why |
|---|---|
| `pdf.js`, `mobi.js`, `fb2.js`, `comic-book.js`, `vendor/fflate.js` | Stubs that throw "unsupported format". `view.js` names these in dynamic `import()` calls inside `makeBook`; the bundler resolves static-string dynamic imports even though Proread never calls `makeBook` (it constructs `EPUB` directly). Upstream's real `pdf.js` also pulls in pdf.js, which breaks under the vite dev server. |
| `*.d.ts` | Minimal TypeScript declarations for the parts used. |

## Updating

1. Copy the listed modules from the new commit over these files.
2. Re-check the stubs still cover every dynamic import in `view.js`.
3. Run `npm test` and `node e2e/epub-reader-frame.js` (the hostile-book
   checks must pass), then the EPUB scorecard.
4. Record the new commit above.
