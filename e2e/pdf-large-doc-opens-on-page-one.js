// E2E regression: opening a PDF with many pages could land on the wrong
// starting page (jumping ahead, e.g. to page 5+) and leave page 1 unrendered
// (blank canvas / evicted from the virtualized visible range).
//
// Root cause: the scroll-tracking effect's first measurement ran before the
// scroll container had been laid out to its final CSS-clipped size. At that
// instant, getBoundingClientRect() on the container reported its full
// (unclipped) content height instead of the viewport height, so every
// not-yet-rendered page's tall placeholder looked "more visible" than the
// real (but not-yet-laid-out) page 1, and the viewer picked one of those as
// the starting page. Fixed by deferring the first measurement a couple of
// frames (plus a sanity bound on the measured container height as a
// backstop) in PDFViewer.tsx's scroll-tracking effect.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

const PAGE_COUNT = 60

function buildLargePdf(pageCount) {
  const objects = new Map()
  const pageIds = []
  const contentIds = []
  let nextId = 3
  for (let i = 0; i < pageCount; i++) {
    pageIds.push(nextId++)
    contentIds.push(nextId++)
  }
  const fontId = nextId++
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>')
  objects.set(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`)
  for (let i = 0; i < pageCount; i++) {
    const text = `Page ${i + 1} of ${pageCount}`
    const content = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`
    objects.set(pageIds[i], `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentIds[i]} 0 R >>`)
    objects.set(contentIds[i], `<< /Length ${Buffer.byteLength(content, 'utf8')} >>\nstream\n${content}\nendstream`)
  }
  objects.set(fontId, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (let id = 1; id < nextId; id++) {
    offsets[id] = Buffer.byteLength(pdf, 'utf8')
    pdf += `${id} 0 obj\n${objects.get(id)}\nendobj\n`
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8')
  pdf += `xref\n0 ${nextId}\n0000000000 65535 f \n`
  for (let id = 1; id < nextId; id++) {
    pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${nextId} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return pdf
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-large-'))
  fs.writeFileSync(path.join(rootDir, 'big.pdf'), buildLargePdf(PAGE_COUNT), 'binary')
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
    await page.getByText('big.pdf', { exact: true }).first().click()
    await page.getByTestId('pdf-file-name').waitFor({ state: 'visible', timeout: 15000 })

    // Poll for a couple of seconds — the bug this guards is a virtualization
    // race right after open, not a slow-load issue, so it should be wrong
    // (or right) almost immediately and stay that way.
    let pageInputVal = null
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      pageInputVal = await page.evaluate(() => document.querySelector('[data-testid="pdf-page-input"]')?.value)
      await new Promise((r) => setTimeout(r, 200))
    }
    assert.equal(pageInputVal, '1', `opened on page ${pageInputVal} instead of page 1`)
    console.log('Step 1: a large PDF opens on page 1, not some later page')

    // Page 1 must actually be in the rendered (virtualized) range with a
    // painted canvas — not evicted in favor of pages further into the doc.
    await page.waitForFunction(() => {
      const pageDiv = document.querySelector('[data-testid="pdf-page"][data-page="1"]')
      return !!pageDiv?.querySelector('canvas')
    }, undefined, { timeout: 10000 })

    const nonWhite = await page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="pdf-page"][data-page="1"] canvas')
      const ctx = canvas.getContext('2d')
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      let count = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] !== 255 || data[i + 1] !== 255 || data[i + 2] !== 255) count++
      }
      return count
    })
    assert.ok(nonWhite > 0, 'page 1 rendered but its canvas is entirely blank')
    console.log(`Step 2: page 1's canvas is painted (${nonWhite} non-white pixels)`)

    await page.screenshot({ path: path.join(artifactsDir, 'pdf-large-doc-opens-on-page-one.png') })
    console.log('\n✓ Large PDF opens-on-page-1 e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'pdf-large-doc-opens-on-page-one-failure.png'), fullPage: true }).catch(() => {})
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
