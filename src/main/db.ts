import Database from 'better-sqlite3'
import * as path from 'path'
import * as fs from 'fs'
import { app } from 'electron'

// --- Global settings DB (API keys, preferences) ---

let globalDb: Database.Database | null = null

function getGlobalDb(): Database.Database {
  if (globalDb) return globalDb
  const dbPath = path.join(app.getPath('userData'), 'settings.db')
  globalDb = new Database(dbPath)
  globalDb.pragma('journal_mode = WAL')
  globalDb.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `)
  return globalDb
}

export function getSetting(key: string): string | null {
  const row = getGlobalDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value ?? null
}

export function setSetting(key: string, value: string): void {
  getGlobalDb().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value)
}

export function deleteSetting(key: string): void {
  getGlobalDb().prepare('DELETE FROM settings WHERE key = ?').run(key)
}

export function getAllSettings(prefix: string): Record<string, string> {
  const rows = getGlobalDb().prepare('SELECT key, value FROM settings WHERE key LIKE ?').all(prefix + '%') as { key: string; value: string }[]
  const result: Record<string, string> = {}
  for (const row of rows) result[row.key] = row.value
  return result
}

// API key helpers
export function getApiKey(provider: string): string | null {
  return getSetting(`apikey:${provider}`)
}

export function setApiKey(provider: string, key: string): void {
  setSetting(`apikey:${provider}`, key)
}

export function deleteApiKey(provider: string): void {
  deleteSetting(`apikey:${provider}`)
}

export function getAllApiKeys(): Record<string, string> {
  const all = getAllSettings('apikey:')
  const result: Record<string, string> = {}
  for (const [k, v] of Object.entries(all)) {
    result[k.replace('apikey:', '')] = v
  }
  return result
}

// --- Per-folder chat DB ---

const folderDbs = new Map<string, Database.Database>()

function getChatDb(rootDir: string): Database.Database {
  const existing = folderDbs.get(rootDir)
  if (existing) return existing

  const proreadDir = path.join(rootDir, '.proread')
  fs.mkdirSync(proreadDir, { recursive: true })
  const dbPath = path.join(proreadDir, 'chat.db')
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      mode TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      tool_calls_json TEXT,
      permission_json TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
  `)
  folderDbs.set(rootDir, db)
  return db
}

export interface ConversationRow {
  id: string
  mode: string
  title: string
  created_at: number
  updated_at: number
}

export interface MessageRow {
  id: number
  conversation_id: string
  role: string
  content: string
  tool_calls_json: string | null
  permission_json: string | null
  created_at: number
}

export function listConversations(rootDir: string, mode?: string): ConversationRow[] {
  const db = getChatDb(rootDir)
  if (mode) {
    return db.prepare('SELECT * FROM conversations WHERE mode = ? ORDER BY updated_at DESC').all(mode) as ConversationRow[]
  }
  return db.prepare('SELECT * FROM conversations ORDER BY updated_at DESC').all() as ConversationRow[]
}

export function createConversation(rootDir: string, id: string, mode: string, title: string): ConversationRow {
  const now = Date.now()
  const db = getChatDb(rootDir)
  db.prepare('INSERT INTO conversations (id, mode, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, mode, title, now, now)
  return { id, mode, title, created_at: now, updated_at: now }
}

export function updateConversationTitle(rootDir: string, id: string, title: string): void {
  getChatDb(rootDir).prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(title, Date.now(), id)
}

export function deleteConversation(rootDir: string, id: string): void {
  const db = getChatDb(rootDir)
  db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id)
  db.prepare('DELETE FROM conversations WHERE id = ?').run(id)
}

export function getMessages(rootDir: string, conversationId: string): MessageRow[] {
  return getChatDb(rootDir).prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC').all(conversationId) as MessageRow[]
}

export function saveMessages(rootDir: string, conversationId: string, messages: Array<{ role: string; content: string; toolCalls?: any; permission?: any }>): void {
  const db = getChatDb(rootDir)
  // Clear existing messages for this conversation and re-save all
  db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(conversationId)
  const insert = db.prepare('INSERT INTO messages (conversation_id, role, content, tool_calls_json, permission_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
  const now = Date.now()
  const saveAll = db.transaction(() => {
    for (const msg of messages) {
      insert.run(
        conversationId,
        msg.role,
        msg.content,
        msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
        msg.permission ? JSON.stringify(msg.permission) : null,
        now
      )
    }
  })
  saveAll()
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, conversationId)
}

export function closeFolderDb(rootDir: string): void {
  const db = folderDbs.get(rootDir)
  if (db) {
    db.close()
    folderDbs.delete(rootDir)
  }
}

export function closeAll(): void {
  for (const db of folderDbs.values()) db.close()
  folderDbs.clear()
  if (globalDb) {
    globalDb.close()
    globalDb = null
  }
}
