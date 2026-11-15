import type { FoliateBook } from './view.js'
export interface EpubLoader {
  loadText: (name: string) => Promise<string | null> | null
  loadBlob: (name: string, type?: string) => Promise<Blob | null> | null
  getSize: (name: string) => number
  sha1?: (str: string) => Promise<Uint8Array>
}
export class EPUB {
  constructor(loader: EpubLoader)
  init(): Promise<FoliateBook>
}
