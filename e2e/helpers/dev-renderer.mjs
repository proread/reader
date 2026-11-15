// Start only the renderer's vite dev server (what `npm run dev` serves the
// window from), so an e2e script can launch the built main process against it
// with ELECTRON_RENDERER_URL — the dev code path, without `electron-vite dev`
// owning the Electron process.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { loadConfigFromFile } from 'electron-vite'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export async function startDevRenderer() {
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, path.join(repo, 'electron.vite.config.ts'))
  const renderer = loaded.config.renderer
  const server = await createServer({
    ...renderer,
    configFile: false,
    root: path.join(repo, 'src/renderer'),
    logLevel: 'warn',
    server: { ...(renderer.server || {}), port: 0, strictPort: false },
  })
  await server.listen()
  const address = server.httpServer.address()
  return { url: `http://localhost:${address.port}`, close: () => server.close() }
}
