// E2E: citations into an EPUB shown by the reader frame (epub.engine = foliate).
//
// A `[cite:HASH:BLOCK]` link — by content id (`b-…`) or by the legacy div id —
// opens the book at the cited passage and flashes it; clicking again flashes
// again; a citation whose text is not in the book opens its chapter and says
// so. Also checks that agents are now told to cite EPUB blocks by `b-…` id.
//
// Run after `npx electron-vite build`:  node e2e/epub-foliate-citations.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { _electron: electron } = require('playwright')
const { readerFrame, waitForSection, visibleText, userDataWithFoliate, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')
const SYN = path.join(__dirname, 'fixtures', 'epub-corpus', 'synthetic')

async function launch(rootDir, userData) {
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1400, height: 900 })
  return { app, page }
}

async function waitForIndex(rootDir, timeout = 120000) {
  const idx = path.join(rootDir, '.proread', 'indexes')
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (fs.existsSync(idx)) {
      const hash = fs.readdirSync(idx).find((h) => fs.existsSync(path.join(idx, h, 'blocks.json')) && fs.existsSync(path.join(idx, h, 'searchable_index.txt')))
      if (hash) return { hash, dir: path.join(idx, hash) }
    }
    await sleep(250)
  }
  throw new Error('the book was not indexed in time')
}

const ready = (page) => page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ state: 'visible', timeout: 30000 })
const waitTitle = (page, re, timeout = 10000) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('[data-testid="epub-chapter-title"]')?.textContent || ''), re.source, { timeout })

/** The passage currently outlined by a citation flash (text under the outline), or null. */
async function flashed(page) {
  const reader = readerFrame(page)
  if (!reader) return null
  return reader.evaluate(() => {
    const view = document.querySelector('body > foliate-view')
    for (const c of view.renderer.getContents()) {
      const svg = c.overlayer && c.overlayer.element
      if (!svg) continue
      for (const g of svg.children) {
        if (g.getAttribute('fill') !== 'none') continue // highlights are filled; the flash is an outline
        const rects = [...g.querySelectorAll('rect')].map((r) => ({ x: +r.getAttribute('x'), y: +r.getAttribute('y'), w: +r.getAttribute('width'), h: +r.getAttribute('height') }))
        if (!rects.length) continue
        const a = c.doc.caretRangeFromPoint(rects[0].x + 2, rects[0].y + rects[0].h / 2)
        const last = rects[rects.length - 1]
        const b = c.doc.caretRangeFromPoint(last.x + last.w - 2, last.y + last.h / 2)
        if (!a || !b) return { index: c.index, text: '' }
        const r = c.doc.createRange()
        r.setStart(a.startContainer, a.startOffset); r.setEnd(b.startContainer, b.startOffset)
        // Is the outlined passage on screen?
        const frame = c.doc.defaultView.frameElement.getBoundingClientRect()
        const top = frame.top + rects[0].y
        return { index: c.index, text: r.toString().replace(/\s+/g, ' ').trim(), onScreen: top >= 0 && top < window.innerHeight }
      }
    }
    return null
  }).catch(() => null)
}

async function waitFlash(page, re, what, timeout = 8000) {
  const t0 = Date.now()
  let last = null
  while (Date.now() - t0 < timeout) {
    last = await flashed(page)
    if (last && re.test(last.text)) return last
    await sleep(80)
  }
  throw new Error(`${what}; last flash: ${JSON.stringify(last)}`)
}
async function waitNoFlash(page, timeout = 6000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) { if (!(await flashed(page))) return; await sleep(100) }
  throw new Error('the flash never cleared')
}

async function openNote(page) {
  await page.getByText('notes.md', { exact: true }).first().click()
  const preview = page.getByText('Preview', { exact: true }).first()
  if (await preview.count()) { try { await preview.click({ timeout: 2000 }) } catch { /* already in preview */ } }
  await page.getByTestId('twr-citation-button').first().waitFor({ state: 'visible', timeout: 20000 })
}

async function main() {
  const core = await import(pathToFileURL(path.join(APP, 'resources', 'sidecar-core.mjs')).href)
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-foliate-cite-'))
  const book = path.join(rootDir, 'rich-book.epub')
  fs.copyFileSync(path.join(SYN, 'rich-book.epub'), book)
  const userData = userDataWithFoliate()

  // ---- Phase 1: index, then build citations from the real ids ---------------
  let { app, page } = await launch(rootDir, userData)
  let index
  try {
    await page.getByText('rich-book.epub', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })
    index = await waitForIndex(rootDir)
    // The instruction files are written shortly after indexing settles.
    const t0 = Date.now()
    while (Date.now() - t0 < 30000 && !fs.existsSync(path.join(rootDir, 'CLAUDE.md'))) await sleep(250)
    await sleep(1000)
  } finally {
    await shutdown(app)
  }
  const blocksPath = path.join(index.dir, 'blocks.json')
  const blocks = JSON.parse(fs.readFileSync(blocksPath, 'utf-8'))
  const meta = JSON.parse(fs.readFileSync(path.join(index.dir, 'metadata.json'), 'utf-8'))
  const chunkOf = (re) => meta.chunks.find((c) => re.test(c.original_source)).filename

  // 0. What agents are told, and what they will find when they grep.
  const searchable = fs.readFileSync(path.join(index.dir, 'searchable_index.txt'), 'utf-8')
  assert.match(searchable, /^block_id:b-[0-9a-f]+ div_id:\S+ chapter:\d+ chunk_file:\S+$/m, 'the index text names each EPUB block by its unique id')
  const instructions = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'].map((f) => path.join(rootDir, f)).filter((f) => fs.existsSync(f))
  assert.ok(instructions.length > 0, 'agent instructions are generated in the library folder')
  for (const f of instructions) {
    const text = fs.readFileSync(f, 'utf-8')
    assert.match(text, /Example \(EPUB\): `\[cite:abc123:b-[0-9a-f]+\]`/, `${path.basename(f)} shows an EPUB citation by b- id`)
    assert.match(text, /In an EPUB never cite the `div_id`/, `${path.basename(f)} warns off the repeating div id`)
  }
  console.log('0. agent instructions and the index text tell agents to cite EPUB blocks by b-<hash>')

  // A b- citation into chapter 5, and a legacy div-id citation. Div ids repeat
  // in every chapter and resolve to their first occurrence (a known limit of
  // old citations), so the legacy one is taken from where it is unique.
  const ch5 = blocks.find((b) => b.chunkFile === chunkOf(/chapter-5/) && /Section two of chapter 5 records measurement 503/.test(b.text))
  assert.ok(ch5 && /^b-/.test(ch5.blockId), 'chapter 5 block has a content id')
  const divCounts = new Map()
  for (const b of blocks) divCounts.set(b.divId, (divCounts.get(b.divId) || 0) + 1)
  const firstOf = (b) => blocks.find((x) => x.divId === b.divId) === b
  const legacy = blocks.find((b) => b.chunkFile === chunkOf(/chapter-2/) && divCounts.get(b.divId) === 1 && b.text.length > 40)
    || blocks.find((b) => firstOf(b) && /continues with remark/.test(b.text))
  assert.ok(legacy && /^zoom-/.test(legacy.divId), 'a legacy div id to cite')
  const legacyWords = legacy.text.split(/\s+/).slice(0, 6).join(' ')
  // A block the index knows but whose text is not in this copy of the book.
  const ghost = blocks.find((b) => b.chunkFile === chunkOf(/chapter-4/) && /Section two of chapter 4/.test(b.text))
  ghost.text = 'This passage was indexed from another edition and does not appear anywhere in this copy of the book.'
  fs.writeFileSync(blocksPath, JSON.stringify(blocks))

  fs.writeFileSync(path.join(rootDir, 'notes.md'), [
    '# Citations into the book',
    `By content id [cite:${index.hash}:${ch5.blockId}]`,
    `By legacy div id [cite:${index.hash}:${legacy.divId}]`,
    `Text that is gone [cite:${index.hash}:${ghost.blockId}]`,
  ].join('\n\n'))
  // A highlight whose note-pane jump button cites the chapter 5 block.
  fs.writeFileSync(book + '.md', core.insertBlock('', core.renderAnnotation({
    id: 'cite01', color: 'yellow', quote: 'Section two of chapter 5 records measurement 503.', cite: { hash: index.hash, blockId: ch5.blockId },
  }), { sourceBasename: 'rich-book.epub', hash: index.hash }))

  // ---- Phase 2: click them --------------------------------------------------
  ;({ app, page } = await launch(rootDir, userData))
  try {
    // 1. b-<id> into chapter 5, from a note, with the book not open (AE4).
    await openNote(page)
    const cites = page.getByTestId('twr-citation-button')
    assert.equal(await cites.count(), 3)
    await cites.nth(0).click()
    await ready(page)
    const f1 = await waitFlash(page, /records measurement 503/, 'the b- citation did not flash its passage', 15000)
    assert.ok(f1.onScreen, 'the cited passage is on screen')
    await waitTitle(page, /Chapter 5|5\.2 Detail/)
    assert.equal(await page.locator('.epub-content').count(), 0, 'shown by the reader frame, not the classic viewer')
    console.log('1. a b-<id> citation opens the book at chapter 5 and flashes the passage')

    // 2. Back returns to the note; the legacy div-id citation lands too.
    await page.getByTitle('Go back').first().click()
    await page.getByTestId('twr-citation-button').first().waitFor({ state: 'visible', timeout: 10000 })
    await page.getByTestId('twr-citation-button').nth(1).click()
    await ready(page)
    const f2 = await waitFlash(page, new RegExp(legacyWords.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 30)), 'the div-id citation did not flash its passage', 15000)
    assert.ok(f2.onScreen)
    console.log(`2. Back returns to the note; a legacy ${legacy.divId} citation opens and flashes its passage`)

    // 3. Text that is not in the book: its chapter opens, and the app says so.
    await page.getByTitle('Go back').first().click()
    await page.getByTestId('twr-citation-button').first().waitFor({ state: 'visible', timeout: 10000 })
    await page.getByTestId('twr-citation-button').nth(2).click()
    await ready(page)
    await page.getByText('Passage not found', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })
    await waitForSection(page, (t) => /Chapter 4: Ledger/.test(t))
    await waitTitle(page, /Chapter 4|Part Two/)
    assert.equal(await flashed(page), null, 'nothing is flashed when the passage is not there')
    console.log('3. a citation whose text is gone opens its chapter and shows "Passage not found"')

    // 4. The same citation twice, with the book already open: flashes each time.
    // A library search hit deep-links through the same citation path, and the
    // results stay beside the book, so the same hit can be clicked again.
    await page.getByText('rich-book.epub', { exact: true }).first().focus().catch(() => {})
    await page.keyboard.press('Meta+Shift+f')
    const box = page.getByPlaceholder(/Search in files/)
    await box.waitFor({ state: 'visible', timeout: 10000 })
    await box.fill('"records measurement 503"')
    const hit = page.locator('button', { hasText: /records measurement 503/ }).last()
    await hit.waitFor({ state: 'visible', timeout: 20000 })
    await hit.click()
    await waitFlash(page, /records measurement 503/, 'the search hit did not flash its passage', 15000)
    await waitTitle(page, /Chapter 5|5\.2 Detail/)
    await waitNoFlash(page)
    await hit.click()
    const again = await waitFlash(page, /records measurement 503/, 'clicking the same citation again did not flash again')
    assert.ok(again.onScreen)
    assert.match(await visibleText(page), /chapter 5|Chapter 5|5\.2|503/i)
    console.log('4. clicking the same citation twice flashes the passage twice')

    console.log('\nPASS epub-foliate-citations')
  } catch (err) {
    console.error(err)
    process.exitCode = 1
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
