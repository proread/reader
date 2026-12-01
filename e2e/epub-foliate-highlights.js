// E2E: highlights and notes in the reader frame.
//
// Select → Highlight writes the sidecar with the quote and where it sits in
// the book; it is drawn over the same words, survives a restart, opens its
// note when clicked, and repaints when an agent adds one from the CLI. Legacy
// highlights (no locator) are placed by their quote; one whose text isn't in
// the book is listed, not dropped, and the sidecar is not rewritten.
//
// Run after `npx electron-vite build`:  node e2e/epub-foliate-highlights.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const { _electron: electron } = require('playwright')
const { readerFrame, waitForSection, freshUserData, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')
const SYN = path.join(__dirname, 'fixtures', 'epub-corpus', 'synthetic')
const CLI = path.join(APP, 'resources', 'proread.cjs')

async function launch(rootDir, userData) {
  const app = await electron.launch({
    cwd: APP,
    args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1400, height: 900 })
  return { app, page }
}

async function openBook(page, name = 'rich-book.epub') {
  await page.getByText(name, { exact: true }).first().click()
  await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ state: 'visible', timeout: 30000 })
}

async function waitForIndex(rootDir, timeout = 120000) {
  const idx = path.join(rootDir, '.proread', 'indexes')
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (fs.existsSync(idx)) {
      const hash = fs.readdirSync(idx).find((h) => fs.existsSync(path.join(idx, h, 'blocks.json')))
      if (hash) return { hash, dir: path.join(idx, hash) }
    }
    await sleep(250)
  }
  throw new Error('the book was not indexed in time')
}

const goHref = (page, href) => readerFrame(page).evaluate((h) => document.querySelector('body > foliate-view').goTo(h), href)

/**
 * Select text in a section document the way a reader's drag would end: a
 * live selection, then the pointer released. `start`/`end` are substrings of
 * (possibly different) text nodes; `nth` picks which matching start node.
 */
async function select(frame, start, end = start, nth = 0) {
  const text = await frame.evaluate(({ start, end, nth }) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const nodes = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n)
    const starts = nodes.filter((n) => n.data.includes(start))
    const a = starts[nth]
    if (!a) return null
    const from = nodes.indexOf(a)
    const b = nodes.slice(from).find((n) => n.data.includes(end))
    if (!b) return null
    const sel = document.getSelection()
    sel.removeAllRanges()
    const range = document.createRange()
    range.setStart(a, a.data.indexOf(start))
    range.setEnd(b, b.data.indexOf(end) + end.length)
    sel.addRange(range)
    a.parentElement.scrollIntoView({ block: 'center' })
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    return sel.toString()
  }, { start, end, nth })
  assert.ok(text, `could not select ${JSON.stringify(start)}`)
  return text
}

/**
 * What is drawn over the book right now: for every highlight on screen, its
 * colour and the text under its first rect — read from the overlay geometry,
 * not from what we asked for.
 */
async function painted(page) {
  return readerFrame(page).evaluate(() => {
    const view = document.querySelector('body > foliate-view')
    const out = []
    for (const c of view.renderer.getContents()) {
      const svg = c.overlayer && c.overlayer.element
      if (!svg) continue
      for (const g of svg.children) {
        const rects = [...g.querySelectorAll('rect')].map((r) => ({ x: +r.getAttribute('x'), y: +r.getAttribute('y'), w: +r.getAttribute('width'), h: +r.getAttribute('height') }))
        if (!rects.length) continue
        // The words under the drawn rects, found by hit-testing the document.
        const first = rects[0]
        const last = rects[rects.length - 1]
        const a = c.doc.caretRangeFromPoint(first.x + 1, first.y + first.h / 2)
        const b = c.doc.caretRangeFromPoint(last.x + last.w - 1, last.y + last.h / 2)
        let text = ''
        if (a && b) {
          const r = c.doc.createRange()
          r.setStart(a.startContainer, a.startOffset)
          r.setEnd(b.startContainer, b.startOffset)
          text = r.toString().replace(/\s+/g, ' ').trim()
        }
        out.push({ index: c.index, fill: g.getAttribute('fill'), text, top: first.y, rects: rects.length })
      }
    }
    return out
  })
}

async function waitPainted(page, test, what, timeout = 10000) {
  const t0 = Date.now()
  let last = []
  while (Date.now() - t0 < timeout) {
    last = await painted(page).catch(() => [])
    if (test(last)) return last
    await sleep(150)
  }
  throw new Error(`${what}; painted: ${JSON.stringify(last)}`)
}

const loose = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
/** caretRangeFromPoint lands within a character of the edge; compare loosely. */
const covers = (paintedText, quote) => {
  const p = loose(paintedText)
  const q = loose(quote)
  return p.length >= q.length - 2 && (q.includes(p) || p.includes(q.slice(1, -1)))
}

async function main() {
  const core = await import(pathToFileURL(path.join(APP, 'resources', 'sidecar-core.mjs')).href)
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-foliate-highlights-'))
  const book = path.join(rootDir, 'rich-book.epub')
  const sidecar = book + '.md'
  fs.copyFileSync(path.join(SYN, 'rich-book.epub'), book)
  const userData = freshUserData()

  let { app, page } = await launch(rootDir, userData)
  try {
    await page.getByText('rich-book.epub', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })
    const index = await waitForIndex(rootDir)
    await openBook(page)
    const ch1 = await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))

    // ---- 1. Select → Highlight: saved with quote + position, drawn in place --
    const q1 = await select(ch1, 'deliberately long enough that a highlight test')
    await page.locator('#selection-ask-menu').waitFor({ state: 'visible', timeout: 5000 })
    const labels = await page.locator('#selection-ask-menu button span').allInnerTexts()
    assert.deepEqual(labels, ['Ask', 'Quick Explain', 'Highlight', 'Note'], 'the same toolbar as every other document')
    await page.locator('#selection-ask-menu').getByText('Highlight', { exact: true }).click()
    await waitPainted(page, (p) => p.length === 1, 'the new highlight is not drawn')
    let parsed = core.parseSidecar(fs.readFileSync(sidecar, 'utf-8'))
    assert.equal(parsed.annotations.length, 1)
    const a1 = parsed.annotations[0]
    assert.equal(a1.quote, q1)
    assert.equal(a1.cite.hash, index.hash)
    assert.match(a1.cite.blockId, /^(b-|epub-block-|zoom-)/, 'an indexed book gets a resolvable block citation')
    assert.match(a1.locator.href, /chapter-1\.xhtml$/, 'the chapter is recorded')
    assert.match(a1.locator.cfi, /^epubcfi\(/, 'a CFI is cached')
    assert.ok(a1.locator.prefix || a1.locator.suffix, 'surrounding text is recorded')
    let p = await painted(page)
    assert.ok(covers(p[0].text, q1), `drawn over the selected words, got ${JSON.stringify(p[0].text)}`)
    assert.equal(await page.locator('#selection-ask-menu').count(), 0, 'the toolbar closes')
    assert.equal(await ch1.evaluate(() => document.getSelection().isCollapsed), true, 'the selection is cleared')
    console.log('1. select → Highlight saves quote, block citation, href and CFI; drawn over the words')

    // ---- 2. Across inline markup, with the keyboard (H) ----------------------
    const q2 = await select(ch1, 'continues with ', 'detail 102')
    assert.match(q2, /emphasised/)
    await page.locator('#selection-ask-menu').waitFor({ state: 'visible' })
    await ch1.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true })))
    await waitPainted(page, (x) => x.length === 2, 'the keyboard highlight is not drawn')
    parsed = core.parseSidecar(fs.readFileSync(sidecar, 'utf-8'))
    assert.equal(parsed.annotations.length, 2)
    assert.ok(parsed.annotations.some((a) => a.quote === q2), 'a selection across <em> is saved whole')
    console.log('2. a selection across inline markup highlights with H from inside the book')

    // ---- 3. A phrase that repeats: the selected occurrence, not the first ----
    const q3 = await select(ch1, 'continues with remark', 'continues with remark', 6)
    await page.locator('#selection-ask-menu').waitFor({ state: 'visible' })
    const expectedTop = await ch1.evaluate(() => document.getSelection().getRangeAt(0).getBoundingClientRect().top)
    await page.locator('#selection-ask-menu').getByText('Highlight', { exact: true }).click()
    p = await waitPainted(page, (x) => x.length === 3, 'the repeated-phrase highlight is not drawn')
    const rep = p.find((x) => loose(x.text).includes('continueswithremar'))
    assert.ok(rep, 'the repeated phrase is drawn')
    assert.ok(Math.abs(rep.top - expectedTop) < 3, `drawn on the 7th occurrence (top ${expectedTop}), not the first (got ${rep.top})`)
    console.log('3. a repeated phrase is highlighted at the occurrence that was selected')

    // ---- 4. Note: N opens the note editor; clicking the highlight reopens it -
    await select(ch1, 'Quoted material for chapter 1')
    await page.locator('#selection-ask-menu').waitFor({ state: 'visible' })
    await page.locator('#selection-ask-menu').getByText('Note', { exact: true }).click()
    const noteBox = page.getByTestId('annotation-note')
    await noteBox.waitFor({ state: 'visible', timeout: 5000 })
    assert.equal(await noteBox.evaluate((el) => el === document.activeElement), true, 'the note field has focus, ready to type')
    await noteBox.fill('A note written from the reader frame.')
    // A click in the book closes the editor and saves, like any outside click.
    await ch1.getByText('Chapter 1: Harbour').first().click()
    await noteBox.waitFor({ state: 'detached', timeout: 5000 })
    const t0 = Date.now()
    while (Date.now() - t0 < 5000 && !/A note written from the reader frame/.test(fs.readFileSync(sidecar, 'utf-8'))) await sleep(150)
    assert.match(fs.readFileSync(sidecar, 'utf-8'), /A note written from the reader frame/, 'the note is saved to the sidecar')
    await waitPainted(page, (x) => x.length === 4, 'the noted highlight is not drawn')
    // Click on the highlighted words themselves (the paragraph runs on past them).
    const at = await ch1.evaluate(() => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const i = n.data.indexOf('Quoted material for chapter 1')
        if (i === -1) continue
        const r = document.createRange(); r.setStart(n, i + 4); r.setEnd(n, i + 12)
        const b = r.getBoundingClientRect(); const host = n.parentElement.getBoundingClientRect()
        return { x: b.left + b.width / 2 - host.left, y: b.top + b.height / 2 - host.top }
      }
      return null
    })
    await ch1.getByText('Quoted material for chapter 1').click({ position: at })
    await noteBox.waitFor({ state: 'visible', timeout: 5000 })
    assert.equal(await noteBox.inputValue(), 'A note written from the reader frame.', 'clicking a highlight opens its note')
    await page.keyboard.press('Escape')
    await noteBox.waitFor({ state: 'detached', timeout: 5000 })
    console.log('4. Note opens the editor; clicking the highlight reopens its note')

    // ---- 5. An agent adds a highlight from the CLI: drawn without a reload ---
    const cliQuote = 'Section two of chapter 1 records measurement 103.'
    execFileSync(process.execPath, [CLI, 'notes', 'add', '--file', book, '--block', 'quote', '--quote', cliQuote, '--note', 'from the agent', '--color', 'green'], { stdio: 'pipe' })
    p = await waitPainted(page, (x) => x.length === 5, 'the CLI highlight is not drawn')
    const fromCli = p.find((x) => loose(x.text).includes(loose('records measurement 10')))
    assert.ok(fromCli, 'the agent highlight is drawn at its words')
    assert.notEqual(fromCli.fill, p[0].fill, 'in its own colour')
    console.log('5. `proread notes add` while the book is open is drawn without a reload')

    // ---- 6. Restart: every highlight is back on the same words ---------------
    await shutdown(app)
    ;({ app, page } = await launch(rootDir, userData))
    await openBook(page)
    await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))
    p = await waitPainted(page, (x) => x.length === 5, 'highlights are not restored after a restart')
    assert.ok(p.some((x) => covers(x.text, q1)), 'the first highlight is on the same words')
    assert.ok(p.some((x) => loose(x.text).includes('emphasised')), 'the cross-markup highlight is back')
    const rep2 = p.find((x) => loose(x.text).includes('continueswithremar'))
    const firstOcc = await (await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))).evaluate(() => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      const hits = []
      for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.includes('continues with remark')) hits.push(n)
      const top = (n) => { const r = document.createRange(); const i = n.data.indexOf('continues with remark'); r.setStart(n, i); r.setEnd(n, i + 5); return r.getBoundingClientRect().top }
      return { first: top(hits[0]), seventh: top(hits[6]) }
    })
    assert.ok(Math.abs(rep2.top - firstOcc.seventh) < 3 && Math.abs(rep2.top - firstOcc.first) > 20, 'the repeated phrase is still on the 7th occurrence')
    assert.equal(await page.getByTestId('unplaced-highlights').count(), 0, 'nothing is reported as not found')
    console.log('6. after a restart all five highlights are drawn on the same words')
    await shutdown(app)

    // ---- 7. AE3: ten legacy highlights — nine placed, one listed -------------
    // Written the way the old viewer wrote them: a block citation and a quote,
    // no href, no CFI, no surrounding text. Punctuation and spacing differ
    // from the book in places, as old highlights' do.
    const legacy = [
      'Chapter 1 opens with observation 101.',
      'The same sentence appears in more than one chapter of this book.',
      'Section two of chapter 2 records measurement 203.',
      'It continues with emphasised detail 302 and a cross reference.',
      'Quoted material for chapter 4,  set apart from the running text.',
      'Chapter 5, section 2, continues with remark 5204.',
      'Chapter 6 opens with observation 601',
      'A claim with a footnote.',
      'This is the endnote text for the second claim.',
    ]
    const missing = 'This passage was highlighted in an older edition and is not in this copy at all.'
    let md = ''
    const all = [...legacy.slice(0, 4), missing, ...legacy.slice(4)]
    all.forEach((quote, i) => {
      const block = core.renderAnnotation({
        id: `leg${String(i).padStart(2, '0')}`, color: i % 2 ? 'blue' : 'yellow', quote,
        cite: { hash: index.hash, blockId: `epub-block-${i * 7}` },
        note: quote === missing ? 'Keep this thought even if the text moved.' : '',
      })
      md = core.insertBlock(md, block, { sourceBasename: 'rich-book.epub', hash: index.hash })
    })
    fs.writeFileSync(sidecar, md)
    const bytesBefore = fs.readFileSync(sidecar)
    ;({ app, page } = await launch(rootDir, userData))
    await openBook(page)
    await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))
    const chip = page.getByTestId('unplaced-highlights-toggle')
    await chip.waitFor({ state: 'visible', timeout: 15000 })
    assert.equal((await chip.innerText()).trim(), '1 not found')
    await chip.click()
    const items = page.getByTestId('unplaced-highlight-item')
    assert.equal(await items.count(), 1, 'exactly one highlight is listed as not found')
    const listed = await items.first().innerText()
    assert.match(listed, /older edition/, 'the unplaced highlight shows its quote')
    assert.match(listed, /Keep this thought/, 'and its note')
    await page.keyboard.press('Escape')
    // The other nine are each drawn in their own chapter.
    const seen = new Set()
    for (const [href, re] of [
      ['OEBPS/text/chapter-1.xhtml', /Chapter 1: Harbour/], ['OEBPS/text/chapter-2.xhtml', /Chapter 2: Lantern/], ['OEBPS/text/chapter-3.xhtml', /Chapter 3: Storm/],
      ['OEBPS/text/chapter-4.xhtml', /Chapter 4: Ledger/], ['OEBPS/text/chapter-5.xhtml', /Chapter 5: Signal/], ['OEBPS/text/chapter-6.xhtml', /Chapter 6: Return/], ['OEBPS/text/notes.xhtml', /endnote text/],
    ]) {
      await goHref(page, href)
      await waitForSection(page, (t) => re.test(t))
      await sleep(500)
      for (const x of await painted(page)) {
        const hit = legacy.find((q) => covers(x.text, q))
        if (hit) seen.add(hit)
      }
    }
    assert.equal(seen.size, 9, `nine legacy highlights are drawn; missing: ${JSON.stringify(legacy.filter((q) => !seen.has(q)))}`)
    assert.ok(bytesBefore.equals(fs.readFileSync(sidecar)), 'placing highlights never rewrites the sidecar')
    console.log('7. AE3: nine of ten legacy highlights drawn, one listed with its note, sidecar byte-identical')
    await shutdown(app)

    // ---- 8. Not indexed yet: saved by quote alone, still drawn ---------------
    fs.rmSync(sidecar)
    fs.rmSync(path.join(index.dir, 'blocks.json'))
    ;({ app, page } = await launch(rootDir, userData))
    await openBook(page)
    // The book reopens where it was left (the endnotes): go to chapter 1.
    await page.getByTestId('epub-toc-toggle').click()
    await page.getByTestId('epub-toc-item').filter({ hasText: 'Chapter 1: Harbour' }).first().click()
    await page.getByTestId('epub-toc-toggle').click()
    const again = await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))
    const q8 = await select(again, 'Chapter 1 opens with observation 101.')
    await page.locator('#selection-ask-menu').waitFor({ state: 'visible' })
    await page.locator('#selection-ask-menu').getByText('Highlight', { exact: true }).click()
    await waitPainted(page, (x) => x.length === 1, 'the pre-index highlight is not drawn')
    const raw = fs.readFileSync(sidecar, 'utf-8')
    assert.ok(raw.includes(`[cite:${index.hash}:quote]`), 'saved with the quote-only citation')
    const viaCli = JSON.parse(execFileSync(process.execPath, [CLI, 'notes', 'list', '--file', book, '--json'], { encoding: 'utf-8' }))
    const listedByCli = Array.isArray(viaCli) ? viaCli : viaCli.annotations
    assert.equal(listedByCli.length, 1, 'the CLI reads the quote-only highlight')
    assert.equal(listedByCli[0].quote, q8)
    console.log('8. a highlight made before indexing is saved as [cite:HASH:quote], drawn, and read by the CLI')

    console.log('\nPASS epub-foliate-highlights')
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
