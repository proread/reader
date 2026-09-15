// E2E regression for: selecting a few words inside a multi-line paragraph
// highlighted the whole paragraph visually (even though the saved highlight
// data — blockId + quote — was correct). The renderer used the whole source
// block's bbox instead of locating the selected words in the live text
// layer. This builds a 3-line paragraph on one PDF page indexed as a single
// block (matching how the real indexer merges lines into paragraphs), then
// selects a few words from the middle of line 1 and checks the rendered
// highlight is line-sized, not paragraph-sized.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

const LINE1 = 'In the last chapter, we used PIPES, a mid-sized plumbing firm'
const LINE2 = 'to show how Sources and Uses of Funds and ratio analysis works'
const LINE3 = 'health of a firm that was growing quickly but short on cash'
const SELECTED_SUBSTRING = 'ter, we used PIPES,' // mirrors the reported bug: mid-word to mid-word

function escapePdfText(text) {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

function buildMultiLinePdf(lines) {
  const objects = new Map()
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>')
  objects.set(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  const content = [
    'BT /F1 14 Tf 72 700 Td',
    `(${escapePdfText(lines[0])}) Tj`,
    '0 -20 Td',
    `(${escapePdfText(lines[1])}) Tj`,
    '0 -20 Td',
    `(${escapePdfText(lines[2])}) Tj`,
    'ET',
  ].join('\n')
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

function getFileHash(filePath) {
  const stat = fs.statSync(filePath)
  const fd = fs.openSync(filePath, 'r')
  const buf = Buffer.alloc(Math.min(65536, stat.size))
  fs.readSync(fd, buf, 0, buf.length, 0)
  fs.closeSync(fd)
  return crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
}

function createFixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-tightbbox-'))
  const pdfName = 'paragraph.pdf'
  const pdfPath = path.join(rootDir, pdfName)
  fs.writeFileSync(pdfPath, buildMultiLinePdf([LINE1, LINE2, LINE3]), 'binary')

  const hash = getFileHash(pdfPath)
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  fs.mkdirSync(indexDir, { recursive: true })
  const stat = fs.statSync(pdfPath)
  // One block for the whole 3-line paragraph — mirrors the real indexer
  // merging consecutive lines into a single paragraph-level block.
  const paragraphText = `${LINE1} ${LINE2} ${LINE3}`
  const blocks = [{
    blockId: 'pdf-block-0',
    page: 1,
    // Whole-paragraph bbox spanning all three lines (normalized, top-left
    // origin) — this is what the old code rendered for ANY selection inside it.
    bbox: [0.1, 0.1, 0.8, 0.12],
    text: paragraphText,
  }]
  fs.writeFileSync(path.join(indexDir, 'blocks.json'), JSON.stringify(blocks, null, 2))
  fs.writeFileSync(path.join(indexDir, 'metadata.json'), JSON.stringify({
    title: 'paragraph', pageCount: 1, indexedAt: new Date().toISOString(),
    fileHash: hash, fileMtime: stat.mtimeMs, filePath: pdfPath, indexerVersion: require('./helpers/indexer-version')(),
  }, null, 2))
  return { rootDir, pdfName, pdfPath, hash }
}

async function main() {
  const fx = createFixture()
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')
  fs.mkdirSync(artifactsDir, { recursive: true })

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir, args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: fx.rootDir },
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText(fx.pdfName, { exact: true }).first().click()
    await page.getByTestId('pdf-file-name').waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(2500)

    // Select a substring in the middle of line 1 only — like selecting a
    // few words with the mouse, not the whole span/line.
    const selectionInfo = await page.evaluate(({ line1, needle }) => {
      const spans = Array.from(document.querySelectorAll('.react-pdf__Page__textContent span'))
      const target = spans.find((s) => (s.textContent || '').includes(line1.slice(0, 20)))
      if (!target || !target.firstChild) return null
      const textNode = target.firstChild
      const full = textNode.textContent || ''
      const start = full.indexOf(needle)
      if (start === -1) return null
      const range = document.createRange()
      range.setStart(textNode, start)
      range.setEnd(textNode, start + needle.length)
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      const rect = range.getBoundingClientRect()
      target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      return { selectedText: sel.toString(), rectHeight: rect.height }
    }, { line1: LINE1, needle: SELECTED_SUBSTRING })

    assert.ok(selectionInfo, 'could not select the target substring in the text layer')
    assert.equal(selectionInfo.selectedText, SELECTED_SUBSTRING)
    console.log(`Step 1: selected "${selectionInfo.selectedText}" (native selection height ${selectionInfo.rectHeight.toFixed(1)}px)`)

    const highlightBtn = page.getByText('Highlight', { exact: true }).first()
    await highlightBtn.waitFor({ state: 'visible', timeout: 10000 })
    await highlightBtn.click()
    console.log('Step 2: clicked Highlight')

    const sidecar = `${fx.pdfPath}.md`
    const deadline = Date.now() + 15000
    while (!fs.existsSync(sidecar) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250))
    }
    assert.ok(fs.existsSync(sidecar), 'app did not write the sidecar')
    const sidecarText = fs.readFileSync(sidecar, 'utf-8')
    assert.ok(sidecarText.includes(SELECTED_SUBSTRING), 'saved quote does not match the selection')
    console.log('Step 3: saved highlight data has the correct (short) quote')

    // --- The visual bug: rendered highlight box must be line-sized, not
    // paragraph-sized (which would span all 3 lines / ~12% of an 792pt page).
    // Tightening happens async (annotation reload -> text layer search ->
    // state update), so poll rather than reading the box once.
    const highlight = page.getByTestId('pdf-annotation-highlight').first()
    await highlight.waitFor({ state: 'visible', timeout: 10000 })

    const pageEl = page.locator('[data-testid="pdf-page"]').first()
    const pageBox = await pageEl.boundingBox()
    assert.ok(pageBox, 'page has no bounding box')

    let heightRatio = Infinity
    let lastBoxHeight = 0
    const deadline2 = Date.now() + 10000
    while (Date.now() < deadline2) {
      const box = await highlight.boundingBox()
      if (box) {
        lastBoxHeight = box.height
        heightRatio = box.height / pageBox.height
        // The whole-paragraph block bbox is 12% of page height (3 lines). A
        // correctly tightened single-line highlight should be well under half that.
        if (heightRatio < 0.06) break
      }
      await new Promise((r) => setTimeout(r, 300))
    }
    console.log(`Step 4: highlight box height ${lastBoxHeight.toFixed(1)}px (${(heightRatio * 100).toFixed(1)}% of page height ${pageBox.height.toFixed(1)}px)`)
    assert.ok(heightRatio < 0.06, `highlight height ratio ${heightRatio.toFixed(3)} looks like a whole-paragraph box, not one line`)

    await page.screenshot({ path: path.join(artifactsDir, 'pdf-highlight-tight-bbox.png') })
    console.log('\n✓ PDF tight-highlight bbox e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'pdf-highlight-tight-bbox-failure.png'), fullPage: true }).catch(() => {})
    }
    throw error
  } finally {
    if (app) {
      await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    }
    fs.rmSync(fx.rootDir, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
