/**
 * Indexing worker thread. PDF/EPUB extraction and FTS inserts are heavy
 * synchronous work; run in the main process they starved the event loop that
 * relays every PTY byte, so the terminal lagged whenever indexing ran. The
 * worker owns its own SQLite connections (search.db is WAL, so concurrent
 * main-process reads are safe) and posts progress back over the port.
 *
 * Keep this file's import closure free of 'electron' — a worker can't load it.
 */
import { parentPort } from 'worker_threads'
import { indexPdf } from './pdf-indexer'
import { indexEpub } from './epub-indexer'
import { indexPlainTextFiles } from './indexer'

type Job =
  | { jobId: number; kind: 'pdf'; rootDir: string; filePath: string; budgetMs: number }
  | { jobId: number; kind: 'epub'; rootDir: string; filePath: string }
  | { jobId: number; kind: 'plaintext'; rootDir: string; files: string[] }

const port = parentPort!

port.on('message', (job: Job) => {
  const send = (msg: Record<string, unknown>) => port.postMessage({ jobId: job.jobId, ...msg })
  const run = async () => {
    if (job.kind === 'pdf') {
      return await indexPdf(job.rootDir, job.filePath, (status) => send({ type: 'progress', status }), job.budgetMs)
    }
    if (job.kind === 'epub') {
      return await indexEpub(job.rootDir, job.filePath, (status) => send({ type: 'progress', status }))
    }
    return await indexPlainTextFiles(job.rootDir, job.files)
  }
  run()
    .then((result) => send({ type: 'done', result }))
    .catch((err: any) => send({ type: 'error', message: err?.message || String(err), name: err?.name || 'Error' }))
})
