/**
 * Pointer → device coordinate mapping for the Devices view screenshot / live canvas.
 *
 * The picture is painted with CSS `object-fit: contain` inside a box that can differ from the
 * frame's aspect ratio: the aspect-ratio stage is clamped by `max-height` (landscape phones,
 * short windows), it has a 1px border, and the static <img> may be letterboxed. The element's
 * `getBoundingClientRect()` is the whole box — including the empty dark bars around the
 * picture — so coordinates must be taken from the rectangle the frame is actually drawn into,
 * and taps/clicks on the bars must be ignored instead of being clamped to the nearest edge.
 *
 * Two coordinate contracts are produced from the same fraction of the drawn picture:
 *
 * - `normalized`: 0..1000 on both axes (the agent maps it onto the capture rect, negative
 *   origins included).
 * - `pixel`: measured on the ORIGINAL capture rect (`cap.rect`, e.g. 1920×1080), NOT on the
 *   delivered frame size (`cap.width/height`, e.g. a 1600×900 downscaled live frame). The
 *   Hub/agent resolves `pixel` against the capture rect stored for `capture_id`.
 *   - `screen` / `screen:all` / `monitor:N` targets (`isScreenTarget`) use the virtual-desktop
 *     ABSOLUTE coordinate contract: rect.x / rect.y may be negative (`screen:all` spanning a
 *     left monitor) or positive (`monitor:1`), so the rect origin is added and the result is
 *     clamped to `[ox, ox + rw - 1]` / `[oy, oy + rh - 1]`.
 *   - Window targets use coordinates relative to the window rect origin (no rect.x / rect.y),
 *     clamped to `[0, rw - 1]` / `[0, rh - 1]`.
 */

export interface ClickBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DrawnRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampInt(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(v)));
}

/**
 * Rectangle the frame is actually painted into when a `natW × natH` picture is fitted with
 * `object-fit: contain` (CSS `object-position: 50% 50%`) inside `box`.
 * Returns null for degenerate sizes (zero / negative / non-finite).
 */
export function containedDrawnRect(box: ClickBox, natW: number, natH: number): DrawnRect | null {
  if (
    !Number.isFinite(box.left) ||
    !Number.isFinite(box.top) ||
    !Number.isFinite(box.width) ||
    !Number.isFinite(box.height) ||
    !Number.isFinite(natW) ||
    !Number.isFinite(natH) ||
    box.width <= 0 ||
    box.height <= 0 ||
    natW <= 0 ||
    natH <= 0
  ) {
    return null;
  }
  const scale = Math.min(box.width / natW, box.height / natH);
  const width = natW * scale;
  const height = natH * scale;
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
  };
}

export interface ClickMappingInput {
  /** Pointer position in viewport (CSS px): e.clientX / e.clientY. */
  clientX: number;
  clientY: number;
  /** getBoundingClientRect() of the <canvas> / <img> element that received the click. */
  box: ClickBox;
  /**
   * Size of the frame as drawn / decoded: `<canvas>` → el.width / el.height,
   * `<img>` → el.naturalWidth / el.naturalHeight. For a live frame this is the downscaled
   * frame (e.g. 1600×900), not the original rect.
   */
  frameWidth: number;
  frameHeight: number;
  /**
   * Original capture rect (`cap.rect`: X-Mcphub-Rect-* for live frames). Used as the `pixel`
   * coordinate space and as the origin for screen targets. Falls back to the frame size and
   * origin 0 when absent.
   */
  captureRect?: PixelRect | null;
  /** `cap.width` / `cap.height` fallback when the element reports no size. */
  captureWidth: number;
  captureHeight: number;
  /** True for screen / screen:all / monitor:N targets (see isScreenTarget in rules.ts). */
  screenTarget: boolean;
}

export interface ClickMapping {
  /** Fraction (0..1) of the actually drawn picture. */
  fracX: number;
  fracY: number;
  /** 0..1000 normalized coordinate contract. */
  normalized: { x: number; y: number };
  /** Pixel contract: original capture rect space (absolute for screen targets, relative for windows). */
  pixel: { x: number; y: number };
}

/**
 * Map a pointer event on the live canvas / screenshot image to both coordinate contracts.
 * Returns null when the click / tap is outside the drawn picture (letterbox / pillarbox bars)
 * — callers must not send anything in that case.
 */
export function resolveClick(input: ClickMappingInput): ClickMapping | null {
  const natW = input.frameWidth > 0 ? input.frameWidth : input.captureWidth;
  const natH = input.frameHeight > 0 ? input.frameHeight : input.captureHeight;
  const drawn = containedDrawnRect(input.box, natW, natH);
  if (!drawn) return null;

  const rx = input.clientX - drawn.left;
  const ry = input.clientY - drawn.top;
  // Outside the drawn picture = on a dark bar (or the 1px stage border): ignore the tap.
  if (rx < 0 || ry < 0 || rx > drawn.width || ry > drawn.height) return null;

  const fracX = clamp01(rx / drawn.width);
  const fracY = clamp01(ry / drawn.height);

  const rect = input.captureRect ?? null;
  const rw = rect && rect.width > 0 ? rect.width : natW;
  const rh = rect && rect.height > 0 ? rect.height : natH;

  const normalized = {
    x: clampInt(clamp01(fracX) * 1000, 0, 1000),
    y: clampInt(clamp01(fracY) * 1000, 0, 1000),
  };

  if (input.screenTarget) {
    // std.input.send_screen: pixel is virtual-desktop absolute (ox may be negative).
    const ox = rect?.x ?? 0;
    const oy = rect?.y ?? 0;
    return {
      fracX,
      fracY,
      normalized,
      pixel: {
        x: clampInt(ox + fracX * rw, ox, ox + rw - 1),
        y: clampInt(oy + fracY * rh, oy, oy + rh - 1),
      },
    };
  }

  // std.input.send: pixel is relative to the window rect origin (rect.x / rect.y NOT added).
  return {
    fracX,
    fracY,
    normalized,
    pixel: {
      x: clampInt(fracX * rw, 0, rw - 1),
      y: clampInt(fracY * rh, 0, rh - 1),
    },
  };
}
