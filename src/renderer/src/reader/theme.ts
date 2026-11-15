/**
 * Stylesheets the reader injects around a book's own CSS.
 *
 * The book keeps its typography. The app's theme decides the page colours:
 * the background and base text colour always follow the theme, and in dark
 * themes element-level colours are overridden too, because a book that sets
 * `p { color: black }` would otherwise be unreadable. Links stay visibly
 * links in every theme.
 *
 * foliate inserts `before` ahead of the book's styles and `after` behind
 * them, so `after` wins ties without needing !important everywhere.
 */

import type { ReaderPrefs } from './bridge'

export function readerStyles(prefs: ReaderPrefs): [string, string] {
  const { theme, fontScale } = prefs
  const pct = Math.round(fontScale * 100)

  const before = `
@namespace epub "http://www.idpf.org/2007/ops";
html {
  color-scheme: ${theme.dark ? 'dark' : 'light'};
  font-size: ${pct}%;
}
/* Sensible defaults a book's own stylesheet is free to override. */
p, li, blockquote, dd { line-height: 1.6; }
pre { white-space: pre-wrap !important; }
aside[epub|type~="endnote"], aside[epub|type~="footnote"], aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
`

  const dark = theme.dark
    ? `
/* Dark theme: book colours were chosen for white paper. */
body *:not(a):not(a *):not(img):not(svg):not(svg *):not(video) {
  color: inherit !important;
  background-color: transparent !important;
  border-color: currentColor !important;
}
`
    : ''

  const after = `
html {
  color: ${theme.foreground} !important;
  background: transparent !important;
  font-size: ${pct}% !important;
}
body {
  color: inherit !important;
  background: transparent !important;
}
${dark}
a:any-link { color: ${theme.link} !important; }
::selection { background: ${theme.selection}; }
/* The word being read aloud (see speech.ts). */
::highlight(proread-spoken) { background-color: ${theme.selection}; color: inherit; }
img, svg, video { max-width: 100%; }
`
  return [before, after]
}
