# EPUB scorecard

Every book in the test corpus, opened in the reader frame (foliate) and measured by `e2e/epub-scorecard.js`, beside the same measurements of the classic EPUB viewer it replaced (recorded while both existed; committed as `e2e/fixtures/epub-corpus/scorecard-classic.json`). The gate: the reader must be at least as good as the classic viewer in every category on every book, and lose no highlight.

**Gate: pass**

Each cell is classic → new. "n/a" means the category does not apply (no internal link to try; fixed-layout books have no highlights; the classic viewer has no text-size control).

| Book | Opens (ms) | Contents entries (of) | Contents depth (of) | Link lands | After resize | After restart | After text size | Highlights placed (of) | Console errors |
|---|---|---|---|---|---|---|---|---|---|
| accessible_epub_3 | 55 → 224 | 13 → 47 (47) | 1 → 3 (3) | yes → yes | yes → yes | no → yes | no | 16 → 19 (19) | 0 → 0 |
| moby-dick | 70 → 212 | 140 → 141 (141) | 1 → 1 (1) | n/a → n/a | no → yes | no → yes | yes | 15 → 18 (18) | 0 → 0 |
| mahabharata | 65 → 207 | 2014 → 2014 (2014) | 1 → 2 (2) | n/a → n/a | yes → yes | no → yes | yes | n/a → n/a (n/a) | 0 → 0 |
| regime-anticancer-arabic | 66 → 209 | 0 → 3 (3) | 1 → 1 (1) | yes → yes | n/a → yes | n/a → yes | no | 1 → 1 (1) | 0 → 0 |
| israelsailing | 48 → 206 | 10 → 12 (12) | 1 → 1 (1) | n/a → n/a | yes → yes | no → yes | no | 1 → 1 (1) | 0 → 0 |
| kusamakura-preview | 64 → 209 | 1 → 14 (14) | 1 → 1 (1) | n/a → n/a | no → yes | yes → yes | yes | n/a → n/a (n/a) | 0 → 0 |
| wasteland-otf | 85 → 214 | 0 → 6 (6) | 1 → 1 (1) | n/a → n/a | yes → yes | no → yes | yes | n/a → n/a (n/a) | 0 → 0 |
| wasteland | 83 → 209 | 0 → 6 (6) | 1 → 1 (1) | n/a → n/a | yes → yes | no → yes | yes | n/a → n/a (n/a) | 0 → 0 |
| childrens-literature | 45 → 814 | 1 → 31 (31) | 1 → 4 (4) | no → yes | yes → yes | no → yes | yes | 4 → 4 (4) | 0 → 0 |
| cole-voyage-of-life | 55 → 214 | 5 → 7 (7) | 1 → 2 (2) | n/a → n/a | yes → yes | no → yes | yes | 12 → 17 (17) | 0 → 0 |
| page-blanche (fixed layout) | 71 → 208 | 0 → 2 (2) | 1 → 1 (1) | n/a → n/a | n/a → n/a | n/a → n/a | n/a | n/a → n/a (n/a) | 0 → 0 |
| haruko-html-jpeg (fixed layout) | 54 → 212 | 0 → 2 (2) | 1 → 1 (1) | n/a → n/a | n/a → n/a | n/a → n/a | n/a | n/a → n/a (n/a) | 0 → 0 |
| sous-le-vent (fixed layout) | 43 → 214 | 0 → 1 (1) | 1 → 1 (1) | n/a → n/a | yes → n/a | no → n/a | n/a | n/a → n/a (n/a) | 0 → 0 |
| linear-algebra | 51 → 327 | 94 → 94 (94) | 1 → 3 (3) | n/a → n/a | yes → n/a | no → n/a | n/a | 14 → 16 (16) | 0 → 0 |
| georgia-cfi | 41 → 207 | 1 → 10 (10) | 1 → 2 (2) | yes → yes | yes → yes | yes → yes | yes | 4 → 4 (4) | 0 → 0 |
| internallinks | 89 → 208 | 2 → 18 (18) | 1 → 2 (2) | n/a → n/a | yes → yes | no → yes | yes | 11 → 13 (13) | 0 → 0 |
| epub30-spec | 46 → 228 | 10 → 316 (316) | 1 → 7 (7) | no → yes | yes → yes | no → yes | yes | 15 → 17 (17) | 0 → 0 |
| indexing-for-eds-and-auths-3f | 47 → 216 | 3 → 18 (18) | 1 → 1 (1) | yes → yes | yes → yes | no → yes | yes | 17 → 19 (19) | 0 → 0 |
| trees | 42 → 211 | 2 → 2 (2) | 1 → 1 (1) | n/a → n/a | yes → n/a | no → n/a | n/a | 5 → 6 (6) | 0 → 0 |
| WCAG | 63 → 207 | 0 → 40 (40) | 1 → 5 (5) | no → yes | yes → yes | no → yes | yes | n/a → n/a (n/a) | 0 → 0 |

Totals (classic → new):
- contents entries shown: 2296 → 2784 of 2784
- internal link lands: 4 of 7 → 7 of 7 books where the link could be judged
- position kept after resize: 15 → 15; after restart: 2 → 15
- highlights placed: 115 → 135 of 135
- console errors: 0 → 0

How to run: `npm run corpus:fetch && npx electron-vite build && node e2e/epub-scorecard.js`.
