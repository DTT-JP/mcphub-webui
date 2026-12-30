/**
 * Double-buffered live screen state (#18 follow-up: flicker fix).
 *
 * The live viewer rasterises each decoded frame into the hidden back canvas and only then
 * flips which canvas is visible, so the previous frame stays on screen until the next one
 * is fully drawn. The hidden slot is hidden with `visibility` (not `display: none`) and
 * both canvases are stacked absolutely inside an aspect-ratio stage, so the stage keeps
 * its size on every swap. Hiding the in-flow canvas with `display: none` used to collapse
 * the flex stage to its 2px border on alternate frames, clipping the visible frame and
 * making the live view strobe.
 */

export type LiveSlot = 0 | 1;

export interface LiveBufferState {
  /** Slot currently shown on top. */
  front: LiveSlot;
  /** True after the first decoded frame has been committed. */
  hasFrame: boolean;
  /** CSS aspect-ratio value of the committed frame ("W / H"), or null before the first frame. */
  aspectRatio: string | null;
}

export const INITIAL_LIVE_BUFFER: LiveBufferState = {
  front: 0,
  hasFrame: false,
  aspectRatio: null,
};

/** The slot that is hidden right now and will receive the next frame. */
export function backSlot(front: LiveSlot): LiveSlot {
  return front === 0 ? 1 : 0;
}

/**
 * CSS `visibility` for a slot. Exactly one slot is always visible (slot 0 before the first
 * frame), so a swap can never leave both slots hidden and blank the view.
 */
export function slotVisibility(state: LiveBufferState, slot: LiveSlot): 'visible' | 'hidden' {
  if (!state.hasFrame) return slot === 0 ? 'visible' : 'hidden';
  return slot === state.front ? 'visible' : 'hidden';
}

/**
 * Commit a newly decoded frame: flips the front slot to the canvas that was just drawn and
 * records the frame's aspect ratio. Degenerate (zero / non-finite) sizes are rejected so a
 * bad frame never replaces the last valid one.
 */
export function commitLiveFrame(state: LiveBufferState, width: number, height: number): LiveBufferState {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return state;
  return {
    front: backSlot(state.front),
    hasFrame: true,
    aspectRatio: `${Math.round(width)} / ${Math.round(height)}`,
  };
}
