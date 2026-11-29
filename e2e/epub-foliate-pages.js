// E2E: turning pages, the way Books on the Mac does it.
//
// One mode: pages. Two side by side in a wide window, one in a narrow one.
// Arrow keys / Page Up / Page Down / Space turn the page, Option-arrows change
// chapter, a two-finger sideways swipe turns exactly one page per gesture,
// vertical scrolling and pinch do nothing, the arrows at the margins turn, the note card scrolls
// itself, and a book last read in the old scrolling mode opens in pages.
//
// Run after `npx electron-vite build`:  node e2e/epub-foliate-pages.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const JSZip = require('jszip')
const { _electron: electron } = require('playwright')
const { readerFrame, waitForSection, freshUserData, sleep, shutdown } = require('./helpers/reader-frames')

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

/** Where the book is: section index and the CFI of the first visible text. */
const where = (page) => readerFrame(page).evaluate(() => {
  const v = document.querySelector('body > foliate-view')
  const l = v.lastLocation
  return { index: v.renderer.getContents()[0]?.index ?? -1, cfi: l?.cfi || '', fraction: l?.fraction ?? 0 }
})

/** Wait until the location changes from `before` and settles; returns the new one. */
async function waitMove(page, before, what, timeout = 6000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const now = await where(page)
    if (now.cfi && now.cfi !== before.cfi) { await sleep(500); return where(page) }
    await sleep(60)
  }
  throw new Error(`${what}: the page did not turn`)
}

/** Assert the location does not change for a while. */
async function staysPut(page, before, what, ms = 1200) {
  await sleep(ms)
  const now = await where(page)
  assert.equal(now.cfi, before.cfi, what)
}

/** Count page turns over a span of time (distinct CFIs seen after `before`). */
async function turnsDuring(page, before, ms) {
  const seen = new Set()
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const now = await where(page)
    if (now.cfi && now.cfi !== before.cfi) seen.add(now.cfi)
    await sleep(50)
  }
  return seen
}

const columns = (page) => readerFrame(page).evaluate(() => {
  const r = document.querySelector('body > foliate-view').renderer
  // Visible columns: how many distinct left edges the first section's text has on screen.
  const doc = r.getContents()[0]?.doc
  if (!doc) return 0
  const f = doc.defaultView.frameElement.getBoundingClientRect()
  // Left edges of the text lines on screen, grouped: lines in the same
  // column start within a paragraph indent of each other.
  const lefts = []
  for (const p of doc.querySelectorAll('p')) {
    for (const rect of p.getClientRects()) {
      const x = f.left + rect.left
      // Fully on screen: the next page's column starts right at the edge.
      if (x >= 0 && x + rect.width <= innerWidth + 1 && rect.width > 40) lefts.push(x)
    }
  }
  lefts.sort((a, b) => a - b)
  let groups = 0
  let last = -Infinity
  for (const x of lefts) { if (x - last > 120) groups++; last = x }
  return { groups, w: innerWidth, lefts: [...new Set(lefts.map(Math.round))].slice(0, 40) }
}).then((r) => { if (process.env.DBG) console.log('DBG', JSON.stringify(r)); return r.groups })

/** A one-chapter book with links to targets many pages on in the same chapter. */
async function buildLinkBook(file) {
  const para = (n) => `<p>Filler paragraph ${n}. It is long enough to take up a few lines of the page so that the chapter runs to many pages and a link has somewhere far to go.</p>`
  const body = `<h1>Links</h1><p>Start. <a id="to-far" href="#far">Jump to the far heading</a> and <a id="to-empty" href="#empty">jump to the empty anchor</a>.</p>
${Array.from({ length: 60 }, (_, i) => para(i + 1)).join('\n')}
<h2 id="far">The far heading</h2><p>Text under the far heading, unique words: saffron lighthouse.</p>
${Array.from({ length: 40 }, (_, i) => para(i + 100)).join('\n')}
<p>Before the anchor.</p><a id="empty"></a><p>Text after the empty anchor, unique words: cobalt orchard.</p>
${Array.from({ length: 10 }, (_, i) => para(i + 200)).join('\n')}`
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
  zip.file('OEBPS/content.opf', '<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:links-e2e</dc:identifier><dc:title>Links</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>')
  const wrap = (b) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Links</title></head><body>${b}</body></html>`
  zip.file('OEBPS/nav.xhtml', wrap('<nav epub:type="toc"><ol><li><a href="c1.xhtml">Links</a></li></ol></nav>'))
  zip.file('OEBPS/c1.xhtml', wrap(body))
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-foliate-pages-'))
  fs.copyFileSync(path.join(SYN, 'rich-book.epub'), path.join(rootDir, 'rich-book.epub'))
  await buildLinkBook(path.join(rootDir, 'links.epub'))
  const userData = freshUserData()
  let { app, page } = await launch(rootDir, userData)
  try {
    await page.getByText('rich-book.epub', { exact: true }).first().click()
    await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ state: 'visible', timeout: 30000 })
    const ch1 = await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))

    // ---- 1. One mode: no scroll/pages toggle, no header page buttons ----------
    for (const id of ['epub-flow-toggle', 'epub-prev', 'epub-next']) assert.equal(await page.getByTestId(id).count(), 0, `${id} is gone`)
    assert.equal(await readerFrame(page).evaluate(() => document.querySelector('body > foliate-view').renderer.getAttribute('flow')), 'paginated')
    console.log('1. one mode, pages; the scroll toggle and header page buttons are gone')

    // ---- 2. Spread: one page beside the terminal, two without it -------------
    assert.equal(await columns(page), 1, 'one page in the narrow view (terminal open)')
    await page.keyboard.press('Meta+l')
    await sleep(1500)
    assert.equal(await columns(page), 2, 'two pages side by side in the wide view')
    await page.keyboard.press('Meta+l')
    await sleep(1500)
    assert.equal(await columns(page), 1)
    console.log('2. one page when narrow, two side by side when wide')

    // ---- 3. Keys, with focus in the book ---------------------------------------
    await ch1.locator('h1').first().click()
    let at = await where(page)
    for (const key of ['ArrowRight', 'ArrowDown', 'PageDown', 'Space']) {
      await page.keyboard.press(key)
      const next = await waitMove(page, at, key)
      assert.ok(next.fraction >= at.fraction, `${key} goes forward`)
      at = next
    }
    for (const key of ['ArrowLeft', 'ArrowUp', 'PageUp', 'Shift+Space']) {
      await page.keyboard.press(key)
      const next = await waitMove(page, at, key)
      assert.ok(next.fraction <= at.fraction, `${key} goes back`)
      at = next
    }
    console.log('3. Right/Down/PageDown/Space go forward; Left/Up/PageUp/Shift-Space go back')

    // ---- 3b. Keys work without clicking into the book first ------------------
    // Focus in the view's own header, not in the book.
    await page.getByTestId('epub-chapter-title').click()
    assert.equal(await page.evaluate(() => document.activeElement?.tagName !== 'IFRAME'), true, 'focus is outside the book')
    at = await where(page)
    await page.keyboard.press('ArrowRight')
    let outside = await waitMove(page, at, 'ArrowRight with focus outside the book')
    assert.ok(outside.fraction >= at.fraction)
    await page.keyboard.press('ArrowLeft')
    await waitMove(page, outside, 'ArrowLeft with focus outside the book')
    // With focus elsewhere in the app (here, a sidebar button) the arrows are not the book's.
    await page.evaluate(() => document.querySelector('button[title="Hide sidebar (⌘B)"]').focus())
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('title')), 'Hide sidebar (⌘B)')
    at = await where(page)
    await page.keyboard.press('ArrowRight')
    await staysPut(page, at, 'arrows pressed elsewhere in the app do not turn the book', 900)
    console.log('3b. arrows turn pages with focus in the view header; not with focus elsewhere in the app')

    // ---- 3c. A held-down key: turns stay in order and end somewhere sane ------
    await ch1.locator('p').first().click({ force: true }).catch(() => {})
    await page.getByTestId('epub-reader-frame').focus()
    at = await where(page)
    for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight', { delay: 0 })
    await sleep(2500)
    const held = await where(page)
    assert.ok(held.fraction > at.fraction, 'a burst of key presses moved forward')
    await page.keyboard.press('ArrowLeft')
    const afterHeld = await waitMove(page, held, 'ArrowLeft after a burst')
    assert.ok(afterHeld.fraction < held.fraction, 'and the book still turns normally afterwards')
    console.log('3c. a burst of key presses turns forward and leaves the book responsive')

    // ---- 4. Option-arrows change chapter --------------------------------------
    at = await where(page)
    await page.keyboard.press('Alt+ArrowRight')
    let moved = await waitMove(page, at, 'Option-Right')
    assert.equal(moved.index, at.index + 1, 'Option-Right opens the next chapter')
    await page.keyboard.press('Alt+ArrowLeft')
    moved = await waitMove(page, moved, 'Option-Left')
    assert.equal(moved.index, at.index, 'Option-Left goes back a chapter')
    console.log('4. Option-Right / Option-Left change chapter')

    // ---- 5. Trackpad: one page per gesture, either axis; pinch does nothing ---
    const frame = await page.getByTestId('epub-reader-frame').boundingBox()
    await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2)
    const burst = async (dx, dy) => { for (let i = 0; i < 12; i++) await page.mouse.wheel(dx, dy) }
    at = await where(page)
    await burst(30, 0)
    let turns = await turnsDuring(page, at, 1500)
    assert.equal(turns.size, 1, `a sideways swipe turns exactly one page (saw ${turns.size})`)
    const forward = await where(page)
    await sleep(400)
    await burst(-30, 0)
    const back = await waitMove(page, forward, 'swipe the other way')
    assert.ok(back.fraction < forward.fraction, 'a swipe the other way turns back')
    await sleep(500)
    // As in Books, scrolling up or down does nothing.
    at = await where(page)
    await burst(0, 30)
    await staysPut(page, at, 'scrolling down does not turn the page')
    await burst(0, -30)
    await staysPut(page, at, 'scrolling up does not turn the page')
    at = await where(page)
    await page.keyboard.down('Control')
    await burst(0, 40)
    await page.keyboard.up('Control')
    await staysPut(page, at, 'a pinch (ctrl + wheel) does not turn the page')
    console.log('5. a sideways swipe turns exactly one page; vertical scrolling and pinch do nothing')

    // ---- 6. The arrows at the margins ------------------------------------------
    at = await where(page)
    await page.mouse.move(frame.x + frame.width - 16, frame.y + frame.height / 2)
    await sleep(300)
    const opacity = await readerFrame(page).evaluate(() => getComputedStyle(document.querySelector('[data-testid="page-edge-right"]')).opacity)
    assert.ok(Number(opacity) > 0.3, 'the arrow shows when the pointer is at the margin')
    await page.mouse.click(frame.x + frame.width - 16, frame.y + frame.height / 2)
    moved = await waitMove(page, at, 'right margin arrow')
    assert.ok(moved.fraction >= at.fraction)
    await page.mouse.click(frame.x + 16, frame.y + frame.height / 2)
    const left = await waitMove(page, moved, 'left margin arrow')
    assert.ok(left.fraction <= moved.fraction)
    console.log('6. the margin arrows appear on hover and turn the page')

    // ---- 7. In the note card the wheel scrolls the note, not the book ---------
    await page.getByTestId('epub-toc-toggle').click()
    await page.getByTestId('epub-toc-item').filter({ hasText: 'Chapter 2: Lantern' }).click()
    await page.getByTestId('epub-toc-toggle').click()
    const ch2 = await waitForSection(page, (t) => /Chapter 2: Lantern/.test(t))
    await readerFrame(page).evaluate(async () => {
      const v = document.querySelector('body > foliate-view')
      const doc = v.renderer.getContents()[0].doc
      await v.renderer.scrollToAnchor(doc.getElementById('fnref1'))
    })
    await sleep(800)
    await ch2.locator('#fnref1').click()
    await waitForSection(page, (t) => /footnote text for the first claim/.test(t), { kind: 'note' })
    await sleep(400)
    at = await where(page)
    const card = await readerFrame(page).locator('#note-card').boundingBox()
    await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2)
    await burst(0, 30)
    await staysPut(page, at, 'scrolling over the note card does not turn the book')
    assert.equal(await readerFrame(page).locator('#note-card').count(), 1, 'the note stays open')
    await page.keyboard.press('Escape')
    console.log('7. the wheel over a footnote card leaves the book where it is')

    // ---- 8. A book last read in the old scrolling mode opens in pages ---------
    await shutdown(app)
    const dir = path.join(rootDir, '.proread', 'reading')
    const file = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.json')))
    const state = JSON.parse(fs.readFileSync(file, 'utf-8'))
    state.flow = 'scrolled'
    fs.writeFileSync(file, JSON.stringify(state))
    ;({ app, page } = await launch(rootDir, userData))
    await page.getByText('rich-book.epub', { exact: true }).first().click()
    await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ state: 'visible', timeout: 30000 })
    await waitForSection(page, (t) => /Chapter 2: Lantern/.test(t))
    assert.equal(await readerFrame(page).evaluate(() => document.querySelector('body > foliate-view').renderer.getAttribute('flow')), 'paginated')
    console.log('8. a saved "scrolled" state opens in pages, at the saved place')

    // ---- 9. A clicked link to another page of the same chapter stays there ----
    // (A real click focuses the link; the engine used to scroll back to it.)
    await page.getByText('links.epub', { exact: true }).first().click()
    await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ state: 'visible', timeout: 30000 })
    const links = await waitForSection(page, (t) => /Jump to the far heading/.test(t))
    const pageShows = async (re) => re.test(await readerFrame(page).evaluate(() => (document.querySelector('body > foliate-view').lastLocation?.range?.toString() || '').replace(/\s+/g, ' ')))
    await links.locator('#to-far').click()
    await sleep(1500)
    assert.ok(await pageShows(/The far heading/), 'the page with the far heading is showing, and stays')
    // An empty anchor that falls at a page break lands on the page with the text after it.
    await readerFrame(page).evaluate((h) => document.querySelector('body > foliate-view').goTo(h), 'OEBPS/c1.xhtml')
    await sleep(900)
    await links.locator('#to-empty').click()
    await sleep(1500)
    assert.ok(await pageShows(/cobalt orchard/), 'an empty anchor lands on the page that shows the text after it')
    console.log('9. a clicked in-chapter link lands on its page and stays; an empty anchor lands with its text')

    console.log('\nPASS epub-foliate-pages')
  } catch (err) {
    console.error(err)
    process.exitCode = 1
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

main().then(() => process.exit(process.exitCode || 0))
