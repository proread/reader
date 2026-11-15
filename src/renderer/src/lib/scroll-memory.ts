// Per-file viewer position memory.
// In-memory only — resets on app restart. Keyed by file path.

interface ViewerPosition {
  page?: number       // PDF current page
  scrollTop?: number  // Generic scroll container scrollTop
  chunkIndex?: number // EPUB current chunk index (classic viewer)
  locator?: string    // EPUB position as a serialized Locator (reader frame)
}

const positions = new Map<string, ViewerPosition>()

export function savePosition(path: string, patch: Partial<ViewerPosition>) {
  if (!path) return
  const prev = positions.get(path) || {}
  positions.set(path, { ...prev, ...patch })
}

export function loadPosition(path: string): ViewerPosition | undefined {
  if (!path) return undefined
  return positions.get(path)
}
