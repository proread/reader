// E2E: keyboard reading in the reader frame.
//
// j / k move a block cursor over the book's own paragraphs (Shift extends),
// across chapter boundaries; a asks about the window with a citation, c
// copies it, h highlights it, s snips it; changing text size keeps the cursor
// on the same block; Esc leaves.
//
// Like e2e/reading-mode.js this uses the system clipboard (c and s).
//
// Run after `npx electron-vite build`:  node e2e/epub-foliate-reading-mode.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { _electron: electron } = require('playwright')
const { readerFrame, waitForSection, freshUserData, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')
const SYN = path.join(__dirname, 'fixtures', 'epub-corpus', 'synthetic')
const CURSOR_TINT = /^rgba\(26, 86, 196, 0\.13\)$|^rgba\(138, 180, 248, 0\.2\d?\)$/

async function waitFor(fn, what, timeout = 10000) {
  const t0 = Date.now()
  let last
  while (Date.now() - t0 < timeout) {
    try { last = await fn(); if (last) return last } catch (e) { last = e.message }
    await sleep(120)
  }
  throw new Error(`timed out: ${what} (last: ${JSON.stringify(last)})`)
}

async function waitForIndex(rootDir, timeout = 120000) {
  const idx = path.join(rootDir, '.proread', 'indexes')
  return waitFor(() => {
    if (!fs.existsSync(idx)) return null
    const hash = fs.readdirSync(idx).find((h) => fs.existsSync(path.join(idx, h, 'blocks.json')))
    return hash || null
  }, 'book indexed', timeout)
}

/** The blocks under the keyboard cursor right now: their text, read back from the tint's geometry. */
async function cursorBlocks(page) {
  const reader = readerFrame(page)
  if (!reader) return []
  return reader.evaluate((tintSource) => {
    const tint = new RegExp(tintSource)
    const view = document.querySelector('body > foliate-view')
    const out = []
    for (const c of view.renderer.getContents()) {
      const svg = c.overlayer && c.overlayer.element
      if (!svg) continue
      for (const g of svg.children) {
        if (!tint.test(g.getAttribute('fill') || '')) continue
        const rects = [...g.querySelectorAll('rect')].map((r) => ({ x: +r.getAttribute('x'), y: +r.getAttribute('y'), w: +r.getAttribute('width'), h: +r.getAttribute('height') }))
        if (!rects.length) continue
        const first = rects[0]
        const at = c.doc.caretRangeFromPoint(first.x + 2, first.y + first.h / 2)
        const el = at && (at.startContainer.nodeType === 1 ? at.startContainer : at.startContainer.parentElement)
        const block = el && el.closest('p, h1, h2, h3, li, blockquote, figcaption')
        const frame = c.doc.defaultView.frameElement.getBoundingClientRect()
        out.push({ index: c.index, text: block ? block.textContent.replace(/\s+/g, ' ').trim() : '', top: frame.top + first.y })
      }
    }
    return out
  }, CURSOR_TINT.source).catch(() => [])
}

const key = (page, k, shift = false) => page.keyboard.press(shift ? `Shift+${k.toUpperCase()}` : k)

async function main() {
  const core = await import(pathToFileURL(path.join(APP, 'resources', 'sidecar-core.mjs')).href)
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-foliate-readmode-'))
  const book = path.join(rootDir, 'rich-book.epub')
  fs.copyFileSync(path.join(SYN, 'rich-book.epub'), book)
  const userData = freshUserData()

  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1400, height: 900 })
    const clipboard = () => app.evaluate(({ clipboard }) => clipboard.readText())
    await page.getByText('rich-book.epub', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })
    const hash = await waitForIndex(rootDir)
    // Ask only types into an agent, never a plain shell. `cat` stands in for
    // one: whatever the app sends is echoed on screen, never run.
    await page.locator('[data-terminal-panel] .xterm').first().click()
    await sleep(1500)
    await page.keyboard.type('cat')
    await page.keyboard.press('Enter')
    await sleep(500)
    await page.getByText('rich-book.epub', { exact: true }).first().click()
    await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ state: 'visible', timeout: 30000 })
    const ch1 = await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))

    // ---- 1. The signifier is there; j starts the cursor at the top ----------
    await page.getByTestId('reading-hint').waitFor({ state: 'visible', timeout: 5000 })
    // Focus goes into the book the way it does when a reader clicks the page.
    await ch1.locator('h1').click()
    await key(page, 'j')
    let cur = await waitFor(async () => { const c = await cursorBlocks(page); return c.length === 1 ? c : null }, 'cursor started')
    assert.equal(cur[0].text, 'Chapter 1: Harbour', 'starts on the first block on screen')
    await page.getByTestId('reading-bar').waitFor({ state: 'visible', timeout: 5000 })
    console.log('1. j starts the block cursor on the first visible block; the key legend appears')

    // ---- 2. j / k move by block; J extends the window; c copies it ----------
    await key(page, 'j')
    await waitFor(async () => (await cursorBlocks(page))[0]?.text === '1.1 Opening', 'j moved to the next block')
    await key(page, 'j')
    cur = await waitFor(async () => { const c = await cursorBlocks(page); return /^Paragraph 1\. Chapter 1 opens/.test(c[0]?.text || '') ? c : null }, 'j moved to the first paragraph')
    await key(page, 'k')
    await waitFor(async () => (await cursorBlocks(page))[0]?.text === '1.1 Opening', 'k moved back')
    await key(page, 'j')
    await key(page, 'j', true)
    cur = await waitFor(async () => { const c = await cursorBlocks(page); return c.length === 2 ? c : null }, 'J extended the window to two blocks')
    assert.match(cur[0].text, /^Paragraph 1\. Chapter 1 opens/)
    assert.match(cur[1].text, /^The same sentence appears/)
    await key(page, 'c')
    await waitFor(async () => /Chapter 1 opens with observation 101[\s\S]*\n\n[\s\S]*The same sentence appears in more than one chapter/.test(await clipboard()), 'copied both blocks, as paragraphs')
    console.log('2. j/k move block by block; J extends the window; c copies both paragraphs')

    // ---- 3. a: Ask, with a citation for each block --------------------------
    await key(page, 'a')
    const term = await waitFor(async () => {
      const text = (await page.locator('.xterm-rows').first().innerText().catch(() => '')).replace(/\s+/g, ' ')
      return /I'm reading "rich-book\.epub"/.test(text) ? text : null
    }, 'Ask prefix typed into the terminal', 15000)
    // The terminal wraps long lines, so compare with whitespace removed.
    const typed = term.replace(/\s+/g, '')
    const cites = [...new Set(typed.match(new RegExp(`\\[cite:${hash}:b-[0-9a-f]+\\]`, 'g')) || [])]
    assert.ok(cites.length >= 1, `the prefix cites the passage by content id, got ${JSON.stringify(cites)}`)
    assert.ok(typed.includes('Chapter1openswithobservation101'), 'the first block is in the prefix')
    assert.ok(typed.includes('Thesamesentenceappearsinmorethanonechapter'), 'and so is the second')
    console.log('3. a puts the window\'s text in the terminal with a [cite:…:b-…] citation')

    // ---- 4. h: the window becomes one highlight ------------------------------
    // Ask moved focus to the terminal; put it back on the book (not by
    // clicking a block, which would move the cursor there).
    await page.getByTestId('epub-reader-frame').focus()
    await key(page, 'h')
    const saved = await waitFor(() => {
      if (!fs.existsSync(book + '.md')) return null
      const anns = core.parseSidecar(fs.readFileSync(book + '.md', 'utf-8')).annotations
      return anns.length === 1 ? anns[0] : null
    }, 'highlight saved')
    assert.match(saved.quote, /Chapter 1 opens with observation 101[\s\S]*The same sentence appears in more than one chapter/)
    assert.match(saved.locator.href, /chapter-1\.xhtml$/)
    assert.match(saved.cite.blockId, /^b-/)
    console.log('4. h saves the two-block window as one highlight with its position')

    // ---- 5. Text size changes keep the cursor on the same blocks -------------
    const before = await cursorBlocks(page)
    await page.getByTestId('epub-font-larger').click()
    await page.getByTestId('epub-font-larger').click()
    await sleep(900)
    const after = await waitFor(async () => { const c = await cursorBlocks(page); return c.length === 2 ? c : null }, 'cursor still drawn after resize')
    assert.deepEqual(after.map((b) => b.text), before.map((b) => b.text), 'the cursor covers the same blocks at the new size')
    await page.getByTestId('epub-font-smaller').click()
    await page.getByTestId('epub-font-smaller').click()
    await sleep(600)
    console.log('5. changing text size keeps the cursor on the same blocks')

    // ---- 6. s: snip the window (no tint in the picture) ----------------------
    await page.getByTestId('epub-reader-frame').focus()
    await key(page, 's')
    const snips = path.join(rootDir, '.proread', 'snips')
    await waitFor(() => fs.existsSync(snips) && fs.readdirSync(snips).some((f) => f.endsWith('.png')), 'snip saved', 15000)
    const png = fs.readdirSync(snips).find((f) => f.endsWith('.png'))
    assert.ok(fs.statSync(path.join(snips, png)).size > 500, 'snip image is not empty')
    assert.ok(await app.evaluate(({ clipboard }) => !clipboard.readImage().isEmpty()), 'snip is on the clipboard')
    await waitFor(async () => (await cursorBlocks(page)).length === 2, 'the tint comes back after the snip')
    console.log('6. s snips the window to .proread/snips and the clipboard')

    // ---- 7. Across the chapter boundary, both ways ---------------------------
    // With the cursor active a click on a block moves it there: the last
    // paragraph of chapter 1.
    await page.getByTestId('epub-reader-frame').focus()
    const lastPara = ch1.locator('p').last()
    await lastPara.scrollIntoViewIfNeeded()
    await lastPara.click({ position: { x: 40, y: 8 } })
    const lastText = (await lastPara.innerText()).replace(/\s+/g, ' ').trim()
    await waitFor(async () => { const c = await cursorBlocks(page); return c.length === 1 && c[0].text === lastText }, 'click moved the cursor to the last block')
    await key(page, 'j')
    await waitForSection(page, (t) => /Chapter 2: Lantern/.test(t))
    cur = await waitFor(async () => { const c = await cursorBlocks(page); return c.length === 1 && c[0].text === 'Chapter 2: Lantern' ? c : null }, 'j carried the cursor into chapter 2')
    await page.waitForFunction(() => /Chapter 2/.test(document.querySelector('[data-testid="epub-chapter-title"]')?.textContent || ''), null, { timeout: 10000 })
    await key(page, 'k')
    await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))
    await waitFor(async () => { const c = await cursorBlocks(page); return c.length === 1 && c[0].text === lastText }, 'k carried the cursor back to the end of chapter 1')
    assert.equal(await page.getByTitle('Go back').count(), 0, 'crossing a chapter with the cursor is not a history jump')
    console.log('7. j at the end of a chapter continues in the next; k comes back; no history entries')

    // ---- 7b. Turn the page away from the cursor: the cursor follows the page --
    await page.getByTestId('epub-reader-frame').focus()
    const leftBehind = (await cursorBlocks(page))[0]?.text
    for (let i = 0; i < 3; i++) { await key(page, 'ArrowLeft'); await sleep(500) }
    const onPage = async () => readerFrame(page).evaluate(() => (document.querySelector('body > foliate-view').lastLocation?.range?.toString() || '').replace(/\s+/g, ' ').trim())
    const pageNow = await onPage()
    assert.ok(!pageNow.includes(leftBehind.slice(0, 40)), 'the cursor\'s block is no longer on the page')
    await key(page, 'j')
    cur = await waitFor(async () => { const c = await cursorBlocks(page); return c.length === 1 && c[0].text !== leftBehind ? c : null }, 'j picked up on the page showing')
    assert.equal((await onPage()).slice(0, 60), pageNow.slice(0, 60), 'j did not drag the view back to the old place')
    assert.ok(pageNow.replace(/\s+/g, '').startsWith(cur[0].text.replace(/\s+/g, '').slice(0, 30)) || pageNow.includes(cur[0].text.slice(0, 40)), `the cursor is on the first block of the page (${cur[0].text.slice(0, 50)})`)
    const first = cur[0].text
    // k after paging forward: the last block on the page showing.
    await key(page, 'ArrowRight'); await sleep(500)
    await key(page, 'ArrowRight'); await sleep(500)
    const page2 = await onPage()
    await key(page, 'k')
    cur = await waitFor(async () => { const c = await cursorBlocks(page); return c.length === 1 && c[0].text !== first ? c : null }, 'k picked up on the page showing')
    assert.equal((await onPage()).slice(0, 60), page2.slice(0, 60), 'k did not drag the view back either')
    assert.ok(page2.includes(cur[0].text.slice(0, 40)), 'the cursor is on a block of the page showing')
    console.log('7b. after turning pages, j starts at the top of the page showing and k at the bottom')

    // ---- 8. Esc leaves reading mode ------------------------------------------
    await key(page, 'Escape')
    await waitFor(async () => (await cursorBlocks(page)).length === 0, 'cursor cleared')
    await page.getByTestId('reading-hint').waitFor({ state: 'visible', timeout: 5000 })
    console.log('8. Esc leaves reading mode')

    console.log('\nPASS epub-foliate-reading-mode')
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
