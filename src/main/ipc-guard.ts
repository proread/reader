// Only the app's own page may use IPC.
//
// Every IPC handler can do something privileged (write files, type into a
// terminal), so a page that ever ended up in an app window, whether by a
// navigation slipping through or a frame inside the page, must not be able
// to call them. This wraps ipcMain.handle / ipcMain.on before any handler is
// registered: a message whose sender isn't the main frame of the app's own
// page is dropped (and logged). Import it first, before anything that
// registers handlers.
import { app, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { join } from 'path'
import { pathToFileURL } from 'url'

/** The dev server's URL, honoured only in development builds. */
export const devRendererUrl: string | undefined = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined

const appPageUrl = pathToFileURL(join(__dirname, '../renderer/index.html')).href
const devOrigin = devRendererUrl ? new URL(devRendererUrl).origin : null

export function isAppPage(url: string): boolean {
  if (url.split(/[?#]/)[0] === appPageUrl) return true
  if (devOrigin) {
    try { return new URL(url).origin === devOrigin } catch { return false }
  }
  return false
}

function trusted(event: IpcMainEvent | IpcMainInvokeEvent, channel: string): boolean {
  const frame = event.senderFrame
  if (frame && frame.parent === null && isAppPage(frame.url)) return true
  console.warn(`[ipc] refused "${channel}" from ${frame ? frame.url || '(no url)' : '(gone)'}`)
  return false
}

const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) =>
  handle(channel, (event, ...args) => {
    if (!trusted(event, channel)) throw new Error('Not allowed')
    return listener(event, ...args)
  })

const on = ipcMain.on.bind(ipcMain)
ipcMain.on = (channel, listener) =>
  on(channel, (event, ...args) => {
    if (!trusted(event, channel)) return
    listener(event, ...args)
  })
