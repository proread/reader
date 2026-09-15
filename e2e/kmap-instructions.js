// E2E: agent instruction generation includes the full kmap creation skill so
// the ACP/Claude Code agent can author .kmap files — including when no
// documents have finished indexing, and in CLAUDE.md/AGENTS.md on disk.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

function makeIndexedFixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-kmap-idx-'))
  const pdfPath = path.join(rootDir, 'paper.pdf')
  fs.writeFileSync(pdfPath, '%PDF-1.4\nfake\n%%EOF\n')
  const stat = fs.statSync(pdfPath)
  const fd = fs.openSync(pdfPath, 'r')
  const buf = Buffer.alloc(Math.min(65536, stat.size))
  fs.readSync(fd, buf, 0, buf.length, 0)
  fs.closeSync(fd)
  const hash = crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  fs.mkdirSync(indexDir, { recursive: true })
  fs.writeFileSync(
    path.join(indexDir, 'metadata.json'),
    JSON.stringify({ title: 'paper', pageCount: 1, indexedAt: new Date().toISOString(), fileHash: hash, fileMtime: stat.mtimeMs, indexerVersion: require('./helpers/indexer-version')() })
  )
  fs.writeFileSync(path.join(indexDir, 'searchable_index.txt'), 'block_id:pdf-block-0 page:1 bbox:[0,0,1,1]\nhello\n\n')
  return rootDir
}

function makeUnindexedFixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-kmap-empty-'))
  fs.writeFileSync(path.join(rootDir, 'paper.pdf'), '%PDF-1.4\nfake\n%%EOF\n')
  // .proread exists (app has touched the folder) but nothing indexed yet
  fs.mkdirSync(path.join(rootDir, '.proread', 'indexes'), { recursive: true })
  return rootDir
}

async function main() {
  const indexedRoot = makeIndexedFixture()
  const emptyRoot = makeUnindexedFixture()
  const appDir = path.resolve(__dirname, '..')

  let app
  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      env: {
        ...process.env,
        LOCAL_READER_E2E: '1',
        LOCAL_READER_E2E_ROOT_DIR: indexedRoot
      }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('paper.pdf', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })

    // Regenerate agent files for both fixtures (bypasses the 30s debounce)
    await page.evaluate(async ([a, b]) => {
      await window.electronAPI.regenerateAgentFiles(a)
      await window.electronAPI.regenerateAgentFiles(b)
    }, [indexedRoot, emptyRoot])

    // Wait for CLAUDE.md files to land
    const deadline = Date.now() + 15000
    const claudeA = path.join(indexedRoot, 'CLAUDE.md')
    const claudeB = path.join(emptyRoot, 'CLAUDE.md')
    while ((!fs.existsSync(claudeA) || !fs.existsSync(claudeB)) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250))
    }

    // Indexed folder: full instructions with search + full kmap skill
    assert.ok(fs.existsSync(claudeA), 'CLAUDE.md not written for indexed folder')
    const contentA = fs.readFileSync(claudeA, 'utf-8')
    assert.ok(contentA.includes('## Knowledge Maps (.kmap files)'), 'kmap section missing (indexed)')
    assert.ok(contentA.includes('Knowledge Map (.kmap) Creation Skill'), 'full kmap skill not embedded (indexed)')
    assert.ok(contentA.includes('Color Palette'), 'kmap skill color palette missing (indexed)')
    assert.ok(contentA.includes('searchable_index.txt'), 'index search instructions missing (indexed)')
    console.log('Step 1: indexed folder CLAUDE.md contains full kmap skill + search instructions')

    // Unindexed folder: instructions still exist and still carry the kmap skill
    assert.ok(fs.existsSync(claudeB), 'CLAUDE.md not written for unindexed folder (regression: empty instructions)')
    const contentB = fs.readFileSync(claudeB, 'utf-8')
    assert.ok(contentB.includes('## Knowledge Maps (.kmap files)'), 'kmap section missing (unindexed)')
    assert.ok(contentB.includes('Knowledge Map (.kmap) Creation Skill'), 'full kmap skill not embedded (unindexed)')
    console.log('Step 2: unindexed folder CLAUDE.md still contains kmap skill')

    // AGENTS.md / GEMINI.md parity
    for (const f of ['AGENTS.md', 'GEMINI.md']) {
      assert.ok(fs.existsSync(path.join(indexedRoot, f)), `${f} not written`)
    }
    console.log('Step 3: AGENTS.md / GEMINI.md written')

    console.log('\n✓ Kmap agent-instruction e2e passed!')
  } finally {
    if (app) await app.close().catch(() => {})
    fs.rmSync(indexedRoot, { recursive: true, force: true })
    fs.rmSync(emptyRoot, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
