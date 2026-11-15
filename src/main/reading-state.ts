/**
 * Per-book reading state: where the reader is, and how they like this book
 * shown. Stored in the library (`.proread/reading/<docHash>.json`) so it
 * travels with the folder, and keyed by content hash so it survives the file
 * being renamed or moved.
 */

import * as fs from 'fs'
import * as path from 'path'
import { writeAtomic } from './annotations'

export interface ReadingState {
  /** Serialized Locator (src/shared/locator.ts) of the last position. */
  locator?: string
  flow?: 'scrolled' | 'paginated'
  fontScale?: number
  /** 0..1 through the book, for progress display without opening it. */
  progress?: number
  updatedAt?: number
}

const DOC_HASH = /^[a-f0-9]{16}$/
const MAX_LOCATOR_CHARS = 8000

export function readingStatePath(rootDir: string, docHash: string): string {
  if (!DOC_HASH.test(docHash)) throw new Error('bad document hash')
  return path.join(rootDir, '.proread', 'reading', `${docHash}.json`)
}

/** Keep only known fields with sane values; anything else is dropped. */
export function cleanReadingState(v: unknown): ReadingState {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const out: ReadingState = {}
  if (typeof o.locator === 'string' && o.locator.length <= MAX_LOCATOR_CHARS) out.locator = o.locator
  if (o.flow === 'scrolled' || o.flow === 'paginated') out.flow = o.flow
  if (typeof o.fontScale === 'number' && Number.isFinite(o.fontScale)) out.fontScale = Math.min(3, Math.max(0.5, o.fontScale))
  if (typeof o.progress === 'number' && Number.isFinite(o.progress)) out.progress = Math.min(1, Math.max(0, o.progress))
  if (typeof o.updatedAt === 'number' && Number.isFinite(o.updatedAt)) out.updatedAt = o.updatedAt
  return out
}

/** Missing or unreadable state is simply "no state" — never an error. */
export function readReadingState(rootDir: string, docHash: string): ReadingState {
  try {
    return cleanReadingState(JSON.parse(fs.readFileSync(readingStatePath(rootDir, docHash), 'utf-8')))
  } catch {
    return {}
  }
}

export function writeReadingState(rootDir: string, docHash: string, state: unknown): void {
  const file = readingStatePath(rootDir, docHash)
  const merged = { ...readReadingState(rootDir, docHash), ...cleanReadingState(state), updatedAt: Date.now() }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeAtomic(file, JSON.stringify(merged, null, 2) + '\n')
}
