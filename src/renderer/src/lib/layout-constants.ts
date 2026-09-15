/**
 * Correct-by-experiment macOS window-chrome geometry, named and gathered in
 * one place so an OS design change breaks one file, not a scavenger hunt.
 *
 * House doctrine that goes with these numbers: Electron window-drag regions
 * resolve hit-testing by DOM order (not z-index) and swallow DOM mouse
 * events at the OS level — anything that must react to the cursor near a
 * drag region uses the main-process cursor poll, never mouse events.
 *
 * Note: `.left-rail-hidden .drag-region { padding-left }` in globals.css
 * duplicates TRAFFIC_LIGHTS_CLEARANCE (CSS can't import TS) — keep in sync.
 */

/** Left inset that clears the macOS traffic-light buttons (standard position). */
export const TRAFFIC_LIGHTS_CLEARANCE = 78

/**
 * Tab-strip left pad when the sidebar is collapsed under tabs.autoHide: the
 * revealed overlay strip must clear the traffic lights PLUS the floating
 * show-sidebar button drawn at TRAFFIC_LIGHTS_CLEARANCE.
 */
export const AUTOHIDE_TABSTRIP_PAD = 112

/**
 * In macOS fullscreen, the native title-bar reveal overlays this many px at
 * the window top; the auto-hide strip shifts below it. Windowed mode: 0.
 */
export const FULLSCREEN_CHROME_OFFSET = 28

/** Cursor-y at or above this reveals the auto-hidden tab strip. */
export const BAR_REVEAL_EDGE_PX = 10

/** Grace band below the revealed strip; leaving it hides the strip again. */
export const BAR_HIDE_BAND_PX = 76

/** Main-process cursor poll interval for the auto-hide reveal. */
export const CURSOR_POLL_MS = 120
