# CLAUDE.md

This file provides guidance to Claude Code when working in this repository.

Proread is a local-first Electron reader app: open a folder of PDFs/EPUBs, read and
annotate them, and ask a terminal coding agent (Claude Code, Codex, Gemini CLI) questions
about the library via an embedded terminal panel. This repo was split out of the
`proread_web` monorepo (formerly `local-reader/`) into its own standalone repo.

## Agent Strategy: TERMINAL AGENTS ONLY (decided 2026-07-27)
All agent functionality targets **terminal agents** running inside the app's embedded
terminal (PTY via `node-pty`, rendered with xterm.js). There is no in-process "Direct"
agent — the old Vercel AI SDK agent (`ai-agent.ts`) has been fully removed. Do not
reintroduce an in-process agent SDK.
- Agents are launched as plain shell commands typed into the PTY (`TerminalPanel.tsx`
  `AGENT_PRESETS`): `claude --permission-mode auto`, `codex -s workspace-write --approve-for-me`,
  `gemini` (no flag — Gemini has no reviewed-auto mode, only `--yolo`, which we don't default
  to). Selection persists to `localStorage['proread-last-agent']`.
- Capabilities are delivered via (a) generated instruction files (`CLAUDE.md`/`AGENTS.md`/
  `GEMINI.md`, written into the *opened library folder* — not this repo — by
  `generateAgentInstructions()` in `src/main/indexer.ts`), and (b) the bundled **CLI tool**
  `resources/proread.cjs` (commands: `search`, `notes add|list|search|delete|path`,
  `kmap get-context|add-node`). The generated instructions inject the CLI's absolute path.
- CLI over MCP, deliberately: MCP needed per-agent registration, went stale on path moves,
  and its approvals sit outside the agent sandbox (codex `approval_policy=never` breaks MCP
  approval, codex#24135). Shell CLIs inherit the sandbox policy and work identically for
  every shell-capable agent. Don't reintroduce MCP unless a tool must talk to the *running
  app* (viewer navigation etc.), not files.
- Codex launch command for auto mode: `codex -s workspace-write --approve-for-me`
  (`--full-auto` was removed in codex 0.145; `--ask-for-approval never` is harmful).
  `--approve-for-me` auto-approves via automatic review while staying inside the
  `workspace-write` sandbox — not the same as `--dangerously-bypass-approvals-and-sandbox`.
  Claude Code's equivalent is `--permission-mode auto` (classifier-based auto-approval,
  not `--dangerously-skip-permissions`).
- Citations in agent output use `[cite:HASH:BLOCK]` syntax; a custom xterm link provider in
  `TerminalPanel.tsx` makes them clickable, scrolling/highlighting the source passage.
- e2e tests for agent features drive a real terminal agent (see `e2e/kmap-ask-node.js`).

## Tech Stack
- **Electron** (`^40`, electron-vite + electron-builder) with three processes: main, preload, renderer
- **React 19** + **Tailwind CSS v4** (`@custom-variant dark`, oklch CSS variables) — no ShadCN
- **CodeMirror 6** (`@codemirror/*`, `@replit/codemirror-vim`) for code/markdown editing — not Monaco
- **react-pdf** / `pdfjs-dist` for PDF viewing
- **react-markdown** + remark-gfm + remark-math + rehype-katex for markdown preview
- **better-sqlite3** for settings/conversations/search index (falls back to shelling out to
  the `sqlite3` binary if the native ABI doesn't match the invoking Node)
- **node-pty** + `@xterm/xterm` for the integrated terminal (DOM renderer, not WebGL — WebGL
  addon had a glyph-corruption bug with em-dashes)
- **reactflow** for the concept-map (kmap) viewer
- EPUB/URL indexing: `jszip`, `cheerio`, `jsdom`, `@mozilla/readability`

## Key Files
| Purpose | Path |
|---|---|
| Main process (IPC handlers, PTY lifecycle, window creation) | `src/main/index.ts` |
| Preload bridge (`window.electronAPI` surface) | `src/preload/index.ts` |
| Type declarations | `src/renderer/src/env.d.ts` |
| App root + state | `src/renderer/src/App.tsx` |
| File tree sidebar | `src/renderer/src/components/FileTree.tsx` |
| Viewer router | `src/renderer/src/components/ViewerPanel.tsx` |
| Per-format viewers | `src/renderer/src/components/viewers/` (PDFViewer, EpubViewer, MarkdownViewer, HTMLViewer, CodeEditor, KmapViewer, BrowserViewer) |
| Terminal panel (agent launch, PTY, citation links) | `src/renderer/src/components/TerminalPanel.tsx` |
| Indexing orchestration + agent-instructions generation | `src/main/indexer.ts` |
| Per-format indexers | `src/main/epub-indexer.ts`, `src/main/pdf-indexer.ts`, `src/main/url-indexer.ts` |
| Search index (SQLite FTS5) | `src/main/search-index.ts` |
| Settings/conversations/messages DB | `src/main/db.ts` |
| Bundled CLI for terminal agents | `resources/proread.cjs` |

## IPC Pattern
All communication between renderer and main goes through IPC, namespaced by domain
(`fs:`, `index:`, `pty:`, `settings:`, `browser:`, `annotations:`, `epub:`, `url:`,
`agents:`, `tts:`):
1. **Main process** (`src/main/index.ts`): registers `ipcMain.handle('channel', handler)` or `ipcMain.on('channel', handler)`
2. **Preload** (`src/preload/index.ts`): exposes methods via `contextBridge.exposeInMainWorld('electronAPI', { ... })`
3. **Type declarations** (`src/renderer/src/env.d.ts`): declares the `ElectronAPI` interface on `window.electronAPI`
4. **Renderer**: calls `window.electronAPI.methodName()`

**When adding new IPC channels, update all three files: main, preload, and env.d.ts.**

## Critical UI Conventions

### Overlays, Popups, and Menus
**Use inline styles with CSS variables for overlays, context menus, modals, and floating
elements** (e.g. `style={{ background: 'var(--card)', color: 'var(--card-foreground)' }}`).
Tailwind utility classes like `bg-popover` can render transparent in some themes — this repo
mixes inline-style-for-floating-elements with Tailwind-utilities-for-normal-components
deliberately; follow the existing pattern per component type rather than picking one globally.

### Theming
- Four theme classes on `<html>`: `dark`, `soft-dark`, `solarized-light`, and default/light (no class)
- CSS variables defined in `src/renderer/src/styles/globals.css` under `:root`/`.dark`/`.soft-dark`/`.solarized-light`
- Use `text-foreground`, `bg-background`, `bg-card`, `border-border` etc. in normal components
- The embedded terminal has its **own** independent color theme (`src/renderer/src/lib/terminal-themes.ts`, `getTerminalTheme`) with its own `proread-terminal-theme` / `proread-terminal-theme-follow` localStorage keys — separate from the app theme
- For preview/rendered content, use explicit Tailwind classes per element (not `prose`) to ensure theme respect

### Settings
- `localStorage` keys use a `proread-` prefix: `proread-dark`, `proread-kmap`, `proread-last-agent`,
  `proread-last-folder`, `proread-notes`, `proread-recent-folders`, `proread-speech`,
  `proread-terminal-theme`, `proread-terminal-theme-follow`, `proread-theme`, `proread-tts`,
  `proread-vim-mode`, `proread-zen-mode`
- API keys / global settings persist in SQLite via `db.ts` (`~/Library/Application Support/Proread/settings.db`)
- Per-library data lives on disk next to the opened folder: highlight/note sidecars
  (`book.ext.md`), text indexes in `.proread/indexes/`, search index `.proread/search.db`,
  chat history `.proread/chat.db`

## Dev Workflow
```bash
npm run dev      # electron-vite dev — hot reload, do NOT restart for code changes
npm run build    # electron-vite build
npm run pack     # build + electron-builder --dir (unpacked)
npm run dist     # build + electron-builder (.dmg, mac arm64 only)
npx tsc --noEmit # type check
```
**Do NOT restart the dev server for code changes — electron-vite has HMR.**
**Do not run `npm run dist`/`pack` unless explicitly asked.**

## File Watching
- `fs.watch` with `{ recursive: true }` on macOS watches the root directory
- Changes are debounced and sent to renderer via `fs:changed` IPC event
- `FileTree` auto-refreshes on disk add/remove/rename; manual refresh button also available

## Tests
- `e2e/` contains Playwright-driven scenario scripts (`.js`, not `.spec.ts` — one file per
  scenario, e.g. `epub-highlight-flow.js`, `pdf-indexing.js`, `citation-flow.js`,
  `kmap-ask-node.js`, `search-cli.js`, `stale-index-rebuild.js`) plus shared `e2e/helpers/`.
  These are scripted runners rather than a standard `playwright test` suite — check a
  script's own header/invocation before assuming how to run it.

# Git
1. Never add yourself as a coauthor when committing.
2. Never commit unless asked to.
3. Prefer creating new commits over amending, unless explicitly asked to amend.

# Build
Do not run `npm run build`/`pack`/`dist` unless explicitly asked.

# important-instruction-reminders
Do what has been asked; nothing more, nothing less.
NEVER create files unless they're absolutely necessary for achieving your goal.
ALWAYS prefer editing an existing file to creating a new one.
NEVER proactively create documentation files (*.md) or README files. Only create documentation files if explicitly requested by the User.
