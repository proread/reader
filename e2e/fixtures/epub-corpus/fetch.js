// Fetch the EPUB test corpus into a git-ignored cache, verifying each book
// against the SHA-256 pinned in manifest.json. Books are never committed.
//
//   node e2e/fixtures/epub-corpus/fetch.js          # fetch whatever is missing
//
// A cached file whose hash already matches is left alone (no network). A
// download whose hash does not match is refused and nothing is left behind.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const CORPUS_DIR = __dirname
const DEFAULT_CACHE = path.join(CORPUS_DIR, '.cache')
const MANIFEST_PATH = path.join(CORPUS_DIR, 'manifest.json')

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

function loadManifest(manifestPath = MANIFEST_PATH) {
  return JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
}

/** Problems with the manifest itself; empty when it is well-formed. */
function validateManifest(manifest) {
  const problems = []
  const allowed = new Set(manifest.allowedLicenses || [])
  const seen = new Set()
  for (const b of manifest.books || []) {
    const where = `book ${b.id || '(no id)'}`
    if (!b.id || !/^[A-Za-z0-9_.-]+$/.test(b.id)) problems.push(`${where}: bad id`)
    if (seen.has(b.id)) problems.push(`${where}: duplicate id`)
    seen.add(b.id)
    if (!b.file || path.basename(b.file) !== b.file || !b.file.endsWith('.epub')) problems.push(`${where}: file must be a bare .epub name`)
    if (!/^https:\/\//.test(b.url || '')) problems.push(`${where}: url must be https`)
    if (!/^[0-9a-f]{64}$/.test(b.sha256 || '')) problems.push(`${where}: sha256 must be 64 lowercase hex chars`)
    if (!allowed.has(b.license)) problems.push(`${where}: license ${b.license} is not in allowedLicenses`)
    if (!Array.isArray(b.exercises) || b.exercises.length === 0) problems.push(`${where}: exercises must be a non-empty list`)
  }
  return problems
}

function cachedPath(book, cacheDir = DEFAULT_CACHE) {
  return path.join(cacheDir, book.file)
}

function isCached(book, cacheDir = DEFAULT_CACHE) {
  const p = cachedPath(book, cacheDir)
  try {
    return sha256(fs.readFileSync(p)) === book.sha256
  } catch {
    return false
  }
}

async function download(url, fetchImpl) {
  const res = await fetchImpl(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return Buffer.from(await res.arrayBuffer())
}

/**
 * Ensure every manifest book is present in the cache with the pinned hash.
 * Returns { fetched, cached, failed } (lists of ids; failed carries reasons).
 */
async function fetchCorpus({ manifest = loadManifest(), cacheDir = DEFAULT_CACHE, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const problems = validateManifest(manifest)
  if (problems.length) throw new Error(`manifest invalid:\n  ${problems.join('\n  ')}`)
  fs.mkdirSync(cacheDir, { recursive: true })
  const out = { fetched: [], cached: [], failed: [] }
  for (const book of manifest.books) {
    if (isCached(book, cacheDir)) { out.cached.push(book.id); continue }
    const dest = cachedPath(book, cacheDir)
    try {
      const buf = await download(book.url, fetchImpl)
      const got = sha256(buf)
      if (got !== book.sha256) throw new Error(`sha256 mismatch (got ${got}, pinned ${book.sha256})`)
      // Write to a temp name and rename, so a crash never leaves a partial
      // file that a later run would have to distrust.
      const tmp = `${dest}.${process.pid}.tmp`
      fs.writeFileSync(tmp, buf)
      fs.renameSync(tmp, dest)
      out.fetched.push(book.id)
      log(`fetched ${book.id}`)
    } catch (err) {
      // A stale or wrong file must not survive a failed refresh.
      try { fs.rmSync(dest, { force: true }) } catch {}
      out.failed.push({ id: book.id, reason: err.message })
      log(`FAILED ${book.id}: ${err.message}`)
    }
  }
  return out
}

/** Books whose bytes are available locally (verified), for tests to iterate. */
function availableBooks({ manifest = loadManifest(), cacheDir = DEFAULT_CACHE } = {}) {
  return manifest.books.filter((b) => isCached(b, cacheDir)).map((b) => ({ ...b, path: cachedPath(b, cacheDir) }))
}

module.exports = { loadManifest, validateManifest, fetchCorpus, availableBooks, isCached, cachedPath, sha256, DEFAULT_CACHE, MANIFEST_PATH }

if (require.main === module) {
  fetchCorpus({ log: (s) => console.log(s) }).then((r) => {
    console.log(`corpus: ${r.fetched.length} fetched, ${r.cached.length} already cached, ${r.failed.length} failed`)
    if (r.failed.length) process.exit(1)
  }).catch((e) => { console.error(e.message); process.exit(1) })
}
