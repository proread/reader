// Differential harness: run the Python EPUB indexer and the TS one over the
// same books and diff their output. This is the gate the plan requires before
// index_epub.py is deleted — block IDs in particular must match exactly, since
// citations resolve against them.
//
// Usage: node e2e/epub-indexer-diff.js <dir-with-epubs> [maxBooks]
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const appDir = path.resolve(__dirname, '..')

function findEpubs(dir, out = [], cap = 500) {
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    if (out.length >= cap) return out
    if (e.name.startsWith('.')) continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) findEpubs(full, out, cap)
    else if (e.name.toLowerCase().endsWith('.epub')) out.push(full)
  }
  return out
}

function hashOf(file) {
  const crypto = require('node:crypto')
  const stat = fs.statSync(file)
  const fd = fs.openSync(file, 'r')
  const buf = Buffer.alloc(Math.min(65536, stat.size))
  fs.readSync(fd, buf, 0, buf.length, 0)
  fs.closeSync(fd)
  return crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
}

function readIndex(root, hash) {
  const dir = path.join(root, '.proread', 'indexes', hash)
  return {
    meta: JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf-8')),
    blocks: JSON.parse(fs.readFileSync(path.join(dir, 'blocks.json'), 'utf-8')),
    searchable: fs.readFileSync(path.join(dir, 'searchable_index.txt'), 'utf-8'),
    images: fs.existsSync(path.join(dir, 'chunks', 'images'))
      ? fs.readdirSync(path.join(dir, 'chunks', 'images')).length
      : 0,
    chunkFiles: fs.readdirSync(path.join(dir, 'chunks')).filter((f) => f.endsWith('.html')).length,
  }
}

async function main() {
  const corpusDir = process.argv[2]
  const maxBooks = Number(process.argv[3] || 12)
  if (!corpusDir) {
    console.error('usage: node e2e/epub-indexer-diff.js <dir-with-epubs> [maxBooks]')
    process.exit(1)
  }
  const books = findEpubs(corpusDir).slice(0, maxBooks)
  assert.ok(books.length > 0, `no EPUBs found under ${corpusDir}`)
  console.log(`Comparing ${books.length} EPUB(s)\n`)

  // Compile the TS indexer standalone (electron-vite bundles main into one
  // file, so we can't require it directly from out/).
  const bundlePath = path.join(os.tmpdir(), `epub-indexer-${process.pid}.cjs`)
  execFileSync('npx', [
    'esbuild', path.join(appDir, 'src', 'main', 'epub-indexer.ts'),
    '--bundle', '--platform=node', '--format=cjs', '--external:electron',
    `--outfile=${bundlePath}`,
  ], { cwd: appDir, stdio: 'pipe' })
  const { indexEpub } = require(bundlePath)

  let failures = 0
  for (const book of books) {
    const name = path.basename(book)
    const pyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epubdiff-py-'))
    const tsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'epubdiff-ts-'))
    try {
      execFileSync('python3', [path.join(appDir, 'scripts', 'index_epub.py'), pyRoot, book], {
        stdio: 'pipe', timeout: 180000,
      })
      await indexEpub(tsRoot, book)

      const hash = hashOf(book)
      const py = readIndex(pyRoot, hash)
      const ts = readIndex(tsRoot, hash)

      const problems = []
      if (py.blocks.length !== ts.blocks.length) {
        problems.push(`block count ${py.blocks.length} → ${ts.blocks.length}`)
      }
      if (py.meta.totalChunks !== ts.meta.totalChunks) {
        problems.push(`chunk count ${py.meta.totalChunks} → ${ts.meta.totalChunks}`)
      }
      if (py.meta.title !== ts.meta.title) {
        problems.push(`title "${py.meta.title}" → "${ts.meta.title}"`)
      }
      if (py.chunkFiles !== ts.chunkFiles) {
        problems.push(`chunk files ${py.chunkFiles} → ${ts.chunkFiles}`)
      }
      if (py.images !== ts.images) problems.push(`images ${py.images} → ${ts.images}`)

      // The gate: block IDs must line up 1:1, and their anchors with them.
      const n = Math.min(py.blocks.length, ts.blocks.length)
      let idMismatch = 0
      let anchorMismatch = 0
      let textMismatch = 0
      let firstTextDiff = null
      for (let i = 0; i < n; i++) {
        if (py.blocks[i].blockId !== ts.blocks[i].blockId) idMismatch++
        if (
          py.blocks[i].divId !== ts.blocks[i].divId ||
          py.blocks[i].chapter !== ts.blocks[i].chapter ||
          py.blocks[i].chunkFile !== ts.blocks[i].chunkFile
        ) anchorMismatch++
        if (py.blocks[i].text !== ts.blocks[i].text) {
          textMismatch++
          if (!firstTextDiff) {
            firstTextDiff = { i, py: py.blocks[i].text.slice(0, 90), ts: ts.blocks[i].text.slice(0, 90) }
          }
        }
      }
      if (idMismatch) problems.push(`${idMismatch}/${n} block IDs differ`)
      if (anchorMismatch) problems.push(`${anchorMismatch}/${n} anchors differ`)
      if (textMismatch) problems.push(`${textMismatch}/${n} block texts differ`)

      const pyChars = py.blocks.reduce((a, b) => a + b.text.length, 0)
      const tsChars = ts.blocks.reduce((a, b) => a + b.text.length, 0)
      const drift = pyChars ? Math.abs(pyChars - tsChars) / pyChars : 0
      if (drift > 0.02) problems.push(`text volume drift ${(drift * 100).toFixed(1)}%`)

      if (problems.length) {
        failures++
        console.log(`✗ ${name}`)
        for (const p of problems) console.log(`    ${p}`)
        if (firstTextDiff) {
          console.log(`    first text diff @${firstTextDiff.i}:`)
          console.log(`      py: ${JSON.stringify(firstTextDiff.py)}`)
          console.log(`      ts: ${JSON.stringify(firstTextDiff.ts)}`)
        }
      } else {
        console.log(`✓ ${name} — ${ts.blocks.length} blocks, ${ts.meta.totalChunks} chapters, ${ts.images} images`)
      }
    } catch (err) {
      failures++
      console.log(`✗ ${name} — ${err.message.split('\n')[0]}`)
    } finally {
      fs.rmSync(pyRoot, { recursive: true, force: true })
      fs.rmSync(tsRoot, { recursive: true, force: true })
    }
  }

  try { fs.rmSync(bundlePath, { force: true }) } catch {}
  console.log(`\n${books.length - failures}/${books.length} books matched`)
  process.exit(failures ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
