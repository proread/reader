// E2E: dragging a panel edge (terminal panel, file sidebar) works when an EPUB is open.
//
// The book is rendered in an isolated frame. While dragging, the pointer
// passes over that frame, which would otherwise swallow the mouse moves and
// the release: the panel stopped following the pointer, and the drag could
// stay "stuck" after letting go. Checks both directions, and that the drag
// ends when the button is released over the book.
//
// Run after `npx electron-vite build`:  node e2e/panel-resize-over-book.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')
const { freshUserData, waitForSection, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-panel-resize-'))
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'epub-corpus', 'synthetic', 'rich-book.epub'), path.join(rootDir, 'rich-book.epub'))
  const userData = freshUserData()
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1400, height: 900 })
    await page.getByText('rich-book.epub', { exact: true }).first().click()
    await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ state: 'visible', timeout: 30000 })
    await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))

    const handle = page.getByTestId('right-panel-resize')
    const frameWidth = async () => (await page.getByTestId('epub-reader-frame').boundingBox()).width
    const box = await handle.boundingBox()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2

    // ---- 1. Drag left, across the book: the panel grows, the book narrows ----
    const before = await frameWidth()
    await page.mouse.move(x, y)
    await page.mouse.down()
    for (let i = 1; i <= 20; i++) await page.mouse.move(x - i * 10, y)
    await page.mouse.up()
    await sleep(400)
    const afterLeft = await frameWidth()
    assert.ok(before - afterLeft > 150, `the panel follows the pointer over the book (book ${before} -> ${afterLeft})`)
    console.log(`1. dragging the panel edge over the book works (book width ${Math.round(before)} -> ${Math.round(afterLeft)})`)

    // ---- 2. Released over the book: the drag is over ------------------------
    await page.mouse.move(x - 300, y + 100)
    await sleep(300)
    assert.ok(Math.abs((await frameWidth()) - afterLeft) < 2, 'moving after release does not keep resizing')
    assert.equal(await page.evaluate(() => document.body.style.cursor), '', 'the resize cursor is cleared')
    console.log('2. releasing over the book ends the drag')

    // ---- 3. Drag back to the right ------------------------------------------
    const box2 = await handle.boundingBox()
    const x2 = box2.x + box2.width / 2
    await page.mouse.move(x2, y)
    await page.mouse.down()
    for (let i = 1; i <= 20; i++) await page.mouse.move(x2 + i * 10, y)
    await page.mouse.up()
    await sleep(400)
    assert.ok((await frameWidth()) - afterLeft > 150, 'dragging right shrinks the panel again')
    console.log('3. dragging back to the right works')

    // ---- 4. The book is usable again after the drag (clicks reach it) -------
    const ch1 = await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))
    await ch1.locator('h1').first().click({ timeout: 5000 })
    console.log('4. the book takes clicks again after the drag')

    // ---- 5. The left sidebar's edge, dragged right across the book ----------
    const left = await page.getByTestId('left-panel-resize').boundingBox()
    const lx = left.x + left.width / 2
    const beforeLeft = await frameWidth()
    await page.mouse.move(lx, y)
    await page.mouse.down()
    for (let i = 1; i <= 15; i++) await page.mouse.move(lx + i * 10, y)
    await page.mouse.up()
    await sleep(400)
    assert.ok(beforeLeft - (await frameWidth()) > 100, `the file sidebar follows the pointer over the book (book ${beforeLeft} -> ${await frameWidth()})`)
    console.log('5. dragging the file sidebar edge over the book works too')

    console.log('\nPASS panel-resize-over-book')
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
