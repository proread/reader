// Capture screenshots of the app for a design review (not a test).
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-design-'))
  fs.writeFileSync(
    path.join(rootDir, 'Attention Is All You Need.md'),
    `# Attention Is All You Need — notes\n\nThe Transformer replaces recurrence with **self-attention**. Key contributions:\n\n- Multi-head attention lets the model attend to different positions\n- Positional encodings inject order information\n- Training is dramatically more parallelizable than RNNs\n\n## Questions\n\n1. Why scaled dot-product over additive attention?\n2. How do the sinusoidal encodings extrapolate?\n\n> "We propose a new simple network architecture, the Transformer."\n`
  )
  fs.writeFileSync(
    path.join(rootDir, 'transformer.kmap'),
    JSON.stringify({
      id: 'transformer-map',
      metadata: { name: 'Transformer' },
      nodes: [
        { id: '1', title: 'Transformer', type: 'topic', data: { summary: 'Attention-only architecture', tags: ['architecture'], color: '#3b82f6', details: 'Replaces recurrence entirely with attention.' } },
        { id: '2', title: 'Self-Attention', type: 'topic', data: { summary: 'Scaled dot-product attention', tags: ['method'], color: '#8b5cf6' } },
        { id: '3', title: 'Results', type: 'topic', data: { summary: 'SOTA on WMT14', tags: ['results'], color: '#10b981' } }
      ],
      edges: [ { source: '1', target: '2' }, { source: '1', target: '3' } ],
      status: 'complete'
    }, null, 2)
  )
  const outDir = process.argv[2] || path.join(process.cwd(), 'test-results', 'design')
  fs.mkdirSync(outDir, { recursive: true })
  const appDir = path.resolve(__dirname, '..')

  let app
  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1600, height: 1000 })
    const md = page.getByText('Attention Is All You Need.md', { exact: true }).first()
    await md.waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(1500)
    await page.screenshot({ path: path.join(outDir, '1-home-dark.png') })

    await md.click()
    await page.waitForTimeout(1200)
    await page.screenshot({ path: path.join(outDir, '2-md-editor-dark.png') })
    await page.getByText('Preview', { exact: true }).first().click()
    await page.waitForTimeout(800)
    await page.screenshot({ path: path.join(outDir, '3-md-preview-dark.png') })

    await page.getByText('transformer.kmap', { exact: true }).first().click()
    await page.waitForTimeout(1500)
    await page.screenshot({ path: path.join(outDir, '4-kmap-dark.png') })

    // Light theme
    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', metaKey: true, shiftKey: true, bubbles: true }))
    })
    await page.getByText('Change Theme', { exact: true }).first().click()
    await page.getByText('Light', { exact: true }).first().click()
    await page.waitForTimeout(800)
    await page.screenshot({ path: path.join(outDir, '5-kmap-light.png') })

    await page.getByText('Attention Is All You Need.md', { exact: true }).first().click()
    await page.waitForTimeout(1000)
    await page.screenshot({ path: path.join(outDir, '6-md-light.png') })

    console.log('done:', outDir)
  } finally {
    if (app) {
      await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    }
    fs.rmSync(rootDir, { recursive: true, force: true })
    process.exit(0)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
