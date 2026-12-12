# Proread

A local-first reader for your own library. Open a folder of PDFs and EPUBs, read
them, highlight and annotate as you go, and ask your own terminal agent questions
about what you're reading.

Two things make it different from the reading apps you've tried:

**Your agent, not ours.** Proread doesn't ship a chatbot. It opens a terminal
beside the page and launches whatever coding agent you already use — Claude Code,
Codex, Gemini CLI — pointed at your library. No second subscription, no new
assistant to evaluate, and no vendor deciding which model you get.

**Answers you can check.** Every passage the agent retrieves carries a citation
that resolves to an exact location in the source. Click it and the book scrolls
to the paragraph and highlights it. When the agent is wrong, you find out in one
click instead of trusting a summary.

Everything stays on your disk. Your books are files, your highlights are markdown
next to them, and the indexes live in a folder you can delete.

> **Status: alpha.** macOS on Apple Silicon only, and expect rough edges. Builds
> aren't notarized by Apple yet, so the first launch takes one extra step (below).

## Install

With [Homebrew](https://brew.sh):

```bash
brew install --cask proread/tap/proread
```

Update with `brew upgrade --cask proread`. The cask removes macOS's quarantine
flag after installing, so Proread opens without the Gatekeeper warning: you are
trusting [Proread's tap](https://github.com/proread/homebrew-tap) in place of
Apple's notarization, which Proread doesn't have yet.

Or download the newest `.dmg` from [proread.ai](https://proread.ai) or this repo's
[Releases](https://github.com/proread/reader/releases) page. Open it and drag
Proread to Applications.

**First launch.** Because the build isn't notarized yet, macOS will refuse to
open it the first time. Either:

- open **System Settings → Privacy & Security**, scroll down to the message about
  Proread, and click **Open Anyway**; or
- run this once in Terminal:

  ```bash
  xattr -cr /Applications/Proread.app
  ```

After that it opens normally. Proread checks GitHub for new releases and tells
you when one is out (**Proread → Check for Updates…**).

Or let a terminal agent install or update it for you: point it at this section,
or run these steps yourself.

```bash
# Newest release, alphas included
url=$(curl -fsSL "https://api.github.com/repos/proread/reader/releases?per_page=1" \
  | grep -o '"browser_download_url": *"[^"]*\.dmg"' | head -1 | sed 's/.*"\(https[^"]*\)"/\1/')
dir=$(mktemp -d)
curl -fsSL -o "$dir/Proread.dmg" "$url"

# Quit Proread if it's running, then replace the app with the new build
osascript -e 'quit app "Proread"' 2>/dev/null; sleep 2
hdiutil attach -nobrowse -quiet -mountpoint "$dir/mnt" "$dir/Proread.dmg"
rm -rf /Applications/Proread.app
ditto "$dir/mnt/Proread.app" /Applications/Proread.app
hdiutil detach -quiet "$dir/mnt"

xattr -cr /Applications/Proread.app
defaults read /Applications/Proread.app/Contents/Info.plist CFBundleShortVersionString   # installed version
open -a Proread
```

### To use an agent

Proread launches an agent CLI in its terminal panel; install whichever you
prefer, and log in:

```bash
npm install -g @anthropic-ai/claude-code   # Claude Code
# or: npm install -g @openai/codex         # Codex
# or: npm install -g @google/gemini-cli    # Gemini
```

Reading, highlighting, and search all work without an agent. The agent is
optional.

## Using it

1. **Open a folder** of books — the folder name in the top-left switches folders.
2. Every PDF and EPUB in it is indexed in the background. First run over a large
   library takes a while; after that, only new files are touched.
3. **Click a book** to read it. Select text for Highlight, Note, Ask, and Quick
   Explain. Reading and highlighting work straight away; you don't have to wait
   for indexing.
4. **Open the agent panel** (⌘L) and ask something. It searches your whole
   library, not just the open book, and cites what it finds.
5. **Click any citation** to jump to that exact passage in the source.

### EPUBs

An EPUB is shown as its publisher made it: the book's own layout, fonts and
images, a table of contents with its real nesting, and footnotes that open in
place instead of taking you away from the page. You read it a page at a
time, as in Apple Books: two pages side by side when the window is wide, one
when it isn't. Turn pages with the arrow keys or Space, a two-finger swipe, or
the arrows that appear at the page margins; Option-← / Option-→ jump a chapter.
Change the text size with ⌘+ / ⌘−, and search inside the book with ⌘F.
Proread remembers where you were in each book.

Press `j` to read from the keyboard: a cursor moves a paragraph at a time
(`j` / `k`, Shift to select several), and single keys act on what it covers —
`a` ask, `e` explain, `h` highlight, `n` note, `c` copy, `s` snip a picture.

Highlights are stored by their words, not by a position in the file, so they
survive a new edition of the book. One whose text is no longer there is listed
under "not found" in the book's header rather than dropped.

### Shortcuts

| Key | Action |
|-----|--------|
| ⌘P | Find a file |
| ⌘⇧P | Command palette — theme, folder, settings |
| ⌘⇧F | Search the whole library |
| ⌘F | Find in the open document |
| ⌘B | Toggle the file sidebar |
| ⌘L | Toggle the agent panel |
| ⌘J | Move focus between the document and the terminal |
| ⌘⇧J | Full-screen the terminal |
| ⌘\\ | Split the reading area in two |
| ⌘T / ⌘W | New tab / close tab |
| ⌘1–⌘9 | Jump to a tab (document or terminal, whichever has focus) |
| ⌘[ / ⌘] | Back / forward |
| ⌘+ / ⌘− / ⌘0 | Zoom whatever has focus |
| Ctrl+Tab | Switch between open documents |

### Read aloud

Proread can read a book to you, highlighting each word in the text as it's
spoken and carrying on from chapter to chapter. It uses [Unreal Speech](https://unrealspeech.com), which has a free tier.
Add your key under Settings → API Keys, or drop it in
`<your-library>/.proread/unrealspeech.key`.

## Where your data lives

Nothing leaves your machine except what you send to your agent or to Unreal
Speech.

| What | Where |
|------|-------|
| Highlights and notes | `book.epub.md`, right next to the book |
| Text indexes | `<library>/.proread/indexes/` |
| Search index | `<library>/.proread/search.db` |
| Chat history | `<library>/.proread/chat.db` |
| Settings and API keys | `~/Library/Application Support/Proread/settings.db` |

Annotations are plain markdown on purpose: they're readable without this app,
they diff in git, and if you stop using Proread you keep them.

## The `proread` command

Agents get a CLI for the library, bundled inside the app. It gives them ranked
retrieval instead of grep, which is the difference between one call and six.

```
proread search <query> [--top 8] [--doc <name>] [--json]
proread notes add|list|search|delete
proread kmap get-context|add-node
```

Search supports phrases, `NEAR(a b, 5)`, and stemming, and every hit comes back
with a `[cite:HASH:BLOCK]` the agent can paste into its answer to make it
checkable.

When you open a folder, Proread writes a short instructions block into
`CLAUDE.md` / `AGENTS.md` / `GEMINI.md` so the agent knows the command exists.
Anything you write outside that marked block is preserved.

## Building from source

Requires Node 20.19+ or 22.12+ (`.nvmrc` says 22) and macOS on Apple Silicon (macOS 12 or later).

```bash
git clone https://github.com/proread/reader.git
cd reader
npm install      # also rebuilds the native modules for Electron
npm run dev      # run in dev mode with hot reload
npm run pack     # build Proread.app
npm run dist     # build the .dmg
```

### Layout

```
src/
├── main/         Electron main process — indexing, storage, IPC
│   ├── pdf-indexer.ts    PDF text + layout extraction (pdf.js)
│   ├── epub-indexer.ts   EPUB text extraction for search and citations
│   ├── search-index.ts   FTS5 ranked search
│   └── annotations.ts    Markdown sidecar read/write
├── preload/      contextBridge IPC surface
├── renderer/     React UI — viewers, terminal, agent panel
│   └── src/reader/       The isolated page that renders EPUBs (foliate-js)
└── shared/       Locator model and citation grammar
resources/
└── proread.cjs   The CLI handed to agents
e2e/              Playwright end-to-end suites
```

### Tests

```bash
npm test                      # unit tests
npx electron-vite build       # the e2e suites drive the built app
node e2e/<suite>.js
```

The suites run headless and take no focus. Some need real books to run against —
point them at a folder:

```bash
export EPUB_CORPUS=~/Documents/Books
export PDF_CORPUS=~/Documents/Books
```

## Contributing

Issues and bug reports are welcome. Not taking pull requests yet — the internals
are still moving too fast for that to go well.

Much of this codebase was written with [Claude Code](https://claude.com/claude-code)
and other AI coding agents, under human direction and review. Fitting, for an app
whose whole point is reading alongside your agent.

## License

MIT. See [LICENSE](./LICENSE).

PDF rendering and text extraction use [pdf.js](https://mozilla.github.io/pdf.js/)
(Apache-2.0). EPUBs are rendered by [foliate-js](https://github.com/johnfactotum/foliate-js)
(MIT), vendored in `src/renderer/src/reader/vendor/foliate-js/`. The layout-analysis pass is a TypeScript port of the algorithm in
[pdfminer.six](https://github.com/pdfminer/pdfminer.six) (MIT).
