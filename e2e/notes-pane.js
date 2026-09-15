// E2E: notes pane — the sidecar opens beside the book in split view, and a
// citation clicked there navigates the book itself.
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
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-notespane-'))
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

  // An existing highlight to read in the pane
  execFileSync('node', [cli, 'notes', 'add', '--file', fx.pdfPath, '--block', 'pdf-block-0',
    '--quote', 'TARGET CITATION BLOCK HERE', '--note', 'The central claim.',
    '--tags', 'keyclaim', '--section', 'Results'], { encoding: 'utf-8' })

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
    console.log('Step 1: book open')

    // Toolbar button swaps the reading pane over to the sidecar. Notes take
    // the whole pane rather than splitting it — a split leaves neither side
    // enough width to read.
    await page.getByTestId('notes-toggle').first().click()
    await page.waitForTimeout(1500)
    assert.equal(await page.getByTestId('pdf-file-name').count(), 0, 'book still shown — notes should replace it, not split')
    // The notes pane renders the sidecar as markdown preview. Check for the
    // rendered prose container rather than the filename — the file tree also
    // shows "paper.pdf.md", which would make a text search pass spuriously.
    await page.locator('.reading-prose').first().waitFor({ state: 'visible', timeout: 15000 })
    assert.ok(
      (await page.getByText('The central claim.', { exact: false }).count()) > 0,
      'note body not rendered in the pane'
    )
    await page.screenshot({ path: path.join(artifactsDir, 'notes-pane.png') })
    console.log('Step 2: notes replaced the book in the reading pane')

    // Notes open in preview, so citations already render as buttons
    const citeButtons = page.getByTestId('twr-citation-button')
    await citeButtons.first().waitFor({ state: 'visible', timeout: 10000 })
    console.log('Step 3: notes render with clickable citations')

    // Clicking a citation reopens the book at the cited passage
    await citeButtons.first().click()
    await page.waitForFunction(
      () => document.querySelector('[data-testid="pdf-highlight"]') !== null,
      undefined, { timeout: 30000 }
    )
    await page.waitForTimeout(1800)
    const pageNum = await page.getByTestId('pdf-page-input').first().inputValue()
    assert.equal(pageNum, '7', `book should have jumped to page 7, got ${pageNum}`)
    console.log('Step 4: citation in the notes reopened the book at the passage')

    // Back into the notes, then the header offers the way out again
    await page.getByTestId('notes-toggle').first().click()
    await page.waitForTimeout(1200)
    await page.locator('.reading-prose').first().waitFor({ state: 'visible', timeout: 15000 })
    await page.getByTestId('notes-back').click()
    await page.waitForTimeout(1200)
    assert.equal(await page.locator('.reading-prose').count(), 0, 'notes still shown after going back')
    assert.ok(await page.getByTestId('pdf-file-name').count() >= 1, 'did not return to the book')
    console.log('Step 5: header button returns from notes to the book')

    // Frontmatter must not render as body text, and an empty sidecar should
    // explain itself rather than showing a bare "source:/hash:" header.
    await page.getByTestId('notes-toggle').first().click()
    await page.waitForTimeout(1500)
    const paneText = await page.locator('.reading-prose').first().innerText().catch(() => '')
    assert.ok(!/hash:\s*[a-f0-9]{8}/.test(paneText), `frontmatter leaked into the pane: ${paneText.slice(0, 80)}`)
    console.log('Step 6: frontmatter is not rendered as content')

    console.log('\n\u2713 Notes pane passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'notes-pane-failure.png'), fullPage: true }).catch(() => {})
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
