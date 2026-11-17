import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'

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
    plugins: [react(), tailwindcss()],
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
