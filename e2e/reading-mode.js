// E2E: keyboard reading mode (block cursor) in PDFs and EPUBs, plus the
// selection toolbar's single-key accelerators.
//
// PDF:  j starts a cursor on a block, J extends it to the next block (across a
//       page boundary), c copies the window's text, h highlights it into the
//       sidecar, s snips a screenshot into .proread/snips, Esc exits.
// EPUB: j / J paint the window on the chapter's paragraphs; c copies them.
// Toolbar: with text selected, "h" highlights the SELECTION (not the cursor)
//       and the badge shows the key.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')
const { buildPdf } = require('./helpers/build-pdf')
const { buildEpubFile } = require('./helpers/build-epub')

async function waitFor(pred, what, ms = 15000) {
  const dl = Date.now() + ms
  while (Date.now() < dl) {
    if (await pred()) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`timed out: ${what}`)
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-reading-'))
  fs.writeFileSync(path.join(rootDir, 'paper.pdf'), buildPdf(['Alpha opening block', 'Beta second block', 'Gamma third block']), 'binary')
  await buildEpubFile(path.join(rootDir, 'book.epub'))
  const appDir = path.resolve(__dirname, '..')

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir, args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir },
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const idx = path.join(rootDir, '.proread', 'indexes')
    await waitFor(() => fs.existsSync(idx) && fs.readdirSync(idx).filter((h) => fs.existsSync(path.join(idx, h, 'blocks.json'))).length >= 2,
      'both documents indexed', 180000)
    const clipboard = () => app.evaluate(({ clipboard }) => clipboard.readText())

    // ---------------- PDF ----------------
    await page.getByText('paper.pdf', { exact: true }).first().click()
    await page.locator('[data-testid="pdf-page"]').first().waitFor({ timeout: 15000 })
    await page.getByTestId('reading-hint').waitFor({ timeout: 15000 })
    console.log('Step 1: PDF open; the "j k read by block" signifier is shown')

    await page.locator('[data-testid="pdf-page"]').first().click({ position: { x: 20, y: 20 } })
    await page.keyboard.press('j')
    await page.getByTestId('reading-bar').waitFor({ timeout: 5000 })
    const cursor = page.locator('[data-testid="pdf-highlight"][data-variant="cursor"]')
    await waitFor(async () => (await cursor.count()) === 1, 'one cursor box')
    console.log('Step 2: j started the block cursor (hint bar shows the keys)')

    await page.keyboard.press('Shift+J')
    await waitFor(async () => (await cursor.count()) === 2, 'window of two blocks')
    await page.keyboard.press('c')
    await waitFor(async () => /Alpha opening block[\s\S]*Beta second block/.test(await clipboard()), 'copied two blocks')
    console.log('Step 3: J extended the window across the page break; c copied both blocks')

    await page.keyboard.press('h')
    const sidecar = path.join(rootDir, 'paper.pdf.md')
    await waitFor(() => fs.existsSync(sidecar) && /Alpha opening block/.test(fs.readFileSync(sidecar, 'utf-8')), 'highlight in sidecar')
    console.log('Step 4: h saved the window as a highlight')

    await page.keyboard.press('s')
    const snips = path.join(rootDir, '.proread', 'snips')
    await waitFor(() => fs.existsSync(snips) && fs.readdirSync(snips).some((f) => f.endsWith('.png')), 'snip saved')
    const png = fs.readdirSync(snips).find((f) => f.endsWith('.png'))
    assert.ok(fs.statSync(path.join(snips, png)).size > 500, 'snip image is empty')
    const clipImage = await app.evaluate(({ clipboard }) => !clipboard.readImage().isEmpty())
    assert.ok(clipImage, 'snip not on the clipboard')
    console.log('Step 5: s captured a screenshot to the clipboard and .proread/snips')

    // Snip (like Ask) hands off to the terminal so the user can type their
    // question; ⌘J returns to the page, where the reading keys work again.
    await page.waitForTimeout(400)
    await page.keyboard.press('Meta+J')
    await page.waitForTimeout(300)
    await page.keyboard.press('Escape')
    await page.getByTestId('reading-bar').waitFor({ state: 'detached', timeout: 5000 })
    assert.equal(await cursor.count(), 0)
    console.log('Step 6: Esc left reading mode')

    // ---------------- EPUB ----------------
    await page.getByText('book.epub', { exact: true }).first().click()
    await page.locator('div.chunk p').first().waitFor({ timeout: 15000 })
    await page.locator('div.chunk p').first().click()
    await page.keyboard.press('j')
    await waitFor(async () => (await page.locator('.reading-cursor').count()) === 1, 'epub cursor')
    await page.keyboard.press('Shift+J')
    await waitFor(async () => (await page.locator('.reading-cursor').count()) === 2, 'epub window of two')
    await page.keyboard.press('c')
    await waitFor(async () => /Paragraph \d+:[\s\S]*Paragraph \d+:/.test(await clipboard()), 'copied two paragraphs')
    console.log('Step 7: EPUB block cursor + window; c copied two paragraphs')
    await page.keyboard.press('Escape')

    // ---------------- Selection toolbar keys ----------------
    await page.evaluate(() => {
      const p = Array.from(document.querySelectorAll('div.chunk p')).find((el) => (el.textContent || '').length > 120)
      const r = document.createRange()
      r.selectNodeContents(p)
      const s = window.getSelection()
      s.removeAllRanges()
      s.addRange(r)
      p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    const menu = page.locator('#selection-ask-menu')
    await menu.waitFor({ timeout: 5000 })
    assert.match(await menu.innerText(), /Highlight\s*H[\s\S]*Note\s*N/, 'toolbar badges missing')
    await page.keyboard.press('h')
    await page.locator('mark[data-annotation-id]').first().waitFor({ timeout: 10000 })
    assert.equal(await page.getByTestId('reading-bar').count(), 0, 'toolbar key also started reading mode')
    console.log('Step 8: selection toolbar shows H/N badges; h highlighted the selection')

    console.log('\n✓ reading-mode e2e passed!')
  } catch (err) {
    if (page) await page.screenshot({ path: path.join(appDir, 'test-results', 'reading-mode-failure.png') }).catch(() => {})
    throw err
  } finally {
    if (app) await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
