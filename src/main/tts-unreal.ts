/**
 * Read-aloud through Unreal Speech, for when the platform voices aren't good
 * enough to listen to a whole book.
 *
 * Runs in the main process for two reasons: the API key never reaches the
 * renderer, and the audio can be cached on disk. Caching is the difference
 * between usable and not — the free tier is 250k characters a month against
 * roughly 500k for one book, so re-reading a paragraph you've already heard
 * must not cost anything.
 */

import * as fs from 'fs'
import * as path from 'path'
import * as crypto from 'crypto'
import { getApiKey } from './db'
import { readConfig } from './config'

/** A key file sits alongside the index so it can be dropped in by hand. */
export const KEY_FILENAME = 'unrealspeech.key'

// /speech rather than /stream: it takes three times as much text per request
// (so a paragraph rarely has to be broken at all) and returns word timings,
// which is what lets the reader see the word currently being spoken.
const ENDPOINT = 'https://api.v7.unrealspeech.com/speech'

/** The endpoint accepts 3,000; leaving headroom for sentence boundaries. */
export const MAX_CHARS = 2800

export interface SynthesisRequest {
  rootDir: string
  docHash: string
  text: string
  voiceId?: string
  pitch?: number
}

export interface WordTiming {
  start: number
  end: number
  word: string
  text_offset: number
}

export interface SynthesisResult {
  path: string
  /** Word timings for follow-along, empty if the service didn't return any. */
  timings: WordTiming[]
  cached: boolean
  /** Characters billed against the quota — zero on a cache hit. */
  charged: number
}

function cacheDir(rootDir: string, docHash: string): string {
  return path.join(rootDir, '.proread', 'tts', docHash)
}

/**
 * Covers everything baked into the audio. Speed deliberately is not: playback
 * rate is applied to the element, so one rendering serves every speed and
 * changing speed costs no quota.
 */
function cacheKey(req: SynthesisRequest): string {
  return crypto
    .createHash('sha1')
    .update(`${req.voiceId || ''}|${req.pitch ?? 1}|${req.text}`)
    .digest('hex')
    .slice(0, 20)
}

/**
 * The key comes from settings.json (the canonical store), with two legacy
 * fallbacks kept read-only: the old SQLite Settings entry, and
 * `<root>/.proread/unrealspeech.key` for anyone who drops a file in.
 */
export function resolveKey(rootDir?: string): string | null {
  try {
    const fromConfig = String(readConfig().config['speech.unrealSpeechApiKey'] || '').trim()
    if (fromConfig) return fromConfig
  } catch {}
  const stored = getApiKey('unrealspeech')
  if (stored && stored.trim()) return stored.trim()
  if (rootDir) {
    try {
      const fromFile = fs.readFileSync(path.join(rootDir, '.proread', KEY_FILENAME), 'utf-8').trim()
      if (fromFile) return fromFile
    } catch {}
  }
  return null
}

export function hasUnrealKey(rootDir?: string): boolean {
  return !!resolveKey(rootDir)
}

/** Bytes currently cached for a document, so the UI can offer to clear it. */
export function cachedBytes(rootDir: string, docHash: string): number {
  const dir = cacheDir(rootDir, docHash)
  let total = 0
  try {
    for (const name of fs.readdirSync(dir)) {
      try { total += fs.statSync(path.join(dir, name)).size } catch {}
    }
  } catch {}
  return total
}

export async function synthesize(req: SynthesisRequest): Promise<SynthesisResult> {
  const text = (req.text || '').trim()
  if (!text) throw new Error('nothing to speak')
  if (text.length > MAX_CHARS) throw new Error(`passage too long: ${text.length} > ${MAX_CHARS}`)

  const key = resolveKey(req.rootDir)
  if (!key) {
    throw new Error(
      `No Unreal Speech API key — add one in Settings, or put it in .proread/${KEY_FILENAME}`
    )
  }

  const dir = cacheDir(req.rootDir, req.docHash)
  const stem = path.join(dir, cacheKey(req))
  const audioFile = `${stem}.mp3`
  const timingFile = `${stem}.json`

  if (fs.existsSync(audioFile) && fs.statSync(audioFile).size > 0) {
    return { path: audioFile, timings: readTimings(timingFile), cached: true, charged: 0 }
  }

  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      Text: text,
      VoiceId: req.voiceId || 'Scarlett',
      Bitrate: '192k',
      Pitch: String(req.pitch ?? 1),
      Codec: 'libmp3lame',
      TimestampType: 'word',
    }),
  })

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    // 401/403 is a bad key, 429 is the monthly quota — both worth saying plainly.
    if (response.status === 401 || response.status === 403) {
      throw new Error('Unreal Speech rejected the API key.')
    }
    if (response.status === 429) {
      throw new Error('Unreal Speech quota exhausted for this month.')
    }
    throw new Error(`Unreal Speech failed (${response.status}): ${detail.slice(0, 200)}`)
  }

  const task: any = await response.json()
  if (!task?.OutputUri) {
    throw new Error(`Unreal Speech returned no audio (status ${task?.TaskStatus || 'unknown'})`)
  }

  const audio = Buffer.from(await (await fetch(task.OutputUri)).arrayBuffer())
  if (!audio.length) throw new Error('Unreal Speech returned an empty recording')

  // Timings are a nicety; losing them must not lose the audio.
  let timings: WordTiming[] = []
  if (task.TimestampsUri) {
    try {
      const fetched = await (await fetch(task.TimestampsUri)).json()
      if (Array.isArray(fetched)) timings = fetched
    } catch {}
  }

  fs.mkdirSync(dir, { recursive: true })
  // Write then rename so a killed app can't leave a half-file that later
  // reads as a cache hit.
  const tmp = `${audioFile}.tmp-${process.pid}`
  fs.writeFileSync(tmp, audio)
  fs.renameSync(tmp, audioFile)
  if (timings.length) {
    try { fs.writeFileSync(timingFile, JSON.stringify(timings)) } catch {}
  }

  return { path: audioFile, timings, cached: false, charged: text.length }
}

function readTimings(file: string): WordTiming[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}
