export type DrawFn = (rects: DOMRectList | DOMRect[], options?: Record<string, unknown>) => SVGElement
export class Overlayer {
  element: SVGElement
  add(key: string, range: Range | ((root: Node) => Range), draw: DrawFn, options?: Record<string, unknown>): void
  remove(key: string): void
  redraw(): void
  hitTest(point: { x: number; y: number }): [string, Range] | []
  static highlight: DrawFn
  static underline: DrawFn
  static outline: DrawFn
  static squiggly: DrawFn
  static strikethrough: DrawFn
}
