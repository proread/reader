interface FileEntry {
  name: string
  path: string
  isDirectory: boolean
  mtimeMs?: number
  // Cloud-only placeholder (Drive/iCloud/Dropbox): content not on disk yet
  cloudOnly?: boolean
}

interface ElectronAPI {
  // null for the first window; set for every window opened after it
  getWindowInit: () => { kind?: 'main' | 'popout'; rootDir?: string | null; file?: unknown; fresh?: boolean } | null
  getTestConfig: () => { e2e: boolean; rootDir: string | null; citationMessage: string | null }
  openFolder: () => Promise<string | null>
  readDir: (path: string) => Promise<FileEntry[]>
  readFile: (path: string) => Promise<ArrayBuffer>
  isCloudFile: (path: string) => Promise<boolean>
  readTextFile: (path: string) => Promise<string>
  writeTextFile: (path: string, content: string) => Promise<{ ok: boolean }>
  mkdir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>
  rename: (oldPath: string, newPath: string) => Promise<{ ok: boolean; error?: string }>
  delete: (filePath: string) => Promise<{ ok: boolean; error?: string }>
  revealInFinder: (filePath: string) => Promise<{ ok: boolean }>
  copyToClipboard: (text: string) => Promise<{ ok: boolean }>
  watchDir: (dirPath: string) => Promise<{ ok: boolean }>
  unwatchDir: () => Promise<{ ok: boolean }>
  onFsChanged: (callback: (data: { filename: string; filenames?: string[] }) => void) => () => void
  ptyTabCreate: (options: { cwd?: string }) => Promise<{ id: number; error?: string }>
  ptyTabWrite: (id: number, data: string) => void
  ptyTabShellInForeground: (id: number) => Promise<boolean>
  ptyTabResize: (id: number, cols: number, rows: number) => void
  ptyTabKill: (id: number) => void
  onPtyTabData: (callback: (payload: { id: number; data: string }) => void) => () => void
  onPtyTabExit: (callback: (payload: { id: number; exitCode: number }) => void) => () => void
  readClipboard: () => string
  getPdfCurrentPage: () => Promise<number>
  onShortcutAsk: (callback: () => void) => () => void
  onShortcutFind: (callback: () => void) => () => void
  onShortcutCloseTab: (callback: () => void) => () => void
  saveAttachment: (rootDir: string, data: Uint8Array, name: string) => Promise<{ ok: boolean; relPath?: string; error?: string }>
  newWindow: (rootDir?: string | null) => Promise<{ ok: boolean; focused?: boolean }>
  claimFolder: (rootDir: string) => Promise<{ ok: boolean; focused?: boolean }>
  popoutFile: (file: unknown) => Promise<{ ok: boolean; error?: string }>
  parentTerminalWrite: (text: string) => Promise<{ ok: boolean }>
  onTerminalRemoteWrite: (callback: (data: { text: string }) => void) => () => void
  createFileIfMissing: (filePath: string, content: string) => Promise<{ ok: boolean; created: boolean; error?: string }>
  artifactSetState: (filePath: string, json: string) => Promise<{ ok: boolean; content?: string; error?: string }>
  captureRegion: (rect: { x: number; y: number; width: number; height: number }, rootDir: string) => Promise<{ ok: boolean; path?: string; error?: string }>
  onShortcutSummarize: (callback: () => void) => () => void
  onShortcutCopied: (callback: () => void) => () => void
  // Indexing
  indexPdf: (rootDir: string, filePath: string) => Promise<{ ok: boolean; error?: string }>
  indexBgAll: (rootDir: string) => Promise<{ ok: boolean; totalPdfs?: number; totalFiles?: number; cloudSkipped?: Array<{ path: string; size: number }> }>
  downloadCloudFiles: (rootDir: string, filePaths: string[]) => Promise<{ ok: boolean }>
  onCloudIndexDone: (callback: () => void) => () => void
  listAllFiles: (rootDir: string) => Promise<string[]>
  regenerateAgentFiles: (rootDir: string) => Promise<{ ok: boolean }>
  getIndexStatus: (rootDir: string, filePaths: string[]) => Promise<Record<string, string>>
  getConfig: () => Promise<{ config: Record<string, unknown>; raw: Record<string, unknown>; error: string | null; path: string }>
  setConfigKey: (key: string, value: unknown) => Promise<{ ok: boolean; error?: string }>
  openConfigFile: () => Promise<string>
  getCursorInWindow: () => Promise<{ inWindow: boolean; x: number; y: number; fullscreen: boolean }>
  onFullscreenChanged: (callback: (isFullscreen: boolean) => void) => () => void
  onConfigChanged: (
    callback: (data: { config: Record<string, unknown>; raw: Record<string, unknown>; error: string | null; path: string }) => void
  ) => () => void
  /** The Proread menu's Settings… item (⌘,) was chosen. */
  onOpenSettings: (callback: () => void) => () => void
  searchLibrary: (
    rootDir: string,
    query: string,
    options?: { limit?: number; doc?: string }
  ) => Promise<{
    hits: Array<{
      docHash: string
      title: string
      filePath: string
      blockId: string
      page?: number
      snippet: string
      text: string
      score: number
    }>
    error?: string
  }>
  onIndexProgress: (callback: (data: { filePath: string; status: string }) => void) => () => void
  onIndexComplete: (callback: (data: { filePath: string }) => void) => () => void
  getFileHash: (filePath: string) => Promise<string | null>
  resolveCitation: (rootDir: string, hash: string, blockId: string) => Promise<any>
  epubMetadata: (rootDir: string, fileHash: string) => Promise<any>
  epubChunk: (rootDir: string, fileHash: string, chunkFilename: string) => Promise<string | null>
  epubImage: (rootDir: string, fileHash: string, imagePath: string) => Promise<string | null>
  epubReadBook: (filePath: string) => Promise<Uint8Array>
  readingStateGet: (rootDir: string, docHash: string) => Promise<{ locator?: string; flow?: 'scrolled' | 'paginated'; fontScale?: number; progress?: number; updatedAt?: number }>
  readingStateSet: (rootDir: string, docHash: string, state: { locator?: string; flow?: 'scrolled' | 'paginated'; fontScale?: number; progress?: number }) => Promise<{ ok: boolean; error?: string }>
  /** View-menu commands and their keys (⌘B, ⌘L, ⌘+ / ⌘− / ⌘0 …). */
  onMenuCommand: (callback: (command: string) => void) => () => void
  epubSummaryRead: (rootDir: string, fileHash: string, summaryType: string, chunkFilename: string) => Promise<string | null>
  epubSummaryPrompt: (rootDir: string, fileHash: string, chunkFilename: string) => Promise<{ ok: boolean; prompt?: string; outputPath?: string; error?: string }>
  epubSummaryDelete: (rootDir: string, fileHash: string, summaryType: string, chunkFilename: string) => Promise<{ ok: boolean }>
  indexUrl: (rootDir: string, url: string, destDir?: string) => Promise<{ ok: boolean; hash?: string; title?: string; type?: string; error?: string; weblinkPath?: string }>
  onIndexError: (callback: (data: { filePath: string; error: string }) => void) => () => void
  // Settings / API keys
  getApiKeys: () => Promise<Record<string, string>>
  setApiKey: (provider: string, key: string) => Promise<{ ok: boolean }>
  deleteApiKey: (provider: string) => Promise<{ ok: boolean }>
  // Embedded browser
  browserOpen: (url: string) => Promise<void>
  browserSetBounds: (bounds: { x: number; y: number; width: number; height: number }) => Promise<void>
  browserHide: () => Promise<void>
  browserShow: () => Promise<void>
  browserClose: () => Promise<void>
  browserBack: () => Promise<void>
  browserForward: () => Promise<void>
  browserReload: () => Promise<void>
  onBrowserNavState: (callback: (data: { url: string; title: string; canGoBack: boolean; canGoForward: boolean; loading: boolean }) => void) => () => void
  // Agent instruction files
  onAgentFilesNotice: (callback: (data: { files: string }) => void) => () => void
  // Kmap CLI
  kmapCliPath: () => Promise<string | null>
  notesCliPath: () => Promise<string | null>
  ttsSynthesize: (req: {
    rootDir: string; docHash: string; text: string; voiceId?: string; speed?: number
  }) => Promise<{
    ok: boolean; path?: string; cached?: boolean; charged?: number; error?: string
    timings?: Array<{ start: number; end: number; word: string; text_offset: number }>
  }>
  ttsStatus: (rootDir: string, docHash: string) => Promise<{ hasKey: boolean; cachedBytes: number }>
  annotationAdd: (input: {
    docPath: string; blockId: string; quote: string; note?: string
    tags?: string[]; color?: string; section?: string; ai?: boolean
    region?: { page: number; bbox: [number, number, number, number] }
    locator?: { href?: string; cfi?: string; prefix?: string; suffix?: string }
  }) => Promise<{ ok: boolean; id?: string; file?: string; error?: string }>
  annotationUpdate: (docPath: string, id: string, patch: { note?: string; tags?: string[]; color?: string }) => Promise<{ ok: boolean; error?: string }>
  annotationDelete: (docPath: string, id: string) => Promise<{ ok: boolean; error?: string }>
  // Generic settings (persisted in SQLite)
  getSetting: (key: string) => Promise<string | null>
  setSetting: (key: string, value: string) => Promise<{ ok: boolean }>
}

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}

export {}
