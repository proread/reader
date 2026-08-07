/**
 * Transport for read-aloud. Sits at the bottom of the reading pane while a
 * document is being spoken.
 */

import React, { useEffect, useRef, useState } from 'react'
import { Pause, Play, Square, SkipBack, SkipForward, ChevronUp, ChevronDown, Minus, Plus } from 'lucide-react'

/** Unreal Speech's catalogue (docs: Scarlett, Dan, Liv, Will, Amy). */
const UNREAL_VOICES = ['Scarlett', 'Dan', 'Liv', 'Will', 'Amy']

const MIN_RATE = 0.5
const MAX_RATE = 4
/** Fine control on the slider. */
const RATE_STEP = 0.05
/** Buttons nudge by the same fine step as the slider; presets do the big jumps. */
const RATE_BUTTON_STEP = 0.05
const RATE_PRESETS = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5]

/** Keeps repeated steps off floating-point dust like 1.5000000000000002. */
function clampRate(value: number): number {
  return Math.min(MAX_RATE, Math.max(MIN_RATE, Math.round(value * 100) / 100))
}

interface SpeechBarProps {
  voice: string
  onVoiceChange: (v: string) => void
  rate: number
  onRateChange: (rate: number) => void
  paused: boolean
  onTogglePause: () => void
  onStop: () => void
  onPrevious: () => void
  onNext: () => void
  /** The passage being spoken, shown so the reader can follow off-screen text. */
  currentText: string
  /** Character range of the word being spoken, within currentText. */
  spokenWord: { start: number; end: number } | null
  progress: { index: number; total: number } | null
  hasKey: boolean
  /** Characters billed this session; cache hits don't count. */
  charsUsed: number
}

export const SpeechBar: React.FC<SpeechBarProps> = ({
  voice,
  onVoiceChange,
  rate,
  onRateChange,
  paused,
  onTogglePause,
  onStop,
  onPrevious,
  onNext,
  currentText,
  spokenWord,
  progress,
  hasKey,
  charsUsed,
}) => {
  const percent = progress && progress.total ? Math.round((progress.index / progress.total) * 100) : 0
  const [expanded, setExpanded] = useState(false)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const presetsRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!presetsOpen) return
    const onDown = (e: MouseEvent) => {
      if (presetsRef.current && !presetsRef.current.contains(e.target as Node)) setPresetsOpen(false)
    }
    const id = setTimeout(() => document.addEventListener('mousedown', onDown, true), 0)
    return () => {
      clearTimeout(id)
      document.removeEventListener('mousedown', onDown, true)
    }
  }, [presetsOpen])
  const wordRef = useRef<HTMLSpanElement | null>(null)

  // Keep the spoken word in view while the passage scrolls past.
  useEffect(() => {
    if (expanded) wordRef.current?.scrollIntoView({ block: 'nearest' })
  }, [spokenWord, expanded])

  // The passage with the word currently being spoken picked out.
  const passage = spokenWord
    ? [
        <span key="before">{currentText.slice(0, spokenWord.start)}</span>,
        <span
          key="word"
          ref={wordRef}
          className="rounded-sm px-0.5"
          style={{ background: 'color-mix(in srgb, var(--primary) 25%, transparent)', color: 'var(--foreground)' }}
        >
          {currentText.slice(spokenWord.start, spokenWord.end)}
        </span>,
        <span key="after">{currentText.slice(spokenWord.end)}</span>,
      ]
    : currentText

  return (
    <div
      data-testid="speech-bar"
      className="absolute bottom-0 left-0 right-0 z-30 border-t"
      style={{ background: 'var(--card)', borderColor: 'var(--border)' }}
    >
      <div className="h-0.5 w-full" style={{ background: 'var(--muted)' }}>
        <div className="h-full transition-all duration-300" style={{ width: `${percent}%`, background: 'var(--primary)' }} />
      </div>

      <div className="flex items-center gap-2 px-3 py-2">
        <button
          data-testid="speech-prev"
          onClick={onPrevious}
          className="p-1.5 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors shrink-0"
          title="Previous passage"
        >
          <SkipBack className="h-4 w-4" />
        </button>
        <button
          data-testid="speech-toggle"
          onClick={onTogglePause}
          className="p-1.5 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors shrink-0"
          title={paused ? 'Resume' : 'Pause'}
        >
          {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
        </button>
        <button
          data-testid="speech-next"
          onClick={onNext}
          className="p-1.5 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors shrink-0"
          title="Next passage"
        >
          <SkipForward className="h-4 w-4" />
        </button>
        <button
          data-testid="speech-stop"
          onClick={onStop}
          className="p-1.5 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors shrink-0"
          title="Stop"
        >
          <Square className="h-4 w-4" />
        </button>

        <button
          data-testid="speech-passage"
          onClick={() => setExpanded((v) => !v)}
          className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-xs rounded px-1 py-0.5 hover:bg-secondary transition-colors"
          style={{ color: 'var(--muted-foreground)' }}
          title={expanded ? 'Collapse passage' : 'Show the whole passage'}
        >
          <span className="truncate">{currentText || 'Starting…'}</span>
          {expanded
            ? <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
            : <ChevronUp className="h-3 w-3 shrink-0 opacity-60" />}
        </button>

        {hasKey && charsUsed > 0 && (
          <span
            data-testid="speech-usage"
            className="text-[10px] tabular-nums shrink-0 cursor-default"
            style={{ color: 'var(--muted-foreground)', opacity: 0.6 }}
            title={`${charsUsed.toLocaleString()} characters synthesised this session. Passages you have already heard replay from cache, at any speed, and cost nothing.`}
          >
            {charsUsed > 999 ? `${Math.round(charsUsed / 1000)}k` : charsUsed}
          </span>
        )}

        <select
          data-testid="speech-voice"
          value={voice}
          onChange={(e) => onVoiceChange(e.target.value)}
          className="appearance-none text-xs rounded px-2 py-1 outline-none cursor-pointer hover:bg-secondary transition-colors shrink-0"
          style={{ background: 'transparent', color: 'var(--foreground)', border: '1px solid var(--border)' }}
          title="Voice"
        >
          {UNREAL_VOICES.map((v) => (
            <option key={v} value={v}>{v}</option>
          ))}
        </select>

        {/* Speed is applied to playback, so it is continuous and free to change. */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            data-testid="speech-rate-down"
            onClick={() => onRateChange(clampRate(rate - RATE_BUTTON_STEP))}
            disabled={rate <= MIN_RATE}
            className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors disabled:opacity-30"
            title={`Slower (−${RATE_BUTTON_STEP}×)`}
          >
            <Minus className="h-3.5 w-3.5" />
          </button>

          <input
            data-testid="speech-rate"
            type="range"
            min={MIN_RATE}
            max={MAX_RATE}
            step={RATE_STEP}
            value={rate}
            onChange={(e) => onRateChange(Number(e.target.value))}
            className="w-20 cursor-pointer accent-[var(--primary)]"
            title="Speed"
          />

          <button
            data-testid="speech-rate-up"
            onClick={() => onRateChange(clampRate(rate + RATE_BUTTON_STEP))}
            disabled={rate >= MAX_RATE}
            className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors disabled:opacity-30"
            title={`Faster (+${RATE_BUTTON_STEP}×)`}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          <div className="relative" ref={presetsRef}>
            <button
              data-testid="speech-rate-presets"
              onClick={() => setPresetsOpen((v) => !v)}
              className="text-xs tabular-nums w-12 text-right hover:text-foreground transition-colors"
              style={{ color: 'var(--muted-foreground)' }}
              title="Choose a speed"
            >
              {rate.toFixed(2)}×
            </button>
            {presetsOpen && (
              <div
                data-testid="speech-rate-preset-menu"
                className="absolute bottom-full right-0 mb-1 rounded-md py-1 z-50 min-w-[72px]"
                style={{
                  background: 'var(--card)',
                  border: '1px solid var(--border)',
                  boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
                }}
              >
                {RATE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    data-testid={`speech-rate-preset-${preset}`}
                    onClick={() => {
                      onRateChange(preset)
                      setPresetsOpen(false)
                    }}
                    className="block w-full text-left px-3 py-1 text-xs tabular-nums hover:bg-secondary transition-colors"
                    style={{ color: preset === rate ? 'var(--foreground)' : 'var(--muted-foreground)' }}
                  >
                    {preset}×
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {expanded && (
        <div
          data-testid="speech-passage-full"
          className="px-3 pb-2 max-h-40 overflow-auto text-[13px] leading-relaxed whitespace-pre-wrap"
          style={{ color: 'var(--foreground)' }}
        >
          {passage}
        </div>
      )}

      {!hasKey && (
        <p data-testid="speech-nokey" className="px-3 pb-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
          No Unreal Speech API key yet — add one in Settings, or save it as
          <code className="mx-1">.proread/unrealspeech.key</code> in this folder. The free
          tier is 250,000 characters a month, roughly half a book.
        </p>
      )}

    </div>
  )
}

export default SpeechBar
