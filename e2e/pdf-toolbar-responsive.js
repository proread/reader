// E2E: at narrow center-panel widths, the PDF toolbar folds secondary
// controls (notes, listen, fit) into the "More" menu instead of cramming
// everything inline, and the filename's max-width shrinks with the panel.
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
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-toolbar-resp-'))
  fs.writeFileSync(path.join(rootDir, 'a-genuinely-quite-long-filename-for-testing.pdf'), buildPdf('Hello'), 'binary')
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
    await page.getByText('a-genuinely-quite-long-filename-for-testing.pdf', { exact: true }).first().click()
    await page.getByTestId('pdf-file-name').waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(500)

    // Wide: secondary controls are inline, filename gets a generous max-width.
    const wideState = await page.evaluate(() => ({
      notesInline: !!document.querySelector('[data-testid="notes-toggle"]'),
      fileNameMaxWidth: parseInt(document.querySelector('[data-testid="pdf-file-name"]').style.maxWidth, 10),
    }))
    assert.ok(wideState.notesInline, 'notes toggle should be inline at full width')
    assert.ok(wideState.fileNameMaxWidth >= 150, `filename max-width too small at full width: ${wideState.fileNameMaxWidth}`)
    console.log('Step 1: full-width toolbar shows secondary controls inline')

    // Narrow the center panel by dragging the terminal's resize handle left
    // (this is the actual center-panel width the toolbar responds to — not
    // the window width, which the app's multi-pane layout constrains separately).
    const handle = await page.evaluate(() => {
      const handles = Array.from(document.querySelectorAll('div.cursor-col-resize'))
      const h = handles[handles.length - 1]
      const r = h.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    await page.mouse.move(handle.x, handle.y)
    await page.mouse.down()
    await page.mouse.move(handle.x - 700, handle.y, { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(500)

    const narrowState = await page.evaluate(() => ({
      notesInline: !!document.querySelector('[data-testid="notes-toggle"]'),
      speechInline: !!document.querySelector('[data-testid="speech-toggle-button"]'),
      fileNameMaxWidth: parseInt(document.querySelector('[data-testid="pdf-file-name"]').style.maxWidth, 10),
    }))
    assert.ok(!narrowState.notesInline, 'notes toggle should fold into the More menu at narrow width')
    assert.ok(!narrowState.speechInline, 'listen toggle should fold into the More menu at narrow width')
    assert.ok(narrowState.fileNameMaxWidth < wideState.fileNameMaxWidth, 'filename max-width should shrink with the panel')
    console.log(`Step 2: narrow toolbar folds secondary controls into More (filename max-width ${narrowState.fileNameMaxWidth}px)`)

    // The folded controls are reachable from the More menu instead.
    await page.getByTestId('pdf-more-menu-button').click()
    await page.getByTestId('pdf-more-menu').waitFor({ state: 'visible', timeout: 5000 })
    await page.getByText('Notes & Highlights', { exact: true }).waitFor({ state: 'visible', timeout: 5000 })
    await page.getByText('Listen (read aloud)', { exact: true }).waitFor({ state: 'visible', timeout: 5000 })
    console.log('Step 3: folded controls are reachable from the More menu')

    await page.screenshot({ path: path.join(artifactsDir, 'pdf-toolbar-responsive.png') })
    console.log('\n✓ PDF toolbar responsive e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'pdf-toolbar-responsive-failure.png'), fullPage: true }).catch(() => {})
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
