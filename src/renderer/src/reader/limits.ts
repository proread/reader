/**
 * Size limits for an EPUB archive, checked from the zip's central directory
 * before anything is inflated. They bound memory for honest giants and stop
 * naive decompression bombs. Every limit is far above any real book.
 */

export const LIMITS = {
  maxEntries: 10_000,
  maxEntryBytes: 200 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024,
  /** Whole-archive expansion ratio; text compresses ~4:1, bombs 1000:1. */
  maxRatio: 100,
  /** Ratio is only judged once the expansion is big enough to matter. */
  ratioFloorBytes: 20 * 1024 * 1024,
}

export interface EntrySize { filename: string; uncompressedSize: number; compressedSize: number }

export const TOO_LARGE = 'book too large or malformed'

const mb = (n: number): number => Math.round(n / 1048576)

/** Null when the archive is acceptable, otherwise why it is refused. */
export function checkArchive(entries: EntrySize[], limits = LIMITS): string | null {
  if (entries.length > limits.maxEntries) return `${TOO_LARGE}: ${entries.length} files in the archive (limit ${limits.maxEntries})`
  let total = 0
  let packed = 0
  for (const e of entries) {
    const size = Number(e.uncompressedSize)
    if (!Number.isFinite(size) || size < 0) return `${TOO_LARGE}: bad size for ${e.filename}`
    if (size > limits.maxEntryBytes) return `${TOO_LARGE}: one file expands to ${mb(size)} MB (limit ${mb(limits.maxEntryBytes)} MB)`
    total += size
    packed += Number(e.compressedSize) || 0
  }
  if (total > limits.maxTotalBytes) return `${TOO_LARGE}: expands to ${mb(total)} MB (limit ${mb(limits.maxTotalBytes)} MB)`
  if (total > limits.ratioFloorBytes && packed > 0 && total / packed > limits.maxRatio) {
    return `${TOO_LARGE}: expands ${Math.round(total / packed)}x (limit ${limits.maxRatio}x)`
  }
  return null
}

/** Entry names that try to leave the archive root are never served. */
export function isSafeEntryName(name: string): boolean {
  return !name.split(/[\\/]/).includes('..') && !name.startsWith('/') && !/^[A-Za-z]:/.test(name)
}
