// E2E: highlighting a selection that spans MULTIPLE paragraphs (index
// blocks) must work — and must paint bands across all covered blocks.
//
// Regression: createHighlight required a single index block to contain the
// first 80 normalized chars of the selection. A cross-paragraph (or
// cross-page) selection starts in block A and continues into block B, so no
// block contained the prefix and the user got "Could not locate that
// passage in the document index". Matching was also exact-char, so unicode
// differences between DOM text and index text (curly quotes, em-dashes,
// ligatures) broke even single-paragraph highlights on real books.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

// Two paragraphs, two lines each. The PDF renders straight quotes; the
// index text (below) deliberately uses curly quotes + em-dash to mimic the
// real-world extraction mismatch.
const P1L1 = 'The standalone business was deteriorating before the deal.'
const P1L2 = 'Revenue declined from 6.53 billion to 6.22 billion in 2025.'
const P2L1 = 'The balance sheet was the binding constraint for the firm.'
const P2L2 = 'It was born leveraged with 9.5 billion of debt at spinoff.'

function escapePdfText(text) { return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') }
function buildPdf() {
  const objects = new Map()
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>')
  objects.set(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  const content = [
    'BT /F1 12 Tf 72 700 Td',
    `(${escapePdfText(P1L1)}) Tj`, '0 -18 Td',
    `(${escapePdfText(P1L2)}) Tj`, '0 -36 Td',
    `(${escapePdfText(P2L1)}) Tj`, '0 -18 Td',
    `(${escapePdfText(P2L2)}) Tj`,
    'ET',
  ].join('\n')
  objects.set(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>')
  objects.set(4, `<< /Length ${Buffer.byteLength(content, 'utf8')} >>\nstream\n${content}\nendstream`)
  objects.set(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (let id = 1; id <= 5; id++) { offsets[id] = Buffer.byteLength(pdf, 'utf8'); pdf += `${id} 0 obj\n${objects.get(id)}\nendobj\n` }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8')
  pdf += 'xref\n0 6\n0000000000 65535 f \n'
  for (let id = 1; id <= 5; id++) pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return pdf
}

function createFixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-xpara-'))
  const pdfPath = path.join(rootDir, 'p.pdf')
  fs.writeFileSync(pdfPath, buildPdf(), 'binary')
  const stat = fs.statSync(pdfPath)
  const fd = fs.openSync(pdfPath, 'r')
  const buf = Buffer.alloc(Math.min(65536, stat.size))
  fs.readSync(fd, buf, 0, buf.length, 0)
  fs.closeSync(fd)
  const hash = crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  fs.mkdirSync(indexDir, { recursive: true })
  // Two paragraph blocks; index text uses CURLY quotes and an EM-DASH where
  // the PDF has straight ASCII — the unicode-mismatch half of the regression.
  const b1 = `${P1L1} ${P1L2}`.replace("Revenue", '“Revenue”')
  const b2 = `${P2L1} ${P2L2}`.replace('leveraged with', 'leveraged — with')
  fs.writeFileSync(path.join(indexDir, 'blocks.json'), JSON.stringify([
    { blockId: 'pdf-block-0', page: 1, bbox: [0.1, 0.09, 0.8, 0.06], text: b1 },
    { blockId: 'pdf-block-1', page: 1, bbox: [0.1, 0.16, 0.8, 0.06], text: b2 },
  ]))
  fs.writeFileSync(path.join(indexDir, 'metadata.json'), JSON.stringify({
    title: 'p', pageCount: 1, indexedAt: new Date().toISOString(),
    fileHash: hash, fileMtime: stat.mtimeMs, filePath: pdfPath, indexerVersion: require('./helpers/indexer-version')(),
  }))
  return { rootDir, pdfPath }
}

async function main() {
  const { rootDir, pdfPath } = createFixture()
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
    await page.getByText('p.pdf', { exact: true }).first().click()
    await page.getByTestId('pdf-file-name').waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(2500)

    // Drag-select from mid paragraph 1 into paragraph 2 (crosses blocks).
    const pts = await page.evaluate(({ startNeedle, endNeedle }) => {
      const spans = Array.from(document.querySelectorAll('.react-pdf__Page__textContent span'))
      const s1 = spans.find(s => (s.textContent || '').includes(startNeedle))
      const s2 = spans.find(s => (s.textContent || '').includes(endNeedle))
      if (!s1 || !s2) return null
      const r1 = s1.getBoundingClientRect()
      const r2 = s2.getBoundingClientRect()
      return {
        from: { x: r1.left + r1.width * 0.3, y: r1.top + r1.height / 2 },
        to: { x: r2.left + r2.width * 0.6, y: r2.top + r2.height / 2 },
      }
    }, { startNeedle: 'Revenue declined', endNeedle: 'balance sheet' })
    assert.ok(pts, 'could not find the target text spans')
    await page.mouse.move(pts.from.x, pts.from.y)
    await page.mouse.down()
    await page.mouse.move(pts.to.x, pts.to.y, { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(700)

    const selText = await page.evaluate(() => window.getSelection()?.toString() || '')
    assert.ok(selText.includes('billion') && selText.includes('balance sheet'), `selection did not span paragraphs: "${selText}"`)
    console.log('Step 1: selection spans two paragraphs')

    // No "could not locate" alert may fire.
    let alerted = null
    await page.exposeBinding('__testAlert', (_s, msg) => { alerted = msg })
    await page.evaluate(() => { window.alert = (m) => window.__testAlert(String(m)) })

    await page.getByText('Highlight', { exact: true }).click()
    await page.waitForTimeout(2000)
    assert.equal(alerted, null, `highlight failed with alert: "${alerted}"`)
    console.log('Step 2: no "could not locate" alert')

    const sidecar = fs.readFileSync(`${pdfPath}.md`, 'utf8')
    assert.ok(sidecar.includes('pdf-block-0'), 'highlight not anchored to the starting block')
    console.log('Step 3: highlight saved, anchored to the starting block')

    // Both blocks' bands must paint (multi-block coverage at render time).
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="pdf-annotation-highlight"]').length >= 2,
      undefined, { timeout: 10000 }
    )
    console.log('Step 4: highlight painted across both paragraphs')

    await page.screenshot({ path: path.join(artifactsDir, 'pdf-cross-paragraph-highlight.png') })
    console.log('\n✓ Cross-paragraph highlight e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'pdf-cross-paragraph-highlight-failure.png'), fullPage: true }).catch(() => {})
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
