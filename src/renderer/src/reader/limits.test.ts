import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import { checkArchive, isSafeEntryName, LIMITS, TOO_LARGE, type EntrySize } from './limits'

const MB = 1024 * 1024
const e = (uncompressedSize: number, compressedSize = uncompressedSize / 3, filename = 'f'): EntrySize => ({ filename, uncompressedSize, compressedSize })
const SYN = path.join(__dirname, '../../../../e2e/fixtures/epub-corpus/synthetic')

async function sizes(name: string): Promise<EntrySize[]> {
  const zip = await JSZip.loadAsync(fs.readFileSync(path.join(SYN, name)))
  return Object.values(zip.files).map((f) => {
    const d = (f as unknown as { _data: { uncompressedSize: number; compressedSize: number } })._data
    return { filename: f.name, uncompressedSize: d.uncompressedSize, compressedSize: d.compressedSize }
  })
}

describe('archive limits', () => {
  it('accepts ordinary books, including big ones', () => {
    expect(checkArchive([e(2 * MB), e(40 * MB), e(300)])).toBeNull()
    expect(checkArchive(Array.from({ length: 900 }, () => e(1 * MB, 0.9 * MB)))).toBeNull() // image-heavy, ~1:1
  })

  it('refuses each kind of excess with a readable reason', () => {
    expect(checkArchive(Array.from({ length: LIMITS.maxEntries + 1 }, () => e(10)))).toMatch(/files in the archive/)
    expect(checkArchive([e(LIMITS.maxEntryBytes + 1)])).toMatch(/one file expands to/)
    expect(checkArchive(Array.from({ length: 6 }, () => e(190 * MB, 150 * MB)))).toMatch(/expands to \d+ MB/)
    expect(checkArchive([e(40 * MB, 40 * 1024)])).toMatch(/expands \d+x/)
    expect(checkArchive([e(-5)])).toMatch(/bad size/)
    expect(checkArchive([e(Number.NaN)])).toMatch(/bad size/)
    for (const r of [checkArchive([e(LIMITS.maxEntryBytes + 1)]), checkArchive([e(40 * MB, 1024)])]) expect(r!.startsWith(TOO_LARGE)).toBe(true)
  })

  it('does not judge ratio on small, highly compressible archives', () => {
    expect(checkArchive([e(5 * MB, 5 * 1024)])).toBeNull()
  })

  it('refuses the committed bombs and accepts the committed real books', async () => {
    expect(checkArchive(await sizes('oversized-entry.epub'))).toMatch(/one file expands/)
    expect(checkArchive(await sizes('ratio-bomb.epub'))).toMatch(/expands \d+x/)
    for (const ok of ['rich-book.epub', 'hostile-script.epub', 'zip-slip.epub']) expect(checkArchive(await sizes(ok)), ok).toBeNull()
  })

  it('never serves entry names that leave the archive root', () => {
    for (const bad of ['../../x.txt', 'OEBPS/../../../x', '/etc/passwd', 'C:\\x', 'a\\..\\b']) expect(isSafeEntryName(bad), bad).toBe(false)
    for (const ok of ['OEBPS/ch1.xhtml', 'my images/a picture.png', 'a..b/c', '.hidden']) expect(isSafeEntryName(ok), ok).toBe(true)
  })
})
