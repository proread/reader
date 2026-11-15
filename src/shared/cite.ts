/**
 * Citation grammar: `[cite:HASH:BLOCK]`.
 *
 * Defined once in resources/sidecar-core.mjs (shared with the agent CLI) and
 * re-exported here for the app. Two grammars on purpose: the link grammar
 * lists the block-id schemes that resolve to a passage; the sidecar grammar
 * is permissive so any stored id round-trips.
 */
export {
  LINK_BLOCK_ID_SOURCE,
  LINK_CITE_SOURCE,
  LINK_CITE_TOKEN_SOURCE,
  SIDECAR_CITE_SOURCE,
  QUOTE_BLOCK_ID,
  REGION_BLOCK_ID,
  linkCiteRegex,
  parseLinkCite,
  parseSidecarCite,
  formatCite,
} from '../../resources/sidecar-core.mjs'
