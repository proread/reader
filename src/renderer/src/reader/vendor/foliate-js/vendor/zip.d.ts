export interface ZipEntry {
  filename: string
  directory: boolean
  uncompressedSize: number
  compressedSize: number
  getData: <T>(writer: { getData?: () => Promise<T> } & object) => Promise<T>
}
export function configure(options: Record<string, unknown>): void
export class BlobReader { constructor(blob: Blob) }
export class TextWriter { constructor(encoding?: string) }
export class BlobWriter { constructor(type?: string) }
export class ZipReader {
  constructor(reader: BlobReader)
  getEntries(): Promise<ZipEntry[]>
  close(): Promise<void>
}
