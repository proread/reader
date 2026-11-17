import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const corpus = require('./fetch.js')

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'proread-corpus-'))
const fakeFetch = (body: Buffer, calls: string[]) => async (url: string) => {
  calls.push(url)
  return { ok: true, status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) }
}
const book = (body: Buffer, over: Record<string, unknown> = {}) => ({
  id: 'b1', file: 'b1.epub', url: 'https://example.test/b1.epub', sha256: corpus.sha256(body), license: 'CC0-1.0', exercises: ['small'], ...over,
})
const manifestOf = (...books: unknown[]) => ({ allowedLicenses: ['CC0-1.0'], books })

describe('corpus manifest', () => {
  const manifest = corpus.loadManifest()

  it('is well-formed: allowed licenses, pinned hashes, https sources', () => {
    expect(corpus.validateManifest(manifest)).toEqual([])
    expect(manifest.books.length).toBeGreaterThanOrEqual(15)
  })

  it('covers every category the plan requires', () => {
    const have = new Set(manifest.books.flatMap((b: { exercises: string[] }) => b.exercises))
    for (const need of ['nested-toc', 'footnotes', 'fixed-layout', 'rtl', 'cjk', 'vertical-text', 'large-file', 'embedded-fonts', 'heavy-css']) {
      expect(have, `missing category ${need}`).toContain(need)
    }
  })

  it('rejects a bad entry', () => {
    const bad = manifestOf({ id: 'x', file: '../x.epub', url: 'http://insecure/x.epub', sha256: 'abc', license: 'Proprietary', exercises: [] })
    expect(corpus.validateManifest(bad).length).toBe(5)
  })
})

describe('corpus fetch', () => {
  it('downloads, verifies and caches a book', async () => {
    const dir = tmp(); const calls: string[] = []; const body = Buffer.from('epub bytes')
    const r = await corpus.fetchCorpus({ manifest: manifestOf(book(body)), cacheDir: dir, fetchImpl: fakeFetch(body, calls) })
    expect(r).toEqual({ fetched: ['b1'], cached: [], failed: [] })
    expect(fs.readFileSync(path.join(dir, 'b1.epub'))).toEqual(body)
  })

  it('refuses a download whose hash mismatches and leaves nothing behind', async () => {
    const dir = tmp(); const calls: string[] = []
    const r = await corpus.fetchCorpus({ manifest: manifestOf(book(Buffer.from('expected'))), cacheDir: dir, fetchImpl: fakeFetch(Buffer.from('tampered'), calls) })
    expect(r.fetched).toEqual([])
    expect(r.failed[0].reason).toMatch(/sha256 mismatch/)
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('removes a stale cached file when the refresh fails', async () => {
    const dir = tmp(); const calls: string[] = []
    fs.writeFileSync(path.join(dir, 'b1.epub'), 'stale')
    await corpus.fetchCorpus({ manifest: manifestOf(book(Buffer.from('expected'))), cacheDir: dir, fetchImpl: fakeFetch(Buffer.from('tampered'), calls) })
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('makes no network calls when the cache is already populated', async () => {
    const dir = tmp(); const calls: string[] = []; const body = Buffer.from('epub bytes')
    fs.writeFileSync(path.join(dir, 'b1.epub'), body)
    const r = await corpus.fetchCorpus({ manifest: manifestOf(book(body)), cacheDir: dir, fetchImpl: fakeFetch(body, calls) })
    expect(r.cached).toEqual(['b1'])
    expect(calls).toEqual([])
  })
})

describe('synthetic corpus', () => {
  const dir = path.join(__dirname, 'synthetic')
  const names = ['rich-book', 'two-opfs', 'missing-nav', 'broken-href', 'zip-slip', 'spaces-in-paths', 'oversized-entry', 'ratio-bomb', 'hostile-script']

  it('has every committed edge case, each a readable zip with a container', async () => {
    for (const n of names) {
      const zip = await JSZip.loadAsync(fs.readFileSync(path.join(dir, `${n}.epub`)))
      expect(zip.file('META-INF/container.xml'), n).toBeTruthy()
      expect(await zip.file('mimetype')!.async('string')).toBe('application/epub+zip')
    }
  })

  it('zip-slip really carries escaping entry names', async () => {
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(dir, 'zip-slip.epub')))
    // JSZip sanitizes names on load and keeps the raw one on unsafeOriginalName.
    const raw = Object.values(zip.files).map((f) => (f as unknown as { unsafeOriginalName?: string }).unsafeOriginalName || f.name)
    expect(raw.some((n) => n.includes('..'))).toBe(true)
  })

  it('hostile book carries each attack vector', async () => {
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(dir, 'hostile-script.epub')))
    const ch = await zip.file('OEBPS/ch1.xhtml')!.async('string')
    for (const v of ['<script', 'onclick=', 'onerror=', 'svg:script', 'javascript:', 'file:///', 'srcdoc=', 'proread-file://', 'https://example.invalid/tracker.gif', "type:'key'"]) {
      expect(ch, `missing vector ${v}`).toContain(v)
    }
  })
})
