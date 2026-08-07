// Persistent log file for the main process. Mirrors console.log / console.error
// to ~/Library/Logs/Proread/main.log on macOS so packaged-app users can see
// what was happening before a crash.

import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'

const MAX_LOG_BYTES = 5 * 1024 * 1024 // 5 MB; rotate to .1 then truncate

let logFilePath: string | null = null
let logStream: fs.WriteStream | null = null

function ensureStream(): fs.WriteStream | null {
  if (logStream) return logStream
  try {
    const dir = app.getPath('logs') // macOS: ~/Library/Logs/Proread
    fs.mkdirSync(dir, { recursive: true })
    logFilePath = path.join(dir, 'main.log')

    // Cheap rotation: if current log is too big, rename it to .1 (overwriting).
    try {
      const stat = fs.statSync(logFilePath)
      if (stat.size > MAX_LOG_BYTES) {
        const rotated = logFilePath + '.1'
        try { fs.unlinkSync(rotated) } catch {}
        fs.renameSync(logFilePath, rotated)
      }
    } catch {} // file doesn't exist yet — fine

    logStream = fs.createWriteStream(logFilePath, { flags: 'a' })
    return logStream
  } catch {
    return null
  }
}

function format(level: string, args: unknown[]): string {
  const ts = new Date().toISOString()
  const parts = args.map(a => {
    if (a instanceof Error) return a.stack || `${a.name}: ${a.message}`
    if (typeof a === 'string') return a
    try { return JSON.stringify(a) } catch { return String(a) }
  })
  return `${ts} [${level}] ${parts.join(' ')}\n`
}

export function installFileLogger(): void {
  const stream = ensureStream()
  if (!stream) return

  const origLog = console.log.bind(console)
  const origWarn = console.warn.bind(console)
  const origError = console.error.bind(console)

  console.log = (...args: unknown[]) => {
    try { stream.write(format('log', args)) } catch {}
    origLog(...args)
  }
  console.warn = (...args: unknown[]) => {
    try { stream.write(format('warn', args)) } catch {}
    origWarn(...args)
  }
  console.error = (...args: unknown[]) => {
    try { stream.write(format('error', args)) } catch {}
    origError(...args)
  }

  origLog(`[file_logger] writing to ${logFilePath}`)
  // Also write a startup banner directly to the log file.
  try {
    stream.write(format('log', [
      `--- Proread starting (pid=${process.pid}, version=${app.getVersion()}, electron=${process.versions.electron}, node=${process.versions.node}) ---`
    ]))
  } catch {}
}

export function getLogFilePath(): string | null {
  return logFilePath
}
