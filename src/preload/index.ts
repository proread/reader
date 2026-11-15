import { contextBridge, ipcRenderer } from 'electron'

export interface FileEntry {
  name: string
  path: string
  isDirectory: boolean
  mtimeMs?: number
}

// Set by main for every window except the first: what kind of window this
// is (a main window or a popout) and what it opens with.
const windowInitArg = process.argv.find((a) => a.startsWith('--proread-window='))
let windowInit: { kind?: 'main' | 'popout'; rootDir?: string | null; file?: unknown; fresh?: boolean } | null = null
try {
  windowInit = windowInitArg ? JSON.parse(decodeURIComponent(windowInitArg.slice('--proread-window='.length))) : null
} catch {}

contextBridge.exposeInMainWorld('electronAPI', {
  getWindowInit: () => windowInit,
  getTestConfig: (): { e2e: boolean; rootDir: string | null; citationMessage: string | null } => ({
    e2e: process.env.LOCAL_READER_E2E === '1',
    // A dev convenience: open a folder automatically on launch. Set either
    // PROREAD_DEV_FOLDER, or put the path in local-reader/.dev-folder
    // (gitignored) — see devStartupFolder() in the main process.
    // Startup folders are for the first window only.
    rootDir: windowInit ? null :
      process.env.LOCAL_READER_E2E_ROOT_DIR ||
      process.argv.find((a) => a.startsWith('--proread-dev-folder='))?.slice('--proread-dev-folder='.length) ||
      null,
    citationMessage: process.env.LOCAL_READER_E2E_CITATION_MESSAGE || null
  }),

  // File system
  openFolder: (): Promise<string | null> => ipcRenderer.invoke('fs:openFolder'),
  readDir: (path: string): Promise<FileEntry[]> => ipcRenderer.invoke('fs:readDir', path),
  readFile: (path: string): Promise<Buffer> => ipcRenderer.invoke('fs:readFile', path),
  isCloudFile: (path: string): Promise<boolean> => ipcRenderer.invoke('fs:isCloudFile', path),
  readTextFile: (path: string): Promise<string> => ipcRenderer.invoke('fs:readTextFile', path),
  writeTextFile: (path: string, content: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('fs:writeTextFile', path, content),
  mkdir: (dirPath: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('fs:mkdir', dirPath),
  rename: (oldPath: string, newPath: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('fs:rename', oldPath, newPath),
  delete: (filePath: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('fs:delete', filePath),
  revealInFinder: (filePath: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('fs:revealInFinder', filePath),
  copyToClipboard: (text: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('fs:copyToClipboard', text),
  watchDir: (dirPath: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('fs:watch', dirPath),
  unwatchDir: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('fs:unwatch'),
  onFsChanged: (callback: (data: { filename: string; filenames?: string[] }) => void) => {
    const listener = (_event: any, data: any) => callback(data)
    ipcRenderer.on('fs:changed', listener)
    return () => ipcRenderer.removeListener('fs:changed', listener)
  },

  // Indexing
  indexPdf: (rootDir: string, filePath: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('index:pdf', rootDir, filePath),
  indexBgAll: (rootDir: string): Promise<{ ok: boolean; totalFiles?: number; cloudSkipped?: Array<{ path: string; size: number }> }> =>
    ipcRenderer.invoke('index:bg-all', rootDir),
  downloadCloudFiles: (rootDir: string, filePaths: string[]): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('index:download-cloud', rootDir, filePaths),
  onCloudIndexDone: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.on('index:cloud-done', listener)
    return () => ipcRenderer.removeListener('index:cloud-done', listener)
  },
  listAllFiles: (rootDir: string): Promise<string[]> =>
    ipcRenderer.invoke('fs:listAllFiles', rootDir),
  regenerateAgentFiles: (rootDir: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('agents:regenerate', rootDir),
  getIndexStatus: (rootDir: string, filePaths: string[]): Promise<Record<string, string>> =>
    ipcRenderer.invoke('index:status', rootDir, filePaths),
  searchLibrary: (rootDir: string, query: string, options?: { limit?: number; doc?: string }): Promise<{ hits: any[]; error?: string }> =>
    ipcRenderer.invoke('index:search', rootDir, query, options),
  getConfig: (): Promise<{ config: Record<string, any>; error: string | null; path: string }> =>
    ipcRenderer.invoke('config:get'),
  setConfigKey: (key: string, value: any): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('config:set', key, value),
  openConfigFile: (): Promise<string> => ipcRenderer.invoke('config:open'),
  getCursorInWindow: (): Promise<{ inWindow: boolean; x: number; y: number; fullscreen: boolean }> => ipcRenderer.invoke('window:cursor'),
  onFullscreenChanged: (callback: (isFullscreen: boolean) => void) => {
    const listener = (_event: any, v: boolean) => callback(v)
    ipcRenderer.on('window:fullscreen', listener)
    return () => ipcRenderer.removeListener('window:fullscreen', listener)
  },
  onConfigChanged: (callback: (data: { config: Record<string, any>; error: string | null; path: string }) => void) => {
    const listener = (_event: any, data: any) => callback(data)
    ipcRenderer.on('config:changed', listener)
    return () => ipcRenderer.removeListener('config:changed', listener)
  },
  onIndexProgress: (callback: (data: { filePath: string; status: string }) => void) => {
    const listener = (_event: any, data: any) => callback(data)
    ipcRenderer.on('index:progress', listener)
    return () => ipcRenderer.removeListener('index:progress', listener)
  },
  onIndexComplete: (callback: (data: { filePath: string }) => void) => {
    const listener = (_event: any, data: any) => callback(data)
    ipcRenderer.on('index:complete', listener)
    return () => ipcRenderer.removeListener('index:complete', listener)
  },
  getFileHash: (filePath: string): Promise<string | null> =>
    ipcRenderer.invoke('index:file-hash', filePath),
  resolveCitation: (rootDir: string, hash: string, blockId: string): Promise<any> =>
    ipcRenderer.invoke('index:resolve-cite', rootDir, hash, blockId),
  epubMetadata: (rootDir: string, fileHash: string): Promise<any> =>
    ipcRenderer.invoke('index:epub-metadata', rootDir, fileHash),
  epubChunk: (rootDir: string, fileHash: string, chunkFilename: string): Promise<string | null> =>
    ipcRenderer.invoke('index:epub-chunk', rootDir, fileHash, chunkFilename),
  epubImage: (rootDir: string, fileHash: string, imagePath: string): Promise<string | null> =>
    ipcRenderer.invoke('index:epub-image', rootDir, fileHash, imagePath),
  readingStateGet: (rootDir: string, docHash: string): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('reading:get', rootDir, docHash),
  readingStateSet: (rootDir: string, docHash: string, state: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('reading:set', rootDir, docHash, state),
  /** While on, ⌘+ / ⌘− / ⌘0 arrive as text-size shortcuts instead of zooming the window. */
  claimTextSize: (on: boolean): void => ipcRenderer.send('view:claim-text-size', on),
  onTextSizeShortcut: (callback: (direction: -1 | 0 | 1) => void) => {
    const listener = (_event: unknown, direction: -1 | 0 | 1): void => callback(direction)
    ipcRenderer.on('shortcut:text-size', listener)
    return () => ipcRenderer.removeListener('shortcut:text-size', listener)
  },
  /** Bytes of an EPUB inside the opened library, for the reader frame. */
  epubReadBook: (filePath: string): Promise<Uint8Array> => ipcRenderer.invoke('epub:read-book', filePath),
  epubSummaryRead: (rootDir: string, fileHash: string, summaryType: string, chunkFilename: string): Promise<string | null> =>
    ipcRenderer.invoke('epub:summary-read', rootDir, fileHash, summaryType, chunkFilename),
  epubSummaryPrompt: (rootDir: string, fileHash: string, chunkFilename: string): Promise<{ ok: boolean; prompt?: string; outputPath?: string; error?: string }> =>
    ipcRenderer.invoke('epub:summary-prompt', rootDir, fileHash, chunkFilename),
  epubSummaryDelete: (rootDir: string, fileHash: string, summaryType: string, chunkFilename: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('epub:summary-delete', rootDir, fileHash, summaryType, chunkFilename),
  indexUrl: (rootDir: string, url: string, destDir?: string): Promise<{ ok: boolean; hash?: string; title?: string; type?: string; error?: string; weblinkPath?: string }> =>
    ipcRenderer.invoke('url:index', rootDir, url, destDir),
  onIndexError: (callback: (data: { filePath: string; error: string }) => void) => {
    const listener = (_event: any, data: any) => callback(data)
    ipcRenderer.on('index:error', listener)
    return () => ipcRenderer.removeListener('index:error', listener)
  },

  // Tab terminals (id-keyed, one per terminal tab)
  ptyTabCreate: (options: { cwd?: string }): Promise<{ id: number; error?: string }> =>
    ipcRenderer.invoke('pty-tab:create', options),
  ptyTabWrite: (id: number, data: string) => ipcRenderer.send('pty-tab:write', id, data),
  ptyTabResize: (id: number, cols: number, rows: number) => ipcRenderer.send('pty-tab:resize', id, cols, rows),
  ptyTabKill: (id: number) => ipcRenderer.send('pty-tab:kill', id),
  onPtyTabData: (callback: (payload: { id: number; data: string }) => void) => {
    const listener = (_event: any, payload: any) => callback(payload)
    ipcRenderer.on('pty-tab:data', listener)
    return () => ipcRenderer.removeListener('pty-tab:data', listener)
  },
  onPtyTabExit: (callback: (payload: { id: number; exitCode: number }) => void) => {
    const listener = (_event: any, payload: any) => callback(payload)
    ipcRenderer.on('pty-tab:exit', listener)
    return () => ipcRenderer.removeListener('pty-tab:exit', listener)
  },

  // Terminal
  createPty: (options: { cwd?: string }) => ipcRenderer.send('pty:create', options),
  writePty: (data: string) => ipcRenderer.send('pty:write', data),
  resizePty: (cols: number, rows: number) => ipcRenderer.send('pty:resize', cols, rows),
  onPtyData: (callback: (data: string) => void) => {
    const listener = (_event: any, data: string) => callback(data)
    ipcRenderer.on('pty:data', listener)
    return () => ipcRenderer.removeListener('pty:data', listener)
  },
  onPtyExit: (callback: (code: number) => void) => {
    const listener = (_event: any, code: number) => callback(code)
    ipcRenderer.on('pty:exit', listener)
    return () => ipcRenderer.removeListener('pty:exit', listener)
  },

  // Clipboard (Electron native - no permissions needed)
  // sendSync (not clipboard directly): keeps the preload sandbox-compatible.
  readClipboard: (): string => ipcRenderer.sendSync('fs:readClipboard'),

  // PDF page
  getPdfCurrentPage: (): Promise<number> => ipcRenderer.invoke('pdf:getCurrentPage'),

  // Shortcuts from main process (works even when iframe has focus)
  onShortcutAsk: (callback: () => void) => {
    ipcRenderer.on('shortcut:ask', callback)
    return () => ipcRenderer.removeListener('shortcut:ask', callback)
  },
  onShortcutFind: (callback: () => void) => {
    ipcRenderer.on('shortcut:find', callback)
    return () => ipcRenderer.removeListener('shortcut:find', callback)
  },
  createFileIfMissing: (filePath: string, content: string): Promise<{ ok: boolean; created: boolean; error?: string }> =>
    ipcRenderer.invoke('fs:createFileIfMissing', filePath, content),
  artifactSetState: (filePath: string, json: string): Promise<{ ok: boolean; content?: string; error?: string }> =>
    ipcRenderer.invoke('artifact:setState', filePath, json),
  captureRegion: (rect: { x: number; y: number; width: number; height: number }, rootDir: string): Promise<{ ok: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke('capture:region', rect, rootDir),
  // Windows: new main windows (one per folder), popouts attached to this
  // window's library, and the popout → main-window terminal handoff.
  newWindow: (rootDir?: string | null): Promise<{ ok: boolean; focused?: boolean }> =>
    ipcRenderer.invoke('window:new', rootDir ?? null),
  claimFolder: (rootDir: string): Promise<{ ok: boolean; focused?: boolean }> =>
    ipcRenderer.invoke('window:claimFolder', rootDir),
  popoutFile: (file: unknown): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('window:popout', file),
  parentTerminalWrite: (text: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('window:parentTerminalWrite', text),
  onTerminalRemoteWrite: (callback: (data: { text: string }) => void) => {
    const listener = (_event: any, data: any) => callback(data)
    ipcRenderer.on('terminal:remote-write', listener)
    return () => ipcRenderer.removeListener('terminal:remote-write', listener)
  },
  onShortcutCloseTab: (callback: () => void) => {
    ipcRenderer.on('shortcut:close-tab', callback)
    return () => ipcRenderer.removeListener('shortcut:close-tab', callback)
  },
  onShortcutSummarize: (callback: () => void) => {
    ipcRenderer.on('shortcut:summarize', callback)
    return () => ipcRenderer.removeListener('shortcut:summarize', callback)
  },
  onShortcutCopied: (callback: () => void) => {
    ipcRenderer.on('shortcut:copied', callback)
    return () => ipcRenderer.removeListener('shortcut:copied', callback)
  },

  // Settings / API keys
  getApiKeys: (): Promise<Record<string, string>> =>
    ipcRenderer.invoke('settings:get-api-keys'),
  setApiKey: (provider: string, key: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('settings:set-api-key', provider, key),
  deleteApiKey: (provider: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('settings:delete-api-key', provider),

  // Embedded browser (WebContentsView in main process)
  browserOpen: (url: string): Promise<void> => ipcRenderer.invoke('browser:open', url),
  browserSetBounds: (bounds: { x: number; y: number; width: number; height: number }): Promise<void> =>
    ipcRenderer.invoke('browser:setBounds', bounds),
  browserHide: (): Promise<void> => ipcRenderer.invoke('browser:hide'),
  browserShow: (): Promise<void> => ipcRenderer.invoke('browser:show'),
  browserClose: (): Promise<void> => ipcRenderer.invoke('browser:close'),
  browserBack: (): Promise<void> => ipcRenderer.invoke('browser:back'),
  browserForward: (): Promise<void> => ipcRenderer.invoke('browser:forward'),
  browserReload: (): Promise<void> => ipcRenderer.invoke('browser:reload'),
  onBrowserNavState: (callback: (data: { url: string; title: string; canGoBack: boolean; canGoForward: boolean; loading: boolean }) => void) => {
    const listener = (_event: any, data: any) => callback(data)
    ipcRenderer.on('browser:nav-state', listener)
    return () => ipcRenderer.removeListener('browser:nav-state', listener)
  },

  // Agent instruction files — one-time notice when we first write into a folder
  onAgentFilesNotice: (callback: (data: { files: string }) => void) => {
    const listener = (_event: any, data: any) => callback(data)
    ipcRenderer.on('agents:first-write', listener)
    return () => ipcRenderer.removeListener('agents:first-write', listener)
  },

  // Kmap CLI (for agent prompts)
  kmapCliPath: (): Promise<string | null> => ipcRenderer.invoke('kmap:cli-path'),
  notesCliPath: (): Promise<string | null> => ipcRenderer.invoke('notes:cli-path'),
  ttsSynthesize: (req: {
    rootDir: string; docHash: string; text: string; voiceId?: string; speed?: number
  }): Promise<{ ok: boolean; path?: string; cached?: boolean; charged?: number; error?: string }> =>
    ipcRenderer.invoke('tts:synthesize', req),
  ttsStatus: (rootDir: string, docHash: string): Promise<{ hasKey: boolean; cachedBytes: number }> =>
    ipcRenderer.invoke('tts:status', rootDir, docHash),
  annotationAdd: (input: any): Promise<{ ok: boolean; id?: string; file?: string; error?: string }> =>
    ipcRenderer.invoke('annotations:add', input),
  annotationUpdate: (docPath: string, id: string, patch: any): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('annotations:update', docPath, id, patch),
  annotationDelete: (docPath: string, id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('annotations:delete', docPath, id),

  // Generic settings (persisted in SQLite)
  getSetting: (key: string): Promise<string | null> =>
    ipcRenderer.invoke('settings:get', key),
  setSetting: (key: string, value: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('settings:set', key, value),
})
