import { BrowserWindow, WebContentsView, ipcMain, session, Session } from 'electron'

// Embedded browser backed by a WebContentsView attached to the main window.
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

const ALLOWED_PERMISSIONS = new Set([
  'fullscreen',
  'clipboard-sanitized-write',
  'clipboard-read',
  'notifications',
  'pointerLock',
  'media', // audio/video playback (not capture)
  'mediaKeySystem',
  'background-sync',
  'window-management',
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

let state: BrowserState | null = null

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
  if (state && !state.view.webContents.isDestroyed() && state.win === win) return state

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
    if (state?.view === view) {
      try { view.webContents.close() } catch {}
      state = null
    }
  })

  const notify = () => sendNavState(win, view)
  view.webContents.on('did-navigate', notify)
  view.webContents.on('did-navigate-in-page', notify)
  view.webContents.on('page-title-updated', notify)
  view.webContents.on('did-start-loading', notify)
  view.webContents.on('did-stop-loading', notify)

  state = { view, win, visible: false }
  return state
}

function normalizeUrl(input: string): string {
  const trimmed = input.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(trimmed)) return `https://${trimmed}`
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`
}

export function registerBrowserHandlers(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('browser:open', (_e, url: string) => {
    const win = getWindow()
    if (!win) return
    const s = ensureView(win)
    if (!s.visible) {
      win.contentView.addChildView(s.view)
      s.visible = true
    }
    s.view.webContents.loadURL(normalizeUrl(url))
    sendNavState(win, s.view)
  })

  ipcMain.handle('browser:setBounds', (_e, bounds: { x: number; y: number; width: number; height: number }) => {
    if (!state) return
    state.view.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    })
  })

  ipcMain.handle('browser:hide', () => {
    if (state && state.visible) {
      state.win.contentView.removeChildView(state.view)
      state.visible = false
    }
  })

  ipcMain.handle('browser:show', () => {
    if (state && !state.visible && !state.win.isDestroyed()) {
      state.win.contentView.addChildView(state.view)
      state.visible = true
      sendNavState(state.win, state.view)
    }
  })

  ipcMain.handle('browser:close', () => {
    if (state) {
      if (state.visible && !state.win.isDestroyed()) state.win.contentView.removeChildView(state.view)
      state.view.webContents.close()
      state = null
    }
  })

  ipcMain.handle('browser:back', () => {
    state?.view.webContents.navigationHistory.goBack()
  })
  ipcMain.handle('browser:forward', () => {
    state?.view.webContents.navigationHistory.goForward()
  })
  ipcMain.handle('browser:reload', () => {
    state?.view.webContents.reload()
  })
}
