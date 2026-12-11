// E2E: 'Create Knowledge Map from Document' on an UNINDEXED doc must index it
// first and only then send the agent a prompt naming the index path.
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


async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-idxmap-'))
  const pdfName = 'paper.pdf'
  const pdfPath = path.join(rootDir, pdfName)
  const pages = []
  for (let i = 1; i <= 80; i++) {
    pages.push(`Page ${i}: discussion of widgets, apparatus, and comparative results`)
  }
  fs.writeFileSync(pdfPath, buildPdf(pages), 'binary')
  // Deliberately NO .proread index — that is the whole point of this test.
  const hash = getFileHash(pdfPath)
  const indexFile = path.join(rootDir, '.proread', 'indexes', hash, 'searchable_index.txt')

  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')
  fs.mkdirSync(artifactsDir, { recursive: true })

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir }
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.locator('.xterm').click()  // prompts route to the terminal
    // Prompts only go to an agent, never a plain shell; `cat` stands in for
    // one (it echoes what it is sent and runs nothing).
    await page.waitForTimeout(1500)
    await page.keyboard.type('cat')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(500)
    await page.waitForTimeout(1200)

    // The app background-indexes on folder open, so let that finish and then
    // remove the index — this is also the "user deleted .proread" case, where
    // the status cache still claims the doc is indexed.
    const bgDeadline = Date.now() + 120000
    while (!fs.existsSync(indexFile) && Date.now() < bgDeadline) {
      await new Promise((r) => setTimeout(r, 500))
    }
    fs.rmSync(path.join(rootDir, '.proread', 'indexes'), { recursive: true, force: true })
    assert.ok(!fs.existsSync(indexFile), 'index should be removed before the click')

    // Right-click the PDF → Create Knowledge Map from Document
    await page.getByText(pdfName, { exact: true }).first().click({ button: 'right' })
    const item = page.getByText('Create Knowledge Map from Document', { exact: true }).first()
    await item.waitFor({ state: 'visible', timeout: 5000 })
    await item.click()
    console.log('Step 1: create-from-document invoked on an unindexed doc')

    const termText = async () =>
      (await page.evaluate(() => document.querySelector('.xterm-rows')?.textContent || '')).replace(/\s+/g, '')

    // Poll both signals and record when each is FIRST observed. This is a true
    // ordering assertion rather than a race against how fast indexing runs.
    let indexAt = null
    let promptAt = null
    const deadline = Date.now() + 180000
    while (Date.now() < deadline && (indexAt === null || promptAt === null)) {
      if (indexAt === null && fs.existsSync(indexFile)) indexAt = Date.now()
      if (promptAt === null && (await termText()).includes('Createaknowledgemapofthedocument')) promptAt = Date.now()
      if (indexAt !== null && promptAt !== null) break
      await new Promise((r) => setTimeout(r, 200))
    }

    assert.ok(indexAt !== null, 'indexing never produced searchable_index.txt')
    console.log('Step 2: document indexed')
    assert.ok(promptAt !== null, 'prompt never reached the terminal')
    assert.ok(
      indexAt <= promptAt,
      `prompt was sent ${indexAt - promptAt}ms BEFORE the index existed`
    )
    console.log(`Step 3: prompt arrived ${promptAt - indexAt}ms after the index appeared`)

    const flat = await termText()
    assert.ok(flat.includes(hash), 'prompt does not carry the index hash')
    assert.ok(fs.existsSync(indexFile), 'referenced index path does not exist')
    await page.screenshot({ path: path.join(artifactsDir, 'idxmap-01.png') })
    console.log('Step 4: prompt sent after indexing, referencing a real index')

    console.log('\n\u2713 Index-then-map e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'idxmap-failure.png'), fullPage: true }).catch(() => {})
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
