// E2E: create a new empty knowledge map from the file tree context menu.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-newmap-'))
  fs.writeFileSync(path.join(rootDir, 'readme.md'), '# x\n')
  fs.writeFileSync(path.join(rootDir, 'paper.pdf'), '%PDF-1.4\nfake\n%%EOF\n')
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')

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
    const readme = page.getByText('readme.md', { exact: true }).first()
    await readme.waitFor({ state: 'visible', timeout: 15000 })

    // Right-click a tree row → New Knowledge Map
    await readme.click({ button: 'right' })
    const menuItem = page.getByText('New Knowledge Map', { exact: true }).first()
    await menuItem.waitFor({ state: 'visible', timeout: 5000 })
    await menuItem.click()
    const nameInput = page.getByPlaceholder('Map name')
    await nameInput.waitFor({ state: 'visible', timeout: 5000 })
    await nameInput.fill('My Research')
    // page-level Enter: the input unmounts on submit, and locator.press would
    // throw "detached" after the action already succeeded
    await page.keyboard.press('Enter')
    console.log('Step 1: created map via context menu')

    // File exists with a valid skeleton
    const mapPath = path.join(rootDir, 'My Research.kmap')
    const deadline = Date.now() + 10000
    while (!fs.existsSync(mapPath) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250))
    }
    assert.ok(fs.existsSync(mapPath), 'kmap file not created')
    const data = JSON.parse(fs.readFileSync(mapPath, 'utf-8'))
    assert.equal(data.metadata.name, 'My Research')
    assert.equal(data.nodes.length, 1)
    assert.equal(data.edges.length, 0)
    assert.ok(data.nodes[0].data.color && data.nodes[0].data.summary, 'root node missing schema fields')
    console.log('Step 2: skeleton is valid')

    // Route agent prompts to the terminal so we can read them from xterm DOM
    await page.locator('.xterm').click()  // terminal is the only right-panel surface now
    // Prompts only go to an agent, never a plain shell; `cat` stands in for
    // one (it echoes what it is sent and runs nothing).
    await page.waitForTimeout(1500)
    await page.keyboard.type('cat')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1200)

    // Opens with the root AUTO-activated and the seed question box showing
    await page.getByText('My Research.kmap', { exact: true }).first().click()
    const rootNode = page.locator('[data-node-id="root"]')
    await rootNode.waitFor({ state: 'visible', timeout: 15000 })
    const seedInput = page.getByPlaceholder('Ask a question to start this map…')
    await seedInput.waitFor({ state: 'visible', timeout: 10000 })
    console.log('Step 3: blank map opens with seed question box active')

    // Seeding sends a build-the-whole-map prompt
    await seedInput.fill('What is attention?')
    await seedInput.press('Enter')
    await page.waitForTimeout(1200)
    const termText1 = (await page.evaluate(() => document.querySelector('.xterm-rows')?.textContent || '')).replace(/\s+/g, '')
    assert.ok(termText1.includes('seeditwithaquestion'.replace(/\s+/g, '')) || termText1.includes('seed'.replace(/\s+/g, '')), `seed prompt not in terminal`)
    assert.ok(termText1.includes('WhatisAttention?'.replace(/\s+/g, '')) || termText1.includes('Whatisattention?'), 'question missing from seed prompt')
    console.log('Step 3b: seed prompt routed to agent')

    // Right-click a PDF → Create Knowledge Map from Document. This fixture's
    // PDF is deliberately unindexable, so the agent must NOT be sent a prompt
    // naming an index that will never exist — the user gets told instead.
    // (The happy path lives in kmap-index-then-map.js.)
    await page.getByText('paper.pdf', { exact: true }).first().click({ button: 'right' })
    const createItem = page.getByText('Create Knowledge Map from Document', { exact: true }).first()
    await createItem.waitFor({ state: 'visible', timeout: 5000 })
    await createItem.click()
    await page.getByText(/Couldn.t index paper\.pdf/).waitFor({ state: 'visible', timeout: 60000 })
    const termText2 = (await page.evaluate(() => document.querySelector('.xterm-rows')?.textContent || '')).replace(/\s+/g, '')
    assert.ok(
      !termText2.includes('Createaknowledgemapofthedocument'),
      'prompt was sent for a document that could not be indexed'
    )
    console.log('Step 3c: unindexable doc → user notified, no prompt sent')

    // External edit via the CLI (as a terminal agent would) → viewer must
    // refresh from disk without any agent:done event
    const { execFileSync } = require('node:child_process')
    const cli = path.join(appDir, 'resources', 'proread.cjs')
    execFileSync('node', [cli, 'kmap', 'add-node', '--file', mapPath, '--parent', 'root', '--title', 'Live Refresh', '--summary', 'added externally'], { stdio: 'ignore' })
    const newNode = page.locator('[data-node-id="live_refresh"]')
    // The root needs expanding to show children; viewer reload keeps root active.
    await page.locator('[data-node-id="root"]').click()
    await page.getByText('Expand', { exact: true }).first().click().catch(() => {})
    await newNode.waitFor({ state: 'visible', timeout: 10000 })
    // No longer blank — the ask box reverts to follow-up mode
    await page.locator('[data-node-id="root"]').click()
    await page.getByPlaceholder('Ask follow up…').first().waitFor({ state: 'visible', timeout: 5000 })
    console.log('Step 4: viewer refreshed after external CLI edit')
    await page.screenshot({ path: path.join(artifactsDir, 'kmap-new-map.png') })

    console.log('\n✓ New empty map e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'kmap-new-map-failure.png'), fullPage: true }).catch(() => {})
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
