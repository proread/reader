// E2E: mouse-driven text selection in the PDF viewer must survive moving the
// mouse into the selection menu, and the resulting highlight must cover just
// the selected words, not the whole paragraph block.
//
// Regression: PDFViewer passed an inline arrow to <Page
// onRenderTextLayerSuccess>. react-pdf's TextLayer effect lists that callback
// in its deps and starts with `layer.innerHTML = ''`, so every PDFViewer
// re-render (any state change) wiped and rebuilt the text layer — silently
// destroying the user's live selection (the visual vanished as the mouse
// moved to the menu) and racing tight-rect measurement against half-built
// spans (so fresh highlights fell back to the whole block bbox).
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

const L1 = 'In the last chapter, we used PIPES, a mid-sized plumbing firm'
const L2 = 'to show how Sources and Uses of Funds and ratio analysis works'
const L3 = 'health of a firm that was growing quickly but short on cash'

function escapePdfText(text) { return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') }
function buildPdf(lines) {
  const objects = new Map()
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>')
  objects.set(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  const content = ['BT /F1 14 Tf 72 700 Td', `(${escapePdfText(lines[0])}) Tj`, '0 -20 Td', `(${escapePdfText(lines[1])}) Tj`, '0 -20 Td', `(${escapePdfText(lines[2])}) Tj`, 'ET'].join('\n')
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
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-selstab-'))
  const pdfPath = path.join(rootDir, 'p.pdf')
  fs.writeFileSync(pdfPath, buildPdf([L1, L2, L3]), 'binary')
  const stat = fs.statSync(pdfPath)
  const fd = fs.openSync(pdfPath, 'r')
  const buf = Buffer.alloc(Math.min(65536, stat.size))
  fs.readSync(fd, buf, 0, buf.length, 0)
  fs.closeSync(fd)
  const hash = crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  fs.mkdirSync(indexDir, { recursive: true })
  // One block for the 3-line paragraph, same as the real indexer's grouping.
  fs.writeFileSync(path.join(indexDir, 'blocks.json'), JSON.stringify([
    { blockId: 'pdf-block-0', page: 1, bbox: [0.1, 0.08, 0.8, 0.09], text: `${L1} ${L2} ${L3}` }
  ]))
  fs.writeFileSync(path.join(indexDir, 'metadata.json'), JSON.stringify({
    title: 'p', pageCount: 1, indexedAt: new Date().toISOString(),
    fileHash: hash, fileMtime: stat.mtimeMs, filePath: pdfPath, indexerVersion: require('./helpers/indexer-version')(),
  }))
  return rootDir
}

async function main() {
  const rootDir = createFixture()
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

    // Real mouse drag over a few words of line 1 — not a programmatic Range,
    // because the regression only shows with a live user selection.
    const target = await page.evaluate((needle) => {
      const s = Array.from(document.querySelectorAll('.react-pdf__Page__textContent span'))
        .find(x => (x.textContent || '').includes(needle))
      const r = s.getBoundingClientRect()
      return { left: r.left, top: r.top, width: r.width, height: r.height }
    }, 'In the last chapter')
    const y = target.top + target.height / 2
    await page.mouse.move(target.left + target.width * 0.1, y)
    await page.mouse.down()
    await page.mouse.move(target.left + target.width * 0.4, y, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(600)

    const selText = await page.evaluate(() => window.getSelection()?.toString() || '')
    assert.ok(selText.length >= 5 && selText.length < 40, `drag selected an unexpected span: "${selText}"`)
    console.log(`Step 1: mouse drag selected "${selText}"`)

    // Move the mouse into the selection menu — the selection must survive.
    const menuBox = await page.evaluate(() => document.getElementById('selection-ask-menu')?.getBoundingClientRect().toJSON())
    assert.ok(menuBox, 'selection menu did not appear')
    await page.mouse.move(menuBox.x + menuBox.width / 2, menuBox.y + menuBox.height / 2, { steps: 6 })
    await page.waitForTimeout(500)
    const selAfterHover = await page.evaluate(() => window.getSelection()?.toString() || '')
    assert.equal(selAfterHover, selText, 'selection was destroyed by hovering the selection menu')
    console.log('Step 2: selection survives hovering the menu')

    // Click Highlight — the band must be line-sized, not the whole 3-line block.
    await page.getByText('Highlight', { exact: true }).click()
    const hl = page.getByTestId('pdf-annotation-highlight').first()
    await hl.waitFor({ state: 'visible', timeout: 10000 })
    let box = null
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      box = await hl.boundingBox()
      if (box && box.height > 0 && box.height < 40) break
      await new Promise((r) => setTimeout(r, 300))
    }
    assert.ok(box && box.height > 0, 'highlight not painted')
    assert.ok(box.height < 40, `highlight is ${box.height}px tall — looks like the whole paragraph block, not the selected words`)
    console.log(`Step 3: highlight is line-sized (${Math.round(box.height)}px tall)`)

    await page.screenshot({ path: path.join(artifactsDir, 'pdf-selection-stability.png') })
    console.log('\n✓ PDF selection stability e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'pdf-selection-stability-failure.png'), fullPage: true }).catch(() => {})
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
