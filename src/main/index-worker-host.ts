/**
 * Main-process side of the indexing worker: one lazily-started worker thread,
 * jobs keyed by id, progress streamed via callback. If the worker dies (OOM
 * on a pathological file, native module crash) every in-flight job rejects
 * and the next job starts a fresh worker — indexing degrades, the app never
 * does.
 */
import { Worker } from 'worker_threads'
import { join } from 'path'

interface Pending {
  resolve: (result: any) => void
  reject: (err: Error) => void
  onProgress?: (status: string) => void
}

let worker: Worker | null = null
let nextJobId = 1
const pending = new Map<number, Pending>()

// This module gets code-split into out/main/chunks/, so its own __dirname is
// wrong; index.ts (always out/main) tells us where the worker bundle lives.
let workerPath: string | null = null
export function setIndexWorkerPath(p: string): void {
  workerPath = p
}

function getWorker(): Worker {
  if (worker) return worker
  const w = new Worker(workerPath || join(__dirname, 'index-worker.js'))
  w.on('message', (msg: { jobId: number; type: string; status?: string; result?: any; message?: string; name?: string }) => {
    const p = pending.get(msg.jobId)
    if (!p) return
    if (msg.type === 'progress') {
      try { p.onProgress?.(msg.status || '') } catch {}
      return
    }
    pending.delete(msg.jobId)
    if (msg.type === 'done') p.resolve(msg.result)
    else {
      const err = new Error(msg.message || 'indexing failed')
      err.name = msg.name || 'Error'
      p.reject(err)
    }
  })
  const fail = (why: string) => {
    if (worker === w) worker = null
    for (const [id, p] of pending) {
      pending.delete(id)
      p.reject(new Error(`indexing worker ${why}`))
    }
  }
  w.on('error', (err) => {
    console.error('[index-worker] crashed:', err)
    fail(`crashed: ${err?.message || err}`)
  })
  w.on('exit', (code) => {
    if (code !== 0) console.error('[index-worker] exited with code', code)
    fail(`exited (${code})`)
  })
  worker = w
  return w
}

export function runIndexJob(
  job:
    | { kind: 'pdf'; rootDir: string; filePath: string; budgetMs: number }
    | { kind: 'epub'; rootDir: string; filePath: string }
    | { kind: 'plaintext'; rootDir: string; files: string[] },
  onProgress?: (status: string) => void
): Promise<any> {
  return new Promise((resolve, reject) => {
    const jobId = nextJobId++
    pending.set(jobId, { resolve, reject, onProgress })
    try {
      getWorker().postMessage({ jobId, ...job })
    } catch (err: any) {
      pending.delete(jobId)
      reject(err)
    }
  })
}
