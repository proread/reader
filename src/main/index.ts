import { devRendererUrl } from './ipc-guard' // first: guards every IPC handler registered below
import { fetchNewestRelease, compareVersions, type ReleaseInfo } from './updates'
import { appBundleOf, detectInstall, downloadVerified, updateScript } from './updater'
import { app, BrowserWindow, Menu, ipcMain, dialog, globalShortcut, shell, clipboard, crashReporter, protocol, screen, net, nativeImage } from 'electron'
import { join, relative, basename } from 'path'
import * as fsPath from 'path'
import * as fs from 'fs'
import * as fsp from 'fs/promises'
import { spawn } from 'child_process'
import { Writable, Readable } from 'stream'
import { synthesize, hasUnrealKey, cachedBytes, type SynthesisRequest } from './tts-unreal'
import { indexFile, getIndexStatusBatch, generateAgentInstructions, getFileHashAsync, getFileHashPublic, backgroundIndexAll, downloadAndIndexCloudFiles, isCloudPlaceholder, listFilesRecursive, findKmapCli, findNotesCli } from './indexer'
import { indexUrl } from './url-indexer'
import { crosswalkLookup } from './block-id'
import { setIndexWorkerPath } from './index-worker-host'
import { readSummary, getSummaryPath, deleteSummary, buildSummarizePrompt } from './summarizer'
import { execSync } from 'child_process'
import * as db from './db'
import { readConfig, writeConfigKey, ensureConfigFile, configPath } from './config'
import { installFileLogger, getLogFilePath } from './file_logger'
import { registerBrowserHandlers, initBrowsingSession } from './browser'
import { addAnnotation, updateAnnotation, deleteAnnotation, type AnnotationInput } from './annotations'
import { readReadingState, writeReadingState } from './reading-state'

// Bump V8 main-process heap from default ~1.4GB → 4GB. Buys time while we
// hunt the leak that causes OOM ~5min after launch on big libraries.
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=4096')

// Test runs get their own userData (settings.json, settings.db, localStorage):
// sharing the real profile made tests config-dependent and let them touch real
// API keys and preferences. A test can pre-seed the dir to exercise a config.
if (process.env.LOCAL_READER_E2E === '1') {
  const dir = process.env.LOCAL_READER_E2E_USER_DATA
    || fs.mkdtempSync(join(require('os').tmpdir(), 'proread-e2e-userdata-'))
  app.setPath('userData', dir)
}

// Local-only crash dumps (no upload). Saves to ~/Library/Application Support/
// Proread/Crashpad/ — gives us a symbolicated minidump for the next SIGTRAP
// instead of the nearest-symbol guesswork we get from macOS's bundled report.
crashReporter.start({
  productName: 'Proread',
  companyName: 'Proread',
  uploadToServer: false,
  ignoreSystemCrashHandler: false,
})

// Install persistent file logging FIRST so crash/error output is captured
// even when running the packaged .app from /Applications (no terminal).
installFileLogger()

// The worker-host module is code-split into chunks/, so only this entry
// (always out/main) knows where the worker bundle actually lives.
setIndexWorkerPath(join(__dirname, 'index-worker.js'))

// Periodic memory telemetry — every 30s, log RSS/heap/external so we can see
// growth patterns in main.log when the next OOM happens.
setInterval(() => {
  try {
    const m = process.memoryUsage()
    const fmt = (n: number) => `${(n / 1e6).toFixed(0)}MB`
    console.log(`[mem] rss=${fmt(m.rss)} heapUsed=${fmt(m.heapUsed)} heapTotal=${fmt(m.heapTotal)} external=${fmt(m.external)} arrayBuffers=${fmt(m.arrayBuffers)}`)
  } catch {}
}, 30_000).unref()

// Catch-all so a stray rejection or thrown error in main doesn't take the
// whole app down silently. We log everything; we don't re-throw.
process.on('uncaughtException', (err) => {
  console.error('[main] uncaughtException:', err && (err.stack || err.message || err))
})
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection:', reason)
})

// When launched from Finder, Electron gets a minimal PATH.
// Resolve the user's real PATH from a login shell once at startup.
function resolveUserPath(): string {
  const fallbackPaths = '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin'
  try {
    const shell = process.env.SHELL || '/bin/zsh'
    const result = execSync(`${shell} -ilc 'echo $PATH'`, { timeout: 5000, encoding: 'utf-8' }).trim()
    return result || fallbackPaths
  } catch {
    return fallbackPaths
  }
}

// Dev convenience: open a folder on launch without picking it every time.
// PROREAD_DEV_FOLDER wins; otherwise local-reader/.dev-folder (gitignored) is
// read, so a personal path never ends up in the repo. Ignored in packaged apps.
function loadDevStartupFolder(): void {
  if (app.isPackaged || process.env.PROREAD_DEV_FOLDER) return
  const candidates = [
    join(process.cwd(), '.dev-folder'),
    join(process.cwd(), 'local-reader/.dev-folder'),
    join(__dirname, '../../.dev-folder'),
  ]
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue
      const dir = fs.readFileSync(p, 'utf-8').trim()
      if (dir && fs.existsSync(dir)) {
        process.env.PROREAD_DEV_FOLDER = dir
        console.log('[main] Dev startup folder:', dir)
      }
      return
    } catch {}
  }
}
loadDevStartupFolder()

// Generated speech is cached on disk, but the renderer is served over http in
// dev, which blocks file:// media. A dedicated scheme serves the cache and
// supports range requests so audio can seek.
protocol.registerSchemesAsPrivileged([
  { scheme: 'proread-tts', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  // Library documents (PDFs) are served through this scheme instead of
  // file:// so the window can run with webSecurity ON: a same-origin policy
  // again separates any hostile markup that reaches the DOM from the disk.
  // The handler only serves paths inside folders the user has opened.
  { scheme: 'proread-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  // The EPUB reader page lives on its own origin (see serveReader below):
  // book content must never share an origin with the app window, which holds
  // electronAPI. `standard` gives it real origin semantics; nothing else.
  { scheme: 'proread-reader', privileges: { standard: true, secure: true } },
])

// Roots the proread-file scheme may serve from: every folder opened this
// session (plus the dev startup folder). Anything else is refused.
const servableRoots = new Set<string>()
function realOrResolved(p: string): string {
  try { return fs.realpathSync(p) } catch { return fsPath.resolve(p) }
}
function allowServableRoot(dir: string): void {
  try { servableRoots.add(realOrResolved(dir)) } catch {}
}
/** `target`, after following symlinks, is inside `root` (also resolved). */
function isInside(target: string, root: string): boolean {
  const t = realOrResolved(target)
  const r = realOrResolved(root)
  return t === r || t.startsWith(r + fsPath.sep)
}
// Symlinks are followed before the check: a link inside a downloaded library
// must not reach ~/.ssh.
function isServablePath(target: string): boolean {
  for (const root of servableRoots) if (isInside(target, root)) return true
  return false
}

// --- EPUB reader origin ------------------------------------------------------
//
// proread-reader://app/reader.html is the page that renders EPUBs (foliate-js).
// It is embedded in the app window as an iframe on a DIFFERENT origin, with no
// preload and no electronAPI, and talks to the app only over postMessage. A
// book is untrusted input: foliate renders each section in a same-origin blob
// iframe whose sandbox it documents as ineffective, so the boundary that keeps
// a hostile book away from the terminal bridge is this origin plus the policy
// below — which the section documents inherit.
//
// The policy allows the reader's own scripts and nothing else: no inline or
// book script, no network of any kind (remote images, fonts, @import beacons,
// fetch of proread-file://), no forms, no plugins. Only the app may embed it.
const READER_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' blob:",
  'img-src blob: data:',
  'font-src blob: data:',
  'media-src blob: data:',
  "connect-src 'none'",
  'frame-src blob:',
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  // Only the app window may embed the page: file: in a packaged build, the
  // local dev server in development.
  'frame-ancestors file: http://localhost:*',
].join('; ')

/** Paths the reader origin may load in a packaged build. */
const READER_PROD_PATH = /^\/(reader\.html|assets\/[A-Za-z0-9._-]+)$/

/**
 * In dev the page and its modules come from the vite dev server, proxied so
 * they keep the reader origin. Only what the reader entry needs is reachable:
 * its own sources, the shared modules it imports, and vite's dependency and
 * client paths — not the app's sources, and not arbitrary /@fs/ files.
 */
function isAllowedDevReaderPath(pathname: string): boolean {
  if (pathname === '/reader.html') return true
  const repo = fsPath.resolve(__dirname, '../..')
  const prefixes = [
    '/src/reader/',
    '/@vite/',
    '/@id/',
    '/node_modules/.vite/',
    `/@fs${repo}/src/renderer/src/reader/`,
    `/@fs${repo}/src/shared/`,
    `/@fs${repo}/resources/sidecar-core.mjs`,
    `/@fs${repo}/node_modules/`,
  ]
  return prefixes.some((p) => pathname.startsWith(p))
}

const READER_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}

async function serveReader(request: Request): Promise<Response> {
  const notFound = () => new Response('not found', { status: 404, headers: { 'Content-Security-Policy': READER_CSP } })
  try {
    const url = new URL(request.url)
    if (url.host !== 'app' || request.method !== 'GET') return notFound()
    const pathname = decodeURIComponent(url.pathname)
    // The URL parser has already collapsed dot segments; refuse anything that
    // still smells like traversal after decoding rather than reason about it.
    if (pathname.includes('..') || pathname.includes('\\') || pathname.includes('\0')) return notFound()

    let body: Uint8Array<ArrayBuffer>
    let type: string
    const devServer = devRendererUrl
    if (devServer) {
      if (!isAllowedDevReaderPath(pathname)) return notFound()
      const upstream = await net.fetch(new URL(pathname + url.search, devServer).toString())
      if (!upstream.ok) return notFound()
      body = new Uint8Array(await upstream.arrayBuffer())
      type = upstream.headers.get('content-type') || 'application/octet-stream'
    } else {
      if (!READER_PROD_PATH.test(pathname)) return notFound()
      const file = join(__dirname, '../renderer', pathname)
      body = new Uint8Array(await fsp.readFile(file))
      type = READER_TYPES[fsPath.extname(file).toLowerCase()] || 'application/octet-stream'
    }
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': type,
        'Content-Security-Policy': READER_CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    })
  } catch (err: any) {
    console.error('[proread-reader] could not serve:', err?.message)
    return notFound()
  }
}

/** Largest EPUB handed to the reader frame (it is read whole into memory). */
const MAX_READER_EPUB_BYTES = 250 * 1024 * 1024

// Bytes of an EPUB for the reader frame. Narrower than fs:readFile on
// purpose: only .epub files inside an opened library, with a size cap checked
// before anything is read.
ipcMain.handle('epub:read-book', async (_event, filePath: string) => {
  if (typeof filePath !== 'string' || !/\.epub$/i.test(filePath)) throw new Error('not an EPUB file')
  if (!isServablePath(filePath)) throw new Error('file is outside the opened library')
  const { size } = await fsp.stat(filePath)
  if (size > MAX_READER_EPUB_BYTES) {
    throw new Error(`book too large to open (${Math.round(size / 1048576)} MB; limit ${MAX_READER_EPUB_BYTES / 1048576} MB)`)
  }
  return fsp.readFile(filePath)
})

// Per-book reading state (position, flow, text size) in the opened library.
// The handlers only touch `.proread/reading/` under a folder the user opened,
// and the state module validates the hash and every field.
ipcMain.handle('reading:get', async (_event, rootDir: string, docHash: string) => {
  if (typeof rootDir !== 'string' || !isServablePath(rootDir)) return {}
  return readReadingState(rootDir, String(docHash))
})
ipcMain.handle('reading:set', async (_event, rootDir: string, docHash: string, state: unknown) => {
  try {
    if (typeof rootDir !== 'string' || !isServablePath(rootDir)) throw new Error('folder is not an opened library')
    if (JSON.stringify(state ?? {}).length > 16_000) throw new Error('reading state too large')
    writeReadingState(rootDir, String(docHash), state)
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: String(err?.message || err) }
  }
})

const userPath = resolveUserPath()
process.env.PATH = userPath

// API keys are deliberately NOT harvested from the login shell: terminal
// agents run inside a login shell that sources the user's dotfiles itself,
// so exported keys reach them natively. The only key store the app itself
// maintains is the Settings dialog (SQLite), loaded below into process.env
// so PTY children inherit Settings-entered keys too.

// Load API keys from settings DB
const envMap: Record<string, string> = {
  deepseek: 'DEEPSEEK_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  google: 'GOOGLE_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
}
try {
  const savedKeys = db.getAllApiKeys()
  for (const [provider, key] of Object.entries(savedKeys)) {
    if (key && envMap[provider]) process.env[envMap[provider]] = key
  }
} catch {}


// Legacy sentinel — files written before markers existed start with this and
// are entirely ours, so they get replaced wholesale on the next write.
const AUTOGEN_HEADER = '<!-- Auto-generated by ProRead -->'

// Everything between these markers is ours to rewrite; everything outside is
// the user's and is preserved verbatim (conda-installer pattern).
const BLOCK_BEGIN = '<!-- proread:begin -->'
const BLOCK_END = '<!-- proread:end -->'

// Files written for each major CLI agent. All three get identical content.
// (Claude Code → CLAUDE.md, Codex → AGENTS.md, gemini-cli → GEMINI.md)
const AGENT_INSTRUCTION_FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']

// Debounce per-folder so a fast burst of completions during initial indexing
// doesn't trigger thousands of file writes (and thousands of brief V8 strings
// from the JSON.stringify in generateAgentInstructions). Trailing-edge fire
// captures the latest state.
const agentWriteTimers = new Map<string, NodeJS.Timeout>()
const AGENT_WRITE_DEBOUNCE_MS = 30_000

function scheduleAgentInstructionWrite(rootDir: string): void {
  const existing = agentWriteTimers.get(rootDir)
  if (existing) clearTimeout(existing)
  const t = setTimeout(() => {
    agentWriteTimers.delete(rootDir)
    writeAgentInstructionFiles(rootDir)
  }, AGENT_WRITE_DEBOUNCE_MS)
  // unref so a pending write doesn't block app quit
  ;(t as any).unref?.()
  agentWriteTimers.set(rootDir, t)
}

/**
 * Splice our block into an existing file without touching anything outside it.
 * Returns the full new file contents.
 */
export function mergeInstructionBlock(existing: string | null, block: string): string {
  if (existing === null) return `${block}\n`

  const begin = existing.indexOf(BLOCK_BEGIN)
  const end = existing.indexOf(BLOCK_END, begin === -1 ? 0 : begin)
  if (begin !== -1 && end !== -1) {
    // Replace only the block; preserve the user's content above and below.
    return existing.slice(0, begin) + block + existing.slice(end + BLOCK_END.length)
  }

  // Legacy file we generated before markers existed — the whole thing is ours.
  if (existing.startsWith(AUTOGEN_HEADER)) return `${block}\n`

  // User-authored file with no block yet: append, never clobber.
  const sep = existing.endsWith('\n') ? '\n' : '\n\n'
  return `${existing}${sep}${block}\n`
}

function exampleSkillsDir(): string | null {
  const candidates = [
    join(process.resourcesPath || '', 'resources', 'example-skills'),
    join(__dirname, '../../resources/example-skills'),
    join(process.cwd(), 'resources/example-skills'),
    join(process.cwd(), 'local-reader/resources/example-skills'),
  ]
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p } catch {}
  }
  return null
}

/**
 * Install example skills into <folder>/.claude/skills/ once. Never overwrites —
 * skills are the user's space, which is the whole point of pointing them there.
 */
function installExampleSkills(rootDir: string): void {
  const src = exampleSkillsDir()
  if (!src) return
  try {
    for (const name of fs.readdirSync(src)) {
      if (!fs.existsSync(join(src, name, 'SKILL.md'))) continue
      const destDir = join(rootDir, '.claude', 'skills', name)
      // Installed once, as a unit: if the skill is there at all, it's the
      // user's now — never add to or overwrite any of its files.
      if (fs.existsSync(join(destDir, 'SKILL.md'))) continue
      fs.mkdirSync(destDir, { recursive: true })
      for (const f of fs.readdirSync(join(src, name))) {
        const from = join(src, name, f)
        if (!fs.statSync(from).isFile()) continue
        const dest = join(destDir, f)
        if (!fs.existsSync(dest)) fs.copyFileSync(from, dest)
      }
      console.log('[main] Installed example skill:', name)
    }
  } catch (err: any) {
    console.error('[main] Failed to install example skills:', err.message)
  }
}

function writeAgentInstructionFiles(rootDir: string): void {
  let instructions: string
  try {
    instructions = generateAgentInstructions(rootDir)
  } catch (err: any) {
    console.error('[main] Failed to generate agent instructions:', err.message)
    return
  }
  if (!instructions) return
  // Generated content must never contain the markers themselves — otherwise
  // the splice below would cut at the wrong place and corrupt the file.
  if (instructions.includes(BLOCK_BEGIN) || instructions.includes(BLOCK_END)) {
    console.error('[main] Refusing to write: generated instructions contain a block marker')
    return
  }
  installExampleSkills(rootDir)
  const block = `${BLOCK_BEGIN}\n${AUTOGEN_HEADER}\n${instructions}\n${BLOCK_END}`

  let wroteAny = false
  for (const filename of AGENT_INSTRUCTION_FILES) {
    const filePath = join(rootDir, filename)
    try {
      const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : null
      const next = mergeInstructionBlock(existing, block)
      if (existing === next) continue
      fs.writeFileSync(filePath, next, 'utf-8')
      wroteAny = true
      console.log('[main] Wrote', filename, 'to', filePath)
    } catch (err: any) {
      console.error(`[main] Failed to write ${filename}:`, err.message)
    }
  }

  // One-time, per-folder notice so the user knows we put files in their
  // directory and that their own edits outside the block are safe.
  if (!wroteAny) return
  try {
    const noticeKey = `agent-files-notice:${rootDir}`
    if (!db.getSetting(noticeKey)) {
      db.setSetting(noticeKey, '1')
      sendToLibrary(rootDir, 'agents:first-write', {
        files: AGENT_INSTRUCTION_FILES.join(', '),
      })
    }
  } catch {}
}

// --- Windows ---
// Two kinds (Obsidian's model): a MAIN window owns one library folder — at
// most one main window per folder, so opening a folder that's already open
// focuses its window instead. A POPOUT is a secondary window attached to a
// main window's library: tabs + viewer only (no tree, no terminal), sharing
// the library's watcher and index, and closing with its main window.
type WindowKind = 'main' | 'popout'
interface WindowInit {
  kind?: WindowKind
  rootDir?: string | null
  // Popouts: the file shown in the window's first tab (renderer OpenFile shape)
  file?: unknown
  parentId?: number
  // A new main window starts with no folder (it doesn't reopen the last one,
  // which is already open in the window that saved it).
  fresh?: boolean
}
interface WindowInfo {
  win: BrowserWindow
  kind: WindowKind
  rootDir: string | null
  parentId?: number // popouts: the main window's webContents id
}
// Keyed by webContents id — what every IPC event carries as event.sender.
const windows = new Map<number, WindowInfo>()

function liveWindows(): WindowInfo[] {
  return [...windows.values()].filter((w) => !w.win.isDestroyed())
}

// Every window showing this library: its main window and its popouts.
function sendToLibrary(rootDir: string, channel: string, payload: unknown): void {
  for (const w of liveWindows()) {
    if (w.rootDir === rootDir) {
      try { w.win.webContents.send(channel, payload) } catch {}
    }
  }
}

function broadcast(channel: string, payload: unknown): void {
  for (const w of liveWindows()) {
    try { w.win.webContents.send(channel, payload) } catch {}
  }
}

function mainWindowForFolder(rootDir: string, exceptId?: number): WindowInfo | undefined {
  return liveWindows().find((w) => w.kind === 'main' && w.rootDir === rootDir && w.win.webContents.id !== exceptId)
}

function focusWindow(win: BrowserWindow): void {
  if (process.env.LOCAL_READER_E2E === '1') return // test windows never take focus
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

let ptyModule: any = null

// Load node-pty dynamically since it's a native module
try {
  ptyModule = require('node-pty')
  console.log('[main] node-pty loaded successfully')
} catch (err) {
  console.error('[main] Failed to load node-pty:', err)
}

const testRun = process.env.LOCAL_READER_E2E === '1'

// --- App icon and menu (macOS) ----------------------------------------------

/** The bundled icon images (resources/icons/), in dev and in the packaged app. */
function iconFile(variant: 'light' | 'dark'): string | null {
  const name = `icon-${variant}.png`
  for (const p of [join(process.resourcesPath || '', 'resources', 'icons', name), join(__dirname, '../../resources/icons', name)]) {
    if (fs.existsSync(p)) return p
  }
  return null
}

let appliedIcon = ''
/**
 * The Dock icon while running. The app bundle's own icon (Finder, Spotlight,
 * the .dmg) is the light one; macOS gives a running app no way to change that
 * without rewriting its signed bundle, so only the Dock follows the setting.
 */
function applyAppIcon(choice: unknown): void {
  if (process.platform !== 'darwin' || !app.dock) return
  const variant = choice === 'dark' ? 'dark' : 'light'
  // In the packaged app the light icon is already the bundle icon.
  if (variant === appliedIcon || (variant === 'light' && app.isPackaged && !appliedIcon)) return
  const file = iconFile(variant)
  if (!file) return
  try {
    app.dock.setIcon(nativeImage.createFromPath(file))
    appliedIcon = variant
  } catch (err: any) {
    console.warn('[main] could not set the Dock icon:', err?.message)
  }
}

/**
 * The menu bar. Electron's default menu, plus Settings… (⌘,) in the Proread
 * menu, which opens the same Settings panel as the gear in the top bar.
 */
function buildAppMenu(): void {
  if (process.platform !== 'darwin') return
  const openSettings = (): void => {
    const win = BrowserWindow.getFocusedWindow() ?? liveWindows()[0]?.win
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.focus()
    win.webContents.send('menu:open-settings')
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { label: 'Check for Updates…', click: () => void checkForUpdates(true) },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'Command+,', click: openSettings },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        // These keys are claimed in before-input-event (so they work with
        // focus in the terminal or the book frame); the menu only shows them.
        { label: 'New Window', accelerator: 'Shift+Command+N', registerAccelerator: false, click: () => openNewWindow() },
        { label: 'Open Folder in New Window…', click: () => void openFolderInNewWindow() },
        { label: 'Open Recent', submenu: recentMenuItems() },
        { type: 'separator' },
        {
          label: 'Close Tab', accelerator: 'Command+W', registerAccelerator: false,
          click: () => BrowserWindow.getFocusedWindow()?.webContents.send('shortcut:close-tab'),
        },
        { label: 'Close Window', accelerator: 'Shift+Command+W', click: () => BrowserWindow.getFocusedWindow()?.close() },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        // Keys handled in the renderer (or before-input-event); shown here only.
        { label: 'Toggle Sidebar', accelerator: 'Command+B', registerAccelerator: false, click: () => sendMenuCommand('toggle-sidebar') },
        { label: 'Toggle Terminal', accelerator: 'Command+L', registerAccelerator: false, click: () => sendMenuCommand('toggle-terminal') },
        { label: 'Split View', accelerator: 'Command+\\', registerAccelerator: false, click: () => sendMenuCommand('split-view') },
        { label: 'Terminal Full Screen', accelerator: 'Shift+Command+J', registerAccelerator: false, click: () => sendMenuCommand('terminal-fullscreen') },
        { label: 'Zen Mode  (⌘K Z)', click: () => sendMenuCommand('zen') },
        { type: 'separator' },
        // How wide the markdown preview's text runs (tables and code may be wider).
        {
          label: 'Text Width',
          submenu: [
            { label: 'Narrow', click: () => sendMenuCommand('text-width:narrow') },
            { label: 'Medium', click: () => sendMenuCommand('text-width:medium') },
            { label: 'Wide', click: () => sendMenuCommand('text-width:wide') },
            { label: 'Full Width', click: () => sendMenuCommand('text-width:full') },
          ],
        },
        { type: 'separator' },
        // What has focus: the terminal's font, a book's text, a PDF, or the
        // reading pane.
        { label: 'Zoom In', accelerator: 'Command+Plus', registerAccelerator: false, click: () => sendMenuCommand('zoom-in') },
        { label: 'Zoom Out', accelerator: 'Command+-', registerAccelerator: false, click: () => sendMenuCommand('zoom-out') },
        { label: 'Actual Size', accelerator: 'Command+0', registerAccelerator: false, click: () => sendMenuCommand('zoom-reset') },
        { type: 'separator' },
        // Everything at once: sidebar, tabs, panels, terminal.
        { label: 'Zoom Whole App In', accelerator: 'Alt+Command+=', click: () => setAppZoom(appZoomLevel + 0.5) },
        { label: 'Zoom Whole App Out', accelerator: 'Alt+Command+-', click: () => setAppZoom(appZoomLevel - 0.5) },
        { label: 'Whole App Actual Size', accelerator: 'Alt+Command+0', click: () => setAppZoom(0) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        // Reloading ends every terminal session: development builds only.
        ...(app.isPackaged ? [] : [
          { type: 'separator' as const },
          { role: 'reload' as const },
          { role: 'forceReload' as const },
          { role: 'toggleDevTools' as const },
        ]),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Proread Website', click: () => { void shell.openExternal('https://proread.ai') } },
        {
          label: 'Report an Issue…',
          click: () => {
            const body = `**What happened**\n\n\n**What you expected**\n\n\n---\nProread ${app.getVersion()} · macOS ${process.getSystemVersion()} · ${process.arch}`
            void shell.openExternal(`https://github.com/proread/reader/issues/new?body=${encodeURIComponent(body)}`)
          },
        },
        {
          label: 'Show Logs in Finder',
          click: () => {
            const log = getLogFilePath()
            if (log) shell.showItemInFolder(log)
            else void shell.openPath(app.getPath('logs'))
          },
        },
        { type: 'separator' },
        { label: 'Third-Party Notices', click: () => { void shell.openExternal('https://github.com/proread/reader/blob/main/THIRD_PARTY_NOTICES.md') } },
      ],
    },
  ]))
  // Right-click on the Dock icon.
  const recent = recentFolders().slice(0, 5)
  app.dock?.setMenu(Menu.buildFromTemplate([
    ...recent.map((dir) => ({ label: basename(dir), click: () => openNewWindow(dir) })),
    ...(recent.length ? [{ type: 'separator' as const }] : []),
    { label: 'New Window', click: () => openNewWindow() },
    { label: 'Open Folder in New Window…', click: () => void openFolderInNewWindow() },
  ]))
}

function sendMenuCommand(command: string): void {
  const win = BrowserWindow.getFocusedWindow() ?? liveWindows().find((w) => w.kind === 'main')?.win
  if (win && !win.isDestroyed()) win.webContents.send('menu:command', command)
}

// ── Whole-app zoom (View → Zoom Whole App, ⌥⌘+ / ⌥⌘− / ⌥⌘0) ─────────────────
// One level for every window, kept across launches. Chromium zoom levels:
// each step of 0.5 is about 10%.
const viewStateFile = (): string => join(app.getPath('userData'), 'view-state.json')
let appZoomLevel = (() => {
  try {
    const v = JSON.parse(fs.readFileSync(join(app.getPath('userData'), 'view-state.json'), 'utf-8')).appZoomLevel
    return typeof v === 'number' && v >= -3 && v <= 4 ? v : 0
  } catch {
    return 0
  }
})()

function setAppZoom(level: number): void {
  appZoomLevel = Math.max(-3, Math.min(4, Math.round(level * 2) / 2))
  for (const w of liveWindows()) if (!w.win.isDestroyed()) w.win.webContents.setZoomLevel(appZoomLevel)
  try { fs.writeFileSync(viewStateFile(), JSON.stringify({ appZoomLevel })) } catch {}
}

// ── Recent folders (File → Open Recent, the Dock menu) ──────────────────────
// Kept by the main process, beside settings.json: the menu bar exists before
// any window does, and belongs to no one window.
const RECENT_MAX = 10
const recentFile = (): string => join(app.getPath('userData'), 'recent-folders.json')

function recentFolders(): string[] {
  try {
    const list = JSON.parse(fs.readFileSync(recentFile(), 'utf-8'))
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : []
  } catch {
    return []
  }
}

function saveRecentFolders(list: string[]): void {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true })
    fs.writeFileSync(recentFile(), JSON.stringify(list.slice(0, RECENT_MAX), null, 2))
  } catch (err: any) {
    console.warn('[main] could not save recent folders:', err?.message)
  }
  buildAppMenu()
}

function noteRecentFolder(dir: string): void {
  const list = recentFolders()
  if (list[0] === dir) return
  saveRecentFolders([dir, ...list.filter((p) => p !== dir)])
}

function recentMenuItems(): Electron.MenuItemConstructorOptions[] {
  const list = recentFolders()
  const items: Electron.MenuItemConstructorOptions[] = list.map((dir) => ({
    label: basename(dir) || dir,
    // Same-named folders are told apart by their parent.
    sublabel: dir.replace(app.getPath('home'), '~'),
    toolTip: dir,
    click: () => {
      if (fs.existsSync(dir)) openNewWindow(dir)
      else {
        void dialog.showMessageBox({ type: 'info', message: `“${basename(dir)}” can’t be found`, detail: `${dir} was moved or deleted. It has been removed from Open Recent.` })
        saveRecentFolders(recentFolders().filter((p) => p !== dir))
      }
    },
  }))
  if (!items.length) items.push({ label: 'No Recent Folders', enabled: false })
  items.push({ type: 'separator' }, { label: 'Clear Menu', enabled: list.length > 0, click: () => saveRecentFolders([]) })
  return items
}

// ── Check for updates ───────────────────────────────────────────────────────
// Asked from Proread → Check for Updates…, and once a day on its own (quietly:
// it only speaks up when there is something new, and not again for a version
// the user said "Later" to).
const updateStateFile = (): string => join(app.getPath('userData'), 'update-check.json')
let checkingForUpdates = false

async function checkForUpdates(manual: boolean): Promise<void> {
  if (checkingForUpdates) return
  checkingForUpdates = true
  let state: { lastCheck?: number; dismissed?: string } = {}
  try { state = JSON.parse(fs.readFileSync(updateStateFile(), 'utf-8')) } catch {}
  const save = (): void => { try { fs.writeFileSync(updateStateFile(), JSON.stringify(state)) } catch {} }
  const parent = BrowserWindow.getFocusedWindow() ?? undefined
  const show = (opts: Electron.MessageBoxOptions) => (parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts))
  try {
    const current = app.getVersion()
    let latest
    try {
      latest = await fetchNewestRelease()
    } catch (err: any) {
      if (manual) await show({ type: 'warning', message: 'Couldn’t check for updates', detail: `GitHub couldn’t be reached (${String(err?.message || err).slice(0, 160)}).` })
      return
    }
    state.lastCheck = Date.now()
    save()
    if (!latest || compareVersions(latest.version, current) <= 0) {
      if (manual) await show({ type: 'info', message: 'Proread is up to date', detail: `You have the newest version, ${current}.` })
      return
    }
    if (!manual && state.dismissed === latest.version) return
    const install = detectInstall(appBundleOf(process.execPath))
    const oneClick = install.kind === 'brew' || (install.kind === 'direct' && !!latest.dmgUrl && !!latest.dmgSha256)
    const openNotes = (): void => {
      if (latest.url?.startsWith('https://github.com/proread/reader/')) void shell.openExternal(latest.url)
    }
    if (!oneClick) {
      // A dev build, or an app in a folder we can't write to: the release page.
      const { response } = await show({
        type: 'info',
        buttons: ['Download', 'Later'],
        defaultId: 0,
        cancelId: 1,
        message: `Proread ${latest.version} is available`,
        detail: `You have ${current}. Download the new version, quit Proread, and drag it into Applications to replace this one.`,
      })
      if (response === 0) openNotes()
      else { state.dismissed = latest.version; save() }
      return
    }
    const { response } = await show({
      type: 'info',
      buttons: ['Update and Restart', 'Release Notes', 'Later'],
      defaultId: 0,
      cancelId: 2,
      message: `Proread ${latest.version} is available`,
      detail: install.kind === 'brew'
        ? `You have ${current}. Proread will quit, update through Homebrew (brew upgrade --cask proread), and reopen where you left off.`
        : `You have ${current}. Proread will download the update, quit, install it, and reopen where you left off.`,
    })
    if (response === 1) { openNotes(); return }
    if (response === 2) { state.dismissed = latest.version; save(); return }
    await installUpdate(latest, install.kind === 'brew' ? { kind: 'brew', brew: install.brew } : { kind: 'direct' }, show)
  } finally {
    checkingForUpdates = false
  }
}

// Set once an update is ready; it's installed as Proread actually quits (the
// quit can still be cancelled at the running-terminals prompt, in which case
// it installs at the next quit).
let pendingUpdate: { version: string; kind: 'brew' | 'direct'; brew?: string; dmg?: string } | null = null
const pendingUpdateFile = (): string => join(app.getPath('userData'), 'update-pending.json')
const updateLogFile = (): string => join(app.getPath('userData'), 'update.log')

async function installUpdate(
  latest: ReleaseInfo,
  how: { kind: 'brew'; brew?: string } | { kind: 'direct' },
  show: (opts: Electron.MessageBoxOptions) => Promise<Electron.MessageBoxReturnValue>,
): Promise<void> {
  if (how.kind === 'brew') {
    pendingUpdate = { version: latest.version, kind: 'brew', brew: how.brew }
    app.quit()
    return
  }
  const dmg = join(app.getPath('temp'), `Proread-${latest.version}-update.dmg`)
  const setProgress = (v: number): void => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.setProgressBar(v)
  }
  try {
    setProgress(0)
    await downloadVerified(latest.dmgUrl!, latest.dmgSha256!, dmg, setProgress)
  } catch (err: any) {
    setProgress(-1)
    const { response } = await show({
      type: 'warning',
      buttons: ['Open Release Page', 'OK'],
      defaultId: 1,
      message: 'Couldn’t download the update',
      detail: `${String(err?.message || err).slice(0, 200)}\n\nYou can download it from the release page instead.`,
    })
    if (response === 0 && latest.url?.startsWith('https://github.com/proread/reader/')) void shell.openExternal(latest.url)
    return
  }
  setProgress(-1)
  pendingUpdate = { version: latest.version, kind: 'direct', dmg }
  app.quit()
}

// Runs from will-quit: hand the install to a detached script that outlives us.
function launchPendingUpdate(): void {
  if (!pendingUpdate) return
  const bundle = appBundleOf(process.execPath)
  if (!bundle) return
  try {
    const script = updateScript({
      kind: pendingUpdate.kind,
      pid: process.pid,
      app: bundle,
      log: updateLogFile(),
      brew: pendingUpdate.brew,
      dmg: pendingUpdate.dmg,
      relaunch: true,
    })
    const file = join(app.getPath('temp'), `proread-update-${process.pid}.sh`)
    fs.writeFileSync(file, script, { mode: 0o700 })
    fs.writeFileSync(pendingUpdateFile(), JSON.stringify({ version: pendingUpdate.version, at: Date.now() }))
    spawn('/bin/bash', [file], { detached: true, stdio: 'ignore' }).unref()
  } catch (err: any) {
    console.error('[update] could not start the updater:', err?.message)
  }
  pendingUpdate = null
}

// After an update: if this isn't the version we were updating to, say so.
function reportUnfinishedUpdate(): void {
  let pending: { version?: string } | null = null
  try { pending = JSON.parse(fs.readFileSync(pendingUpdateFile(), 'utf-8')) } catch { return }
  try { fs.rmSync(pendingUpdateFile(), { force: true }) } catch {}
  if (!pending?.version || compareVersions(app.getVersion(), pending.version) >= 0) return
  setTimeout(async () => {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      buttons: ['Show Log', 'OK'],
      defaultId: 1,
      message: `Proread ${pending!.version} didn’t install`,
      detail: `You’re still on ${app.getVersion()}. Nothing was changed. The update log says what went wrong.`,
    })
    if (response === 0) shell.showItemInFolder(updateLogFile())
  }, 3000)
}

function scheduleUpdateChecks(): void {
  if (testRun || !app.isPackaged) return
  reportUnfinishedUpdate()
  const DAY = 24 * 60 * 60 * 1000
  const due = (): void => {
    let last = 0
    try { last = JSON.parse(fs.readFileSync(updateStateFile(), 'utf-8')).lastCheck || 0 } catch {}
    if (Date.now() - last > DAY) void checkForUpdates(false)
  }
  setTimeout(due, 15000)
  setInterval(due, 60 * 60 * 1000)
}

// ── Running programs in terminals ───────────────────────────────────────────
// A terminal is busy when something other than its shell is in the
// foreground (an agent, a server, a long command). Quitting or closing a
// window would stop it, so that asks first, as Terminal and Ghostty do.
const tabPtyShells = new Map<number, string>()

function busyTerminals(wcId?: number): string[] {
  const out: string[] = []
  for (const [id, p] of tabPtys) {
    if (wcId != null && tabPtyOwners.get(id) !== wcId) continue
    let fg = ''
    try { fg = String(p.process || '') } catch {}
    const shell = tabPtyShells.get(id)
    if (fg && shell && fg !== shell && fg !== `-${shell}`) out.push(fg)
  }
  return out
}

/** True to go ahead. Tests answer through LOCAL_READER_E2E_CONFIRM (never a real dialog). */
function confirmStopping(win: BrowserWindow | undefined, busy: string[], action: 'quit' | 'close'): boolean {
  if (!busy.length) return true
  const names = [...new Set(busy)].join(', ')
  if (testRun) {
    ;(globalThis as any).__proreadLastConfirm = { action, busy }
    return process.env.LOCAL_READER_E2E_CONFIRM !== 'cancel'
  }
  const one = busy.length === 1
  const opts: Electron.MessageBoxSyncOptions = {
    type: 'warning',
    buttons: [action === 'quit' ? 'Quit' : 'Close', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    message: action === 'quit' ? 'Quit Proread?' : 'Close this window?',
    detail: `${one ? 'A program is' : `${busy.length} programs are`} still running in the terminal (${names}). ${action === 'quit' ? 'Quitting' : 'Closing the window'} will stop ${one ? 'it' : 'them'}.`,
  }
  return (win ? dialog.showMessageBoxSync(win, opts) : dialog.showMessageBoxSync(opts)) === 0
}

let quitConfirmed = false

/**
 * A new main window. With a folder that's already open in a main window,
 * that window is focused instead (one window per folder).
 */
function openNewWindow(rootDir?: string | null): { ok: boolean; focused: boolean } {
  if (rootDir) {
    const existing = mainWindowForFolder(rootDir)
    if (existing) {
      focusWindow(existing.win)
      return { ok: true, focused: true }
    }
  }
  createWindow({ kind: 'main', rootDir: rootDir || null, fresh: true })
  return { ok: true, focused: false }
}

async function openFolderInNewWindow(): Promise<void> {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
  if (result.canceled || !result.filePaths[0]) return
  allowServableRoot(result.filePaths[0])
  openNewWindow(result.filePaths[0])
}

// One-time app-level setup (IPC handlers and app events must register once,
// however many windows open).
function setupAppOnce(): void {
  // Test runs open real windows, which would otherwise jump in front of
  // whatever the user is doing — several times per suite.
  if (testRun) app.dock?.hide()
  startConfigWatch()
  buildAppMenu()
  if (!testRun) applyAppIcon(readConfig().config['app.icon'])

  // Global shortcuts act on whichever window has focus.
  app.on('browser-window-focus', () => {
    const focused = () => BrowserWindow.getFocusedWindow()?.webContents
    globalShortcut.register('CommandOrControl+Shift+1', () => {
      console.log('[main] Ask shortcut triggered')
      const wc = focused()
      wc?.copy()
      setTimeout(() => { if (wc && !wc.isDestroyed()) wc.send('shortcut:ask') }, 150)
    })
    globalShortcut.register('CommandOrControl+Shift+2', () => {
      console.log('[main] Summarize shortcut triggered')
      const wc = focused()
      wc?.copy()
      setTimeout(() => { if (wc && !wc.isDestroyed()) wc.send('shortcut:summarize') }, 150)
    })
  })

  app.on('browser-window-blur', () => {
    globalShortcut.unregisterAll()
  })

  // PDF page (no longer needed with react-pdf but keep for compat)
  ipcMain.handle('pdf:getCurrentPage', async () => 0)

  initBrowsingSession()
  registerBrowserHandlers()

  scheduleUpdateChecks()

  // ⌘Q (or Quit from the Dock) with programs running in terminals asks first.
  app.on('before-quit', (e) => {
    if (quitConfirmed) return
    if (!confirmStopping(BrowserWindow.getFocusedWindow() ?? undefined, busyTerminals(), 'quit')) e.preventDefault()
    else quitConfirmed = true
  })
}

function createWindow(init: WindowInit = {}): BrowserWindow {
  const kind: WindowKind = init.kind ?? 'main'
  const parent = init.parentId != null ? windows.get(init.parentId) : undefined
  // Cascade new windows off the focused one so they don't stack exactly.
  const anchor = parent?.win ?? BrowserWindow.getFocusedWindow() ?? liveWindows()[0]?.win
  const anchorBounds = anchor && !anchor.isDestroyed() ? anchor.getBounds() : null
  const size = kind === 'popout' ? { width: 900, height: 800 } : { width: 1400, height: 900 }
  const position = anchorBounds ? { x: anchorBounds.x + 32, y: anchorBounds.y + 32 } : {}
  // Only the first window gets an empty init — it's the one that restores the
  // last folder (or takes the e2e/dev startup folder).
  const initArg = Object.keys(init).length
    ? [`--proread-window=${encodeURIComponent(JSON.stringify({ ...init, kind }))}`]
    : []

  const win = new BrowserWindow({
    ...size,
    ...position,
    minWidth: kind === 'popout' ? 400 : 800,
    minHeight: kind === 'popout' ? 300 : 600,
    titleBarStyle: 'hiddenInset',
    // Test runs never show the window at all. showInactive() still put it on
    // screen, just behind — which is its own kind of distracting. A hidden
    // window still lays out, paints and screenshots through the debugger.
    show: false,
    focusable: !testRun,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // env mutations in main don't reliably reach the renderer, so pass the
      // dev startup folder (and this window's init) as arguments the preload
      // can read.
      additionalArguments: [
        ...(process.env.PROREAD_DEV_FOLDER ? [`--proread-dev-folder=${process.env.PROREAD_DEV_FOLDER}`] : []),
        ...initArg,
      ],
      // Sandboxed: the preload uses only contextBridge + ipcRenderer (the
      // clipboard read goes through main), which is sandbox-compatible.
      sandbox: true,
      // A window that is never shown would otherwise have its timers and
      // rendering throttled, which changes how the tests behave.
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      // webSecurity stays ON (default): local documents are served via the
      // scoped proread-file:// scheme, so the same-origin policy keeps any
      // hostile markup that reaches the DOM away from file:// and the disk.
      // The inline YouTube player is a <webview> on the browser's
      // persist:browsing partition, so a Google login made in the embedded
      // browser (Premium, no ads) applies to videos in the reader too.
      webviewTag: true
    }
  })
  const wc = win.webContents
  const wcId = wc.id
  // The only <webview> is the inline YouTube player. Whatever the page asks
  // for, it gets no preload, no Node and its own isolated world, and only a
  // YouTube embed may load in it.
  wc.on('will-attach-webview', (event, prefs, params) => {
    delete (prefs as any).preload
    prefs.nodeIntegration = false
    prefs.nodeIntegrationInSubFrames = false
    prefs.contextIsolation = true
    prefs.sandbox = true
    if (!params.src.startsWith('https://www.youtube.com/embed/')) event.preventDefault()
  })
  wc.on('did-attach-webview', (_event, guest) => {
    guest.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://')) void shell.openExternal(url)
      return { action: 'deny' }
    })
  })
  windows.set(wcId, {
    win,
    kind,
    rootDir: init.rootDir ?? null,
    parentId: kind === 'popout' ? init.parentId : undefined,
  })
  if (init.rootDir) allowServableRoot(init.rootDir)

  // Open external links in system browser instead of navigating the app
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  if (!testRun) {
    win.once('ready-to-show', () => win.show())

    // In macOS fullscreen, hovering the top edge reveals a native title bar for
    // hiddenInset windows (traffic lights + window title) on top of the app's
    // own auto-hidden bar. Hide the buttons and blank the title while fullscreen
    // so the native reveal is as close to invisible as Electron allows.
    win.on('enter-full-screen', () => {
      try {
        win.setWindowButtonVisibility(false)
        win.setTitle('')
      } catch {}
      wc.send('window:fullscreen', true)
    })
    win.on('leave-full-screen', () => {
      try {
        win.setWindowButtonVisibility(true)
        win.setTitle('Proread')
      } catch {}
      wc.send('window:fullscreen', false)
    })
  }

  wc.on('will-navigate', (event, url) => {
    // Dev server hot reload, in development builds only, and only the exact
    // origin: a prefix test would also let http://localhost.example.com in.
    if (devRendererUrl) {
      try { if (new URL(url).origin === new URL(devRendererUrl).origin) return } catch {}
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      event.preventDefault()
      shell.openExternal(url)
      return
    }
    // Anything else would replace the app with a page of its own. A book's
    // contents page or an endnote link resolves to file:///…/app.asar/out/
    // renderer/part001.xhtml, which does not exist, and the window dies with
    // ERR_FILE_NOT_FOUND. Chapters are navigated in-app, never by the browser.
    const current = wc.getURL()
    if (url !== current) {
      console.warn('[main] blocked navigation away from the app:', url)
      event.preventDefault()
    }
  })

  // The whole-app zoom applies to every window, new ones included.
  wc.on('did-finish-load', () => { if (appZoomLevel) wc.setZoomLevel(appZoomLevel) })

  // Intercept Cmd+F to prevent Electron's native find bar (we use our own)
  wc.on('before-input-event', (_event, input) => {
    if (input.type !== 'keyDown') return
    const mod = (input.meta || input.control) && !(input.meta && input.control)
    if (mod && !input.shift && input.key === 'f') {
      _event.preventDefault()
      wc.send('shortcut:find')
    }
    // ⌘+ / ⌘− / ⌘0 (and ⇧⌘+ / ⇧⌘−): zoom whatever has focus — the renderer
    // decides (terminal font, book text, PDF, reading pane). ⌥⌘ is the whole
    // app's zoom and goes to the menu.
    if (mod && !input.alt && ['=', '+', '-', '_', '0'].includes(input.key)) {
      _event.preventDefault()
      wc.send('menu:command', input.key === '0' ? 'zoom-reset' : input.key === '-' || input.key === '_' ? 'zoom-out' : 'zoom-in')
    }
    // Cmd+W: the default menu's Close Window accelerator would close the whole
    // app; claim it here so the renderer can close just the active tab (it
    // calls window.close() itself when nothing is left to close).
    if (mod && !input.shift && input.key.toLowerCase() === 'w') {
      _event.preventDefault()
      wc.send('shortcut:close-tab')
    }
    // ⌘\: split / unsplit the reading area, as in VS Code (claimed here so it
    // works with focus in the terminal or the book frame too).
    if (mod && !input.shift && !input.alt && input.key === '\\') {
      _event.preventDefault()
      wc.send('menu:command', 'split-view')
    }
    // Cmd+Shift+N: a new main window (claimed here so it works with focus in
    // the terminal or an iframe too).
    if (mod && input.shift && input.key.toLowerCase() === 'n') {
      _event.preventDefault()
      openNewWindow()
    }
  })

  // Closing a window stops its terminals: ask first if a program is running
  // in one (not while quitting — that asked already).
  win.on('close', (e) => {
    if (quitConfirmed) return
    if (!confirmStopping(win, busyTerminals(wcId), 'close')) e.preventDefault()
  })

  win.on('closed', () => {
    const info = windows.get(wcId)
    windows.delete(wcId)
    unsubscribeWatch(wcId)
    killWindowPtys(wcId)
    // Popouts belong to their main window's session: they close with it.
    if (info?.kind === 'main') {
      for (const w of liveWindows()) {
        if (w.kind === 'popout' && w.parentId === wcId) w.win.close()
      }
    }
  })

  if (devRendererUrl) {
    win.loadURL(devRendererUrl)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

ipcMain.handle('window:new', (_event, rootDir?: string | null) => openNewWindow(rootDir))

// A main window is about to show this folder. Refused (and the owning
// window focused) when another main window already has it open.
ipcMain.handle('window:claimFolder', (event, rootDir: string) => {
  const info = windows.get(event.sender.id)
  if (!info) return { ok: false }
  const owner = mainWindowForFolder(rootDir, event.sender.id)
  if (owner) {
    focusWindow(owner.win)
    return { ok: false, focused: true }
  }
  if (info.kind === 'main') {
    // Popouts follow their main window: a folder switch there closes them.
    if (info.rootDir && info.rootDir !== rootDir) {
      for (const w of liveWindows()) {
        if (w.kind === 'popout' && w.parentId === event.sender.id) w.win.close()
      }
    }
    info.rootDir = rootDir
    allowServableRoot(rootDir)
    noteRecentFolder(rootDir)
  }
  return { ok: true }
})

// Pop a file out into a window attached to this window's library. From a
// popout, the new popout attaches to the same main window.
ipcMain.handle('window:popout', (event, file: unknown) => {
  const info = windows.get(event.sender.id)
  if (!info || !info.rootDir) return { ok: false, error: 'No library open' }
  const parentId = info.kind === 'popout' ? info.parentId : event.sender.id
  if (parentId == null || !windows.has(parentId)) return { ok: false, error: 'No main window' }
  createWindow({ kind: 'popout', rootDir: info.rootDir, file, parentId })
  return { ok: true }
})

// Popouts have no terminal: "ask the agent" from one types into its main
// window's terminal and brings that window forward.
ipcMain.handle('window:parentTerminalWrite', (event, text: string) => {
  const info = windows.get(event.sender.id)
  const parent = info?.parentId != null ? windows.get(info.parentId) : undefined
  if (!parent || parent.win.isDestroyed()) return { ok: false }
  focusWindow(parent.win)
  parent.win.webContents.send('terminal:remote-write', { text })
  return { ok: true }
})

// --- File System IPC ---

ipcMain.handle('fs:openFolder', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory']
  })
  if (result.canceled) return null
  allowServableRoot(result.filePaths[0])
  return result.filePaths[0]
})

ipcMain.handle('fs:readDir', async (_event, dirPath: string) => {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    return entries
      .filter(e => !e.name.startsWith('.') || e.name === '.proread')
      .map(e => {
        const p = join(dirPath, e.name)
        const isDirectory = e.isDirectory()
        let mtimeMs = 0
        try { mtimeMs = fs.statSync(p).mtimeMs } catch {}
        return {
          name: e.name,
          path: p,
          isDirectory,
          mtimeMs,
          // stat-only, so this never triggers a download
          cloudOnly: !isDirectory && isCloudPlaceholder(p)
        }
      })
      .sort((a, b) => {
        if (a.isDirectory && !b.isDirectory) return -1
        if (!a.isDirectory && b.isDirectory) return 1
        return a.name.localeCompare(b.name)
      })
  } catch {
    return []
  }
})

// stat-only cloud-placeholder check (never triggers a download); viewers use
// it to say "Downloading from cloud…" instead of a generic loading message.
ipcMain.handle('fs:isCloudFile', async (_event, filePath: string) => {
  return isCloudPlaceholder(filePath)
})

ipcMain.handle('fs:readFile', async (_event, filePath: string) => {
  // Async on purpose: a cloud-placeholder file blocks the read until its
  // provider downloads it, and that wait must not stall the main process.
  return fsp.readFile(filePath)
})

// Heuristic binary sniff: a null byte anywhere in the first chunk is not
// valid in any text encoding we care about (utf-8, ascii, latin1 as text).
function looksBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, 8000)
  return sample.includes(0)
}

ipcMain.handle('fs:readTextFile', async (_event, filePath: string) => {
  let buf: Buffer
  try {
    buf = await fsp.readFile(filePath)
  } catch (err: any) {
    if (err?.code === 'ENOENT') throw new Error('File not found.')
    if (err?.code === 'EACCES' || err?.code === 'EPERM') throw new Error('Permission denied.')
    throw new Error('Could not read this file.')
  }
  if (looksBinary(buf)) throw new Error('This looks like a binary file — no text preview is available.')
  return buf.toString('utf-8')
})

ipcMain.handle('fs:writeTextFile', async (_event, filePath: string, content: string) => {
  fs.writeFileSync(filePath, content, 'utf-8')
  return { ok: true }
})

// HTML artifacts persist clicks into their own file, but ONLY inside one
// marked block: <script type="application/json" id="proread-state">…</script>.
// Bounded like the annotation splice: exactly one block must exist, the new
// contents must parse as JSON, "<" is escaped so the data can never close
// the script tag, and the write is atomic (tmp + rename). A bug can at worst
// garble the data block — never the page around it or any other file.
const ARTIFACT_STATE_RE = /(<script\b[^>]*\bid\s*=\s*["']proread-state["'][^>]*>)([\s\S]*?)(<\/script\s*>)/gi
ipcMain.handle('artifact:setState', async (_event, filePath: string, json: string) => {
  try {
    if (!/\.html?$/i.test(filePath)) return { ok: false, error: 'Not an HTML file.' }
    if (!isServablePath(filePath)) return { ok: false, error: 'File is outside the open library.' }
    if (typeof json !== 'string' || json.length > 5_000_000) return { ok: false, error: 'State is too large.' }
    const value = JSON.parse(json)
    const safe = JSON.stringify(value).replace(/</g, '\\u003c')
    const src = await fsp.readFile(filePath, 'utf-8')
    const matches = src.match(ARTIFACT_STATE_RE) || []
    if (matches.length !== 1) {
      return { ok: false, error: matches.length ? 'More than one proread-state block.' : 'No proread-state block in this file.' }
    }
    const next = src.replace(ARTIFACT_STATE_RE, (_m, open, _body, close) => `${open}${safe}${close}`)
    // Dotfile tmp: hidden from the tree while it briefly exists.
    const tmp = fsPath.join(fsPath.dirname(filePath), `.${fsPath.basename(filePath)}.proread-tmp`)
    await fsp.writeFile(tmp, next, 'utf-8')
    await fsp.rename(tmp, filePath)
    return { ok: true, content: next }
  } catch (err: any) {
    return { ok: false, error: String(err?.message || err) }
  }
})

// Reading mode's "snip": capture a region of the window (CSS px, relative
// to the page), copy it to the clipboard as an image, and save it as a PNG in
// the library's .proread/snips/ so a terminal agent can read it by path.
// Works for any viewer (PDF canvas, EPUB HTML) because it captures pixels.
ipcMain.handle('capture:region', async (event, rect: { x: number; y: number; width: number; height: number }, rootDir: string) => {
  try {
    if (!isServablePath(rootDir)) return { ok: false, error: 'Not an open library' }
    const r = {
      x: Math.max(0, Math.round(rect.x)),
      y: Math.max(0, Math.round(rect.y)),
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height)),
    }
    const image = await event.sender.capturePage(r)
    if (image.isEmpty()) return { ok: false, error: 'Capture was empty' }
    clipboard.writeImage(image)
    const dir = join(rootDir, '.proread', 'snips')
    await fsp.mkdir(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const file = join(dir, `snip-${stamp}.png`)
    await fsp.writeFile(file, image.toPNG())
    return { ok: true, path: file }
  } catch (err: any) {
    return { ok: false, error: String(err?.message || err) }
  }
})

// Images pasted or dropped into a markdown note: saved into the library's
// one root-level attachments/ folder (never overwriting — a taken name gets
// -2, -3, …). Returns the root-relative path the note links to.
const ATTACHMENT_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'tiff', 'heic', 'avif'])
ipcMain.handle('fs:saveAttachment', async (_event, rootDir: string, data: Uint8Array, name: string) => {
  try {
    if (!isServablePath(rootDir)) return { ok: false, error: 'Not an open library' }
    if (!data || data.byteLength > 50 * 1024 * 1024) return { ok: false, error: 'Image is empty or over 50 MB' }
    const base = fsPath.basename(String(name || 'image.png'))
    const ext = (fsPath.extname(base).slice(1) || 'png').toLowerCase()
    if (!ATTACHMENT_EXTS.has(ext)) return { ok: false, error: `Not an image type: .${ext}` }
    // Spaces and markdown-significant characters would need escaping in the link.
    const stem = fsPath.basename(base, fsPath.extname(base)).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'image'
    const dir = join(rootDir, 'attachments')
    await fsp.mkdir(dir, { recursive: true })
    for (let n = 1; n < 1000; n++) {
      const fileName = n === 1 ? `${stem}.${ext}` : `${stem}-${n}.${ext}`
      try {
        await fsp.writeFile(join(dir, fileName), Buffer.from(data), { flag: 'wx' })
        return { ok: true, relPath: `attachments/${fileName}` }
      } catch (err: any) {
        if (err?.code !== 'EEXIST') throw err
      }
    }
    return { ok: false, error: 'No free file name' }
  } catch (err: any) {
    return { ok: false, error: String(err?.message || err) }
  }
})

// Create a file only if it doesn't exist ('wx' = fail on existing, so an
// existing file can never be overwritten, race-free). Used by daily notes.
ipcMain.handle('fs:createFileIfMissing', async (_event, filePath: string, content: string) => {
  try {
    fs.mkdirSync(fsPath.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, content, { encoding: 'utf-8', flag: 'wx' })
    return { ok: true, created: true }
  } catch (err: any) {
    if (err?.code === 'EEXIST') return { ok: true, created: false }
    return { ok: false, created: false, error: String(err?.message || err) }
  }
})

// --- File System Operations ---

ipcMain.handle('fs:mkdir', async (_event, dirPath: string) => {
  try {
    fs.mkdirSync(dirPath, { recursive: true })
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err.message }
  }
})

// If an indexed file's location changes, point its index metadata at the new
// path (content hash is unchanged by a move, so the index itself stays valid).
function updateIndexFilePath(rootDir: string, filePath: string): void {
  try {
    const ext = filePath.split('.').pop()?.toLowerCase()
    if (ext !== 'pdf' && ext !== 'epub') return
    // A cloud placeholder can't be hashed without downloading it, and a
    // dataless file has no local index to repoint anyway.
    if (isCloudPlaceholder(filePath)) return
    const hash = getFileHashPublic(filePath)
    const metaPath = join(rootDir, '.proread', 'indexes', hash, 'metadata.json')
    if (!fs.existsSync(metaPath)) return
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
    if (meta.filePath === filePath) return
    meta.filePath = filePath
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2))
    console.log('[main] Updated index filePath for moved file:', filePath)
  } catch {}
}

// Locate a workspace file whose content hash matches (self-healing for moves
// done outside the app, e.g. in Finder). Only runs on resolve misses.
async function findFileByHash(rootDir: string, hash: string, documentType: string): Promise<string | undefined> {
  try {
    const exts = documentType === 'epub' ? new Set(['epub']) : new Set(['pdf'])
    const all = await listFilesRecursive(rootDir)
    for (const f of all) {
      const ext = f.split('.').pop()?.toLowerCase()
      if (!ext || !exts.has(ext)) continue
      // Hashing a cloud placeholder would force its download; skip them or a
      // resolve miss in a cloud library downloads every book.
      if (isCloudPlaceholder(f)) continue
      try {
        if (getFileHashPublic(f) === hash) return f
      } catch {}
    }
  } catch {}
  return undefined
}

ipcMain.handle('fs:rename', async (event, oldPath: string, newPath: string) => {
  try {
    fs.renameSync(oldPath, newPath)
    const watchedRootDir = windows.get(event.sender.id)?.rootDir ?? watchSubscriptions.get(event.sender.id)
    if (watchedRootDir) {
      const stat = fs.statSync(newPath)
      if (stat.isDirectory()) {
        // Moving a folder moves everything in it — repoint all indexed files inside
        for (const f of await listFilesRecursive(newPath)) updateIndexFilePath(watchedRootDir, f)
      } else {
        updateIndexFilePath(watchedRootDir, newPath)
      }
    }
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err.message }
  }
})

ipcMain.handle('fs:delete', async (_event, filePath: string) => {
  try {
    await shell.trashItem(filePath)
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err.message }
  }
})

ipcMain.handle('fs:revealInFinder', async (_event, filePath: string) => {
  shell.showItemInFolder(filePath)
  return { ok: true }
})

ipcMain.on('fs:readClipboard', (event) => {
  event.returnValue = clipboard.readText()
})

ipcMain.handle('fs:copyToClipboard', async (_event, text: string) => {
  clipboard.writeText(text)
  return { ok: true }
})

// --- File Watching ---
// One recursive watcher per open library, shared by every window showing it
// (a main window and its popouts); closed when the last subscriber leaves.
interface LibraryWatch {
  watcher: fs.FSWatcher
  timer: ReturnType<typeof setTimeout> | null
  pending: Set<string>
  subscribers: Set<number> // webContents ids
}
const libraryWatches = new Map<string, LibraryWatch>()
const watchSubscriptions = new Map<number, string>() // webContents id → rootDir

function unsubscribeWatch(wcId: number): void {
  const rootDir = watchSubscriptions.get(wcId)
  if (!rootDir) return
  watchSubscriptions.delete(wcId)
  const w = libraryWatches.get(rootDir)
  if (!w) return
  w.subscribers.delete(wcId)
  if (w.subscribers.size === 0) {
    try { w.watcher.close() } catch {}
    if (w.timer) clearTimeout(w.timer)
    libraryWatches.delete(rootDir)
  }
}

/**
 * Watcher events nobody listens for. Every fs:changed reloads the file tree
 * and re-walks the library for ⌘P, so the indexer's own writes (index
 * folders, search.db and its journal, index_state.json — several per
 * document) used to trigger that churn throughout a bulk index.
 * Hidden entries at the library root are skipped (as before), plus OS/VCS
 * noise at any depth (.DS_Store, .git). Nested dot-folders a user or agent
 * edits in (notes/.drafts, .claude/skills) still notify, so open files there
 * keep live-reloading. The rest of .proread — at the root or in a nested
 * library — stays visible: the tree shows it, and snips/pins written there
 * should appear without a manual refresh. Trade-off: an expanded
 * .proread/indexes folder in the tree no longer live-updates.
 */
function isIgnoredWatchPath(filename: string): boolean {
  const parts = filename.split(/[\\/]/)
  if (parts[0].startsWith('.') && parts[0] !== '.proread') return true
  if (parts.some((p) => p === '.DS_Store' || p === '.git')) return true
  const at = parts.indexOf('.proread')
  if (at === -1 || parts.length < at + 2) return false
  if (parts[at + 1] === 'indexes') return true
  return parts.length === at + 2 && /^(search\.db|chat\.db|index_state\.json)/.test(parts[at + 1])
}

function startLibraryWatch(rootDir: string): LibraryWatch {
  const w: LibraryWatch = { watcher: null as unknown as fs.FSWatcher, timer: null, pending: new Set(), subscribers: new Set() }
  w.watcher = fs.watch(rootDir, { recursive: true }, (_eventType, filename) => {
    if (filename && isIgnoredWatchPath(filename)) return
    // Auto-index new .weblink files
    if (filename && filename.endsWith('.weblink')) {
      autoIndexWeblink(rootDir, filename)
    }
    // Debounce: coalesce rapid changes into one notification — but keep
    // EVERY filename from the burst. Sending only the last one dropped a
    // user file's change whenever the indexer wrote .proread files in the
    // same window, so open viewers missed live reloads.
    if (filename) w.pending.add(filename)
    if (w.timer) clearTimeout(w.timer)
    w.timer = setTimeout(() => {
      w.timer = null
      const filenames = [...w.pending]
      w.pending.clear()
      sendToLibrary(rootDir, 'fs:changed', { filename: filenames[filenames.length - 1] ?? filename, filenames })
    }, 300)
  })
  libraryWatches.set(rootDir, w)
  return w
}
const weblinkIndexingSet = new Set<string>()

async function autoIndexWeblink(rootDir: string, filename: string): Promise<void> {
  const fullPath = join(rootDir, filename)
  if (weblinkIndexingSet.has(fullPath)) return
  try {
    if (!fs.existsSync(fullPath)) return
    const content = JSON.parse(fs.readFileSync(fullPath, 'utf-8'))
    if (content.indexHash) return // already indexed
    if (!content.url) return
    weblinkIndexingSet.add(fullPath)
    console.log('[weblink-auto] Indexing:', content.url)
    const result = await indexUrl(rootDir, content.url)
    if (result.ok && result.hash) {
      // Update the weblink file with the index hash
      content.indexHash = result.hash
      if (result.title) content.title = result.title
      if (result.type) content.type = result.type
      fs.writeFileSync(fullPath, JSON.stringify(content, null, 2), 'utf-8')
      console.log('[weblink-auto] Indexed successfully:', fullPath)
      sendToLibrary(rootDir, 'fs:changed', { filename })
    } else {
      console.error('[weblink-auto] Failed:', result.error)
    }
  } catch (err: any) {
    console.error('[weblink-auto] Error:', err.message)
  } finally {
    weblinkIndexingSet.delete(fullPath)
  }
}

// --- Kmap CLI for terminal agents ---
// Terminal agents get structured kmap operations via the proread-kmap CLI
// (resources/proread-kmap.cjs), documented in the generated instruction files.
// (An MCP server existed briefly on 2026-07-27; CLI replaced it — one channel,
// works for every shell-capable agent, permissions inherit the agent sandbox.)

ipcMain.handle('kmap:cli-path', () => findKmapCli())
ipcMain.handle('notes:cli-path', () => findNotesCli())

// --- Annotations (sidecar writes from the UI) ---
// Read-aloud through Unreal Speech. Synthesis stays in the main process so the
// API key never reaches the renderer; the renderer gets a file path to play.
ipcMain.handle('tts:synthesize', async (_e, req: SynthesisRequest) => {
  try {
    return { ok: true, ...(await synthesize(req)) }
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) }
  }
})
ipcMain.handle('tts:status', (_e, rootDir: string, docHash: string) => ({
  hasKey: hasUnrealKey(rootDir),
  cachedBytes: rootDir && docHash ? cachedBytes(rootDir, docHash) : 0,
}))

ipcMain.handle('annotations:add', (_e, input: AnnotationInput) => {
  try {
    return { ok: true, ...addAnnotation(input) }
  } catch (err: any) {
    return { ok: false, error: err.message }
  }
})
ipcMain.handle('annotations:update', (_e, docPath: string, id: string, patch: any) => {
  try {
    updateAnnotation(docPath, id, patch)
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err.message }
  }
})
ipcMain.handle('annotations:delete', (_e, docPath: string, id: string) => {
  try {
    deleteAnnotation(docPath, id)
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err.message }
  }
})

// Remove the MCP server entries the short-lived MCP approach wrote, so stale
// configs don't try to spawn a server file that no longer exists.
function cleanupLegacyKmapMcp(rootDir?: string): void {
  try {
    if (rootDir) {
      const cfgPath = join(rootDir, '.mcp.json')
      if (fs.existsSync(cfgPath)) {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'))
        if (cfg?.mcpServers?.['proread-kmap']) {
          delete cfg.mcpServers['proread-kmap']
          if (Object.keys(cfg.mcpServers).length === 0 && Object.keys(cfg).length === 1) {
            fs.unlinkSync(cfgPath)
          } else {
            fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2))
          }
          console.log('[main] Removed legacy proread-kmap MCP entry from', cfgPath)
        }
      }
    }
  } catch {}
  try {
    const { exec } = require('child_process')
    exec('codex mcp get proread-kmap', { timeout: 10000 }, (err: any) => {
      if (err) return
      exec('codex mcp remove proread-kmap', { timeout: 10000 }, () => {
        console.log('[main] Removed legacy proread-kmap MCP server from codex')
      })
    })
  } catch {}
}

ipcMain.handle('fs:watch', async (event, dirPath: string) => {
  allowServableRoot(dirPath)
  cleanupLegacyKmapMcp(dirPath)
  const wcId = event.sender.id
  if (watchSubscriptions.get(wcId) === dirPath) return { ok: true }
  unsubscribeWatch(wcId)
  try {
    const w = libraryWatches.get(dirPath) ?? startLibraryWatch(dirPath)
    w.subscribers.add(wcId)
    watchSubscriptions.set(wcId, dirPath)
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err.message }
  }
})

ipcMain.handle('fs:unwatch', async (event) => {
  unsubscribeWatch(event.sender.id)
  return { ok: true }
})

// --- User config (settings.json) IPC ---

ipcMain.handle('config:get', () => readConfig())
ipcMain.handle('config:set', (_e, key: string, value: unknown) => {
  const res = writeConfigKey(key, value)
  // The file watcher below also fires, but broadcast immediately so the UI
  // doesn't wait on fs latency.
  if (res.ok) {
    const cfg = readConfig()
    applyAppIcon(cfg.config['app.icon'])
    broadcast('config:changed', cfg)
  }
  return res
})
// The auto-hidden top bar needs the real pointer position: DOM mouse events
// die over window-drag regions and native chrome, so the renderer polls this.
ipcMain.handle('window:cursor', (event) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender)
    const p = screen.getCursorScreenPoint()
    const b = win?.getBounds()
    if (!b) return { inWindow: false, y: -1 }
    const inWindow = p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height
    return { inWindow, x: p.x - b.x, y: p.y - b.y, fullscreen: !!win?.isFullScreen() }
  } catch {
    return { inWindow: false, x: -1, y: -1, fullscreen: false }
  }
})

// Ensures the file exists (seeding the documented template) and returns its
// path; the renderer opens it in Proread's own editor.
ipcMain.handle('config:open', () => ensureConfigFile())

// Hand-edits to settings.json apply live, VS Code-style.
let configWatchStarted = false
let configWatchDebounce: NodeJS.Timeout | null = null
function startConfigWatch(): void {
  if (configWatchStarted) return
  configWatchStarted = true
  try {
    fs.watch(join(configPath(), '..'), (_event, name) => {
      if (name !== 'settings.json') return
      if (configWatchDebounce) clearTimeout(configWatchDebounce)
      configWatchDebounce = setTimeout(() => {
        const cfg = readConfig()
        applyAppIcon(cfg.config['app.icon'])
        broadcast('config:changed', cfg)
      }, 150)
    })
  } catch {}
}

// --- Indexing IPC ---

// Full-text search over the library's FTS index (same one the agent CLI uses).
ipcMain.handle('index:search', async (_event, rootDir: string, query: string, options?: { limit?: number; doc?: string }) => {
  const { search } = await import('./search-index')
  try {
    return { hits: search(rootDir, query, options || {}) }
  } catch (err: any) {
    return { hits: [], error: String(err?.message || err) }
  }
})

ipcMain.handle('index:status', async (_event, rootDir: string, filePaths: string[]) => {
  return await getIndexStatusBatch(rootDir, filePaths)
})

ipcMain.handle('index:file-hash', async (_event, filePath: string) => {
  try {
    return await getFileHashAsync(filePath)
  } catch {
    return null
  }
})

ipcMain.handle('index:resolve-cite', async (_event, rootDir: string, hash: string, blockId: string) => {
  try {
    const indexDir = join(rootDir, '.proread', 'indexes', hash)
    const blocksPath = join(indexDir, 'blocks.json')
    if (!fs.existsSync(blocksPath)) return null
    const blocks = JSON.parse(fs.readFileSync(blocksPath, 'utf-8'))
    // Citations generated by the agent sometimes carry the div_id (the ID
    // visible in searchable_index.txt for EPUB/HTML/YouTube blocks) rather
    // than the canonical blockId — accept either.
    const findBlock = (id: string) => blocks.find((b: any) => b.blockId === id || b.divId === id)
    let block = findBlock(blockId)
    if (!block) {
      // Stale ID from before a reindex (ordinal-era "pdf-block-N", or a
      // content ID whose text changed): chain through the crosswalk written
      // at reindex time. User notes are never rewritten; rescue lives here.
      const mapped = crosswalkLookup(indexDir, blockId)
      if (mapped) block = findBlock(mapped)
    }
    if (!block) return null
    // Get the source file path and document type from metadata
    let filePath: string | undefined
    let documentType: string = 'pdf'
    const metaPath = join(indexDir, 'metadata.json')
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
      filePath = meta.filePath || meta.file_path
      documentType = meta.documentType || 'pdf'
      if (!filePath && meta.title) {
        const exts = documentType === 'epub' ? ['.epub', '.EPUB'] : ['.pdf', '.PDF']
        const candidates = exts.map(ext => join(rootDir, meta.title + ext))
        filePath = candidates.find(c => fs.existsSync(c))
      }
    }
    // Self-heal: if the recorded path is gone OR the file there is no longer
    // the cited document (moved away, then a same-named file created in the
    // old spot), find the real document by content hash and repair metadata.
    const pathIsWrong = (() => {
      if (!filePath || !fs.existsSync(filePath)) return true
      // Don't force a download just to double-check a cited path; trust it.
      if (isCloudPlaceholder(filePath)) return false
      try { return getFileHashPublic(filePath) !== hash } catch { return true }
    })()
    if (pathIsWrong && fs.existsSync(metaPath)) {
      const healed = await findFileByHash(rootDir, hash, documentType)
      if (healed) {
        filePath = healed
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
          meta.filePath = healed
          fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2))
          console.log('[main] Healed index filePath by hash:', healed)
        } catch {}
      }
    }
    // For EPUB/HTML/YouTube blocks, include chapter/div info
    if (documentType === 'epub' || documentType === 'html' || documentType === 'youtube') {
      // The book's own path for the chapter this block was indexed from, so
      // the reader can look for the passage in the right chapter first.
      let href: string | undefined
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
        const chunk = Array.isArray(meta.chunks) ? meta.chunks.find((c: any) => c?.filename === block.chunkFile) : undefined
        if (typeof chunk?.original_source === 'string') href = chunk.original_source
      } catch { /* no metadata: the quote alone still finds it */ }
      return {
        documentType,
        chapter: block.chapter,
        chunkFile: block.chunkFile,
        divId: block.divId,
        blockId: block.blockId,
        href,
        text: block.text,
        filePath,
      }
    }
    return { documentType: 'pdf', page: block.page, bbox: block.bbox, text: block.text, filePath }
  } catch {
    return null
  }
})

// Read EPUB index metadata (chunks list, title, etc.)
ipcMain.handle('index:epub-metadata', async (_event, rootDir: string, fileHash: string) => {
  try {
    const indexDir = join(rootDir, '.proread', 'indexes', fileHash)
    const metaPath = join(indexDir, 'metadata.json')
    if (!fs.existsSync(metaPath)) return null
    return JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
  } catch {
    return null
  }
})

// Read EPUB chunk HTML from index
ipcMain.handle('index:epub-chunk', async (_event, rootDir: string, fileHash: string, chunkFilename: string) => {
  try {
    // Sanitize filename to prevent path traversal
    const safe = chunkFilename.replace(/[^a-zA-Z0-9_.-]/g, '')
    const chunkPath = join(rootDir, '.proread', 'indexes', fileHash, 'chunks', safe)
    if (!fs.existsSync(chunkPath)) return null
    return fs.readFileSync(chunkPath, 'utf-8')
  } catch {
    return null
  }
})

// Read EPUB image from index
ipcMain.handle('index:epub-image', async (_event, rootDir: string, fileHash: string, imagePath: string) => {
  try {
    if (!/^[a-f0-9]+$/i.test(fileHash)) return null
    const chunks = join(rootDir, '.proread', 'indexes', fileHash, 'chunks')
    const fullPath = fsPath.resolve(chunks, imagePath.replace(/[^a-zA-Z0-9_./\\-]/g, ''))
    if (!isInside(fullPath, chunks) || !fs.existsSync(fullPath)) return null
    const data = fs.readFileSync(fullPath)
    const ext = fullPath.split('.').pop()?.toLowerCase() || 'png'
    const mimeMap: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' }
    const mime = mimeMap[ext] || 'image/png'
    return `data:${mime};base64,${data.toString('base64')}`
  } catch {
    return null
  }
})

// Read an existing summary (returns null if not yet generated; post-processes on read)
ipcMain.handle('epub:summary-read', async (_event, rootDir: string, fileHash: string, summaryType: string, chunkFilename: string) => {
  return readSummary(rootDir, fileHash, summaryType, chunkFilename)
})

// Get the prompt and paths for agent-based summarization
ipcMain.handle('epub:summary-prompt', async (_event, rootDir: string, fileHash: string, chunkFilename: string) => {
  try {
    const safe = chunkFilename.replace(/[^a-zA-Z0-9_.-]/g, '')
    const chunkPath = join(rootDir, '.proread', 'indexes', fileHash, 'chunks', safe)
    const outputPath = getSummaryPath(rootDir, fileHash, 'brief', chunkFilename)
    const prompt = buildSummarizePrompt(chunkPath, outputPath)
    return { ok: true, prompt, outputPath }
  } catch (err: any) {
    return { ok: false, error: err.message }
  }
})

// Delete cached summary (for regeneration)
ipcMain.handle('epub:summary-delete', async (_event, rootDir: string, fileHash: string, summaryType: string, chunkFilename: string) => {
  try {
    deleteSummary(rootDir, fileHash, summaryType, chunkFilename)
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err.message }
  }
})

// --- URL Indexing (HTML articles + YouTube) ---

ipcMain.handle('url:index', async (_event, rootDir: string, url: string, destDir?: string) => {
  try {
    const result = await indexUrl(rootDir, url, destDir)
    scheduleAgentInstructionWrite(rootDir)
    return result
  } catch (err: any) {
    return { ok: false, error: err.message }
  }
})

ipcMain.handle('index:pdf', async (_event, rootDir: string, filePath: string) => {
  console.log('[index] Starting worker for:', filePath)
  indexFile(
    rootDir,
    filePath,
    (status) => {
      console.log('[index] Progress:', filePath, status)
      sendToLibrary(rootDir, 'index:progress', { filePath, status })
    },
    () => {
      console.log('[index] Complete:', filePath)
      scheduleAgentInstructionWrite(rootDir)
      sendToLibrary(rootDir, 'index:complete', { filePath })
    },
    (error) => {
      console.error('[index] Failed:', filePath, error)
      sendToLibrary(rootDir, 'index:error', { filePath, error })
    }
  )
  return { ok: true }
})

// Background index all PDFs in folder
ipcMain.handle('index:bg-all', async (_event, rootDir: string) => {
  // Migration trigger: regenerate CLAUDE.md/AGENTS.md/GEMINI.md once per folder
  // load, even if no new files need indexing. Catches existing users upgrading
  // from the old per-file-list format.
  writeAgentInstructionFiles(rootDir)
  const { totalFiles, cloudSkipped } = await backgroundIndexAll(
    rootDir,
    (filePath, status) => {
      sendToLibrary(rootDir, 'index:progress', { filePath, status })
    },
    (filePath) => {
      scheduleAgentInstructionWrite(rootDir)
      sendToLibrary(rootDir, 'index:complete', { filePath })
    },
    (filePath, error) => {
      console.error('[bg-index] Failed:', filePath, error)
      sendToLibrary(rootDir, 'index:error', { filePath, error })
    }
  )
  return { ok: true, totalFiles, cloudSkipped }
})

// Explicit "download & index" for the cloud-only files the sweep skipped.
// Fire-and-forget: progress rides the same index:progress/complete/error
// events as background indexing, plus a final index:cloud-done.
ipcMain.handle('index:download-cloud', async (_event, rootDir: string, filePaths: string[]) => {
  downloadAndIndexCloudFiles(
    rootDir,
    filePaths,
    (filePath, status) => {
      sendToLibrary(rootDir, 'index:progress', { filePath, status })
    },
    (filePath) => {
      scheduleAgentInstructionWrite(rootDir)
      sendToLibrary(rootDir, 'index:complete', { filePath })
    },
    (filePath, error) => {
      console.error('[cloud-index] Failed:', filePath, error)
      sendToLibrary(rootDir, 'index:error', { filePath, error })
    },
    () => {
      sendToLibrary(rootDir, 'index:cloud-done', {})
    }
  )
  return { ok: true }
})

// List all files recursively (for @ mentions)
ipcMain.handle('fs:listAllFiles', async (_event, rootDir: string) => {
  return await listFilesRecursive(rootDir)
})

// Manual regeneration of CLAUDE.md / AGENTS.md / GEMINI.md (command palette).
ipcMain.handle('agents:regenerate', async (_event, rootDir: string) => {
  writeAgentInstructionFiles(rootDir)
  return { ok: true }
})

// --- Terminal / PTY IPC ---

// A window's shells die with it.
function killWindowPtys(wcId: number): void {
  for (const [id, owner] of tabPtyOwners) {
    if (owner !== wcId) continue
    try { tabPtys.get(id)?.kill() } catch {}
    tabPtys.delete(id)
    tabPtyShells.delete(id)
    tabPtyOwners.delete(id)
  }
}

// ── Terminals: id-keyed PTYs, one per terminal tab — in the terminal panel
// (several per window) and in reading-pane tabs. Each is owned by the window
// that created it and dies with that window.
const tabPtys = new Map<number, any>()
const tabPtyOwners = new Map<number, number>() // pty id → webContents id
let nextTabPtyId = 1

ipcMain.handle('pty-tab:create', (event, options: { cwd?: string }) => {
  if (options.cwd) writeAgentInstructionFiles(options.cwd)
  if (!ptyModule) return { id: -1, error: 'node-pty unavailable' }
  try {
    const shell = process.env.SHELL || '/bin/zsh'
    const cleanEnv = { ...process.env }
    delete cleanEnv.CLAUDECODE
    delete cleanEnv.CLAUDE_CODE_SESSION
    delete cleanEnv.CLAUDE_CODE_ENTRY_POINT
    // xterm.js renders 24-bit color; advertise it so tmux and TUI apps use truecolor
    cleanEnv.COLORTERM = 'truecolor'
    // A Finder/Dock-launched app inherits no locale, so tmux falls back to ASCII
    // and renders every non-ASCII glyph (é, —, …) as "_". Seed a UTF-8 locale if
    // none is present so tmux runs in UTF-8 mode.
    if (!cleanEnv.LC_ALL && !cleanEnv.LC_CTYPE && !cleanEnv.LANG) cleanEnv.LANG = 'en_US.UTF-8'
    let cwd = options.cwd || process.env.HOME || '/'
    try { if (!fs.statSync(cwd).isDirectory()) cwd = process.env.HOME || '/' } catch { cwd = process.env.HOME || '/' }
    const trySpawn = (sh: string) => ptyModule.spawn(sh, ['-l'], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd,
      env: cleanEnv as Record<string, string>,
    })
    let proc: any
    try {
      proc = trySpawn(shell)
    } catch (e1) {
      console.error('[main] pty spawn failed for', shell, e1)
      proc = trySpawn('/bin/zsh')
    }
    const id = nextTabPtyId++
    tabPtys.set(id, proc)
    try { tabPtyShells.set(id, basename(String(proc.process || shell))) } catch { tabPtyShells.set(id, basename(shell)) }
    tabPtyOwners.set(id, event.sender.id)

    // Coalesce output so a high-throughput child (an agent streaming a long
    // response, a `cat` of a big file) doesn't flood the IPC queue with
    // thousands of tiny messages — each send keeps its payload alive in main's
    // heap until the renderer drains it; under sustained load that's an OOM.
    let buf = ''
    let flushTimer: NodeJS.Timeout | null = null
    const FLUSH_MS = 16
    const FLUSH_BYTES = 256 * 1024
    const flush = () => {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
      if (!buf) return
      const data = buf
      buf = ''
      if (!event.sender.isDestroyed()) {
        try { event.sender.send('pty-tab:data', { id, data }) } catch {}
      }
    }
    proc.onData((data: string) => {
      buf += data
      if (buf.length >= FLUSH_BYTES) flush()
      else if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS)
    })
    proc.onExit(({ exitCode }: { exitCode: number }) => {
      flush()
      tabPtys.delete(id)
    tabPtyShells.delete(id)
      tabPtyOwners.delete(id)
      if (!event.sender.isDestroyed()) {
        try { event.sender.send('pty-tab:exit', { id, exitCode }) } catch {}
      }
    })
    return { id }
  } catch (err: any) {
    return { id: -1, error: String(err?.message || err) }
  }
})
ipcMain.on('pty-tab:write', (_event, id: number, data: string) => {
  try { tabPtys.get(id)?.write(data) } catch {}
})
// Whether a plain shell (not an agent or other program) is in the foreground:
// the app never types a prompt built from document text into a shell.
const SHELLS = new Set(['zsh', 'bash', 'sh', 'fish', 'dash', 'ksh', 'tcsh', 'csh', 'nu', 'login'])
ipcMain.handle('pty-tab:shell-in-foreground', (_event, id: number) => {
  const p = tabPtys.get(id)
  if (!p) return true
  let fg = ''
  try { fg = basename(String(p.process || '')).replace(/^-/, '') } catch {}
  return !fg || SHELLS.has(fg) || fg === tabPtyShells.get(id)
})
ipcMain.on('pty-tab:resize', (_event, id: number, cols: number, rows: number) => {
  try { tabPtys.get(id)?.resize(cols, rows) } catch {}
})
ipcMain.on('pty-tab:kill', (_event, id: number) => {
  try { tabPtys.get(id)?.kill() } catch {}
  tabPtys.delete(id)
  tabPtyShells.delete(id)
  tabPtyOwners.delete(id)
})

// --- Settings / API keys ---

ipcMain.handle('settings:get-api-keys', () => {
  return db.getAllApiKeys()
})

ipcMain.handle('settings:set-api-key', (_event, provider: string, key: string) => {
  db.setApiKey(provider, key)
  const envMap: Record<string, string> = {
    deepseek: 'DEEPSEEK_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY',
    google: 'GOOGLE_API_KEY', anthropic: 'ANTHROPIC_API_KEY',
  }
  if (envMap[provider]) process.env[envMap[provider]] = key
  return { ok: true }
})

ipcMain.handle('settings:delete-api-key', (_event, provider: string) => {
  db.deleteApiKey(provider)
  return { ok: true }
})

ipcMain.handle('settings:get', (_event, key: string) => {
  return db.getSetting(key)
})

ipcMain.handle('settings:set', (_event, key: string, value: string) => {
  db.setSetting(key, value)
  return { ok: true }
})

// --- App lifecycle ---

app.whenReady().then(() => {
  protocol.handle('proread-tts', (request) => {
    try {
      const target = decodeURIComponent(new URL(request.url).searchParams.get('p') || '')
      // Only ever serve out of a document's own TTS cache, inside an opened
      // library (after resolving .. and symlinks).
      const cache = target.lastIndexOf('/.proread/tts/')
      if (!target || cache < 0 || !isServablePath(target) || !isInside(target, target.slice(0, cache) + '/.proread/tts')) {
        return new Response('forbidden', { status: 403 })
      }
      // Read and return the bytes rather than delegating to net.fetch: file:
      // URLs are not fetchable that way, which surfaces as an opaque 400.
      const audio = fs.readFileSync(target)
      return new Response(new Uint8Array(audio), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(audio.length) },
      })
    } catch (err: any) {
      console.error('[tts] could not serve audio:', err?.message)
      return new Response('not found', { status: 404 })
    }
  })

  // proread-file://local/<abs path>: bytes for the PDF viewer (and any other
  // viewer that needs a URL rather than an IPC read). Scoped to opened
  // library folders; CORS header because the renderer's origin differs.
  protocol.handle('proread-file', (request) => {
    try {
      const target = decodeURIComponent(new URL(request.url).pathname)
      if (process.env.PROREAD_DEV_FOLDER) allowServableRoot(process.env.PROREAD_DEV_FOLDER)
      if (!target || !isServablePath(target)) return new Response('forbidden', { status: 403 })
      const bytes = fs.readFileSync(target)
      // Images need their real type (an SVG served as octet-stream won't render).
      const ext = fsPath.extname(target).slice(1).toLowerCase()
      const type = ext === 'pdf' ? 'application/pdf'
        : ext === 'svg' ? 'image/svg+xml'
        : ext === 'jpg' ? 'image/jpeg'
        : ATTACHMENT_EXTS.has(ext) ? `image/${ext}`
        : 'application/octet-stream'
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          'Content-Type': type,
          'Content-Length': String(bytes.length),
          'Access-Control-Allow-Origin': '*',
          // An SVG can carry script. In an <img> it never runs; this keeps it
          // inert even if the file is ever loaded as a document.
          ...(ext === 'svg' ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:" } : {}),
        },
      })
    } catch (err: any) {
      console.error('[proread-file] could not serve:', err?.message)
      return new Response('not found', { status: 404 })
    }
  })

  protocol.handle('proread-reader', serveReader)

  setupAppOnce()
  createWindow()
  cleanupLegacyKmapMcp()
})

// On a Mac the app keeps running with no windows open, like any other: the
// Dock icon brings back a window on the last folder.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (app.isReady() && !liveWindows().some((w) => w.kind === 'main')) createWindow()
})

app.on('will-quit', () => {
  for (const p of tabPtys.values()) try { p.kill() } catch {}
  db.closeAll()
  launchPendingUpdate()
})
