import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve, join, relative } from 'path'
import { readdirSync, readFileSync, statSync } from 'fs'
import type { Plugin } from 'vite'

/**
 * pdf.js's data files — character maps (CJK and other CID fonts) and the
 * standard 14 fonts — shipped with the renderer under pdfjs/ so the viewer
 * never fetches anything from the internet. Served from node_modules in dev,
 * copied into the build otherwise.
 */
function pdfjsData(): Plugin {
  const pkg = resolve('node_modules/pdfjs-dist')
  const dirs = ['cmaps', 'standard_fonts']
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? files(full) : [full]
  })
  return {
    name: 'proread-pdfjs-data',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/pdfjs\/((?:cmaps|standard_fonts)\/[^?#]+)/.exec(req.url || '')
        if (!m) return next()
        const file = join(pkg, decodeURIComponent(m[1]))
        if (!file.startsWith(pkg) || !statSync(file, { throwIfNoEntry: false })?.isFile()) return next()
        res.setHeader('Content-Type', 'application/octet-stream')
        res.end(readFileSync(file))
      })
    },
    generateBundle() {
      for (const dir of dirs) {
        for (const file of files(join(pkg, dir))) {
          this.emitFile({ type: 'asset', fileName: `pdfjs/${relative(pkg, file)}`, source: readFileSync(file) })
        }
      }
    },
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        external: ['node-pty', 'pdfjs-dist'],
        // index-worker runs in a worker_thread (indexing off the main event
        // loop, so the terminal stays responsive); bundled as its own entry
        // next to index.js, loaded via new Worker(__dirname/index-worker.js).
        input: {
          index: resolve('src/main/index.ts'),
          'index-worker': resolve('src/main/index-worker.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    resolve: {
      alias: {
        '@': resolve('src/renderer/src')
      }
    },
    plugins: [react(), tailwindcss(), pdfjsData()],
    build: {
      rollupOptions: {
        // reader.html is the EPUB reader page, served on its own origin
        // (proread-reader://) and embedded as an iframe — see serveReader in
        // src/main/index.ts. It must sit inside the renderer root so it lands
        // in out/renderer next to index.html.
        input: {
          index: resolve('src/renderer/index.html'),
          reader: resolve('src/renderer/reader.html')
        }
      }
    }
  }
})
