export class TOCProgress {
  init(opts: { toc: unknown[]; ids: (string | number)[]; splitHref: (href: string) => unknown; getFragment: (doc: Document, id: string) => Element | null }): Promise<void>
  getProgress(index: number, range?: Range): { label?: string; href?: string } | null | undefined
}
