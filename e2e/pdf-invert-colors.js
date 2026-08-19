// E2E: PDF viewer's "More" menu offers an "Invert Colors" toggle that
// applies a CSS invert filter to the rendered page and persists across
// sessions (localStorage), like macOS's Invert Colors / a night-mode reader.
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
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-invert-'))
  fs.writeFileSync(path.join(rootDir, 'paper.pdf'), buildPdf('Invert me'), 'binary')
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
    await page.waitForTimeout(1500)

    const pageWrapper = page.locator('[data-testid="pdf-page"]').first().locator('.relative > div').first()
    const filterBefore = await pageWrapper.evaluate((el) => getComputedStyle(el).filter)
    assert.equal(filterBefore, 'none', `expected no filter before toggling, got ${filterBefore}`)
    console.log('Step 1: page renders without a filter by default')

    await page.getByTestId('pdf-more-menu-button').click()
    await page.getByTestId('pdf-more-menu').waitFor({ state: 'visible', timeout: 5000 })
    await page.getByTestId('pdf-invert-colors-toggle').click()
    await page.waitForTimeout(300)

    const filterAfter = await pageWrapper.evaluate((el) => getComputedStyle(el).filter)
    assert.ok(filterAfter.includes('invert'), `expected invert filter, got ${filterAfter}`)
    console.log('Step 2: Invert Colors applies a CSS invert filter to the page')

    const stored = await page.evaluate(() => localStorage.getItem('proread-pdf-invert'))
    assert.equal(stored, 'true', 'invert preference not persisted to localStorage')
    console.log('Step 3: preference persisted to localStorage')

    // Toggling again shows a checkmark state and turns it back off
    await page.getByTestId('pdf-more-menu-button').click()
    await page.getByTestId('pdf-invert-colors-toggle').waitFor({ state: 'visible', timeout: 5000 })
    await page.getByTestId('pdf-invert-colors-toggle').click()
    await page.waitForTimeout(300)
    const filterOff = await pageWrapper.evaluate((el) => getComputedStyle(el).filter)
    assert.equal(filterOff, 'none', `expected filter removed after second toggle, got ${filterOff}`)
    console.log('Step 4: toggling again removes the filter')

    await page.screenshot({ path: path.join(artifactsDir, 'pdf-invert-colors.png') })
    console.log('\n✓ PDF invert colors e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'pdf-invert-colors-failure.png'), fullPage: true }).catch(() => {})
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
