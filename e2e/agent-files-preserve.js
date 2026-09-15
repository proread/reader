// E2E: regenerating CLAUDE.md / AGENTS.md / GEMINI.md must replace only our
// marked block and preserve the user's own content around it.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

const BEGIN = '<!-- proread:begin -->'
const END = '<!-- proread:end -->'

function makeIndexedFixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-agentfiles-'))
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

async function main() {
  const rootDir = makeIndexedFixture()
  const appDir = path.resolve(__dirname, '..')
  const claudeMd = path.join(rootDir, 'CLAUDE.md')

  let app
  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('paper.pdf', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })

    const regenerate = async () => {
      await page.evaluate((dir) => window.electronAPI.regenerateAgentFiles(dir), rootDir)
      const deadline = Date.now() + 10000
      while (!fs.existsSync(claudeMd) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 200))
      }
    }

    // First write: block present, markers on both ends
    await regenerate()
    assert.ok(fs.existsSync(claudeMd), 'CLAUDE.md not written')
    let content = fs.readFileSync(claudeMd, 'utf-8')
    assert.ok(content.includes(BEGIN) && content.includes(END), 'markers missing')
    assert.ok(content.includes('Knowledge Maps'), 'generated content missing')
    console.log('Step 1: generated with markers')

    // User appends their own instructions BELOW our block (Ram's scenario)
    const userText = '## My summary format\n\nStart with 2-3 sentence takeaways, then the summary, then verbatim quotes.'
    fs.writeFileSync(claudeMd, content + '\n\n' + userText + '\n')
    console.log('Step 2: user content appended')

    // Regenerate — user content must survive
    await regenerate()
    await new Promise((r) => setTimeout(r, 500))
    content = fs.readFileSync(claudeMd, 'utf-8')
    assert.ok(content.includes(userText), 'USER CONTENT WAS WIPED — the bug is back')
    assert.ok(content.includes(BEGIN) && content.includes(END), 'markers lost after regeneration')
    assert.equal(content.split(BEGIN).length - 1, 1, 'block was duplicated instead of replaced')
    assert.ok(content.indexOf(END) < content.indexOf(userText), 'user content should sit below the block')
    console.log('Step 3: user content survived regeneration')

    // A user-authored file with no block at all must be appended to, not skipped
    const geminiMd = path.join(rootDir, 'GEMINI.md')
    fs.writeFileSync(geminiMd, '# My own notes\n\nDo not delete me.\n')
    await regenerate()
    await new Promise((r) => setTimeout(r, 500))
    const gemini = fs.readFileSync(geminiMd, 'utf-8')
    assert.ok(gemini.includes('Do not delete me.'), 'user-authored file was clobbered')
    assert.ok(gemini.includes(BEGIN), 'block not appended to user-authored file')
    console.log('Step 4: user-authored file appended to, not clobbered')

    // Example skill installed once, and never overwritten
    const skillPath = path.join(rootDir, '.claude', 'skills', 'chapter-summary', 'SKILL.md')
    assert.ok(fs.existsSync(skillPath), 'example skill not installed')
    assert.ok(fs.readFileSync(skillPath, 'utf-8').includes('Takeaways'), 'example skill content wrong')
    fs.writeFileSync(skillPath, '# mine now\n')
    await regenerate()
    await new Promise((r) => setTimeout(r, 500))
    assert.equal(fs.readFileSync(skillPath, 'utf-8'), '# mine now\n', 'example skill was overwritten')
    console.log('Step 5: example skill installed once, user edits preserved')

    // Generated block points users at skills
    assert.ok(
      fs.readFileSync(claudeMd, 'utf-8').includes('.claude/skills/'),
      'generated block does not mention skills'
    )
    console.log('Step 6: generated block documents skills')

    console.log('\n✓ Agent instruction file preservation passed!')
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
