// E2E: region highlights — drag a rectangle over a PDF page to mark a figure,
// and have it persist and re-render independently of the text index.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

function escapePdfText(text) {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

function buildPdf(pages) {
  const pageIds = []
  const contentIds = []
  let nextId = 3
  for (let i = 0; i < pages.length; i++) {
    pageIds.push(nextId++)
    contentIds.push(nextId++)
  }
  const fontId = nextId++
  const objects = new Map()
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>')
  objects.set(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`)
  for (let i = 0; i < pages.length; i++) {
    const text = escapePdfText(pages[i])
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

function getFileHash(filePath) {
  const stat = fs.statSync(filePath)
  const fd = fs.openSync(filePath, 'r')
  const buf = Buffer.alloc(Math.min(65536, stat.size))
  fs.readSync(fd, buf, 0, buf.length, 0)
  fs.closeSync(fd)
  return crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
}






function createFixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-region-'))
  const pdfName = 'paper.pdf'
  const pdfPath = path.join(rootDir, pdfName)
  fs.writeFileSync(pdfPath, buildPdf(['Page 1 with a figure below', 'Page 2']), 'binary')

  const hash = getFileHash(pdfPath)
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  fs.mkdirSync(indexDir, { recursive: true })
  const stat = fs.statSync(pdfPath)
  fs.writeFileSync(path.join(indexDir, 'blocks.json'), JSON.stringify([
    { blockId: 'pdf-block-0', page: 1, bbox: [0.1, 0.1, 0.5, 0.05], text: 'Page 1 with a figure below' }
  ], null, 2))
  fs.writeFileSync(path.join(indexDir, 'metadata.json'), JSON.stringify({
    title: 'paper', pageCount: 2, indexedAt: new Date().toISOString(),
    fileHash: hash, fileMtime: stat.mtimeMs, filePath: pdfPath,
    // Fixtures hand-write an index; without a version the app treats it as
    // written by an older extractor and rebuilds it, wiping the fixture.
    indexerVersion: require('./helpers/indexer-version')(),
  }, null, 2))
  return { rootDir, pdfName, pdfPath, hash }
}

async function main() {
  const fx = createFixture()
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')
  fs.mkdirSync(artifactsDir, { recursive: true })
  const cli = path.join(appDir, 'resources', 'proread.cjs')
  const { execFileSync } = require('node:child_process')
  const sidecar = `${fx.pdfPath}.md`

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

    // --- Drag a region over page 1 ---
    await page.getByTestId('region-toggle').click()
    const pageBox = await page.locator('[data-page="1"] .relative').first().boundingBox()
    assert.ok(pageBox, 'page 1 has no bounding box')
    const x0 = pageBox.x + pageBox.width * 0.25
    const y0 = pageBox.y + pageBox.height * 0.45
    const x1 = pageBox.x + pageBox.width * 0.75
    const y1 = pageBox.y + pageBox.height * 0.70
    await page.mouse.move(x0, y0)
    await page.mouse.down()
    await page.mouse.move(x0 + (x1 - x0) / 2, y0 + (y1 - y0) / 2, { steps: 5 })
    await page.locator('[data-testid="region-marquee"]').waitFor({ state: 'visible', timeout: 5000 })
    await page.mouse.move(x1, y1, { steps: 5 })
    await page.mouse.up()
    console.log('Step 1: dragged a region over the page')

    // --- Persisted with an explicit page + bbox ---
    const deadline = Date.now() + 15000
    while (!fs.existsSync(sidecar) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250))
    }
    assert.ok(fs.existsSync(sidecar), 'region was not persisted')
    const raw = fs.readFileSync(sidecar, 'utf-8')
    assert.ok(/"r":\{"p":1,"b":\[/.test(raw), `region meta missing: ${raw}`)
    assert.ok(raw.includes('Region — page 1'), 'region quote missing')
    assert.ok(raw.includes('#figure'), 'region not tagged #figure')
    console.log('Step 2: region persisted with page + bbox')

    // The CLI (a separate implementation) must read it back intact
    const listed = JSON.parse(execFileSync('node', [cli, 'notes', 'list', '--file', fx.pdfPath, '--json'], { encoding: 'utf-8' }))
    const region = listed.annotations[0]
    assert.ok(region.region, 'CLI did not parse the region')
    assert.equal(region.region.page, 1)
    assert.ok(Math.abs(region.region.bbox[0] - 0.25) < 0.06, `bbox x off: ${region.region.bbox[0]}`)
    assert.ok(Math.abs(region.region.bbox[2] - 0.5) < 0.08, `bbox width off: ${region.region.bbox[2]}`)
    console.log('Step 3: CLI reads the region back with correct geometry')

    // --- Rendered on the page ---
    const hl = page.getByTestId('pdf-annotation-highlight')
    await hl.first().waitFor({ state: 'attached', timeout: 15000 })
    assert.equal(await hl.count(), 1, 'region highlight not rendered')
    await page.screenshot({ path: path.join(artifactsDir, 'region-highlight.png') })
    console.log('Step 4: region rendered on the page')

    // --- Survives the text index being wiped (geometric anchor, not index) ---
    fs.rmSync(path.join(fx.rootDir, '.proread', 'indexes'), { recursive: true, force: true })
    await page.getByText(fx.pdfName, { exact: true }).first().click()
    await page.waitForTimeout(2500)
    const stillThere = JSON.parse(execFileSync('node', [cli, 'notes', 'list', '--file', fx.pdfPath, '--json'], { encoding: 'utf-8' }))
    assert.equal(stillThere.annotations.length, 1, 'region lost when the index was removed')
    assert.ok(stillThere.annotations[0].region, 'region anchor lost')
    console.log('Step 5: region survives loss of the text index')

    console.log('\n\u2713 Region highlights passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'region-failure.png'), fullPage: true }).catch(() => {})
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
