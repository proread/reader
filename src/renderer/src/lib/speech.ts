/**
 * Text preparation for read-aloud.
 *
 * Synthesis itself is Unreal Speech, in the main process; all this file does is
 * cut a passage into requests the API will accept.
 */

/**
 * Splits a passage too long to speak comfortably, preferring sentence ends so
 * the pauses land where a reader expects them.
 *
 * Must not lose a character. An earlier version matched sentences with
 * `text.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g)`, and because `String.match`
 * skips positions where nothing matches, any sentence whose full stop was not
 * followed by whitespace — "crumble?Did you think" — was dropped silently and
 * never read aloud. Splitting on a lookbehind keeps every character by
 * construction.
 */
export function splitForSpeech(text: string, maxChars = 2800): string[] {
  // Newlines are kept: Unreal pauses about 1.5s at a paragraph break and runs
  // the words together without one, so collapsing them turns "Jim Simons" and
  // the paragraph after it into one breathless sentence.
  const clean = text
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n+ */g, '\n')
    .trim()
  if (!clean) return []
  if (clean.length <= maxChars) return [clean]

  const parts: string[] = []
  let current = ''
  const flush = () => {
    if (current.trim()) parts.push(current.trim())
    current = ''
  }
  const append = (piece: string, separator: string) => {
    current = current ? current + separator + piece : piece
  }

  // Break at paragraphs first, then sentences, then whitespace — each is a
  // less natural place to stop than the one before.
  for (const paragraph of clean.split('\n')) {
    if (current && current.length + paragraph.length + 1 > maxChars) flush()

    if (paragraph.length <= maxChars) {
      append(paragraph, '\n')
      continue
    }

    flush()
    for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) {
      if (current && current.length + sentence.length + 1 > maxChars) flush()
      if (sentence.length <= maxChars) {
        append(sentence, ' ')
        continue
      }
      // A single over-long sentence (or run-on without spaces) is broken on
      // whitespace, falling back to a hard cut if there is none to use.
      flush()
      let rest = sentence
      while (rest.length > maxChars) {
        const space = rest.lastIndexOf(' ', maxChars)
        const at = space > maxChars * 0.5 ? space : maxChars
        parts.push(rest.slice(0, at).trim())
        rest = rest.slice(at)
      }
      current = rest.trim()
    }
  }
  flush()
  return parts.filter(Boolean)
}
