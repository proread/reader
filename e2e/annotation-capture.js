// E2E: capture UI — select text to highlight, click a highlight to edit or
// delete it, and round-trip the format between the app writer and the CLI.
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
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-capture-'))
  const pdfName = 'paper.pdf'
  const pdfPath = path.join(rootDir, pdfName)
  const pages = []
  for (let i = 1; i <= 3; i++) {
    pages.push(`Page ${i} DISTINCTIVE PASSAGE ${i} for selection testing`)
  }
  fs.writeFileSync(pdfPath, buildPdf(pages), 'binary')

  const hash = getFileHash(pdfPath)
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  fs.mkdirSync(indexDir, { recursive: true })
  const stat = fs.statSync(pdfPath)
  const blocks = []
  for (let i = 1; i <= 3; i++) {
    blocks.push({
      blockId: `pdf-block-${i - 1}`, page: i,
      bbox: [0.1, 0.1 + i * 0.05, 0.6, 0.06],
      text: `Page ${i} DISTINCTIVE PASSAGE ${i} for selection testing`,
    })
  }
  fs.writeFileSync(path.join(indexDir, 'blocks.json'), JSON.stringify(blocks, null, 2))
  fs.writeFileSync(path.join(indexDir, 'metadata.json'), JSON.stringify({
    title: 'paper', pageCount: 3, indexedAt: new Date().toISOString(),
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
  const runCli = (args, input) => execFileSync('node', [cli, ...args], { input, encoding: 'utf-8' })
  const sidecar = `${fx.pdfPath}.md`

  // Highlights are pointer-events:none so text selection still works over
  // them; the app hit-tests click coordinates instead. Click the same way.
  const clickHighlight = async (page, index = 0) => {
    // A highlight now renders tight around just the highlighted text (not
    // the whole source block), so a still-open popover from a previous click
    // — anchored just below where that click landed, i.e. right at/inside
    // this same highlight — can overlap and swallow the next click. Close it
    // first so each call starts from a clean state.
    if (await page.getByTestId('annotation-delete').isVisible().catch(() => false)) {
      await page.keyboard.press('Escape')
      await page.getByTestId('annotation-delete').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
    }
    const box = await page.getByTestId('pdf-annotation-highlight').nth(index).boundingBox()
    assert.ok(box, `highlight ${index} has no bounding box`)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }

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

    // --- Select text in the PDF text layer and hit Highlight ---
    const selected = await page.evaluate(() => {
      const spans = Array.from(document.querySelectorAll('.react-pdf__Page__textContent span'))
      const target = spans.find((s) => (s.textContent || '').includes('DISTINCTIVE PASSAGE'))
      if (!target) return null
      const range = document.createRange()
      range.selectNodeContents(target)
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      return (target.textContent || '').trim()
    })
    assert.ok(selected, 'no text layer span found to select')
    const highlightBtn = page.getByText('Highlight', { exact: true }).first()
    await highlightBtn.waitFor({ state: 'visible', timeout: 10000 })
    await highlightBtn.click()
    console.log(`Step 1: selection menu offered Highlight for "${selected.slice(0, 40)}…"`)

    // Sidecar written by the app
    const deadline = Date.now() + 15000
    while (!fs.existsSync(sidecar) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250))
    }
    assert.ok(fs.existsSync(sidecar), 'app did not write the sidecar')
    assert.ok(fs.readFileSync(sidecar, 'utf-8').includes('[cite:'), 'no citation written')
    console.log('Step 2: app wrote the annotation sidecar')

    // --- The app's writer and the CLI must agree on the format ---
    const listed = JSON.parse(runCli(['notes', 'list', '--file', fx.pdfPath, '--json']))
    assert.equal(listed.annotations.length, 1, 'CLI could not read the app-written annotation')
    const appId = listed.annotations[0].id
    assert.ok(appId, 'app-written annotation has no id')
    console.log('Step 3: CLI reads what the app wrote')

    // --- Click the highlight → popover → change colour, note, tags ---
    await page.getByTestId('pdf-annotation-highlight').first().waitFor({ state: 'attached', timeout: 15000 })
    await clickHighlight(page)
    await page.getByTestId('annotation-color-green').waitFor({ state: 'visible', timeout: 10000 })
    await page.getByTestId('annotation-color-green').click()
    await page.waitForTimeout(600)
    assert.ok(fs.readFileSync(sidecar, 'utf-8').includes('"c":"green"'), 'colour change not persisted')
    console.log('Step 4: colour change persisted')

    await clickHighlight(page)
    const noteBox = page.getByTestId('annotation-note')
    await noteBox.waitFor({ state: 'visible', timeout: 10000 })
    await noteBox.fill('A thought about this passage.')
    await page.getByTestId('annotation-tags').fill('keyclaim, review')
    await page.getByTestId('annotation-tags').blur()
    await page.waitForTimeout(700)
    const afterEdit = JSON.parse(runCli(['notes', 'list', '--file', fx.pdfPath, '--json'])).annotations[0]
    assert.equal(afterEdit.note, 'A thought about this passage.', 'note not persisted')
    assert.deepEqual(afterEdit.tags, ['keyclaim', 'review'], `tags not persisted: ${afterEdit.tags}`)
    console.log('Step 5: note and tags persisted, readable by the CLI')

    // --- CLI writes, app reads (the other direction) ---
    runCli(['notes', 'add', '--file', fx.pdfPath, '--block', 'pdf-block-1', '--quote', 'DISTINCTIVE PASSAGE 2', '--ai'])
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="pdf-annotation-highlight"]').length >= 2,
      undefined, { timeout: 20000 }
    )
    console.log('Step 6: CLI-written annotation appears in the app')

    // --- Delete via the popover ---
    await clickHighlight(page)
    const del = page.getByTestId('annotation-delete')
    await del.waitFor({ state: 'visible', timeout: 10000 })
    await del.click()
    await page.waitForTimeout(800)
    const remaining = JSON.parse(runCli(['notes', 'list', '--file', fx.pdfPath, '--json'])).annotations
    assert.equal(remaining.length, 1, `delete should leave 1 annotation, found ${remaining.length}`)
    await page.screenshot({ path: path.join(artifactsDir, 'capture-ui.png') })
    console.log('Step 7: delete removed exactly one annotation')

    console.log('\n\u2713 Capture UI passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'capture-failure.png'), fullPage: true }).catch(() => {})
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
