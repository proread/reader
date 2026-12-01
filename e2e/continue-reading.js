// E2E: opening a document again continues where you left it — even after
// quitting the app — and an empty tab lists what you were reading.
//
// Reads a PDF to page 7, scrolls a markdown note's preview and its editor,
// quits, relaunches with the same profile, then checks the "Continue reading"
// list ("page 7 of 10", a percentage) and that each document reopens where it
// was left.
//
// Run after `npx electron-vite build`:  node e2e/continue-reading.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')
const { freshUserData, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')

function pdfOf(pages) {
  const ids = pages.map((_, i) => ({ page: 3 + i * 2, content: 4 + i * 2 }))
  const fontId = 3 + pages.length * 2
  const objs = new Map([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, `<< /Type /Pages /Kids [${ids.map((x) => `${x.page} 0 R`).join(' ')}] /Count ${pages.length} >>`]])
  pages.forEach((text, i) => {
    const c = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`
    objs.set(ids[i].page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${ids[i].content} 0 R >>`)
    objs.set(ids[i].content, `<< /Length ${c.length} >>\nstream\n${c}\nendstream`)
  })
  objs.set(fontId, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let pdf = '%PDF-1.4\n'
  const off = []
  for (let id = 1; id <= fontId; id++) { off[id] = pdf.length; pdf += `${id} 0 obj\n${objs.get(id)}\nendobj\n` }
  const x = pdf.length
  pdf += `xref\n0 ${fontId + 1}\n0000000000 65535 f \n`
  for (let id = 1; id <= fontId; id++) pdf += `${String(off[id]).padStart(10, '0')} 00000 n \n`
  return pdf + `trailer\n<< /Size ${fontId + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`
}

async function launch(rootDir, userData) {
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.getByText('paper.pdf', { exact: true }).first().waitFor({ timeout: 15000 })
  return { app, page }
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-continue-'))
  fs.writeFileSync(path.join(rootDir, 'paper.pdf'), pdfOf(Array.from({ length: 10 }, (_, i) => `Page ${i + 1} text`)), 'binary')
  fs.writeFileSync(path.join(rootDir, 'long.md'), '# Long note\n\n' + Array.from({ length: 300 }, (_, i) => `Line ${i + 1} of the note.\n`).join('\n'))
  const userData = freshUserData()
  let { app, page } = await launch(rootDir, userData)
  const previewScroller = () => page.locator('.reading-prose').locator('xpath=..')
  try {
    // ---- Read: PDF to page 7 ------------------------------------------------
    await page.getByText('paper.pdf', { exact: true }).first().click()
    await page.getByTestId('pdf-page-input').waitFor({ timeout: 20000 })
    await sleep(800)
    await page.getByTestId('pdf-page-input').fill('7')
    await page.getByTestId('pdf-page-input').press('Enter')
    await sleep(1200)
    assert.equal(await page.getByTestId('pdf-page-input').inputValue(), '7')

    // ---- Read: markdown preview scrolled, editor scrolled with cursor -------
    await page.getByText('long.md', { exact: true }).first().click()
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await page.locator('.reading-prose').waitFor({ timeout: 5000 })
    await previewScroller().evaluate((el) => { el.scrollTop = 2500; el.dispatchEvent(new Event('scroll')) })
    await sleep(300)
    const previewTop = await previewScroller().evaluate((el) => el.scrollTop)
    assert.ok(previewTop > 2000)
    await page.getByRole('button', { name: 'Markdown', exact: true }).click()
    await page.locator('.cm-scroller').first().waitFor({ timeout: 5000 })
    await page.locator('.cm-scroller').first().evaluate((el) => { el.scrollTop = 3000; el.dispatchEvent(new Event('scroll')) })
    await sleep(300)
    // Put the cursor on whichever note line is in the middle of the screen.
    const target = await page.evaluate(() => {
      const sc = document.querySelector('.cm-scroller').getBoundingClientRect()
      const mid = sc.top + sc.height / 2
      const line = [...document.querySelectorAll('.cm-line')].find((l) => { const r = l.getBoundingClientRect(); return r.top <= mid && r.bottom >= mid - 30 && /^Line \d+/.test(l.textContent) })
      const r = line.getBoundingClientRect()
      return { text: line.textContent, x: r.left + 20, y: r.top + r.height / 2 }
    })
    await page.mouse.click(target.x, target.y)
    await sleep(300)
    const editorTop = await page.locator('.cm-scroller').first().evaluate((el) => el.scrollTop)
    console.log(`1. read: PDF to page 7, preview scrolled to ${previewTop}px, editor cursor on "${target.text}" (scroll ${editorTop}px)`)

    // ---- Quit and relaunch with the same profile ------------------------------
    await sleep(1000) // positions are written shortly after the last move
    await shutdown(app)
    ;({ app, page } = await launch(rootDir, userData))

    // ---- An empty tab lists what you were reading -----------------------------
    await page.getByTestId('continue-reading').waitFor({ timeout: 10000 })
    const items = await page.getByTestId('continue-reading-item').allInnerTexts()
    const pdfItem = items.find((t) => t.startsWith('paper'))
    const mdItem = items.find((t) => t.startsWith('long'))
    assert.ok(pdfItem && pdfItem.includes('page 7 of 10'), `PDF listed with its page: ${JSON.stringify(items)}`)
    assert.ok(mdItem && /\d+%/.test(mdItem), `note listed with how far: ${JSON.stringify(items)}`)
    assert.ok(items.indexOf(mdItem) < items.indexOf(pdfItem), 'most recent first')
    await page.screenshot({ path: path.join(APP, 'test-results', 'continue-reading.png') })
    console.log(`2. after a restart, an empty tab lists: ${items.map((t) => t.replace(/\n/g, ' · ')).join(' | ')}`)

    // ---- Each reopens where it was ----------------------------------------
    await page.getByTestId('continue-reading-item').filter({ hasText: 'paper' }).click()
    await page.getByTestId('pdf-page-input').waitFor({ timeout: 20000 })
    await page.waitForFunction(() => document.querySelector('[data-testid="pdf-page-input"]')?.value === '7', null, { timeout: 10000 })
    console.log('3. the PDF reopens on page 7')

    await page.getByText('long.md', { exact: true }).first().click()
    await page.getByRole('button', { name: 'Markdown', exact: true }).click()
    await page.locator('.cm-scroller').first().waitFor({ timeout: 5000 })
    await sleep(500)
    const editorTop2 = await page.locator('.cm-scroller').first().evaluate((el) => el.scrollTop)
    assert.ok(Math.abs(editorTop2 - editorTop) < 40, `editor scroll restored (${editorTop2} vs ${editorTop})`)
    // The cursor is back on the same line: CodeMirror marks the cursor's line.
    const head = await page.evaluate(() => document.querySelector('.cm-activeLine')?.textContent ?? null)
    if (head !== null) assert.equal(head, target.text, `cursor back on "${target.text}" (found "${head}")`)
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await page.locator('.reading-prose').waitFor({ timeout: 5000 })
    await sleep(500)
    const previewTop2 = await previewScroller().evaluate((el) => el.scrollTop)
    assert.ok(Math.abs(previewTop2 - previewTop) < 40, `preview scroll restored (${previewTop2} vs ${previewTop})`)
    console.log(`4. the note reopens where it was: editor scroll ${editorTop2}px${head !== null ? `, cursor on "${head}"` : ''}; preview ${previewTop2}px`)

    console.log('\nPASS continue-reading')
  } catch (err) {
    console.error(err)
    if (page) await page.screenshot({ path: path.join(APP, 'test-results', 'continue-reading-failure.png') }).catch(() => {})
    process.exitCode = 1
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

main().then(() => process.exit(process.exitCode || 0))
