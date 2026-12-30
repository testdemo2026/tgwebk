/**
 * How long a touch has to rest before it counts as a hold rather than a tap or
 * the start of a scroll.
 *
 * Shared so a gesture that waits for a hold — the context menu, dragging an
 * editor block — feels the same everywhere instead of picking its own number.
 */
export const TOUCH_HOLD_DURATION = .4e3;

/**
 * How far a finger may drift before a stationary press (tap, double-tap,
 * long-press) counts as a scroll or drag instead (matches Android touch slop).
 */
export const TOUCH_MOVE_SLOP = 10;
