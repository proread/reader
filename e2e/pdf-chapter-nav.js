// E2E: PDFs with an outline/bookmark tree get a "Table of contents" (three
// lines) button in the toolbar; clicking a chapter jumps to its page.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

// Hand-built PDF: PAGE_COUNT pages, a real /Outlines tree with
// explicit-destination entries (array dest, not named — exercises both
// resolution paths since pdf.js hands array dests straight through and only
// looks up named ones). Chapter Two points deep into the document so the
// jump requires real scrolling — a fixture where the target page is already
// on screen can't catch scroll regressions.
const PAGE_COUNT = 30
const CHAPTER_TWO_PAGE = 25

function buildPdfWithOutline() {
  const objects = new Map()
  const pageIds = []
  const contentIds = []
  let nextId = 3
  for (let i = 0; i < PAGE_COUNT; i++) {
    pageIds.push(nextId++)
    contentIds.push(nextId++)
  }
  const fontId = nextId++
  const outlinesId = nextId++
  const ch1Id = nextId++
  const ch2Id = nextId++

  objects.set(1, `<< /Type /Catalog /Pages 2 0 R /Outlines ${outlinesId} 0 R /PageMode /UseOutlines >>`)
  objects.set(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${PAGE_COUNT} >>`)
  for (let i = 0; i < PAGE_COUNT; i++) {
    const content = `BT /F1 24 Tf 72 720 Td (Page ${i + 1}) Tj ET`
    objects.set(pageIds[i], `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentIds[i]} 0 R >>`)
    objects.set(contentIds[i], `<< /Length ${Buffer.byteLength(content, 'utf8')} >>\nstream\n${content}\nendstream`)
  }
  objects.set(fontId, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  objects.set(outlinesId, `<< /Type /Outlines /First ${ch1Id} 0 R /Last ${ch2Id} 0 R /Count 2 >>`)
  objects.set(ch1Id, `<< /Title (Chapter One) /Parent ${outlinesId} 0 R /Next ${ch2Id} 0 R /Dest [${pageIds[0]} 0 R /XYZ null null null] >>`)
  objects.set(ch2Id, `<< /Title (Chapter Two) /Parent ${outlinesId} 0 R /Prev ${ch1Id} 0 R /Dest [${pageIds[CHAPTER_TWO_PAGE - 1]} 0 R /XYZ null null null] >>`)

  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (let id = 1; id < nextId; id++) {
    offsets[id] = Buffer.byteLength(pdf, 'utf8')
    pdf += `${id} 0 obj\n${objects.get(id)}\nendobj\n`
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8')
  pdf += `xref\n0 ${nextId}\n0000000000 65535 f \n`
  for (let id = 1; id < nextId; id++) pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${nextId} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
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
      (target) => document.querySelector('[data-testid="pdf-page-input"]')?.value === String(target),
      CHAPTER_TWO_PAGE, { timeout: 10000 }
    )
    await panel.waitFor({ state: 'hidden', timeout: 5000 })
    console.log('Step 3: clicking a chapter jumps to its page and closes the panel')

    // The viewport must actually MOVE to the target page — not just update
    // the page counter. Regression: the TOC feature once wrapped the scroll
    // container in a plain block div, breaking its flex-driven height bound
    // so it grew to full content height and scrollTop assignments silently
    // no-opped; the counter said page N while the viewport stayed on page 1.
    await page.waitForTimeout(1200)
    const targetInViewport = await page.evaluate((target) => {
      const p = document.querySelector(`[data-testid="pdf-page"][data-page="${target}"]`)
      if (!p) return false
      const r = p.getBoundingClientRect()
      return r.top < window.innerHeight && r.bottom > 40
    }, CHAPTER_TWO_PAGE)
    assert.ok(targetInViewport, `page counter says ${CHAPTER_TWO_PAGE} but the viewport did not scroll there`)
    console.log('Step 4: viewport actually scrolled to the target page')

    // Same nav must also work zoomed in — placeholder-height estimates used
    // to diverge from real rendered heights at zoom, landing far off target.
    for (let i = 0; i < 14; i++) {
      await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('.drag-region button'))
        const zoomLabel = btns.find((b) => b.textContent.includes('%'))
        btns[btns.indexOf(zoomLabel) + 1]?.click()
      })
      await new Promise((r) => setTimeout(r, 50))
    }
    await page.waitForTimeout(800)
    await page.getByTestId('pdf-toc-toggle').click()
    await page.getByText('Chapter One', { exact: true }).click()
    await page.waitForTimeout(1500)
    const zoomedTargetInViewport = await page.evaluate(() => {
      const p = document.querySelector('[data-testid="pdf-page"][data-page="1"]')
      if (!p) return false
      const r = p.getBoundingClientRect()
      return r.top < window.innerHeight && r.bottom > 40
    })
    assert.ok(zoomedTargetInViewport, 'zoomed TOC navigation did not scroll the viewport to the target')
    console.log('Step 5: TOC navigation works while zoomed in')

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
