/**
 * View → Text Width: how wide the markdown preview's text runs. Tables and
 * code blocks are not held to it (see .md-flow in globals.css).
 */
export type TextWidth = 'narrow' | 'medium' | 'wide' | 'full'

export const TEXT_WIDTHS: TextWidth[] = ['narrow', 'medium', 'wide', 'full']

/** Medium is the old fixed column (~70 characters of the reading font). */
export const TEXT_MEASURE: Record<TextWidth, string> = {
  narrow: '34rem',
  medium: '41rem',
  wide: '54rem',
  full: '100%',
}

export const TEXT_WIDTH_LABEL: Record<TextWidth, string> = {
  narrow: 'Narrow',
  medium: 'Medium',
  wide: 'Wide',
  full: 'Full width',
}

export function isTextWidth(v: unknown): v is TextWidth {
  return typeof v === 'string' && (TEXT_WIDTHS as string[]).includes(v)
}
