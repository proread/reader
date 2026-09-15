#!/usr/bin/env node
/**
 * proread — the reading library, for terminal agents.
 *
 * One entry point rather than a binary per feature: agents discover commands
 * from `proread help`, and the shared plumbing (argument parsing, JSON on
 * stdin, atomic writes, the audit log) exists once.
 *
 *   proread search  <query>            rank passages across the library
 *   proread notes   add|list|search|delete|path
 *   proread kmap    get-context|add-node
 *
 * Audit: set PROREAD_AUDIT to a file path to record every mutation.
 */

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

// --- shared ---------------------------------------------------------------

function die(msg) {
  process.stderr.write(`error: ${msg}\n`)
  process.exit(1)
}

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      args[key] = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : true
    } else args._.push(a)
  }
  return args
}

function readStdinJson() {
  let raw = ''
  try {
    if (process.stdin.isTTY) return {}
    raw = fs.readFileSync(0, 'utf-8').trim()
  } catch {
    return {}
  }
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed !== 'object' || Array.isArray(parsed)) die('stdin must be a JSON object')
    return parsed
  } catch (e) {
    die(`invalid JSON on stdin: ${e.message}`)
  }
}

function fileHash(filePath) {
  const stat = fs.statSync(filePath)
  const fd = fs.openSync(filePath, 'r')
  const buf = Buffer.alloc(Math.min(65536, stat.size))
  fs.readSync(fd, buf, 0, buf.length, 0)
  fs.closeSync(fd)
  return crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
}

/** No-op unless PROREAD_AUDIT names a file. */
function audit(entry) {
  const target = process.env.PROREAD_AUDIT || process.env.PROREAD_NOTES_AUDIT || process.env.PROREAD_KMAP_AUDIT
  if (!target) return
  try {
    fs.appendFileSync(target, JSON.stringify({ ...entry, ts: Date.now() }) + '\n')
  } catch {}
}

/**
 * The library root holding .proread/. Given any path inside a library, walk up
 * until it appears, so agents can pass a book rather than the root.
 */
function findRoot(start) {
  let dir = path.resolve(start || process.cwd())
  if (fs.existsSync(dir) && fs.statSync(dir).isFile()) dir = path.dirname(dir)
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(dir, '.proread'))) return dir
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return null
}

// --- notes ---------------------------------------------------------------

const COLORS = ['yellow', 'green', 'blue', 'pink', 'purple']
const AI_COLOR = 'purple'
const AI_TAG = 'ai'

function sidecarPath(bookPath) {
  return `${path.resolve(bookPath)}.md`
}

// --- parsing -------------------------------------------------------------

/**
 * Parse a sidecar into { source, hash, annotations[] }.
 * Tolerant by design: anything it doesn't recognise is left alone on rewrite,
 * so a hand-edited file never loses content.
 */
function parseSidecar(file) {
  if (!fs.existsSync(file)) return { source: '', hash: '', annotations: [] }
  const content = fs.readFileSync(file, 'utf-8')

  let source = ''
  let hash = ''
  let body = content
  const fm = content.match(/^---\n([\s\S]*?)\n---\n?/)
  if (fm) {
    for (const line of fm[1].split('\n')) {
      const m = line.match(/^(\w+):\s*(.*)$/)
      if (!m) continue
      if (m[1] === 'source') source = m[2].trim()
      if (m[1] === 'hash') hash = m[2].trim()
    }
    body = content.slice(fm[0].length)
  }

  const annotations = []
  const lines = body.split('\n')
  let section = ''
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const heading = line.match(/^##\s+(.*)$/)
    if (heading) {
      section = heading[1].trim()
      i++
      continue
    }
    if (line.startsWith('>')) {
      const quoteLines = []
      while (i < lines.length && lines[i].startsWith('>')) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''))
        i++
      }
      const quote = quoteLines.join('\n').trim()

      // Meta line: citation, tags, hidden machine fields
      let cite = null
      let tags = []
      let meta = {}
      if (i < lines.length && lines[i].includes('[cite:')) {
        const metaLine = lines[i]
        const c = metaLine.match(/\[cite:([a-f0-9]+):([A-Za-z0-9_\-!.]+)\]/)
        if (c) cite = { hash: c[1], blockId: c[2] }
        tags = (metaLine.match(/#[\w-]+/g) || []).map((t) => t.slice(1))
        const pr = metaLine.match(/<!--\s*pr:(\{.*?\})\s*-->/)
        if (pr) {
          try { meta = JSON.parse(pr[1]) } catch {}
        }
        i++
      }

      // Note prose: everything up to the next blockquote or heading
      const noteLines = []
      while (i < lines.length && !lines[i].startsWith('>') && !/^##\s+/.test(lines[i])) {
        noteLines.push(lines[i])
        i++
      }
      annotations.push({
        id: meta.id || '',
        color: meta.c || 'yellow',
        section,
        quote,
        cite,
        tags,
        note: noteLines.join('\n').trim(),
        region: meta.r && typeof meta.r.p === 'number' && Array.isArray(meta.r.b)
          ? { page: meta.r.p, bbox: meta.r.b }
          : undefined,
      })
      continue
    }
    i++
  }
  return { source, hash, annotations }
}

function renderAnnotation(a) {
  const quote = a.quote.split('\n').map((l) => `> ${l}`).join('\n')
  const tags = a.tags.length ? ' ' + a.tags.map((t) => `#${t}`).join(' ') : ''
  const metaObj = { id: a.id, c: a.color }
  if (a.region) metaObj.r = { p: a.region.page, b: a.region.bbox }
  const meta = ` <!-- pr:${JSON.stringify(metaObj)} -->`
  const cite = a.cite ? `[cite:${a.cite.hash}:${a.cite.blockId}]` : ''
  const note = a.note ? `\n\n${a.note}` : ''
  return `${quote}\n${cite}${tags}${meta}${note}\n`
}

// --- commands ------------------------------------------------------------

function cmdAdd(args) {
  const stdin = readStdinJson()
  const book = stdin.file || args.file
  if (!book) die('usage: add --file <book> --block <id> --quote <text> [...]')
  if (!fs.existsSync(book)) die(`book not found: ${book}`)

  const blockId = stdin.block || args.block
  const quote = stdin.quote || args.quote
  if (!blockId || !quote) die('block and quote are required (flags or stdin JSON)')

  const isAi = Boolean(stdin.ai ?? args.ai)
  const note = stdin.note ?? args.note ?? ''
  const section = stdin.section ?? args.section ?? ''
  let tags = stdin.tags ?? args.tags ?? []
  if (typeof tags === 'string') tags = tags.split(',').map((t) => t.trim()).filter(Boolean)
  if (isAi && !tags.includes(AI_TAG)) tags = [...tags, AI_TAG]

  let color = stdin.color || args.color || (isAi ? AI_COLOR : 'yellow')
  if (!COLORS.includes(color)) die(`color must be one of: ${COLORS.join(', ')}`)

  const file = sidecarPath(book)
  const existing = parseSidecar(file)
  const hash = existing.hash || fileHash(book)

  let id = stdin.id || args.id || crypto.randomBytes(3).toString('hex')
  const used = new Set(existing.annotations.map((a) => a.id))
  while (used.has(id)) id = crypto.randomBytes(3).toString('hex')

  const annotation = {
    id,
    color,
    section,
    quote: String(quote).trim(),
    cite: { hash, blockId },
    tags,
    note: String(note).trim(),
  }

  // Append, creating the file (and its section heading) as needed.
  let content
  if (!fs.existsSync(file)) {
    content = `---\nsource: ${path.basename(book)}\nhash: ${hash}\n---\n\n`
  } else {
    content = fs.readFileSync(file, 'utf-8')
    if (!content.endsWith('\n')) content += '\n'
  }

  const block = renderAnnotation(annotation)
  if (section) {
    const headingRe = new RegExp(`^##\\s+${section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm')
    const m = content.match(headingRe)
    if (m) {
      // Insert at the end of that section (before the next heading, or EOF)
      const start = m.index + m[0].length
      const rest = content.slice(start)
      const next = rest.search(/^##\s+/m)
      const insertAt = next === -1 ? content.length : start + next
      const before = content.slice(0, insertAt).replace(/\n+$/, '\n')
      content = `${before}\n${block}\n${content.slice(insertAt)}`
    } else {
      content += `\n## ${section}\n\n${block}`
    }
  } else {
    content += `\n${block}`
  }

  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, content)
  fs.renameSync(tmp, file)
  audit({ tool: 'notes',  action: 'add', file, id, blockId })
  process.stdout.write(JSON.stringify({ ok: true, id, file, cite: `[cite:${hash}:${blockId}]` }) + '\n')
}

function cmdDelete(args) {
  const book = args.file
  const id = args.id
  if (!book || !id) die('usage: delete --file <book> --id <annotation id>')
  const file = sidecarPath(book)
  if (!fs.existsSync(file)) die('no annotations for this document')
  const content = fs.readFileSync(file, 'utf-8')

  // Parse each pr:{...} comment instead of regexing the id inside it — region
  // annotations nest an object in the meta, which [^}]* can never span.
  const prRe = /<!--\s*pr:(\{.*?\})\s*-->/g
  let m = null
  let prMatch
  while ((prMatch = prRe.exec(content))) {
    try {
      if (JSON.parse(prMatch[1]).id === id) { m = prMatch; break }
    } catch {}
  }
  if (!m) die(`annotation ${id} not found`)

  // Back up over the citation line and its blockquote, forward to the next
  // blockquote or heading — i.e. remove exactly this annotation's block.
  const lineStart = content.slice(0, m.index).lastIndexOf('\n') + 1
  const lines = content.slice(0, lineStart).split('\n')
  let i = lines.length - 1
  while (i > 0 && !lines[i - 1].startsWith('>')) i--
  let quoteStart = i - 1
  while (quoteStart > 0 && lines[quoteStart - 1].startsWith('>')) quoteStart--
  const start = lines.slice(0, quoteStart).join('\n').length + (quoteStart > 0 ? 1 : 0)
  const after = content.slice(m.index)
  const nextIdx = after.search(/\n(?=>|##\s)/)
  const end = nextIdx === -1 ? content.length : m.index + nextIdx + 1

  // Splice guard (mirrors src/main/annotations.ts): the removed span must
  // cover exactly one pr:{...} comment — a boundary bug must fail the delete,
  // never eat the user's neighboring notes.
  const prCount = (content.slice(start, end).match(/<!--\s*pr:\{/g) || []).length
  if (prCount !== 1) {
    die(`refusing to delete ${id}: computed span covers ${prCount} annotation blocks (expected exactly 1); file left untouched`)
  }

  const next = (content.slice(0, start) + content.slice(end)).replace(/\n{3,}/g, '\n\n')
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, next)
  fs.renameSync(tmp, file)
  audit({ tool: 'notes',  action: 'delete', file, id })
  process.stdout.write(JSON.stringify({ ok: true, id, file }) + '\n')
}

function cmdList(args) {
  const book = args.file
  if (!book) die('usage: list --file <book> [--tag <t>] [--json]')
  const file = sidecarPath(book)
  const parsed = parseSidecar(file)
  let annotations = parsed.annotations
  if (args.tag) annotations = annotations.filter((a) => a.tags.includes(String(args.tag)))
  if (args.json) {
    process.stdout.write(JSON.stringify({ file, ...parsed, annotations }, null, 2) + '\n')
    return
  }
  if (!annotations.length) {
    process.stdout.write('(no annotations)\n')
    return
  }
  for (const a of annotations) {
    const tags = a.tags.length ? ` [${a.tags.join(', ')}]` : ''
    const sec = a.section ? ` (${a.section})` : ''
    process.stdout.write(`${a.id} ${a.color}${sec}${tags}\n  "${a.quote.replace(/\n/g, ' ').slice(0, 100)}"\n`)
    if (a.cite) process.stdout.write(`  [cite:${a.cite.hash}:${a.cite.blockId}]\n`)
    if (a.note) process.stdout.write(`  note: ${a.note.replace(/\n/g, ' ').slice(0, 100)}\n`)
  }
}

function walkMarkdown(dir, out = [], depth = 0) {
  if (depth > 8) return out
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walkMarkdown(full, out, depth + 1)
    else if (e.name.endsWith('.md')) out.push(full)
  }
  return out
}

function cmdSearch(args) {
  const dir = args.dir
  if (!dir) die('usage: search --dir <folder> [--query <text>] [--tag <t>] [--json]')
  const query = args.query ? String(args.query).toLowerCase() : ''
  const tag = args.tag ? String(args.tag) : ''

  const hits = []
  for (const file of walkMarkdown(dir)) {
    const parsed = parseSidecar(file)
    if (!parsed.hash) continue // not an annotation sidecar
    for (const a of parsed.annotations) {
      if (tag && !a.tags.includes(tag)) continue
      const hay = `${a.quote}\n${a.note}`.toLowerCase()
      if (query && !hay.includes(query)) continue
      hits.push({ file, source: parsed.source, ...a })
    }
  }
  if (args.json) {
    process.stdout.write(JSON.stringify({ hits }, null, 2) + '\n')
    return
  }
  if (!hits.length) {
    process.stdout.write('(no matches)\n')
    return
  }
  for (const h of hits) {
    process.stdout.write(`${h.source || path.basename(h.file)} — ${h.id}${h.tags.length ? ` [${h.tags.join(', ')}]` : ''}\n`)
    process.stdout.write(`  "${h.quote.replace(/\n/g, ' ').slice(0, 120)}"\n`)
    if (h.cite) process.stdout.write(`  [cite:${h.cite.hash}:${h.cite.blockId}]\n`)
  }
}


// --- kmap ----------------------------------------------------------------

function readKmap(file) {
  const abs = path.resolve(file)
  if (!fs.existsSync(abs)) die(`file not found: ${abs}`)
  let data
  try {
    data = JSON.parse(fs.readFileSync(abs, 'utf-8'))
  } catch (e) {
    die(`not valid JSON: ${abs} (${e.message})`)
  }
  if (!Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
    die('not a valid .kmap file (missing nodes/edges arrays)')
  }
  return { abs, data }
}

const label = (n) => n.title || (n.data && n.data.label) || n.id
const slugify = (s) =>
  String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'node'

function getContext(args) {
  if (!args.file || !args.node) die('usage: get-context --file <map.kmap> --node <id>')
  const { data } = readKmap(args.file)
  const byId = new Map(data.nodes.map((n) => [n.id, n]))
  const parentOf = new Map(data.edges.map((e) => [e.target, e.source]))
  const node = byId.get(args.node)
  if (!node) die(`node "${args.node}" not found. Existing ids: ${data.nodes.map((n) => n.id).join(', ')}`)

  const ancestors = []
  let cur = parentOf.get(args.node)
  while (cur) {
    const p = byId.get(cur)
    if (!p) break
    ancestors.unshift(p)
    cur = parentOf.get(cur)
  }
  const parentId = parentOf.get(args.node)
  const pick = (n) => ({ id: n.id, title: label(n), summary: n.data?.summary, tags: n.data?.tags })
  const siblings = parentId
    ? data.edges.filter((e) => e.source === parentId && e.target !== args.node).map((e) => byId.get(e.target)).filter(Boolean)
    : []
  const children = data.edges.filter((e) => e.source === args.node).map((e) => byId.get(e.target)).filter(Boolean)

  process.stdout.write(
    JSON.stringify(
      {
        map: data.metadata?.name || path.basename(args.file),
        node: { id: node.id, title: label(node), summary: node.data?.summary, details: node.data?.details, tags: node.data?.tags, color: node.data?.color },
        path_from_root: ancestors.map(pick),
        parent: parentId ? pick(byId.get(parentId)) : null,
        siblings: siblings.map(pick),
        children: children.map(pick),
      },
      null,
      2
    ) + '\n'
  )
}

function addNode(args) {
  if (!args.file || !args.parent) die('usage: add-node --file <map.kmap> --parent <id> (fields as flags or JSON on stdin)')
  const stdin = readStdinJson()
  const title = stdin.title ?? args.title
  const summary = stdin.summary ?? args.summary
  const details = stdin.details ?? args.details
  const color = stdin.color ?? args.color
  const id = stdin.id ?? args.id
  let tags = stdin.tags ?? args.tags
  if (typeof tags === 'string') tags = tags.split(',').map((t) => t.trim()).filter(Boolean)
  if (!title || !summary) die('title and summary are required (flags or stdin JSON)')

  const { abs, data } = readKmap(args.file)
  const byId = new Map(data.nodes.map((n) => [n.id, n]))
  if (!byId.has(args.parent)) {
    die(`parent "${args.parent}" not found. Existing ids: ${data.nodes.map((n) => n.id).join(', ')}`)
  }
  let newId = id || slugify(title)
  while (byId.has(newId)) newId = `${newId}_${Math.floor(Math.random() * 1000)}`

  const parent = byId.get(args.parent)
  const node = {
    id: newId,
    title,
    type: 'topic',
    data: {
      summary,
      tags: Array.isArray(tags) && tags.length ? tags : ['question'],
      color: color || parent.data?.color || PALETTE[data.nodes.length % PALETTE.length],
      ...(details ? { details } : {}),
    },
  }
  data.nodes.push(node)
  data.edges.push({ source: args.parent, target: newId })

  const tmp = `${abs}.tmp-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2))
  fs.renameSync(tmp, abs)
  audit({ tool: 'kmap',  action: 'add-node', file: abs, parent: args.parent, id: newId })
  process.stdout.write(JSON.stringify({ ok: true, id: newId, parent: args.parent, file: abs }) + '\n')
}


// --- search ---------------------------------------------------------------

/**
 * Ranked retrieval over every indexed block, backed by the SQLite FTS5 index
 * the app writes while indexing.
 *
 * Grep is a substring test: it cannot rank, cannot stem, and cannot tell which
 * of forty hits answers the question — so agents reformulate and grep again,
 * and retrieval costs turns rather than seconds. This returns the passages
 * most likely to answer, each with a citation ready to paste.
 */
function searchDbFile(rootDir) {
  const dbPath = path.join(rootDir, '.proread', 'search.db')
  if (!fs.existsSync(dbPath)) {
    die(`no search index at ${dbPath} — open the library in Proread once so it can index`)
  }
  return dbPath
}

/**
 * Runs one query against the index.
 *
 * Two ways in, because this CLI is launched by whatever node an agent happens
 * to have: better-sqlite3 is a native module built against Electron's ABI and
 * refuses to load under a different one, so the `sqlite3` binary is the
 * portable path. Both read the same database.
 */
function querySearchDb(rootDir, sql, params) {
  const dbPath = searchDbFile(rootDir)
  try {
    const Database = require('better-sqlite3')
    const db = new Database(dbPath)
    try {
      return db.prepare(sql).all(...params)
    } finally {
      db.close()
    }
  } catch (err) {
    const message = String((err && err.message) || err)
    if (/NODE_MODULE_VERSION|Cannot find module|dlopen|not a valid/i.test(message)) {
      return queryViaSqliteBinary(dbPath, sql, params)
    }
    throw err
  }
}

function queryViaSqliteBinary(dbPath, sql, params) {
  const { execFileSync } = require('child_process')
  // The CLI takes no bound parameters, so literals are quoted in. Only values
  // reach this — the SQL itself is ours, never user input.
  let i = 0
  const inlined = sql.replace(/\?/g, () => {
    const value = params[i++]
    return typeof value === 'number' ? String(value) : `'${String(value).replace(/'/g, "''")}'`
  })
  try {
    // Not -readonly: the index is in WAL mode, which needs to create its
    // shared-memory file, and a read-only open fails outright. Every query
    // here is a SELECT.
    const out = execFileSync('sqlite3', ['-json', dbPath, inlined], {
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
      // Capture stderr rather than letting it through: execFileSync passes it
      // to the parent by default, so a bad query printed a raw SQLite error
      // above our explanation of it.
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return out.trim() ? JSON.parse(out) : []
  } catch (e) {
    const detail = String((e.stderr || e.message || '')).trim()
    if (/ENOENT/.test(detail)) {
      die('needs either the app’s node or the sqlite3 command, and neither is available')
    }
    throw new Error(detail || 'query failed')
  }
}

const SEARCH_SQL = `
  SELECT b.block_id AS blockId, b.doc_hash AS docHash, b.page AS page, b.text AS text,
         d.title AS title, d.path AS filePath,
         snippet(blocks, 0, '«', '»', '…', 18) AS snippet,
         bm25(blocks) AS score
  FROM blocks b JOIN docs d ON d.doc_hash = b.doc_hash
  WHERE blocks MATCH ?`

function cmdSearchLibrary(args) {
  const query = (args._.join(' ') || args.query || '').trim()
  if (!query) die('usage: proread search <query> [--top 8] [--doc <name|hash>] [--json]')

  const root = findRoot(args.dir || args.root || process.cwd())
  if (!root) die('no .proread library found here — pass --dir <library>')

  const limit = Math.max(1, Math.min(50, parseInt(args.top || args.limit || '8', 10) || 8))
  const params = [query]
  let filter = ''
  if (args.doc) {
    filter = ' AND (d.doc_hash = ? OR d.path LIKE ?)'
    params.push(args.doc, `%${args.doc}%`)
  }
  params.push(limit)

  let rows
  try {
    rows = querySearchDb(root, `${SEARCH_SQL}${filter} ORDER BY score LIMIT ?`, params)
  } catch (e) {
    // Unbalanced quotes and dangling operators land here; say what to do
    // rather than handing an agent a raw SQLite error.
    die(`could not run that query: ${e.message}\nTry quoting phrases, e.g. proread search '"exact wording"'`)
  }

  if (args.json) {
    process.stdout.write(JSON.stringify({ query, root, results: rows }, null, 2) + '\n')
    return
  }
  if (!rows.length) {
    process.stdout.write(`no matches for ${JSON.stringify(query)}\n`)
    return
  }
  for (const r of rows) {
    const where = r.page ? `p${r.page}` : r.blockId
    process.stdout.write(`${r.title} · ${where}  [cite:${r.docHash}:${r.blockId}]\n`)
    process.stdout.write(`  ${String(r.snippet).replace(/\s+/g, ' ')}\n\n`)
  }
}

function cmdSearchStatus(args) {
  const root = findRoot(args.dir || args.root || process.cwd())
  if (!root) die('no .proread library found here — pass --dir <library>')
  const [row] = querySearchDb(
    root,
    'SELECT (SELECT count(*) FROM docs) AS documents, (SELECT count(*) FROM blocks) AS passages',
    []
  )
  process.stdout.write(`${row.documents} documents, ${row.passages} passages indexed in ${root}\n`)
}

// --- dispatch -------------------------------------------------------------

const HELP = `proread — the reading library, for terminal agents

  proread search <query> [--top 8] [--doc <name|hash>] [--dir <library>] [--json]
      Rank passages across the library. Supports phrases ("exact wording"),
      NEAR(a b, 5) and stemming. Each hit carries a [cite:HASH:BLOCK] to paste.
      Prefer this over grep: grep cannot rank, so it costs extra turns.
  proread search-status [--dir <library>]

  proread notes add    --file <book> --block <id> --quote <text> [--note <text>]
                       [--tags a,b] [--color yellow|green|blue|pink|purple]
                       [--section "Chapter 3"] [--ai]
  proread notes list   --file <book> [--tag <t>] [--json]
  proread notes search --dir <folder> --query <text> [--tag <t>] [--json]
                       (searches your highlights; use "proread search" for book text)
  proread notes delete --file <book> --id <id>
  proread notes path   --file <book>

  proread kmap get-context --file <map.kmap> --node <id>
  proread kmap add-node    --file <map.kmap> --parent <id>   (JSON on stdin)

Set PROREAD_AUDIT to a file path to log every mutation.
`

const argv = process.argv.slice(2)
const group = argv[0]
const rest = argv.slice(1)

function runNotes(sub, args) {
  if (sub === 'add') return cmdAdd(args)
  if (sub === 'list') return cmdList(args)
  if (sub === 'delete') return cmdDelete(args)
  if (sub === 'search') return cmdSearch(args)
  if (sub === 'path') {
    if (!args.file) die('usage: proread notes path --file <book>')
    return process.stdout.write(sidecarPath(args.file) + '\n')
  }
  die(`unknown notes command: ${sub || '(none)'}`)
}

function runKmap(sub, args) {
  if (sub === 'get-context') return getContext(args)
  if (sub === 'add-node') return addNode(args)
  die(`unknown kmap command: ${sub || '(none)'}`)
}

try {
  if (!group || group === 'help' || group === '--help' || group === '-h') {
    process.stdout.write(HELP)
  } else if (group === 'search') {
    cmdSearchLibrary(parseArgs(rest))
  } else if (group === 'search-status') {
    cmdSearchStatus(parseArgs(rest))
  } else if (group === 'notes') {
    runNotes(rest[0], parseArgs(rest.slice(1)))
  } else if (group === 'kmap') {
    runKmap(rest[0], parseArgs(rest.slice(1)))
  } else {
    die(`unknown command: ${group}. Run "proread help".`)
  }
} catch (err) {
  die(err && err.message ? err.message : String(err))
}
