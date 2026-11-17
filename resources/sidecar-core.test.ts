import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import * as core from './sidecar-core.mjs'
import { addAnnotation, updateAnnotation, deleteAnnotation } from '../src/main/annotations'

const HASH = '0123456789abcdef'
const block = (over: Partial<core.RenderInput> = {}) =>
  core.renderAnnotation({ id: 'aaa111', color: 'yellow', quote: 'A quote.', cite: { hash: HASH, blockId: 'b-0123456789' }, tags: [], note: '', ...over })
const fileWith = (...blocks: string[]) => blocks.reduce((c, b) => core.insertBlock(c, b, { sourceBasename: 'Book.epub', hash: HASH }), '')

// A sidecar as a user really keeps one: machine blocks among their own prose.
const HAND_EDITED = `---
source: Book.epub
hash: ${HASH}
---

Some thoughts of my own before any highlight. #not-a-tag

> First quote
> second line
[cite:${HASH}:b-0123456789] #idea #todo <!-- pr:{"id":"aaa111","c":"green"} -->

A note with **markdown**.

## Chapter 2

My own heading prose.

> Hand-written quote with no machine line

> Region capture
[cite:${HASH}:region] <!-- pr:{"id":"bbb222","c":"blue","r":{"p":4,"b":[0.1,0.25,0.5,0.125]}} -->
`

describe('parse', () => {
  it('reads frontmatter, sections, tags, notes, regions and hand-written entries', () => {
    const p = core.parseSidecar(HAND_EDITED)
    expect(p.source).toBe('Book.epub')
    expect(p.hash).toBe(HASH)
    expect(p.annotations.map((a) => a.id)).toEqual(['aaa111', '', 'bbb222'])
    const [a, hand, region] = p.annotations
    expect(a).toMatchObject({ color: 'green', section: '', quote: 'First quote\nsecond line', tags: ['idea', 'todo'], note: 'A note with **markdown**.' })
    expect(a.cite).toEqual({ hash: HASH, blockId: 'b-0123456789' })
    expect(hand).toMatchObject({ section: 'Chapter 2', quote: 'Hand-written quote with no machine line', cite: null })
    expect(region.region).toEqual({ page: 4, bbox: [0.1, 0.25, 0.5, 0.125] })
    expect(region.cite?.blockId).toBe('region')
  })

  it('tolerates a mangled meta comment instead of throwing', () => {
    const p = core.parseSidecar(`> q\n[cite:${HASH}:b-0123456789] <!-- pr:{not json} -->\n`)
    expect(p.annotations[0]).toMatchObject({ id: '', color: 'yellow', quote: 'q' })
  })

  it('accepts every stored id form, including region, quote and ~N suffixes', () => {
    for (const id of ['b-0123456789', 'b-0123456789~2', 'epub-block-12', 'pdf-block-3', 'zoom-original-p-42', 'region', 'quote']) {
      expect(core.parseSidecarCite(`[cite:${HASH}:${id}]`)).toEqual({ hash: HASH, blockId: id })
    }
  })
})

describe('render and round-trip', () => {
  it('parse → render reproduces a machine block byte for byte', () => {
    const b = block({ tags: ['x', 'y-z'], note: 'Para one\n\npara two', quote: 'l1\nl2' })
    const parsed = core.parseSidecar(b).annotations[0]
    expect(core.renderAnnotation(parsed)).toBe(b)
  })

  it('keeps nested meta (region, locator) editable and deletable', () => {
    const region = block({ id: 'r1', region: { page: 2, bbox: [-0.5, 1e-7, 0.5, 0.25] } })
    const located = block({ id: 'l1', locator: { href: 'text/ch1.xhtml#s2', cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)', prefix: 'before ', suffix: ' after' } })
    let content = fileWith(region, located)
    const [r, l] = core.parseSidecar(content).annotations
    expect(r.region).toEqual({ page: 2, bbox: [-0.5, 1e-7, 0.5, 0.25] })
    expect(l.locator).toEqual({ href: 'text/ch1.xhtml#s2', cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)', prefix: 'before ', suffix: ' after' })
    expect(l.tags).toEqual([]) // the "#s2" in the href is not a tag
    content = core.updateBlock(content, 'r1', { note: 'edited' })
    expect(core.parseSidecar(content).annotations[0]).toMatchObject({ note: 'edited', region: { page: 2 } })
    content = core.deleteBlock(content, 'l1')!
    expect(core.parseSidecar(content).annotations.map((a) => a.id)).toEqual(['r1'])
  })

  it('preserves unknown meta keys through an edit', () => {
    const src = `> q\n[cite:${HASH}:b-0123456789] <!-- pr:{"id":"u1","c":"pink","future":{"k":[1,2]},"v":2} -->\n`
    const out = core.updateBlock(src, 'u1', { note: 'n' })
    expect(core.parseSidecar(out).annotations[0].extra).toEqual({ future: { k: [1, 2] }, v: 2 })
    expect(core.findMetaComments(out)[0].meta).toMatchObject({ id: 'u1', c: 'pink', future: { k: [1, 2] }, v: 2 })
  })

  it('book text in meta cannot end the comment or leak a tag, and old regex parsers still read it', () => {
    const hostile = 'x } --> <b> #tag </b> -- done'
    const b = block({ id: 'h1', locator: { prefix: hostile, suffix: hostile } })
    const line = b.split('\n')[1]
    expect(line.match(/-->/g)!.length).toBe(1)
    expect(line.indexOf('-->')).toBe(line.length - 3)
    const parsed = core.parseSidecar(b).annotations[0]
    expect(parsed.locator).toEqual({ prefix: hostile, suffix: hostile })
    expect(parsed.tags).toEqual([])
    // The parser shipped before this module: non-greedy brace regex + JSON.parse.
    const old = line.match(/<!--\s*pr:(\{.*?\})\s*-->/)!
    expect(JSON.parse(old[1]).l.p).toBe(hostile)
    expect((line.match(/#[\w-]+/g) || [])).toEqual([])
  })
})

describe('edits never eat neighbouring text', () => {
  it('update and delete leave hand-written prose and other blocks byte-identical', () => {
    const updated = core.updateBlock(HAND_EDITED, 'aaa111', { note: 'New note', tags: ['one'] })
    expect(updated).toContain('Some thoughts of my own before any highlight. #not-a-tag')
    expect(updated).toContain('My own heading prose.\n\n> Hand-written quote with no machine line\n')
    expect(updated.slice(updated.indexOf('## Chapter 2'))).toBe(HAND_EDITED.slice(HAND_EDITED.indexOf('## Chapter 2')))
    const deleted = core.deleteBlock(HAND_EDITED, 'bbb222')!
    expect(deleted).toContain('> Hand-written quote with no machine line')
    expect(deleted).not.toContain('Region capture')
    expect(deleted.slice(0, deleted.indexOf('## Chapter 2'))).toBe(HAND_EDITED.slice(0, HAND_EDITED.indexOf('## Chapter 2')))
  })

  it('a note that mentions a #hashtag does not turn into a tag on edit', () => {
    const src = block({ id: 'n1', tags: ['real'], note: 'see #topic here' })
    const out = core.updateBlock(src, 'n1', { color: 'blue' })
    expect(core.parseSidecar(out).annotations[0]).toMatchObject({ tags: ['real'], note: 'see #topic here', color: 'blue' })
  })

  it('refuses an edit whose span would cover two annotation blocks', () => {
    // Two machine lines under one blockquote: the block boundary is ambiguous.
    const bad = `> one quote\n[cite:${HASH}:b-0123456789] <!-- pr:{"id":"x1","c":"yellow"} -->\n[cite:${HASH}:b-aaaaaaaaaa] <!-- pr:{"id":"x2","c":"yellow"} -->\n`
    expect(() => core.updateBlock(bad, 'x1', { note: 'n' })).toThrow(/covers 2 annotation blocks/)
    expect(() => core.deleteBlock(bad, 'x1')).toThrow(/File left untouched/)
  })

  it('missing ids: update throws, delete reports null', () => {
    expect(() => core.updateBlock(HAND_EDITED, 'nope', { note: 'x' })).toThrow(/not found/)
    expect(core.deleteBlock(HAND_EDITED, 'nope')).toBeNull()
  })
})

describe('sections', () => {
  it('appends under an existing heading and creates a missing one', () => {
    let c = fileWith(block({ id: 'a1' }))
    c = core.insertBlock(c, block({ id: 'a2' }), { section: 'Chapter 1' })
    c = core.insertBlock(c, block({ id: 'a3' }), { section: 'Chapter 2' })
    c = core.insertBlock(c, block({ id: 'a4' }), { section: 'Chapter 1' })
    const got = core.parseSidecar(c).annotations.map((a) => `${a.id}:${a.section}`)
    expect(got).toEqual(['a1:', 'a2:Chapter 1', 'a4:Chapter 1', 'a3:Chapter 2'])
  })
})

describe('app writer and CLI share one format', () => {
  const cli = path.join(__dirname, 'proread.cjs')
  const run = (args: string[], stdin?: string) => execFileSync(process.execPath, [cli, ...args], { input: stdin ?? '', encoding: 'utf-8' })
  function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-'))
    const doc = path.join(dir, 'Book One.epub')
    fs.writeFileSync(doc, 'not really an epub, only hashed')
    return { doc, side: `${doc}.md` }
  }

  it('an annotation added by the CLI reads identically in the app, and vice versa', () => {
    const { doc, side } = setup()
    const added = JSON.parse(run(['notes', 'add', '--file', doc, '--block', 'b-0123456789'], JSON.stringify({ quote: 'From the CLI', note: 'cli note', tags: ['a'], section: 'Chapter 1' })))
    const app = addAnnotation({ docPath: doc, blockId: 'b-aaaaaaaaaa', quote: 'From the app', tags: ['b'], section: 'Chapter 1' })
    const viaApp = core.parseSidecar(fs.readFileSync(side, 'utf-8')).annotations
    const viaCli = JSON.parse(run(['notes', 'list', '--file', doc, '--json'])).annotations
    expect(viaCli).toEqual(JSON.parse(JSON.stringify(viaApp)))
    expect(viaApp.map((a) => a.id)).toEqual([added.id, app.id])
    expect(added.cite).toBe(`[cite:${viaApp[0].cite!.hash}:b-0123456789]`)
  })

  it('the app edits a CLI annotation and the CLI deletes an app annotation', () => {
    const { doc, side } = setup()
    const cliId = JSON.parse(run(['notes', 'add', '--file', doc, '--block', 'b-0123456789', '--quote', 'cli quote'])).id
    const appId = addAnnotation({ docPath: doc, blockId: 'b-aaaaaaaaaa', quote: 'app quote' }).id
    updateAnnotation(doc, cliId, { note: 'edited by app', color: 'pink' })
    run(['notes', 'delete', '--file', doc, '--id', appId])
    const left = core.parseSidecar(fs.readFileSync(side, 'utf-8')).annotations
    expect(left).toHaveLength(1)
    expect(left[0]).toMatchObject({ id: cliId, note: 'edited by app', color: 'pink', quote: 'cli quote' })
    deleteAnnotation(doc, cliId)
    expect(core.parseSidecar(fs.readFileSync(side, 'utf-8')).annotations).toEqual([])
  })

  it('the CLI rejects an unknown colour and a missing id cleanly', () => {
    const { doc } = setup()
    expect(() => run(['notes', 'add', '--file', doc, '--block', 'b-0123456789', '--quote', 'q', '--color', 'mauve'])).toThrow(/color must be one of/)
    run(['notes', 'add', '--file', doc, '--block', 'b-0123456789', '--quote', 'q'])
    expect(() => run(['notes', 'delete', '--file', doc, '--id', 'zzzzzz'])).toThrow(/not found/)
  })
})
