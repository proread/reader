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
    objects.set(
      pageIds[i],
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentIds[i]} 0 R >>`
    )
    objects.set(
      contentIds[i],
      `<< /Length ${Buffer.byteLength(content, 'utf8')} >>\nstream\n${content}\nendstream`
    )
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
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-'))
  const pdfName = 'citation-target.pdf'
  const pdfPath = path.join(rootDir, pdfName)
  // Create a 10-page PDF so citation on page 7 requires real scrolling
  const pages = []
  for (let i = 1; i <= 10; i++) {
    pages.push(`Page ${i} content - ${i === 7 ? 'TARGET CITATION BLOCK HERE' : 'filler text for testing'}`)
  }
  const pdf = buildPdf(pages)

  fs.writeFileSync(pdfPath, pdf, 'binary')

  const hash = getFileHash(pdfPath)
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  fs.mkdirSync(indexDir, { recursive: true })

  const stat = fs.statSync(pdfPath)
  const blocks = [
    {
      blockId: 'pdf-block-0',
      page: 7,
      // bbox near the middle of page 7: x=12%, y=85%, w=40%, h=10%
      bbox: [0.12, 0.85, 0.4, 0.1],
      text: 'TARGET CITATION BLOCK HERE'
    }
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

  return {
    rootDir,
    pdfName,
    hash,
    citationMessage: `Open the source [cite:${hash}:pdf-block-0].`
  }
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
        LOCAL_READER_E2E_ROOT_DIR: fixture.rootDir,
        LOCAL_READER_E2E_CITATION_MESSAGE: fixture.citationMessage
      },
      slowMo: Number(process.env.LOCAL_READER_E2E_SLOW_MO || 0)
    })

    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')

    // Step 1: Take screenshot of initial state
    await page.screenshot({ path: path.join(artifactsDir, '01-initial-state.png') })
    console.log('Step 1: Initial state screenshot saved')

    // Step 2: Click citation button to trigger navigation
    const citationButton = page.getByTestId('citation-button')
    await citationButton.waitFor({ state: 'visible', timeout: 15000 })
    await page.screenshot({ path: path.join(artifactsDir, '02-before-citation-click.png') })
    console.log('Step 2: Citation button visible, clicking...')
    await citationButton.click()

    // Step 3: Wait for PDF to open
    const fileName = page.getByTestId('pdf-file-name')
    await fileName.waitFor({ state: 'visible', timeout: 15000 })
    assert.equal((await fileName.textContent())?.trim(), fixture.pdfName)
    await page.screenshot({ path: path.join(artifactsDir, '03-pdf-opened.png') })
    console.log('Step 3: PDF opened')

    // Step 4: Wait for highlight to trigger scroll, then check page
    // First wait for the highlight element to appear (means citation was resolved)
    await page.waitForFunction(() => {
      return document.querySelector('[data-testid="pdf-highlight"]') !== null
    }, { timeout: 30000 })
    console.log('Step 4a: Highlight element appeared in DOM')

    // Give scroll animation time to complete
    await page.waitForTimeout(2000)

    // Now check what page we're on
    const pageInput = page.getByTestId('pdf-page-input')
    const currentPageValue = await pageInput.inputValue()
    console.log(`Step 4b: Current page is ${currentPageValue} (expected 7)`)
    await page.screenshot({ path: path.join(artifactsDir, '04-after-scroll.png') })

    // Step 5: Check highlight attributes
    const highlight = page.getByTestId('pdf-highlight')
    const hlPage = await highlight.getAttribute('data-highlight-page')
    console.log(`Step 5: Highlight is on page ${hlPage}`)

    await page.screenshot({ path: path.join(artifactsDir, '05-final-state.png') })
    console.log('Step 5b: Final state screenshot saved')

    // Step 7: Check if highlight is visible in the viewport (not scrolled off-screen)
    const highlightVisible = await page.evaluate(() => {
      const hl = document.querySelector('[data-testid="pdf-highlight"]')
      if (!hl) return { visible: false, reason: 'no highlight element' }
      const rect = hl.getBoundingClientRect()
      const viewportH = window.innerHeight
      const inView = rect.top >= 0 && rect.bottom <= viewportH
      const partiallyInView = rect.top < viewportH && rect.bottom > 0
      return {
        visible: inView,
        partiallyVisible: partiallyInView,
        highlightTop: Math.round(rect.top),
        highlightBottom: Math.round(rect.bottom),
        viewportHeight: viewportH,
        highlightHeight: Math.round(rect.height),
        reason: inView ? 'fully visible' : partiallyInView ? 'partially visible' : 'off screen'
      }
    })
    console.log('Step 7: Highlight position:', JSON.stringify(highlightVisible, null, 2))

    // Take a screenshot of just the highlight area for close inspection
    const hlBox = await highlight.boundingBox()
    if (hlBox) {
      // Capture region around the highlight with generous padding
      const pad = 200
      await page.screenshot({
        path: path.join(artifactsDir, '05-highlight-closeup.png'),
        clip: {
          x: Math.max(0, hlBox.x - pad),
          y: Math.max(0, hlBox.y - pad),
          width: hlBox.width + pad * 2,
          height: hlBox.height + pad * 2,
        }
      })
      console.log('Step 7b: Highlight closeup screenshot saved')
    }

    assert.ok(
      highlightVisible.visible || highlightVisible.partiallyVisible,
      `Highlight should be visible in viewport but was: ${highlightVisible.reason} (top=${highlightVisible.highlightTop}, bottom=${highlightVisible.highlightBottom}, viewport=${highlightVisible.viewportHeight})`
    )

    console.log('\n✓ Citation flow passed! Check test-results/ for screenshots.')
  } catch (error) {
    if (page) {
      const screenshotPath = path.join(artifactsDir, 'citation-flow-failure.png')
      await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {})
      console.error(`Saved failure screenshot to ${screenshotPath}`)
    }
    throw error
  } finally {
    if (app) {
      await app.close().catch(() => {})
    }
    fs.rmSync(fixture.rootDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
