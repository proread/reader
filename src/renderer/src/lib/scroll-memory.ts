// Per-file reading position: where you were in each document, so opening it
// again continues the reading instead of starting over.
//
// Kept in memory for speed and written to localStorage (debounced), so it
// survives quitting the app. Keyed by file path; the most recent
// MAX_ENTRIES files are kept. EPUBs also keep their position in the library
// (.proread/reading/), which wins when the two disagree.

export interface ViewerPosition {
  page?: number          // PDF current page
  pages?: number         // PDF page count (for "page 12 of 40")
  scrollTop?: number     // Generic scroll container scrollTop (markdown preview, articles)
  chunkIndex?: number    // Chunked article view: current chunk
  locator?: string       // EPUB position as a serialized Locator (reader frame)
  editorCursor?: number  // Markdown/code editor: cursor offset
  editorScrollTop?: number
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
