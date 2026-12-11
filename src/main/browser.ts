import { BrowserWindow, WebContentsView, ipcMain, session, Session } from 'electron'

// Embedded browser backed by a WebContentsView attached to an app window.
// Uses a persistent session partition so logins (Google/YouTube, FT) survive
// restarts, and a Chrome UA so Google doesn't reject sign-in as an
// "insecure browser".

const PARTITION = 'persist:browsing'

// Electron's default UA includes "Proread/x.y Electron/x.y" which Google's
// sign-in flow rejects. Strip those tokens, keep the Chrome tokens.
function chromeUA(): string {
  const base = session.defaultSession.getUserAgent()
  return base
    .replace(/\sProread\/[^\s]+/i, '')
    .replace(/\sElectron\/[^\s]+/, '')
}

// Granted to web pages without asking. Nothing that reads the clipboard or
// opens the camera or microphone ('media' is getUserMedia, not playback,
// which needs no permission).
const ALLOWED_PERMISSIONS = new Set([
  'fullscreen',
  'clipboard-sanitized-write',
  'pointerLock',
  'mediaKeySystem',
])

/**
 * Configure the shared browsing partition (Chrome UA, permission policy).
 * Called at startup, NOT lazily on first browser open: the inline YouTube
 * player webviews use this partition too, and a Google sign-in attempted
 * through one of them before the browser view existed hit the raw Electron
 * UA — which Google rejects as an insecure browser.
 */
export function initBrowsingSession(): void {
  configureSession(session.fromPartition(PARTITION))
}

function configureSession(ses: Session): void {
  ses.setUserAgent(chromeUA())
  // NOTE: Google sign-in from inside the app is a lost arms race — clean
  // Chrome UA and Firefox-UA-with-stripped-client-hints were both rejected
  // ("browser may not be secure"). The inline player works logged-out; we
  // accept ads rather than keep fighting detection heuristics.
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission))
  })
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission))
}

interface BrowserState {
  view: WebContentsView
  win: BrowserWindow
  visible: boolean
}

// One embedded browser view per app window, keyed by BrowserWindow id.
const states = new Map<number, BrowserState>()

function sendNavState(win: BrowserWindow, view: WebContentsView): void {
  if (win.isDestroyed()) return
  const wc = view.webContents
  win.webContents.send('browser:nav-state', {
    url: wc.getURL(),
    title: wc.getTitle(),
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
    loading: wc.isLoading(),
  })
}

function ensureView(win: BrowserWindow): BrowserState {
  const winId = win.id
  const existing = states.get(winId)
  if (existing && !existing.view.webContents.isDestroyed()) return existing

  const ses = session.fromPartition(PARTITION)
  configureSession(ses)

  const view = new WebContentsView({
    webPreferences: {
      partition: PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  view.webContents.setUserAgent(chromeUA())

  // Popups (OAuth windows, target=_blank): navigate in place instead.
  view.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      view.webContents.loadURL(url)
    }
    return { action: 'deny' }
  })

  // Tear down with the window so the detached webContents can't keep the
  // process alive after the last window closes.
  win.once('closed', () => {
    if (states.get(winId)?.view === view) {
      try { view.webContents.close() } catch {}
      states.delete(winId)
    }
  })

  const notify = () => sendNavState(win, view)
  view.webContents.on('did-navigate', notify)
  view.webContents.on('did-navigate-in-page', notify)
  view.webContents.on('page-title-updated', notify)
  view.webContents.on('did-start-loading', notify)
  view.webContents.on('did-stop-loading', notify)

  const state = { view, win, visible: false }
  states.set(winId, state)
  return state
}

function normalizeUrl(input: string): string {
  const trimmed = input.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(trimmed)) return `https://${trimmed}`
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`
}

// Each handler acts on the browser view of the window that sent it.
function stateFor(sender: Electron.WebContents): BrowserState | undefined {
  const win = BrowserWindow.fromWebContents(sender)
  return win ? states.get(win.id) : undefined
}

export function registerBrowserHandlers(): void {
  ipcMain.handle('browser:open', (e, url: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return
    const s = ensureView(win)
    if (!s.visible) {
      win.contentView.addChildView(s.view)
      s.visible = true
    }
    s.view.webContents.loadURL(normalizeUrl(url))
    sendNavState(win, s.view)
  })

  ipcMain.handle('browser:setBounds', (e, bounds: { x: number; y: number; width: number; height: number }) => {
    const state = stateFor(e.sender)
    if (!state) return
    state.view.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    })
  })

  ipcMain.handle('browser:hide', (e) => {
    const state = stateFor(e.sender)
    if (state && state.visible) {
      state.win.contentView.removeChildView(state.view)
      state.visible = false
    }
  })

  ipcMain.handle('browser:show', (e) => {
    const state = stateFor(e.sender)
    if (state && !state.visible && !state.win.isDestroyed()) {
      state.win.contentView.addChildView(state.view)
      state.visible = true
      sendNavState(state.win, state.view)
    }
  })

  ipcMain.handle('browser:close', (e) => {
    const state = stateFor(e.sender)
    if (state) {
      if (state.visible && !state.win.isDestroyed()) state.win.contentView.removeChildView(state.view)
      state.view.webContents.close()
      states.delete(state.win.id)
    }
  })

  ipcMain.handle('browser:back', (e) => {
    stateFor(e.sender)?.view.webContents.navigationHistory.goBack()
  })
  ipcMain.handle('browser:forward', (e) => {
    stateFor(e.sender)?.view.webContents.navigationHistory.goForward()
  })
  ipcMain.handle('browser:reload', (e) => {
    stateFor(e.sender)?.view.webContents.reload()
  })
}
