// Images imported by the renderer resolve to their URL (Vite).
declare module '*.png' {
  const src: string
  export default src
}
