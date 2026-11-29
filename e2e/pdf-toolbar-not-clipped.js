// E2E regression: opening a PDF could leave its toolbar scrolled out of
// view (clipped by an ancestor) — the file name, page nav, zoom, and close
// button all invisible even though the PDF content rendered fine.
//
// Root cause: App.tsx's mainAreaRef wrapper div (added for the Cmd+T
// focus-toggle shortcut) is an overflow-hidden ancestor of PDFViewer's
// content. PDFViewer auto-focuses its internal scroll container on
// document load for keyboard nav (Page Up/Down); without
// `{ preventScroll: true }`, the browser's default focus behavior scrolls
// every scrollable ancestor to bring the newly-focused element into view —
// including mainAreaRef — which clips the toolbar (positioned above that
// element) out of the visible area. Fixed by passing preventScroll to that
// focus() call.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

function buildPdf(text) {
  const content = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`
  const objects = new Map()
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>')
  objects.set(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  objects.set(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>')
  objects.set(4, `<< /Length ${Buffer.byteLength(content, 'utf8')} >>\nstream\n${content}\nendstream`)
  objects.set(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (let id = 1; id <= 5; id++) {
    offsets[id] = Buffer.byteLength(pdf, 'utf8')
    pdf += `${id} 0 obj\n${objects.get(id)}\nendobj\n`
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8')
  pdf += `xref\n0 6\n0000000000 65535 f \n`
  for (let id = 1; id <= 5; id++) pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return pdf
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-toolbar-'))
  fs.writeFileSync(path.join(rootDir, 'paper.pdf'), buildPdf('Toolbar check'), 'binary')
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')
  fs.mkdirSync(artifactsDir, { recursive: true })

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir, args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir }
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('paper.pdf', { exact: true }).first().click()
    await page.getByTestId('pdf-file-name').waitFor({ state: 'visible', timeout: 15000 })
    // Give the auto-focus-for-keyboard-nav (the thing that used to trigger
    // the scroll) time to fire.
    await page.waitForTimeout(1000)

    const rect = await page.evaluate(() => {
      // Measured from the top of the reading pane (the tab bar sits above it).
      const el = document.querySelector('[data-testid="pdf-file-name"]')
      const r = el.closest('.drag-region').getBoundingClientRect()
      const paneTop = document.querySelector('[data-reading-panel="1"]').getBoundingClientRect().top
      return { top: Math.round(r.top - paneTop), height: r.height }
    })
    assert.ok(rect.top >= 0 && rect.top < 10, `toolbar scrolled out of view: top=${rect.top}`)
    assert.ok(rect.height > 0, 'toolbar has zero height')
    console.log(`Step 1: toolbar stays in view after document load (top=${rect.top})`)

    // Toolbar controls are actually clickable, not just present in the DOM.
    await page.getByTestId('pdf-more-menu-button').click({ timeout: 5000 })
    await page.getByTestId('pdf-more-menu').waitFor({ state: 'visible', timeout: 5000 })
    await page.keyboard.press('Escape')
    console.log('Step 2: toolbar buttons are interactive')

    // goToPage() (typing a page number) used the same ancestor-walking
    // scrollIntoView() the initial-load path did — same bug, same fix.
    await page.getByTestId('pdf-page-input').fill('1')
    await page.getByTestId('pdf-page-input').press('Enter')
    await page.waitForTimeout(500)
    const rectAfterJump = await page.evaluate(() => {
      // Measured from the top of the reading pane (the tab bar sits above it).
      const el = document.querySelector('[data-testid="pdf-file-name"]')
      const r = el.closest('.drag-region').getBoundingClientRect()
      const paneTop = document.querySelector('[data-reading-panel="1"]').getBoundingClientRect().top
      return { top: Math.round(r.top - paneTop), height: r.height }
    })
    assert.ok(rectAfterJump.top >= 0 && rectAfterJump.top < 10, `toolbar scrolled out of view after page jump: top=${rectAfterJump.top}`)
    console.log('Step 3: toolbar stays in view after typing a page number')

    await page.screenshot({ path: path.join(artifactsDir, 'pdf-toolbar-not-clipped.png') })
    console.log('\n✓ PDF toolbar not clipped e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'pdf-toolbar-not-clipped-failure.png'), fullPage: true }).catch(() => {})
    }
    throw error
  } finally {
    if (app) {
      await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    }
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
