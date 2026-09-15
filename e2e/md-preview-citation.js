// E2E: [cite:...] tokens in markdown preview render as clickable buttons that
// navigate the PDF viewer to the cited page with a highlight.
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

function createFixtureLibrary() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-mdcite-'))
  const pdfName = 'citation-target.pdf'
  const pdfPath = path.join(rootDir, pdfName)
  const pages = []
  for (let i = 1; i <= 10; i++) {
    pages.push(`Page ${i} content - ${i === 7 ? 'TARGET CITATION BLOCK HERE' : 'filler text for testing'}`)
  }
  fs.writeFileSync(pdfPath, buildPdf(pages), 'binary')

  const hash = getFileHash(pdfPath)
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  fs.mkdirSync(indexDir, { recursive: true })
  const stat = fs.statSync(pdfPath)
  const blocks = [
    { blockId: 'pdf-block-0', page: 7, bbox: [0.12, 0.85, 0.4, 0.1], text: 'TARGET CITATION BLOCK HERE' }
  ]
  const metadata = {
    title: 'citation-target',
    pageCount: 10,
    indexedAt: new Date().toISOString(),
    fileHash: hash,
    fileMtime: stat.mtimeMs,
    // Fixtures hand-write an index; without a version the app treats it as
    // written by an older extractor and rebuilds it, wiping the fixture.
    indexerVersion: require('./helpers/indexer-version')(),
    filePath: pdfPath
  }
  fs.writeFileSync(path.join(indexDir, 'blocks.json'), JSON.stringify(blocks, null, 2))
  fs.writeFileSync(path.join(indexDir, 'metadata.json'), JSON.stringify(metadata, null, 2))

  const mdName = 'notes.md'
  const filler = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of filler text to push the citation far down the document.`).join('\n\n')
  fs.writeFileSync(
    path.join(rootDir, mdName),
    `# Reading Notes\n\n${filler}\n\nThe key result is stated on page seven [cite:${hash}:pdf-block-0].\n\n- A list item citation too [cite:${hash}:pdf-block-0]\n`
  )

  return { rootDir, pdfName, mdName, hash }
}

async function main() {
  const fixture = createFixtureLibrary()
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')
  fs.mkdirSync(artifactsDir, { recursive: true })

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      env: {
        ...process.env,
        LOCAL_READER_E2E: '1',
        LOCAL_READER_E2E_ROOT_DIR: fixture.rootDir
      }
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')

    // Open notes.md from the file tree
    const mdEntry = page.getByText(fixture.mdName, { exact: true }).first()
    await mdEntry.waitFor({ state: 'visible', timeout: 15000 })
    await mdEntry.click()
    console.log('Step 1: opened notes.md')

    // Switch to preview mode
    const previewBtn = page.getByText('Preview', { exact: true }).first()
    await previewBtn.waitFor({ state: 'visible', timeout: 10000 })
    await previewBtn.click()
    console.log('Step 2: switched to preview')

    // Citation buttons should render (two: paragraph + list item)
    const citeButtons = page.getByTestId('twr-citation-button')
    await citeButtons.first().waitFor({ state: 'visible', timeout: 10000 })
    const count = await citeButtons.count()
    assert.ok(count >= 2, `Expected >= 2 citation buttons in preview, got ${count}`)
    await page.screenshot({ path: path.join(artifactsDir, 'mdcite-01-preview.png') })
    console.log(`Step 3: ${count} citation buttons rendered`)

    // Click the first citation → PDF opens on page 7 with highlight
    await citeButtons.first().click()
    const fileName = page.getByTestId('pdf-file-name')
    await fileName.waitFor({ state: 'visible', timeout: 15000 })
    assert.equal((await fileName.textContent())?.trim(), fixture.pdfName)
    console.log('Step 4: PDF opened')

    await page.waitForFunction(
      () => document.querySelector('[data-testid="pdf-highlight"]') !== null,
      { timeout: 30000 }
    )
    await page.waitForTimeout(2000)
    const pageInput = page.getByTestId('pdf-page-input')
    const currentPage = await pageInput.inputValue()
    assert.equal(currentPage, '7', `Expected PDF on page 7, got ${currentPage}`)
    await page.screenshot({ path: path.join(artifactsDir, 'mdcite-02-pdf.png') })
    console.log('Step 5: PDF on page 7 with highlight')

    // Back from the PDF must return to the markdown, restored to the same
    // scroll position (the citation was deep in the document)
    await page.getByTitle('Go back (previous file)').click()
    await page.getByText('Reading Notes', { exact: true }).first().waitFor({ state: 'visible', timeout: 10000 })
    await page.waitForTimeout(600)
    const scrollTop = await page.evaluate(() => {
      const el = document.querySelector('.reading-prose')?.parentElement
      return el ? el.scrollTop : -1
    })
    assert.ok(scrollTop > 500, `markdown should be restored deep in the doc, scrollTop=${scrollTop}`)
    console.log(`Step 6: back returned to markdown at scrollTop=${scrollTop}`)

    console.log('\n✓ Markdown preview citation flow passed!')
  } catch (error) {
    if (page) {
      await page
        .screenshot({ path: path.join(artifactsDir, 'mdcite-failure.png'), fullPage: true })
        .catch(() => {})
    }
    throw error
  } finally {
    if (app) await app.close().catch(() => {})
    fs.rmSync(fixture.rootDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
