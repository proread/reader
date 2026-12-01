// Images imported by the renderer resolve to their URL (Vite).
declare module '*.png' {
  const src: string
  export default src
}

/** Vite: import a file's URL (e.g. the pdf.js worker). */
declare module '*?url' { const src: string; export default src }
