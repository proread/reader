// E2E: PDFs with an outline/bookmark tree get a "Table of contents" (three
// lines) button in the toolbar; clicking a chapter jumps to its page.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

// Hand-built PDF: 2 pages, a real /Outlines tree with explicit-destination
// entries (array dest, not named — exercises both resolution paths since
// pdf.js hands array dests straight through and only looks up named ones).
function buildPdfWithOutline() {
  const page1Content = 'BT /F1 24 Tf 72 720 Td (Page One) Tj ET'
  const page2Content = 'BT /F1 24 Tf 72 720 Td (Page Two) Tj ET'
  const objects = new Map()
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R /PageMode /UseOutlines >>')
  objects.set(2, '<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>')
  objects.set(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>')
  objects.set(4, `<< /Length ${Buffer.byteLength(page1Content, 'utf8')} >>\nstream\n${page1Content}\nendstream`)
  objects.set(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  objects.set(6, '<< /Type /Outlines /First 7 0 R /Last 10 0 R /Count 2 >>')
  objects.set(7, '<< /Title (Chapter One) /Parent 6 0 R /Next 10 0 R /Dest [3 0 R /XYZ null null null] >>')
  objects.set(8, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 9 0 R >>')
  objects.set(9, `<< /Length ${Buffer.byteLength(page2Content, 'utf8')} >>\nstream\n${page2Content}\nendstream`)
  objects.set(10, '<< /Title (Chapter Two) /Parent 6 0 R /Prev 7 0 R /Dest [8 0 R /XYZ null null null] >>')

  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (let id = 1; id <= 10; id++) {
    offsets[id] = Buffer.byteLength(pdf, 'utf8')
    pdf += `${id} 0 obj\n${objects.get(id)}\nendobj\n`
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8')
  pdf += `xref\n0 11\n0000000000 65535 f \n`
  for (let id = 1; id <= 10; id++) pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size 11 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return pdf
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-toc-'))
  fs.writeFileSync(path.join(rootDir, 'book.pdf'), buildPdfWithOutline(), 'binary')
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
    await page.getByText('book.pdf', { exact: true }).first().click()
    await page.getByTestId('pdf-file-name').waitFor({ state: 'visible', timeout: 15000 })

    const tocButton = page.getByTestId('pdf-toc-toggle')
    await tocButton.waitFor({ state: 'visible', timeout: 15000 })
    console.log('Step 1: TOC button appears for a PDF with an outline')

    await tocButton.click()
    const panel = page.getByTestId('pdf-toc-panel')
    await panel.waitFor({ state: 'visible', timeout: 5000 })
    await page.getByText('Chapter One', { exact: true }).waitFor({ state: 'visible', timeout: 5000 })
    await page.getByText('Chapter Two', { exact: true }).waitFor({ state: 'visible', timeout: 5000 })
    console.log('Step 2: TOC panel lists both chapters')

    await page.getByText('Chapter Two', { exact: true }).click()
    await page.waitForFunction(
      () => document.querySelector('[data-testid="pdf-page-input"]')?.value === '2',
      undefined, { timeout: 10000 }
    )
    await panel.waitFor({ state: 'hidden', timeout: 5000 })
    console.log('Step 3: clicking a chapter jumps to its page and closes the panel')

    await page.screenshot({ path: path.join(artifactsDir, 'pdf-chapter-nav.png') })
    console.log('\n✓ PDF chapter nav e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'pdf-chapter-nav-failure.png'), fullPage: true }).catch(() => {})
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
