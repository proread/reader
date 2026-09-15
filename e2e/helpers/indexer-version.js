// Current PDF INDEXER_VERSION, read from source so hand-written fixture
// indexes are trusted by the app instead of being rebuilt (which would wipe
// the fixture's blocks.json). Fixtures used to pin a literal that silently
// went stale on every extractor bump.
const fs = require('node:fs')
const path = require('node:path')

module.exports = function pdfIndexerVersion() {
  const src = fs.readFileSync(path.resolve(__dirname, '..', '..', 'src', 'main', 'pdf-indexer.ts'), 'utf-8')
  const m = src.match(/export const INDEXER_VERSION = (\d+)/)
  if (!m) throw new Error('INDEXER_VERSION not found in pdf-indexer.ts')
  return Number(m[1])
}
