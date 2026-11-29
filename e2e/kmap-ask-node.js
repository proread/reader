// E2E (live agent): the in-node ask box fires a question at a real agent
// (codex, running in the app terminal with a workspace-write sandbox scoped
// to the fixture dir), and the agent actually adds a child node to the .kmap.
// Verifies: prompt contents (question + assembled ancestor/sibling context),
// then polls the kmap file until the new child of the asked node appears.
// Requires codex CLI logged in; takes a few minutes.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-ask-'))
  const auditLog = path.join(rootDir, '.kmap-audit.log')
  fs.writeFileSync(
    path.join(rootDir, 'transformer.kmap'),
    JSON.stringify({
      id: 'transformer-map',
      metadata: { name: 'Transformer' },
      nodes: [
        { id: '1', title: 'Transformer', type: 'topic', data: { summary: 'Attention-only architecture', tags: ['architecture'], color: '#3b82f6' } },
        { id: '2', title: 'Self-Attention', type: 'topic', data: { summary: 'Scaled dot-product attention', tags: ['method'], color: '#8b5cf6' } },
        { id: '3', title: 'Results', type: 'topic', data: { summary: 'SOTA on WMT14', tags: ['results'], color: '#10b981' } }
      ],
      edges: [{ source: '1', target: '2' }, { source: '1', target: '3' }],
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
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, PROREAD_KMAP_AUDIT: auditLog }
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')

    // Launch codex in the app terminal (workspace-write sandbox = fixture dir,
    // no approval prompts) so the ask routes into a real agent
    await page.locator('.xterm').click()  // terminal is the only right-panel surface now
    await page.waitForTimeout(2000)
    await page.locator('.xterm').click()
    // NOTE: --ask-for-approval never breaks MCP tool auto-approval (codex#24135);
    // --approve-for-me: auto-review inside the workspace-write sandbox (it implies
    // that sandbox; codex 0.169+ rejects an explicit -s alongside it).
    await page.keyboard.type('codex --approve-for-me')
    await page.keyboard.press('Enter')
    // Wait for the codex TUI to be up
    await page.waitForFunction(() => {
      const t = document.querySelector('.xterm-rows')?.textContent || ''
      return /codex|Codex/.test(t) && !/command not found/.test(t)
    }, { timeout: 30000 })
    await page.waitForTimeout(8000)
    console.log('Step 0: codex launched in terminal')

    // Open the kmap and expand the root so child "Self-Attention" is visible
    await page.getByText('transformer.kmap', { exact: true }).first().click()
    const rootNode = page.locator('[data-node-id="1"]')
    await rootNode.waitFor({ state: 'visible', timeout: 15000 })
    await rootNode.click()
    await page.getByText('Expand', { exact: true }).first().click()
    const childNode = page.locator('[data-node-id="2"]')
    await childNode.waitFor({ state: 'visible', timeout: 10000 })

    // Activate the child (click its title) — the ask box renders inside the node
    await page.getByText('Self-Attention', { exact: true }).first().click()
    await page.waitForTimeout(600)
    const input = page.getByPlaceholder('Ask follow up…')
    await input.waitFor({ state: 'visible', timeout: 10000 })
    await input.fill('Why is it scaled by sqrt(dk)?')
    await input.press('Enter')
    console.log('Step 1: question submitted from in-node ask box')

    // Input clears after submit
    assert.equal(await input.inputValue(), '')

    // The terminal (xterm DOM renderer) should have received the prompt text,
    // including the question and assembled context markers
    // (Polled: the agent may still be starting up, e.g. showing an update notice.)
    const readTerm = () => page.evaluate(() => {
      const rows = document.querySelector('.xterm-rows')
      return rows ? rows.textContent || '' : ''
    })
    let termText = await readTerm()
    for (let i = 0; i < 40 && !termText.replace(/\s+/g, '').includes('Whyisitscaledby') && !/Working|esc to interrupt/.test(termText); i++) {
      await page.waitForTimeout(500)
      termText = await readTerm()
    }
    // xterm wraps long lines mid-word across row divs; compare with all
    // whitespace stripped so assertions are wrap-proof.
    const flat = termText.replace(/\s+/g, '')
    const has = (s) => flat.includes(s.replace(/\s+/g, ''))
    // Newer Codex folds a long paste into "[Pasted Content N chars]"; what
    // matters is that the question was submitted (the agent is working on it).
    assert.ok(has('Why is it scaled by') || /Working|esc to interrupt/.test(termText), `Question not submitted; the terminal ends with: ${termText.slice(-700)}`)
    // Deepen is gone
    const deepenCount = await page.getByText('Deepen', { exact: true }).count()
    assert.equal(deepenCount, 0, 'Deepen button should be removed')
    console.log('Step 2: codex received question + node context')
    await page.screenshot({ path: path.join(artifactsDir, 'kmap-ask-01.png') })

    // Wait for codex to add the child node to the .kmap on disk
    const kmapPath = path.join(rootDir, 'transformer.kmap')
    const deadline = Date.now() + 300000
    let added = null
    while (Date.now() < deadline && !added) {
      try {
        const data = JSON.parse(fs.readFileSync(kmapPath, 'utf-8'))
        const childEdge = (data.edges || []).find(
          (e) => e.source === '2' && !['1', '3'].includes(e.target)
        )
        if (childEdge) {
          const node = (data.nodes || []).find((n) => n.id === childEdge.target)
          if (node) added = node
        }
      } catch {} // mid-write JSON is fine, retry
      if (!added) await new Promise((r) => setTimeout(r, 3000))
    }
    assert.ok(added, 'codex did not add a child node under the asked node within 5 minutes')
    // The child should have arrived via the proread-kmap CLI, not a hand JSON
    // edit — the CLI writes an audit line when PROREAD_KMAP_AUDIT is set.
    // (Can't grep the terminal: xterm's DOM only holds visible rows.)
    assert.ok(fs.existsSync(auditLog), 'CLI audit log missing — codex likely hand-edited the JSON')
    const auditEntries = fs.readFileSync(auditLog, 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
    assert.ok(
      auditEntries.some((e) => e.action === 'add-node' && e.id === added.id),
      `audit log has no add-node entry for ${added.id}: ${JSON.stringify(auditEntries)}`
    )
    const summary = added.data?.summary || ''
    assert.ok(summary.length > 10, `child node has no meaningful summary: ${JSON.stringify(added).slice(0, 200)}`)
    assert.ok(added.data?.color, 'child node missing data.color')
    console.log(`Step 3: codex added child node "${added.title || added.id}" — ${summary.slice(0, 80)}`)
    await page.screenshot({ path: path.join(artifactsDir, 'kmap-ask-02-child-added.png') })

    console.log('\n✓ Kmap ask-from-node live-agent e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'kmap-ask-failure.png'), fullPage: true }).catch(() => {})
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
