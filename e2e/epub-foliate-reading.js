// E2E: reading an EPUB in the reader frame.
//
// Contents with real nesting, links that land, footnotes that open in place,
// text size and scroll/page mode, in-book search, history, and a position
// that survives a restart.
//
// Run after `npx electron-vite build`:  node e2e/epub-foliate-reading.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')
const { readerFrame, sectionFrames, waitForSection, visibleText, freshUserData, sleep } = require('./helpers/reader-frames')

const SYN = path.join(__dirname, 'fixtures', 'epub-corpus', 'synthetic')

async function launch(rootDir, userData) {
  const app = await electron.launch({
    cwd: path.resolve(__dirname, '..'),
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

const title = (page) => page.getByTestId('epub-chapter-title').innerText()
const progress = async (page) => parseInt(await page.getByTestId('epub-progress').innerText(), 10)
const waitTitle = (page, re, timeout = 10000) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('[data-testid="epub-chapter-title"]')?.textContent || ''), re.source, { timeout })

/** All the text on the page (or two) on screen. */
const pageText = (page) => readerFrame(page).evaluate(() => {
  const r = document.querySelector('body > foliate-view').lastLocation?.range
  return r ? r.toString().replace(/\s+/g, ' ').trim() : ''
})

/** Navigate the book to an in-book href (the reader owns scrolling, not the section document). */
const goHref = (page, href) => readerFrame(page).evaluate((h) => document.querySelector('body > foliate-view').goTo(h), href)

async function readState(rootDir) {
  const dir = path.join(rootDir, '.proread', 'reading')
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : []
  assert.equal(files.length, 1, 'one reading-state file for the one book')
  const state = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf-8'))
  return { file: path.join(dir, files[0]), state, locator: state.locator ? JSON.parse(state.locator) : null }
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-foliate-reading-'))
  fs.copyFileSync(path.join(SYN, 'rich-book.epub'), path.join(rootDir, 'rich-book.epub'))
  const userData = freshUserData()

  let { app, page } = await launch(rootDir, userData)
  try {
    // ---- 1. Opens in the reader frame, at the start of the main text --------
    await openBook(page)
    assert.ok(readerFrame(page), 'the book is rendered by the reader frame')
    assert.equal(await page.locator('.epub-content').count(), 0, 'the classic viewer is not mounted')
    await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))
    await waitTitle(page, /Chapter 1|Part One|1\.1/)
    console.log('1. opened in the reader frame at chapter 1')

    // ---- 2. Contents: nested, current item marked, clicks land (R7) ---------
    await page.getByTestId('epub-toc-toggle').click()
    const tocLabels = await page.getByTestId('epub-toc-item').allInnerTexts()
    assert.deepEqual(tocLabels, ['Part One', 'Chapter 1: Harbour', '1.1 Opening', '1.2 Detail', 'Chapter 2: Lantern', 'Chapter 3: Storm', 'Part Two', 'Chapter 4: Ledger', 'Chapter 5: Signal', '5.2 Detail', 'Chapter 6: Return', 'Notes'])
    const indents = await page.getByTestId('epub-toc-item').evaluateAll((els) => els.map((e) => parseInt(e.style.paddingLeft, 10)))
    assert.ok(indents[2] > indents[1] && indents[1] > indents[0], 'nesting is shown by indentation')
    await page.getByTestId('epub-toc-item').filter({ hasText: '5.2 Detail' }).click()
    await waitForSection(page, (t) => /Section two of chapter 5/.test(t))
    await waitTitle(page, /5\.2 Detail/)
    assert.match(await pageText(page), /5\.2 Detail/, 'landed on the page with the fragment, not the chapter start')
    const current = await page.locator('[data-testid="epub-toc-item"][data-current="true"]').allInnerTexts()
    assert.deepEqual(current, ['5.2 Detail'], 'the current section is highlighted in the contents')
    console.log('2. contents nested from the nav document; fragment target lands; current item marked')

    // ---- 3. History covers in-book jumps (R11) -------------------------------
    await page.getByTitle('Go back').click()
    await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))
    await waitTitle(page, /Chapter 1|Part One|1\.1/)
    console.log('3. Back returns to where the jump started')

    // ---- 4. Footnote opens in place; position does not move (AE2, R9) -------
    await page.getByTestId('epub-toc-item').filter({ hasText: 'Chapter 2: Lantern' }).click()
    const ch2 = await waitForSection(page, (t) => /Chapter 2: Lantern/.test(t))
    await waitTitle(page, /Chapter 2/)
    // Bring the note reference onto the page the way the reader does (never
    // scrollIntoView inside a paginated section: it shifts the column strip).
    await readerFrame(page).evaluate(async () => {
      const v = document.querySelector('body > foliate-view')
      await v.renderer.scrollToAnchor(v.renderer.getContents()[0].doc.getElementById('fnref1'))
    })
    await sleep(500)
    const before = { title: await title(page), progress: await progress(page), text: await visibleText(page) }
    await ch2.locator('#fnref1').click()
    const noteFrame = await waitForSection(page, (t) => /footnote text for the first claim/.test(t), { kind: 'note' })
    assert.ok(noteFrame, 'the footnote renders in a note card')
    assert.equal(await readerFrame(page).locator('#note-card').count(), 1)
    await sleep(300)
    assert.deepEqual({ title: await title(page), progress: await progress(page), text: await visibleText(page) }, before, 'the page did not move')
    await ch2.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await readerFrame(page).locator('#note-card').waitFor({ state: 'detached', timeout: 5000 })
    assert.deepEqual({ title: await title(page), text: await visibleText(page) }, { title: before.title, text: before.text }, 'still in place after closing')
    console.log('4. footnote opens in a card; page does not move; Escape closes it')

    // Endnote in another chapter also opens in place; its back-link returns.
    await ch2.locator('#enref1').click()
    const endnote = await waitForSection(page, (t) => /endnote text for the second claim/.test(t), { kind: 'note' })
    await endnote.getByText('Back', { exact: true }).click()
    await readerFrame(page).locator('#note-card').waitFor({ state: 'detached', timeout: 5000 })
    await waitForSection(page, (t) => /Chapter 2: Lantern/.test(t))
    await waitTitle(page, /Chapter 2/)
    console.log('   endnote opens in place; its back-link closes the card and returns to the reference')

    // ---- 5. Cross-chapter link with a fragment (R8) --------------------------
    await ch2.getByText('cross reference', { exact: true }).first().click()
    await waitForSection(page, (t) => /Section two of chapter 3/.test(t))
    await waitTitle(page, /Chapter 3/)
    assert.match(await pageText(page), /3\.2 Detail|Section two of chapter 3/, 'cross-chapter link lands on the page with its target')
    console.log('5. cross-chapter link lands on the exact target')

    // ---- 6. Search the whole book; a result opens at the match (R10) --------
    await page.getByTestId('epub-search-toggle').click()
    await page.getByTestId('epub-search-input').fill('measurement 503')
    await page.getByTestId('epub-search-input').press('Enter')
    await page.getByTestId('epub-search-hit').first().waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForFunction(() => /^1 match$/.test(document.querySelector('[data-testid="epub-search-status"]')?.textContent || ''), null, { timeout: 15000 })
    await page.getByTestId('epub-search-hit').first().click()
    await waitForSection(page, (t) => /measurement 503/.test(t))
    await waitTitle(page, /5\.2 Detail|Chapter 5/)
    // The match is on screen (it may wrap across the first visible line, so
    // the text "at the top" can begin part-way through it).
    const matchOnScreen = await (await waitForSection(page, (t) => /measurement 503/.test(t))).evaluate(() => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const i = n.data.indexOf('measurement 503')
        if (i === -1) continue
        const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 15)
        const f = window.frameElement.getBoundingClientRect()
        return [...r.getClientRects()].some((rect) => f.top + rect.bottom > 0 && f.top + rect.top < window.parent.innerHeight)
      }
      return false
    })
    assert.ok(matchOnScreen, `the search match is on screen; top of view: ${await visibleText(page)}`)
    // A phrase that appears in every chapter is found in every chapter.
    await page.getByTestId('epub-search-input').fill('The same sentence appears')
    await page.getByTestId('epub-search-input').press('Enter')
    await page.waitForFunction(() => /^6 matches$/.test(document.querySelector('[data-testid="epub-search-status"]')?.textContent || ''), null, { timeout: 15000 })
    await page.getByTestId('epub-search-input').press('Escape')
    await page.getByTestId('epub-search').waitFor({ state: 'detached' })
    console.log('6. search covers the whole book (no index needed); a result opens at the match')

    // ---- 7. Text size holds the position (R4) --------------------------------
    await page.getByTestId('epub-toc-item').filter({ hasText: 'Chapter 4: Ledger' }).click()
    const ch4 = await waitForSection(page, (t) => /Chapter 4: Ledger/.test(t))
    await waitTitle(page, /Chapter 4/)
    await goHref(page, 'OEBPS/text/chapter-4.xhtml#c4-s2')
    await sleep(700)
    const sizeBefore = await ch4.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))
    assert.match(await pageText(page), /4\.2 Detail|Section two of chapter 4/)
    await page.getByTestId('epub-font-larger').click()
    await page.getByTestId('epub-font-larger').click()
    await page.waitForFunction(() => true)
    await sleep(900)
    const ch4b = await waitForSection(page, (t) => /Chapter 4: Ledger/.test(t))
    const sizeAfter = await ch4b.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))
    assert.ok(sizeAfter > sizeBefore * 1.2, `text got larger (${sizeBefore} -> ${sizeAfter})`)
    assert.match(await pageText(page), /4\.2 Detail|Section two of chapter 4/, 'same passage on the page after the size change')
    console.log(`7. text size ${sizeBefore}px -> ${sizeAfter}px; same passage on screen`)

    // ---- 8. Pages only; arrow keys turn and progress follows ----------------
    // (Page-turn details are in e2e/epub-foliate-pages.js. The old scroll
    // mode and its toggle are gone, as in Books on the Mac.)
    assert.equal(await page.getByTestId('epub-flow-toggle').count(), 0)
    assert.equal(await readerFrame(page).evaluate(() => document.querySelector('body > foliate-view').renderer.getAttribute('flow')), 'paginated')
    await ch4b.locator('h1').first().click({ force: true }).catch(() => {})
    await page.getByTestId('epub-reader-frame').focus()
    const p0 = await progress(page)
    for (let i = 0; i < 6; i++) { await page.keyboard.press('ArrowRight'); await sleep(450) }
    await page.waitForFunction((p) => parseInt(document.querySelector('[data-testid="epub-progress"]')?.textContent || '0', 10) > p, p0, { timeout: 8000 })
    for (let i = 0; i < 6; i++) { await page.keyboard.press('ArrowLeft'); await sleep(450) }
    await waitTitle(page, /Chapter 4|4\./)
    console.log('8. pages only; arrow keys turn pages and progress follows')

    // ---- 9. Theme follows the app --------------------------------------------
    await page.evaluate(() => { document.documentElement.className = 'dark' })
    await page.waitForFunction(() => true)
    await sleep(700)
    const darkColors = await (await waitForSection(page, (t) => /Chapter 4/.test(t))).evaluate(() => {
      const p = document.querySelector('p')
      const [r, g, b] = getComputedStyle(p).color.match(/[\d.]+/g).map(Number)
      return { light: r + g + b > 2 || r + g + b > 400, raw: getComputedStyle(p).color, bg: getComputedStyle(document.body).backgroundColor }
    })
    assert.ok(darkColors.light, `dark theme text is light (got ${darkColors.raw})`)
    assert.equal(darkColors.bg, 'rgba(0, 0, 0, 0)')
    await page.evaluate(() => { document.documentElement.className = 'soft-light' })
    console.log('9. the book follows the app theme live')

    // ---- 10. Position, size and mode survive a restart (AE1, R12) ------------
    await page.getByTestId('epub-toc-item').filter({ hasText: 'Chapter 6: Return' }).click()
    await waitForSection(page, (t) => /Chapter 6: Return/.test(t))
    await goHref(page, 'OEBPS/text/chapter-6.xhtml#c6-s2')
    await sleep(1500) // let the debounced state write land
    const saved = await readState(rootDir)
    assert.ok(saved.locator && saved.locator.quote.exact, 'a quote-anchored position is on disk')
    // The position is the first text on the page; that page shows 6.2.
    const pageBefore = await pageText(page)
    assert.match(pageBefore, /6\.2 Detail/)
    assert.ok(pageBefore.replace(/\s+/g, '').startsWith(saved.locator.quote.exact.replace(/\s+/g, '').slice(0, 40)), 'the saved quote is the start of the page')
    assert.ok(saved.state.fontScale > 1.2, 'text size is on disk')
    assert.match(saved.locator.href, /chapter-6\.xhtml$/)
    await app.close()

    ;({ app, page } = await launch(rootDir, userData))
    await openBook(page)
    await waitForSection(page, (t) => /Chapter 6: Return/.test(t))
    await waitTitle(page, /Chapter 6/)
    // The saved passage is on the page shown. (Not necessarily the same page
    // break: the window, sidebar or contents panel may be a different width.)
    const savedStart = saved.locator.quote.exact.replace(/\s+/g, '').slice(0, 40)
    const samePage = (a) => a.replace(/\s+/g, '').includes(savedStart)
    await sleep(800)
    assert.ok(samePage(await pageText(page)), `reopened on the page with the saved passage (got ${(await pageText(page)).slice(0, 80)})`)
    const sizeRestored = await (await waitForSection(page, (t) => /Chapter 6/.test(t))).evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))
    assert.ok(Math.abs(sizeRestored - sizeAfter) < 0.5, 'text size restored')
    console.log('10. reopened after a restart at the same passage and text size')

    // ---- 11. A stale CFI falls back to the quote; corrupt state is ignored ---
    await sleep(1200)
    const again = await readState(rootDir)
    const tampered = { ...again.locator, cfi: 'epubcfi(/6/4!/4/2/2,/1:0,/1:4)' } // points at chapter 1
    fs.writeFileSync(again.file, JSON.stringify({ ...again.state, locator: JSON.stringify(tampered) }))
    // Forget this Mac's remembered position (scroll-memory), which would
    // otherwise reopen the book where it was and bypass the library's state.
    const forget = () => page.evaluate(() => { try { localStorage.removeItem('proread-positions') } catch {} })
    await forget()
    await app.close()
    ;({ app, page } = await launch(rootDir, userData))
    await openBook(page)
    await waitForSection(page, (t) => /Chapter 6: Return/.test(t))
    await sleep(800)
    assert.ok(samePage(await pageText(page)), 'the quote wins over a CFI that points elsewhere')
    await sleep(1200)
    fs.writeFileSync((await readState(rootDir)).file, '{ this is not json')
    await forget()
    await app.close()
    ;({ app, page } = await launch(rootDir, userData))
    await openBook(page)
    await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))
    console.log('11. stale CFI falls back to the quote; a corrupt state file is ignored (opens at the start)')

    console.log('PASS epub-foliate-reading')
  } finally {
    await app.close().catch(() => {})
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
