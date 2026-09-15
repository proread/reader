/**
 * Full-text search over every indexed block, for agents.
 *
 * Agents currently find passages with grep, which is substring matching: no
 * ranking, no stemming, no sense of which of forty hits actually answers the
 * question. So they reformulate and grep again, and the cost of retrieval is
 * measured in turns rather than seconds. SQLite's FTS5 gives BM25 ranking,
 * stemming and phrase/NEAR queries over the same text, which turns that into
 * one call.
 *
 * The blocks files stay the source of truth — this database is derived, can be
 * deleted at any time, and is rebuilt from them.
 */

import * as fs from 'fs'
import * as path from 'path'
import Database from 'better-sqlite3'

/** Bumped when the schema changes in a way that makes an existing db unusable. */
const SCHEMA_VERSION = 1

export interface SearchableBlock {
  blockId: string
  text: string
  page?: number
  chapter?: number
}

export interface SearchHit {
  docHash: string
  title: string
  filePath: string
  blockId: string
  page?: number
  snippet: string
  text: string
  /** BM25; lower is a better match, which is how FTS5 reports it. */
  score: number
}

export function searchDbPath(rootDir: string): string {
  return path.join(rootDir, '.proread', 'search.db')
}

function open(rootDir: string, create: boolean): Database.Database | null {
  const file = searchDbPath(rootDir)
  if (!create && !fs.existsSync(file)) return null
  fs.mkdirSync(path.dirname(file), { recursive: true })

  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  // The indexing worker thread and the main process each hold their own
  // connection; WAL plus a wait beats a raw SQLITE_BUSY when writes collide.
  db.pragma('busy_timeout = 5000')

  const version = db.pragma('user_version', { simple: true }) as number
  if (version !== SCHEMA_VERSION) {
    // Derived data: throwing it away and rebuilding is always safe, and far
    // simpler than migrating a table that the indexer can refill in seconds.
    db.exec('DROP TABLE IF EXISTS blocks; DROP TABLE IF EXISTS docs;')
    db.pragma(`user_version = ${SCHEMA_VERSION}`)
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS docs (
      doc_hash TEXT PRIMARY KEY,
      title    TEXT NOT NULL,
      path     TEXT NOT NULL,
      indexed  INTEGER NOT NULL
    );
    -- porter for stemming ("recurrence" finds "recurrent"), unicode61 so
    -- accented text and smart quotes tokenise sensibly.
    CREATE VIRTUAL TABLE IF NOT EXISTS blocks USING fts5(
      text,
      block_id UNINDEXED,
      doc_hash UNINDEXED,
      page     UNINDEXED,
      tokenize = 'porter unicode61'
    );
  `)
  return db
}

/**
 * Replaces everything known about one document. Called after a book is
 * indexed, so the search database tracks the blocks files without a separate
 * rebuild step.
 */
export function indexDocument(
  rootDir: string,
  docHash: string,
  filePath: string,
  title: string,
  blocks: SearchableBlock[]
): void {
  const db = open(rootDir, true)
  if (!db) return
  try {
    const write = db.transaction(() => {
      db.prepare('DELETE FROM blocks WHERE doc_hash = ?').run(docHash)
      db.prepare('DELETE FROM docs WHERE doc_hash = ?').run(docHash)
      db.prepare('INSERT INTO docs (doc_hash, title, path, indexed) VALUES (?, ?, ?, ?)').run(
        docHash,
        title,
        filePath,
        Date.now()
      )
      const insert = db.prepare(
        'INSERT INTO blocks (text, block_id, doc_hash, page) VALUES (?, ?, ?, ?)'
      )
      for (const block of blocks) {
        const text = (block.text || '').trim()
        if (!text) continue
        insert.run(text, block.blockId, docHash, block.page ?? null)
      }
    })
    write()
  } catch (err: any) {
    // Search is an accelerator; losing it must never fail an index run.
    console.error('[search] could not index', filePath, '-', err?.message)
  } finally {
    db.close()
  }
}

/** When a document was last (re)indexed, or null if unknown to the index. */
export function docIndexedAt(rootDir: string, docHash: string): number | null {
  const db = open(rootDir, false)
  if (!db) return null
  try {
    const row = db.prepare('SELECT indexed FROM docs WHERE doc_hash = ?').get(docHash) as { indexed: number } | undefined
    return row ? row.indexed : null
  } catch { return null }
  finally { db.close() }
}

export function removeDocument(rootDir: string, docHash: string): void {
  const db = open(rootDir, false)
  if (!db) return
  try {
    db.prepare('DELETE FROM blocks WHERE doc_hash = ?').run(docHash)
    db.prepare('DELETE FROM docs WHERE doc_hash = ?').run(docHash)
  } catch {}
  finally { db.close() }
}

export interface SearchOptions {
  limit?: number
  /** Restrict to one document, by hash or by a substring of its path. */
  doc?: string
}

/**
 * Files whose PATH matches every query term — content search alone can't
 * surface "the files in my curiosities folder" when the folder name never
 * appears in their text. Emitted as synthetic hits (blockId '') ahead of the
 * content results; the renderer opens these directly instead of resolving a
 * block.
 */
function pathMatches(db: Database.Database, rootDir: string, query: string, docFilter?: string): SearchHit[] {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/^"|"$/g, ''))
    .filter((t) => t.length >= 2 && !/^(and|or|not|near)$/i.test(t))
  if (!terms.length) return []
  try {
    const docs = db.prepare('SELECT doc_hash AS docHash, title, path AS filePath FROM docs').all() as Array<{
      docHash: string
      title: string
      filePath: string
    }>
    const out: SearchHit[] = []
    for (const d of docs) {
      const rel = d.filePath.startsWith(rootDir) ? d.filePath.slice(rootDir.length + 1) : d.filePath
      const lower = rel.toLowerCase()
      if (!terms.every((t) => lower.includes(t))) continue
      if (docFilter && d.docHash !== docFilter && !d.filePath.includes(docFilter)) continue
      // Mark the matched spans the way FTS snippets do, so the UI bolds them.
      let snippet = rel
      for (const t of terms) {
        const i = snippet.toLowerCase().indexOf(t)
        if (i !== -1) snippet = `${snippet.slice(0, i)}«${snippet.slice(i, i + t.length)}»${snippet.slice(i + t.length)}`
      }
      out.push({ blockId: '', docHash: d.docHash, page: undefined, text: '', title: d.title, filePath: d.filePath, snippet, score: -1000 })
      if (out.length >= 20) break
    }
    return out
  } catch {
    return []
  }
}

export function search(rootDir: string, query: string, options: SearchOptions = {}): SearchHit[] {
  const db = open(rootDir, false)
  if (!db) return []
  try {
    const fileHits = pathMatches(db, rootDir, query, options.doc)
    const limit = Math.max(1, Math.min(50, options.limit ?? 8))
    const params: any[] = [query]
    let filter = ''
    if (options.doc) {
      filter = ' AND (d.doc_hash = ? OR d.path LIKE ?)'
      params.push(options.doc, `%${options.doc}%`)
    }
    params.push(limit)

    const contentHits = db
      .prepare(
        `SELECT b.block_id AS blockId, b.doc_hash AS docHash, b.page AS page, b.text AS text,
                d.title AS title, d.path AS filePath,
                snippet(blocks, 0, '«', '»', '…', 18) AS snippet,
                bm25(blocks) AS score
         FROM blocks b JOIN docs d ON d.doc_hash = b.doc_hash
         WHERE blocks MATCH ?${filter}
         ORDER BY score LIMIT ?`
      )
      .all(...params) as SearchHit[]
    return [...fileHits, ...contentHits]
  } catch (err: any) {
    // A malformed FTS query is a user error, not a crash: "foo AND" and
    // unbalanced quotes both throw here.
    throw new Error(`search failed: ${err?.message || err}`)
  } finally {
    db.close()
  }
}

/**
 * Fills the search index from indexes that already exist on disk.
 *
 * A library indexed before search shipped has blocks files but no database,
 * and re-extracting thousands of books to get one would be absurd — the text
 * is already sitting there. Only documents the database has never seen are
 * read, so this costs nothing on later runs.
 */
export function backfill(
  rootDir: string,
  entries: Array<{ docHash: string; indexDir: string }>
): number {
  const db = open(rootDir, true)
  if (!db) return 0
  let added = 0
  try {
    const known = new Set<string>(
      (db.prepare('SELECT doc_hash FROM docs').all() as any[]).map((r) => r.doc_hash)
    )
    const missing = entries.filter((e) => !known.has(e.docHash))
    if (!missing.length) return 0

    for (const entry of missing) {
      try {
        const blocks = JSON.parse(
          fs.readFileSync(path.join(entry.indexDir, 'blocks.json'), 'utf-8')
        ) as SearchableBlock[]
        const meta = JSON.parse(
          fs.readFileSync(path.join(entry.indexDir, 'metadata.json'), 'utf-8')
        )
        const write = db.transaction(() => {
          db.prepare('INSERT OR REPLACE INTO docs (doc_hash, title, path, indexed) VALUES (?, ?, ?, ?)').run(
            entry.docHash,
            meta.title || path.basename(meta.filePath || entry.docHash),
            meta.filePath || '',
            Date.now()
          )
          const insert = db.prepare(
            'INSERT INTO blocks (text, block_id, doc_hash, page) VALUES (?, ?, ?, ?)'
          )
          for (const block of blocks) {
            const text = (block.text || '').trim()
            if (text) insert.run(text, block.blockId, entry.docHash, block.page ?? null)
          }
        })
        write()
        added++
      } catch {
        // A half-written or missing index folder is not worth failing over.
      }
    }
  } catch (err: any) {
    console.error('[search] backfill failed:', err?.message)
  } finally {
    db.close()
  }
  return added
}

export function stats(rootDir: string): { documents: number; blocks: number } | null {
  const db = open(rootDir, false)
  if (!db) return null
  try {
    return {
      documents: (db.prepare('SELECT count(*) c FROM docs').get() as any).c,
      blocks: (db.prepare('SELECT count(*) c FROM blocks').get() as any).c,
    }
  } catch {
    return null
  } finally {
    db.close()
  }
}
