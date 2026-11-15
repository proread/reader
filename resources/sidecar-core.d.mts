export interface SidecarCite { hash: string; blockId: string }
export interface SidecarRegion { page: number; bbox: [number, number, number, number] }
/** Locator context stored beside a highlight; the quote is the blockquote itself. */
export interface SidecarLocator { href?: string; cfi?: string; prefix?: string; suffix?: string }
export interface SidecarAnnotation {
  id: string
  color: string
  section: string
  quote: string
  cite: SidecarCite | null
  tags: string[]
  note: string
  region?: SidecarRegion
  locator?: SidecarLocator
  /** Meta keys this version doesn't know; written back unchanged on edit. */
  extra?: Record<string, unknown>
}
export interface RenderInput {
  id: string
  color: string
  quote: string
  cite: SidecarCite | null
  tags?: string[]
  note?: string
  region?: SidecarRegion
  locator?: SidecarLocator
  extra?: Record<string, unknown>
}
export interface MetaComment { index: number; end: number; raw: string; meta: Record<string, any> | null }

export const COLORS: string[]
export const AI_COLOR: string
export const AI_TAG: string
export const REGION_BLOCK_ID: string
export const QUOTE_BLOCK_ID: string
export const LINK_BLOCK_ID_SOURCE: string
export const LINK_CITE_TOKEN_SOURCE: string
export const LINK_CITE_SOURCE: string
export const SIDECAR_CITE_SOURCE: string
export function linkCiteRegex(flags?: string): RegExp
export function parseLinkCite(text: string): SidecarCite | null
export function parseSidecarCite(line: string): SidecarCite | null
export function formatCite(hash: string, blockId: string): string
export function serializeMeta(meta: Record<string, unknown>): string
export function findMetaComments(text: string): MetaComment[]
export function parseSidecar(content: string): { source: string; hash: string; annotations: SidecarAnnotation[] }
export function usedIds(content: string): Set<string>
export function mintId(used: Set<string>, generate: () => string): string
export function renderAnnotation(a: RenderInput): string
export function frontmatter(sourceBasename: string, hash: string): string
export function normalizeColor(color: string | undefined, opts?: { ai?: boolean }): string
export function insertBlock(content: string, block: string, opts?: { section?: string; sourceBasename?: string; hash?: string }): string
export function findBlockSpan(content: string, id: string): { start: number; end: number } | null
export function assertSingleBlockSpan(content: string, span: { start: number; end: number }, id: string, verb?: string): void
export function updateBlock(content: string, id: string, patch: { note?: string; tags?: string[]; color?: string; locator?: SidecarLocator }): string
export function deleteBlock(content: string, id: string): string | null
export function fileHash(fs: unknown, crypto: unknown, filePath: string): string
