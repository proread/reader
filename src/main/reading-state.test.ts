import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readReadingState, writeReadingState, readingStatePath, cleanReadingState } from './reading-state'

const HASH = '0123456789abcdef'
const lib = () => fs.mkdtempSync(path.join(os.tmpdir(), 'reading-state-'))

describe('reading state', () => {
  it('round-trips under .proread/reading/<hash>.json and merges partial writes', () => {
    const root = lib()
    writeReadingState(root, HASH, { locator: '{"docHash":"x"}', fontScale: 1.2 })
    writeReadingState(root, HASH, { flow: 'paginated', progress: 0.4 })
    const s = readReadingState(root, HASH)
    expect(s).toMatchObject({ locator: '{"docHash":"x"}', fontScale: 1.2, flow: 'paginated', progress: 0.4 })
    expect(typeof s.updatedAt).toBe('number')
    expect(fs.existsSync(path.join(root, '.proread', 'reading', `${HASH}.json`))).toBe(true)
  })

  it('treats a missing or corrupt file as no state, then rewrites it', () => {
    const root = lib()
    expect(readReadingState(root, HASH)).toEqual({})
    fs.mkdirSync(path.join(root, '.proread', 'reading'), { recursive: true })
    fs.writeFileSync(readingStatePath(root, HASH), '{ not json')
    expect(readReadingState(root, HASH)).toEqual({})
    writeReadingState(root, HASH, { progress: 0.1 })
    expect(readReadingState(root, HASH).progress).toBe(0.1)
  })

  it('rejects a hash that is not 16 hex chars (no path escapes)', () => {
    const root = lib()
    for (const bad of ['../../etc/passwd', 'ABCDEF0123456789', '0123', '0123456789abcdef/x', '']) {
      expect(() => writeReadingState(root, bad, {})).toThrow(/bad document hash/)
      expect(readReadingState(root, bad)).toEqual({})
    }
  })

  it('drops unknown fields and clamps values', () => {
    expect(cleanReadingState({ flow: 'sideways', fontScale: 99, progress: -2, locator: 'x'.repeat(9000), evil: 1 })).toEqual({ fontScale: 3, progress: 0 })
    expect(cleanReadingState(null)).toEqual({})
  })
})
