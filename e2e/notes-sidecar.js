// E2E: the proread-notes CLI writes an annotation sidecar that round-trips,
// and whose citations resolve inside the app.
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
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-notes-'))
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
  const auditLog = path.join(fx.rootDir, '.notes-audit.log')
  const { execFileSync } = require('node:child_process')
  const run = (args, input) => execFileSync('node', [cli, ...args], {
    input, encoding: 'utf-8', env: { ...process.env, PROREAD_NOTES_AUDIT: auditLog },
  })

  let app
  let page
  try {
    // --- CLI: write two annotations, one agent-authored ---
    const added = JSON.parse(run(
      ['notes', 'add', '--file', fx.pdfPath, '--block', 'pdf-block-0', '--section', 'Results'],
      JSON.stringify({
        quote: 'TARGET CITATION BLOCK HERE',
        note: 'The key claim of the paper.',
        tags: ['keyclaim'],
      })
    ))
    assert.ok(added.ok && added.id, 'add did not report success')
    run(['notes', 'add', '--file', fx.pdfPath, '--block', 'pdf-block-0', '--quote', 'A second passage', '--ai'])
    console.log('Step 1: CLI wrote two annotations')

    // Sidecar named after the FULL filename, so .pdf and .epub never collide
    const sidecar = `${fx.pdfPath}.md`
    assert.ok(fs.existsSync(sidecar), `sidecar not created at ${sidecar}`)
    const raw = fs.readFileSync(sidecar, 'utf-8')
    assert.ok(raw.includes(`hash: ${fx.hash}`), 'frontmatter hash missing')
    assert.ok(raw.includes('## Results'), 'section heading missing')
    assert.ok(raw.includes(`[cite:${fx.hash}:pdf-block-0]`), 'citation missing')
    assert.ok(raw.includes('#keyclaim'), 'tag missing')
    assert.ok(raw.includes('#ai'), 'agent annotation not tagged #ai')
    assert.ok(raw.includes('"c":"purple"'), 'agent annotation not purple')
    console.log('Step 2: sidecar format is as specified')

    // --- Round-trip through the parser ---
    const listed = JSON.parse(run(['notes', 'list', '--file', fx.pdfPath, '--json']))
    assert.equal(listed.annotations.length, 2, 'round-trip lost an annotation')
    const first = listed.annotations.find((a) => a.id === added.id)
    assert.ok(first, 'added annotation not found on read-back')
    assert.equal(first.quote, 'TARGET CITATION BLOCK HERE')
    assert.equal(first.note, 'The key claim of the paper.')
    assert.equal(first.section, 'Results')
    assert.deepEqual(first.tags, ['keyclaim'])
    assert.equal(first.cite.blockId, 'pdf-block-0')
    assert.equal(first.color, 'yellow')
    console.log('Step 3: format round-trips through the parser')

    // Hand-edited prose outside the format survives a subsequent write
    fs.appendFileSync(sidecar, '\n\nA loose thought I typed myself.\n')
    run(['notes', 'add', '--file', fx.pdfPath, '--block', 'pdf-block-0', '--quote', 'Third passage'])
    assert.ok(
      fs.readFileSync(sidecar, 'utf-8').includes('A loose thought I typed myself.'),
      'hand-written prose was lost'
    )
    console.log('Step 4: hand-written content preserved')

    // --- Search across the folder, filtered by tag ---
    const found = JSON.parse(run(['notes', 'search', '--dir', fx.rootDir, '--tag', 'ai', '--json']))
    assert.equal(found.hits.length, 1, 'tag search should find exactly the agent annotation')
    console.log('Step 5: tag search across the folder works')

    // --- Citations resolve in the app ---
    app = await electron.launch({
      cwd: appDir, args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: fx.rootDir },
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText(`${fx.pdfName}.md`, { exact: true }).first().click()
    await page.getByText('Preview', { exact: true }).first().click()
    const citeButtons = page.getByTestId('twr-citation-button')
    await citeButtons.first().waitFor({ state: 'visible', timeout: 10000 })
    await citeButtons.first().click()
    const fileName = page.getByTestId('pdf-file-name')
    await fileName.waitFor({ state: 'visible', timeout: 15000 })
    assert.equal((await fileName.textContent())?.trim(), fx.pdfName)
    await page.waitForFunction(
      () => document.querySelector('[data-testid="pdf-highlight"]') !== null,
      { timeout: 30000 }
    )
    await page.waitForTimeout(1500)
    assert.equal(await page.getByTestId('pdf-page-input').inputValue(), '7')
    await page.screenshot({ path: path.join(artifactsDir, 'notes-01.png') })
    console.log('Step 6: sidecar citations open the PDF at the cited page')

    console.log('\n\u2713 Annotation sidecar + CLI passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'notes-failure.png'), fullPage: true }).catch(() => {})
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
