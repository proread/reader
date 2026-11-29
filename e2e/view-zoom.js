// E2E: the View menu, and View → Zoom acting on whatever has focus.
//
// - the View menu has the panel toggles, focus zoom, whole-app zoom and full
//   screen (Reload / Developer Tools only exist in development builds)
// - Zoom In with a markdown note in focus zooms that reading pane (and clicks
//   in the zoomed editor still land on the right character)
// - with the terminal in focus: the terminal's font size, nothing else
// - with the file tree in focus: the active reading pane
// - a book: its text size; a PDF: the PDF's zoom
// - Zoom Whole App: every window's zoom level
//
// Menu items are clicked through Electron (synthetic keys never reach the
// main process's key handling, where ⌘+ / ⌘− / ⌘0 are claimed).
// Run after `npx electron-vite build`:  node e2e/view-zoom.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')
const { freshUserData, sleep, shutdown, waitForSection } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')

function onePagePdf(text) {
  const content = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = []
  objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = pdf.length
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  return pdf + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-view-zoom-'))
  fs.writeFileSync(path.join(rootDir, 'note.md'), '# Note\n\nalpha bravo charlie delta echo\n\n' + 'filler line\n\n'.repeat(60))
  fs.writeFileSync(path.join(rootDir, 'paper.pdf'), onePagePdf('Zoom me'), 'binary')
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'epub-corpus', 'synthetic', 'rich-book.epub'), path.join(rootDir, 'rich-book.epub'))
  const userData = freshUserData()
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  const menu = (label) => app.evaluate(({ Menu }, l) => {
    Menu.getApplicationMenu().items.find((i) => i.label === 'View').submenu.items.find((i) => i.label === l).click()
  }, label)
  const paneZoom = () => page.evaluate(() => document.querySelector('[data-reading-panel="1"] [data-reading-zoom]')?.getAttribute('data-reading-zoom'))
  const termFont = () => page.evaluate(() => getComputedStyle(document.querySelector('[data-terminal-panel] .xterm-rows')).fontSize)
  let page
  try {
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1400, height: 900 })

    // ---- 1. The View menu ------------------------------------------------------
    const labels = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'View').submenu.items.filter((i) => i.type !== 'separator').map((i) => i.label || i.role))
    for (const l of ['Toggle Sidebar', 'Toggle Terminal', 'Split View', 'Terminal Full Screen', 'Zoom In', 'Zoom Out', 'Actual Size', 'Zoom Whole App In', 'Zoom Whole App Out', 'Whole App Actual Size']) {
      assert.ok(labels.includes(l), `View menu has ${l}`)
    }
    console.log('1. View menu: panel toggles, focus zoom, whole-app zoom, full screen')

    // ---- 2. Markdown in focus: the reading pane zooms -------------------------
    await page.getByText('note.md', { exact: true }).first().click()
    await page.locator('.cm-content').first().click()
    const fontBefore = await termFont()
    await menu('Zoom In')
    await page.waitForFunction(() => document.querySelector('[data-reading-zoom]')?.getAttribute('data-reading-zoom') === '1.1')
    assert.equal(await termFont(), fontBefore, 'the terminal did not change')
    // The zoomed pane still fills the panel (not taller, not shorter)
    const fit = await page.evaluate(() => {
      const panel = document.querySelector('[data-reading-panel="1"]').getBoundingClientRect()
      const pane = document.querySelector('[data-reading-zoom]').getBoundingClientRect()
      return { panel: panel.bottom, pane: pane.bottom }
    })
    assert.ok(Math.abs(fit.panel - fit.pane) < 3, `zoomed pane bottom ${fit.pane} vs panel ${fit.panel}`)
    // A click on "delta" in the zoomed editor puts the cursor in "delta"
    const box = await page.locator('.cm-line', { hasText: 'alpha bravo' }).first().evaluate((line) => {
      const t = line.firstChild; const r = document.createRange(); const i = t.textContent.indexOf('delta')
      r.setStart(t, i + 2); r.setEnd(t, i + 3); const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
    })
    await page.mouse.click(box.x, box.y)
    await sleep(200)
    const word = await page.evaluate(() => { const s = getSelection(); const n = s.focusNode; return n.textContent.slice(s.focusOffset - 3, s.focusOffset + 3) })
    assert.ok(word.includes('lt'), `click in zoomed editor landed near "delta": ${JSON.stringify(word)}`)
    console.log('2. markdown in focus: Zoom In zooms the reading pane (terminal untouched; clicks still land)')

    // ---- 3. Terminal in focus: its font size, nothing else ---------------------
    await page.locator('[data-terminal-panel] .xterm').first().click()
    await menu('Zoom In')
    await page.waitForFunction((f) => getComputedStyle(document.querySelector('[data-terminal-panel] .xterm-rows')).fontSize !== f, fontBefore)
    assert.equal(await termFont(), `${parseInt(fontBefore) + 1}px`)
    assert.equal(await paneZoom(), '1.1', 'the reading pane did not change')
    await menu('Actual Size')
    await page.waitForFunction((f) => getComputedStyle(document.querySelector('[data-terminal-panel] .xterm-rows')).fontSize === f, fontBefore)
    console.log('3. terminal in focus: Zoom In / Actual Size change the terminal font only')

    // ---- 4. File tree in focus: the active reading pane -------------------------
    await page.getByText('note.md', { exact: true }).first().click()
    await menu('Zoom In')
    await page.waitForFunction(() => document.querySelector('[data-reading-zoom]')?.getAttribute('data-reading-zoom') === '1.25')
    await menu('Actual Size')
    await page.waitForFunction(() => document.querySelector('[data-reading-zoom]')?.getAttribute('data-reading-zoom') === '1')
    console.log('4. file tree in focus: zoom goes to the open document')

    // ---- 5. A book: its text size -----------------------------------------------
    await page.getByText('rich-book.epub', { exact: true }).first().click()
    await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ timeout: 30000 })
    const ch1 = await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))
    await ch1.locator('h1').first().click()
    const scale0 = Number(await page.getByTestId('foliate-epub-view').getAttribute('data-font-scale'))
    await menu('Zoom In')
    await page.waitForFunction((s) => Number(document.querySelector('[data-testid="foliate-epub-view"]').getAttribute('data-font-scale')) > s, scale0)
    await menu('Actual Size')
    await page.waitForFunction(() => document.querySelector('[data-testid="foliate-epub-view"]').getAttribute('data-font-scale') === '1')
    console.log('5. a book in focus: Zoom In / Actual Size change its text size')

    // ---- 6. A PDF: the PDF's zoom, growing from what is on screen ---------------
    await page.getByText('paper.pdf', { exact: true }).first().click()
    const pct = page.getByTitle('Reset zoom')
    await pct.waitFor({ timeout: 20000 })
    await sleep(800)
    const before = parseInt(await pct.innerText())
    await page.locator('[data-zoom-target]').first().click({ position: { x: 20, y: 60 } }).catch(() => {})
    await menu('Zoom In')
    await page.waitForFunction((b) => parseInt(document.querySelector('[title="Reset zoom"]').textContent) > b, before)
    console.log(`6. a PDF in focus: Zoom In grows the page (${before}% → ${parseInt(await pct.innerText())}%)`)

    // ---- 7. Whole app ----------------------------------------------------------
    await menu('Zoom Whole App In')
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomLevel()), 0.5)
    await menu('Whole App Actual Size')
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomLevel()), 0)
    console.log('7. Zoom Whole App In / Actual Size set the window zoom level')

    // ---- 8. ⌘\ splits and unsplits (a key event delivered to the window,
    // so it goes through the main process like a real key press) ---------------
    assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'View').submenu.items.find((i) => i.label === 'Split View').accelerator), 'Command+\\')
    const press = () => app.evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents
      wc.sendInputEvent({ type: 'keyDown', keyCode: '\\', modifiers: ['meta'] })
      wc.sendInputEvent({ type: 'keyUp', keyCode: '\\', modifiers: ['meta'] })
    })
    await press()
    await page.locator('[data-reading-panel="2"]').waitFor({ timeout: 5000 })
    await press()
    await page.locator('[data-reading-panel="2"]').waitFor({ state: 'detached', timeout: 5000 })
    console.log('8. ⌘\\ splits the reading area into two panels, and again back to one')

    console.log('\nPASS view-zoom')
  } catch (err) {
    console.error(err)
    if (page) await page.screenshot({ path: path.join(APP, 'test-results', 'view-zoom-failure.png') }).catch(() => {})
    process.exitCode = 1
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

main().then(() => process.exit(process.exitCode || 0))
