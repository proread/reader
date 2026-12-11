// Per-file reading position: where you were in each document, so opening it
// again continues the reading instead of starting over.
//
// Kept in memory for speed and written to localStorage (debounced), so it
// survives quitting the app. Keyed by file path; the most recent
// MAX_ENTRIES files are kept. EPUBs also keep their position in the library
// (.proread/reading/), which wins when the two disagree.

import { EditorView } from '@codemirror/view'

export interface ViewerPosition {
  page?: number          // PDF current page
  pages?: number         // PDF page count (for "page 12 of 40")
  scrollTop?: number     // Generic scroll container scrollTop (markdown preview, articles)
  chunkIndex?: number    // Chunked article view: current chunk
  locator?: string       // EPUB position as a serialized Locator (reader frame)
  editorCursor?: number  // Markdown/code editor: cursor offset
  editorScrollTop?: number
  editorTopPos?: number  // Editor: document offset of the line at the top (survives line-height changes)
  editorTopOffset?: number // …and how far into that (possibly wrapped) line the view starts, px
  progress?: number      // 0..1, how far through the document
  updatedAt?: number     // last time the file was open or moved in
}

const STORAGE_KEY = 'proread-positions'
const MAX_ENTRIES = 400
const WRITE_DELAY_MS = 600

const positions = new Map<string, ViewerPosition>()
let loaded = false
let writeTimer: ReturnType<typeof setTimeout> | null = null

function load(): void {
  if (loaded) return
  loaded = true
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
    if (raw && typeof raw === 'object') {
      for (const [path, pos] of Object.entries(raw)) {
        if (pos && typeof pos === 'object') positions.set(path, pos as ViewerPosition)
      }
    }
  } catch { /* unreadable: start empty */ }
}

function persistSoon(): void {
  if (writeTimer) return
  writeTimer = setTimeout(() => {
    writeTimer = null
    try {
      const newest = [...positions.entries()]
        .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
        .slice(0, MAX_ENTRIES)
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(newest)))
    } catch { /* storage full or unavailable: memory still works */ }
  }, WRITE_DELAY_MS)
}

// Don't lose the last scroll when the window closes.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    if (!writeTimer) return
    clearTimeout(writeTimer)
    writeTimer = null
    try {
      const newest = [...positions.entries()]
        .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
        .slice(0, MAX_ENTRIES)
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(newest)))
    } catch {}
  })
}

export function savePosition(path: string, patch: Partial<ViewerPosition>) {
  if (!path) return
  load()
  const prev = positions.get(path) || {}
  positions.set(path, { ...prev, ...patch, updatedAt: Date.now() })
  persistSoon()
}

export function loadPosition(path: string): ViewerPosition | undefined {
  if (!path) return undefined
  load()
  return positions.get(path)
}

/** Mark a file as just opened (for "Continue reading"), without moving it. */
export function touchPosition(path: string): void {
  savePosition(path, {})
}

/** Files under `rootDir` with a remembered position, most recent first. */
export function recentPositions(rootDir: string, limit = 8): Array<{ path: string; pos: ViewerPosition }> {
  load()
  const prefix = rootDir.endsWith('/') ? rootDir : rootDir + '/'
  return [...positions.entries()]
    .filter(([p]) => p.startsWith(prefix) && !p.includes('/.proread/'))
    .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
    .slice(0, limit)
    .map(([path, pos]) => ({ path, pos }))
}

/** "page 12 of 40", "38%", or '' when there's nothing to say. */
export function describePosition(pos: ViewerPosition): string {
  if (pos.page && pos.pages) return `page ${pos.page} of ${pos.pages}`
  if (pos.page && pos.page > 1) return `page ${pos.page}`
  if (typeof pos.progress === 'number' && pos.progress > 0.005) return `${Math.round(pos.progress * 100)}%`
  return ''
}

/**
 * An editor continues where you left it: cursor and scroll come back, and are
 * saved as you move. Call once with each new editor view.
 */
export function rememberEditorPosition(view: EditorView, filePath: string): void {
  if (!filePath) return
  const saved = loadPosition(filePath)
  if (saved?.editorCursor != null && saved.editorCursor <= view.state.doc.length) {
    view.dispatch({ selection: { anchor: saved.editorCursor } })
  }
  // Back to the same line at the top. A pixel offset drifts: the editor
  // estimates the height of lines it hasn't drawn yet.
  if (saved?.editorTopPos != null && saved.editorTopPos <= view.state.doc.length) {
    const pos = saved.editorTopPos
    const offset = saved.editorTopOffset ?? 0
    requestAnimationFrame(() => {
      // Bring the line on screen (so it is measured), then put its saved
      // part at the top.
      view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start' }) })
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const sc = view.scrollDOM
        const docStart = view.documentTop - sc.getBoundingClientRect().top + sc.scrollTop
        sc.scrollTop = docStart + view.lineBlockAt(pos).top + offset
      }))
    })
  } else if (saved?.editorScrollTop) {
    requestAnimationFrame(() => { view.scrollDOM.scrollTop = saved.editorScrollTop! })
  }
  const save = (): void => {
    const sc = view.scrollDOM
    const room = sc.scrollHeight - sc.clientHeight
    const topHeight = sc.getBoundingClientRect().top - view.documentTop
    const top = sc.scrollTop > 0 ? view.lineBlockAtHeight(topHeight) : null
    savePosition(filePath, {
      editorCursor: view.state.selection.main.head,
      editorScrollTop: sc.scrollTop,
      editorTopPos: top ? top.from : 0,
      editorTopOffset: top ? Math.max(0, topHeight - top.top) : 0,
      progress: room > 0 ? sc.scrollTop / room : 0,
    })
  }
  view.scrollDOM.addEventListener('scroll', save, { passive: true })
  view.dom.addEventListener('keyup', save)
  view.dom.addEventListener('mouseup', save)
}
