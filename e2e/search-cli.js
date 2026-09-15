// E2E: ranked retrieval over the library, through the bundled `proread` CLI.
//
// Agents find passages with grep today, which cannot rank — so a broad word
// returns hundreds of equal hits and a narrow one returns nothing, and the
// cost of retrieval is measured in turns. This asserts the parts that make
// one call enough: relevance order, stemming, phrases, and a citation that
// can be pasted without editing.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { _electron: electron } = require('playwright')
const { buildPdf } = require('./helpers/build-pdf')

const CLI = path.resolve(__dirname, '..', 'resources', 'proread.cjs')
const run = (root, ...args) => execFileSync('node', [CLI, ...args], { encoding: 'utf-8', cwd: root })

async function indexLibrary(rootDir) {
  const app = await electron.launch({
    cwd: path.resolve(__dirname, '..'), args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const deadline = Date.now() + 120000
  while (Date.now() < deadline) {
    if (fs.existsSync(path.join(rootDir, '.proread', 'search.db'))) break
    await new Promise((r) => setTimeout(r, 400))
  }
  await new Promise((r) => setTimeout(r, 3000))
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-search-'))
  try {
    fs.writeFileSync(path.join(rootDir, 'transformers.pdf'), buildPdf([
      'Attention is all you need',
      'The Transformer uses multi headed self attention',
      'Recurrent networks process tokens sequentially',
    ]))
    fs.writeFileSync(path.join(rootDir, 'gardening.pdf'), buildPdf([
      'Composting for beginners',
      'Turn the heap weekly to speed decomposition',
    ]))

    await indexLibrary(rootDir)
    const status = run(rootDir, 'search-status')
    // The generated agent-instruction markdown files are indexed too, so the
    // count is "at least the two PDFs", not exactly 2.
    const docCount = Number(status.match(/(\d+) documents/)?.[1] || 0)
    assert.ok(docCount >= 2, `expected both PDFs indexed: ${status}`)
    console.log(`Step 1: ${status.trim()}`)

    // Relevance, not just presence: the attention paper must outrank gardening.
    const hits = JSON.parse(run(rootDir, 'search', 'attention', '--top', '5', '--json')).results
    assert.ok(hits.length > 0, 'no hits for a word that is definitely present')
    assert.match(hits[0].title, /transformers/i, `wrong document ranked first: ${hits[0].title}`)
    console.log(`Step 2: ranked ${hits.length} hits, best from ${hits[0].title}`)

    // The citation has to be usable as-is; an agent pastes it into a note.
    assert.match(hits[0].docHash, /^[a-f0-9]{16}$/, `bad hash: ${hits[0].docHash}`)
    assert.match(hits[0].blockId, /^b-[a-f0-9]{10}(~\d+)?$/, `bad block id: ${hits[0].blockId}`)
    const plain = run(rootDir, 'search', 'attention', '--top', '1')
    assert.match(plain, /\[cite:[a-f0-9]{16}:b-[a-f0-9]{10}(~\d+)?\]/, `no pasteable citation: ${plain}`)
    console.log('Step 3: citations are complete and pasteable')

    // Stemming and phrases are the reasons this beats grep.
    const stemmed = JSON.parse(run(rootDir, 'search', 'processing', '--json')).results
    assert.ok(stemmed.length > 0, '"processing" did not match "process" — stemming is off')
    const phrase = JSON.parse(run(rootDir, 'search', '"self attention"', '--json')).results
    assert.ok(phrase.length > 0, 'phrase query found nothing')
    console.log('Step 4: stemming and phrase queries work')

    // Scope to one document.
    const scoped = JSON.parse(run(rootDir, 'search', 'the', '--doc', 'gardening', '--json')).results
    assert.ok(scoped.length > 0, '--doc filter returned nothing')
    assert.ok(scoped.every((r) => /gardening/i.test(r.filePath)), '--doc leaked other documents')
    console.log('Step 5: --doc scopes to one document')

    // A malformed query should explain itself, not dump SQLite internals.
    let message = ''
    try { run(rootDir, 'search', '"unbalanced') } catch (e) { message = String(e.stderr || e.message) }
    assert.match(message, /could not run that query/i, `unhelpful error: ${message}`)
    console.log('Step 6: a bad query explains itself')

    // A library indexed before search existed has blocks but no database.
    fs.rmSync(path.join(rootDir, '.proread', 'search.db'), { force: true })
    for (const suffix of ['-wal', '-shm']) {
      fs.rmSync(path.join(rootDir, '.proread', `search.db${suffix}`), { force: true })
    }
    await indexLibrary(rootDir)
    const rebuilt = run(rootDir, 'search-status')
    assert.ok(Number(rebuilt.match(/(\d+) documents/)?.[1] || 0) >= 2, `backfill did not restore the index: ${rebuilt}`)
    console.log(`Step 7: backfilled from existing indexes (${rebuilt.trim()})`)

    console.log('\n✓ Search CLI passed!')
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
