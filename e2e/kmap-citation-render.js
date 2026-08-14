// E2E: kmap node citations using the `zoom-original-p-N` block-id format
// (emitted for EPUB/HTML/YouTube content, see epub-indexer.ts / url-indexer.ts)
// must render as clickable "Go to" buttons, not raw [cite:...] text — and an
// expanded (focus) node must not visually overlap the node below it.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-kmap-cite-'))
  const summary1 = 'Renaissance paired secrecy with collaboration [cite:67cb9abfcf307ee3:zoom-original-p-6] and hired puzzle-solving scientists [cite:67cb9abfcf307ee3:zoom-original-p-11].'
  fs.writeFileSync(
    path.join(rootDir, 'Firm.kmap'),
    JSON.stringify({
      id: 'firm-map',
      metadata: { name: 'Firm' },
      nodes: [
        { id: 'root', title: 'Firm', type: 'topic', data: { summary: 'Overview', tags: [], color: '#3b82f6' } },
        { id: 'people', title: '5. People, Culture, and Institution', type: 'topic', data: { summary: summary1, tags: ['culture'], color: '#14b8a6' } },
        { id: 'wealth', title: '6. Wealth, Power, and Legacy', type: 'topic', data: { summary: 'Wealth and philanthropy followed.', tags: ['wealth'], color: '#8b5cf6' } }
      ],
      edges: [
        { source: 'root', target: 'people' },
        { source: 'root', target: 'wealth' }
      ],
      status: 'complete'
    }, null, 2)
  )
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

    await page.getByText('Firm.kmap', { exact: true }).first().click()
    const rootNode = page.locator('[data-node-id="root"]')
    await rootNode.waitFor({ state: 'visible', timeout: 15000 })
    console.log('Step 1: map opened')

    // Expand root to reveal the two children, then click the "people" node
    // to activate its focus/expanded view (where the summary with citations renders).
    await rootNode.click()
    await page.getByText('Expand', { exact: true }).first().click().catch(() => {})
    const peopleNode = page.locator('[data-node-id="people"]')
    await peopleNode.waitFor({ state: 'visible', timeout: 10000 })
    await peopleNode.click()
    await page.waitForTimeout(500)
    console.log('Step 2: expanded People node into focus view')

    // Bug 1: citation must render as a "Go to" button, not raw [cite:...] text
    const citationButtons = page.locator('[data-testid="twr-citation-button"]')
    const citeCount = await citationButtons.count()
    assert.ok(citeCount >= 2, `expected zoom-original-p-N citations to render as buttons, found ${citeCount}`)
    const bodyText = await page.evaluate(() => document.body.innerText)
    assert.ok(!bodyText.includes('[cite:67cb9abfcf307ee3:zoom-original-p-6]'), 'raw citation token leaked into rendered text')
    console.log(`Step 3: ${citeCount} zoom-original-p-N citations rendered as clickable buttons`)

    // Bug 2: expanded card must not overlap the node below it
    const wealthNode = page.locator('[data-node-id="wealth"]')
    await wealthNode.waitFor({ state: 'visible', timeout: 10000 })
    const peopleBox = await peopleNode.boundingBox()
    const wealthBox = await wealthNode.boundingBox()
    assert.ok(peopleBox && wealthBox, 'missing bounding boxes for overlap check')
    const overlapsVertically = peopleBox.y < wealthBox.y + wealthBox.height && peopleBox.y + peopleBox.height > wealthBox.y
    const overlapsHorizontally = peopleBox.x < wealthBox.x + wealthBox.width && peopleBox.x + peopleBox.width > wealthBox.x
    assert.ok(!(overlapsVertically && overlapsHorizontally), `expanded People card overlaps Wealth card: people=${JSON.stringify(peopleBox)} wealth=${JSON.stringify(wealthBox)}`)
    console.log('Step 4: expanded card does not overlap sibling below it')

    await page.screenshot({ path: path.join(artifactsDir, 'kmap-citation-render.png') })
    console.log('\n✓ kmap citation render + overlap e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'kmap-citation-render-failure.png'), fullPage: true }).catch(() => {})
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
