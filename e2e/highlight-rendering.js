// E2E: sidecar annotations are painted into the PDF viewer, and repaint when
// an agent edits the sidecar while the document is open. (EPUB highlights are
// drawn inside the reader frame: see e2e/epub-foliate-highlights.js.)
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
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-hl-'))
  const pdfName = 'paper.pdf'
  const pdfPath = path.join(rootDir, pdfName)
  const pages = []
  for (let i = 1; i <= 10; i++) {
    pages.push(`Page ${i} content - ${i === 7 ? 'TARGET CITATION BLOCK HERE' : 'filler text'}`)
  }
  fs.writeFileSync(pdfPath, buildPdf(pages), 'binary')

  const hash = getFileHash(pdfPath)
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  fs.mkdirSync(indexDir, { recursive: true })
  const stat = fs.statSync(pdfPath)
  fs.writeFileSync(path.join(indexDir, 'blocks.json'), JSON.stringify([
    { blockId: 'pdf-block-0', page: 7, bbox: [0.12, 0.85, 0.4, 0.1], text: 'TARGET CITATION BLOCK HERE' }
  ], null, 2))
  fs.writeFileSync(path.join(indexDir, 'metadata.json'), JSON.stringify({
    title: 'paper', pageCount: 10, indexedAt: new Date().toISOString(),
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
  const run = (args, input) => execFileSync('node', [cli, ...args], { input, encoding: 'utf-8' })

  // A highlight on the PDF, before the app opens
  run(['notes', 'add', '--file', fx.pdfPath, '--block', 'pdf-block-0', '--quote', 'TARGET CITATION BLOCK HERE',
       '--tags', 'keyclaim'])

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir, args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: fx.rootDir },
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')

    // --- PDF: highlight painted at the cited block's bbox ---
    await page.getByText(fx.pdfName, { exact: true }).first().click()
    await page.getByTestId('pdf-file-name').waitFor({ state: 'visible', timeout: 15000 })
    await page.getByTestId('pdf-page-input').fill('7')
    await page.getByTestId('pdf-page-input').press('Enter')
    const hl = page.getByTestId('pdf-annotation-highlight')
    await hl.first().waitFor({ state: 'visible', timeout: 20000 })
    const color = await hl.first().getAttribute('data-annotation-color')
    assert.ok(color && color.includes('255, 213, 0'), `expected yellow highlight, got ${color}`)
    await page.screenshot({ path: path.join(artifactsDir, 'highlights-pdf.png') })
    console.log('Step 1: PDF highlight painted from the sidecar')

    // --- Live update: an agent adds a purple #ai highlight while we watch ---
    const before = await page.getByTestId('pdf-annotation-highlight').count()
    run(['notes', 'add', '--file', fx.pdfPath, '--block', 'pdf-block-0', '--quote', 'TARGET CITATION', '--ai'])
    await page.waitForFunction(
      (n) => document.querySelectorAll('[data-testid="pdf-annotation-highlight"]').length > n,
      before, { timeout: 20000 }
    )
    const colors = await page.getByTestId('pdf-annotation-highlight').evaluateAll(
      (els) => els.map((e) => e.getAttribute('data-annotation-color'))
    )
    assert.ok(colors.some((c) => c && c.includes('175, 82, 222')), `expected a purple #ai highlight, got ${colors}`)
    console.log('Step 2: sidecar edit repainted live, agent highlight is purple')

    console.log('\n\u2713 Highlight rendering passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'highlights-failure.png'), fullPage: true }).catch(() => {})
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
