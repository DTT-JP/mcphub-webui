import test from 'node:test';
import assert from 'node:assert/strict';
import { containedDrawnRect, resolveClick, type ClickBox, type ClickMappingInput, type PixelRect } from './clickCoords';

function near(actual: number, expected: number, eps = 1e-6, label = ''): void {
  assert.ok(Math.abs(actual - expected) <= eps, `${label}: expected ${expected}, got ${actual}`);
}

/** Click at (fx, fy) of the actually drawn picture inside `box`. */
function clickAtFraction(box: ClickBox, frameW: number, frameH: number, fx: number, fy: number, overrides: Partial<ClickMappingInput> = {}) {
  const drawn = containedDrawnRect(box, frameW, frameH);
  assert.ok(drawn, 'drawn rect');
  return resolveClick({
    clientX: drawn.left + fx * drawn.width,
    clientY: drawn.top + fy * drawn.height,
    box,
    frameWidth: frameW,
    frameHeight: frameH,
    captureRect: null,
    captureWidth: frameW,
    captureHeight: frameH,
    screenTarget: false,
    ...overrides,
  });
}

test('letterbox/pillarbox: 768×356.8 box with a 1600×900 frame gives 66.8px side bars and maps only the drawn area to 0..1', () => {
  // Mobile landscape 844×390 (92dvh clamp): the canvas box is 768×356.8 while 1600×900 fits at 356.8/900.
  const box: ClickBox = { left: 10, top: 20, width: 768, height: 356.8 };
  const drawn = containedDrawnRect(box, 1600, 900);
  assert.ok(drawn);
  near(drawn.width, 634.311111, 1e-4, 'drawn width');
  near(drawn.height, 356.8, 1e-4, 'drawn height');
  near((box.width - drawn.width) / 2, 66.844444, 1e-4, 'side bar');
  near(drawn.left, 76.844444, 1e-4, 'drawn left');
  near(drawn.top, 20, 1e-6, 'drawn top');

  const base = { captureRect: null, captureWidth: 1600, captureHeight: 900, screenTarget: false };

  // 10% of the drawn picture → frac 0.1 and normalized 100, not the old box-based 169.
  const at10 = resolveClick({
    clientX: drawn.left + 0.1 * drawn.width,
    clientY: drawn.top + 0.1 * drawn.height,
    box,
    frameWidth: 1600,
    frameHeight: 900,
    ...base,
  });
  assert.ok(at10);
  near(at10.fracX, 0.1, 1e-9, 'fracX');
  near(at10.fracY, 0.1, 1e-9, 'fracY');
  assert.deepEqual(at10.normalized, { x: 100, y: 100 });

  // Center and right edge of the drawn picture map to 0.5 and 1.0.
  const center = resolveClick({ clientX: drawn.left + 0.5 * drawn.width, clientY: drawn.top + 0.5 * drawn.height, box, frameWidth: 1600, frameHeight: 900, ...base });
  assert.ok(center);
  near(center.fracX, 0.5, 1e-9);
  assert.deepEqual(center.normalized, { x: 500, y: 500 });

  const rightEdge = resolveClick({ clientX: drawn.left + drawn.width, clientY: drawn.top + drawn.height, box, frameWidth: 1600, frameHeight: 900, ...base });
  assert.ok(rightEdge);
  near(rightEdge.fracX, 1, 1e-9);
  near(rightEdge.fracY, 1, 1e-9);
  assert.deepEqual(rightEdge.normalized, { x: 1000, y: 1000 });

  // Taps on the left / right black bars are ignored (null → nothing sent), never clamped to an edge.
  assert.equal(resolveClick({ clientX: box.left + 3, clientY: box.top + box.height / 2, box, frameWidth: 1600, frameHeight: 900, ...base }), null);
  assert.equal(resolveClick({ clientX: box.left + 66, clientY: box.top + box.height / 2, box, frameWidth: 1600, frameHeight: 900, ...base }), null);
  assert.equal(resolveClick({ clientX: drawn.left - 0.5, clientY: box.top + box.height / 2, box, frameWidth: 1600, frameHeight: 900, ...base }), null);
  assert.equal(resolveClick({ clientX: drawn.left + drawn.width + 0.5, clientY: box.top + box.height / 2, box, frameWidth: 1600, frameHeight: 900, ...base }), null);
  assert.equal(resolveClick({ clientX: box.left + box.width - 2, clientY: box.top + box.height / 2, box, frameWidth: 1600, frameHeight: 900, ...base }), null);
});

test('letterbox: a portrait box with a landscape frame has top/bottom bars that are ignored', () => {
  const box: ClickBox = { left: 0, top: 100, width: 600, height: 800 };
  const drawn = containedDrawnRect(box, 1600, 900);
  assert.ok(drawn);
  near(drawn.width, 600, 1e-6);
  near(drawn.height, 337.5, 1e-6);
  near(drawn.top, 331.25, 1e-6, 'top bar'); // 100 + (800-337.5)/2
  const base = { captureRect: null, captureWidth: 1600, captureHeight: 900, screenTarget: false };

  assert.equal(resolveClick({ clientX: 300, clientY: box.top + 10, box, frameWidth: 1600, frameHeight: 900, ...base }), null);
  assert.equal(resolveClick({ clientX: 300, clientY: box.top + box.height - 10, box, frameWidth: 1600, frameHeight: 900, ...base }), null);

  const mid = resolveClick({ clientX: 300, clientY: drawn.top + 0.5 * drawn.height, box, frameWidth: 1600, frameHeight: 900, ...base });
  assert.ok(mid);
  near(mid.fracY, 0.5, 1e-9);
  assert.deepEqual(mid.normalized, { x: 500, y: 500 });
});

test('pixel mode uses the ORIGINAL capture rect, not the downscaled live frame (1920×1080 rect / 1600×900 frame)', () => {
  // Desktop-ish box, frame is the downscaled live frame that is actually painted on the canvas.
  const box: ClickBox = { left: 40, top: 250, width: 650, height: 365.625 };
  const rect: PixelRect = { x: 0, y: 0, width: 1920, height: 1080 };
  const overrides = { captureRect: rect, captureWidth: 1600, captureHeight: 900, screenTarget: true };

  const at10 = clickAtFraction(box, 1600, 900, 0.1, 0.1, overrides);
  assert.ok(at10);
  assert.deepEqual(at10.pixel, { x: 192, y: 108 });
  assert.deepEqual(at10.normalized, { x: 100, y: 100 });

  const at50 = clickAtFraction(box, 1600, 900, 0.5, 0.5, overrides);
  assert.ok(at50);
  assert.deepEqual(at50.pixel, { x: 960, y: 540 });

  const at90 = clickAtFraction(box, 1600, 900, 0.9, 0.9, overrides);
  assert.ok(at90);
  assert.deepEqual(at90.pixel, { x: 1728, y: 972 });

  // The old bug returned frame-space values (e.g. 799, 449 at 50%) — make sure we never do.
  assert.notDeepEqual(at50.pixel, { x: 800, y: 450 });
  // 100% stays inside the rect (last addressable pixel, not 1920/1080).
  const at100 = clickAtFraction(box, 1600, 900, 1, 1, overrides);
  assert.ok(at100);
  assert.deepEqual(at100.pixel, { x: 1919, y: 1079 });
});

test('pixel mode for a 3840×1080 rect with a 1600×450 live frame maps to the original rect', () => {
  const box: ClickBox = { left: 0, top: 0, width: 768, height: 216 }; // 1600×450 = 32:9, box ratio kept
  const rect: PixelRect = { x: 0, y: 0, width: 3840, height: 1080 };
  const overrides = { captureRect: rect, captureWidth: 1600, captureHeight: 450, screenTarget: true };

  assert.deepEqual(clickAtFraction(box, 1600, 450, 0.1, 0.1, overrides)?.pixel, { x: 384, y: 108 });
  assert.deepEqual(clickAtFraction(box, 1600, 450, 0.5, 0.5, overrides)?.pixel, { x: 1920, y: 540 });
  assert.deepEqual(clickAtFraction(box, 1600, 450, 0.9, 0.9, overrides)?.pixel, { x: 3456, y: 972 });
  // With a mismatched box (16:9 clamped) the letterbox is excluded first, then the same rect mapping applies.
  const wideBox: ClickBox = { left: 0, top: 0, width: 768, height: 356.8 };
  assert.deepEqual(clickAtFraction(wideBox, 1600, 450, 0.5, 0.5, overrides)?.pixel, { x: 1920, y: 540 });
});

test('screen:all with a negative rect origin sends virtual-desktop ABSOLUTE pixel coordinates inside the rect', () => {
  const rect: PixelRect = { x: -1920, y: 0, width: 3840, height: 1080 };
  const box: ClickBox = { left: 20, top: 30, width: 800, height: 225 }; // 1600×450 frame, exact 32:9
  const overrides = { captureRect: rect, captureWidth: 1600, captureHeight: 450, screenTarget: true };

  const at0 = clickAtFraction(box, 1600, 450, 0, 0, overrides);
  assert.ok(at0);
  assert.deepEqual(at0.pixel, { x: -1920, y: 0 });
  assert.deepEqual(at0.normalized, { x: 0, y: 0 });

  const at10 = clickAtFraction(box, 1600, 450, 0.1, 0.1, overrides);
  assert.ok(at10);
  assert.deepEqual(at10.pixel, { x: -1536, y: 108 });

  const at50 = clickAtFraction(box, 1600, 450, 0.5, 0.5, overrides);
  assert.ok(at50);
  assert.deepEqual(at50.pixel, { x: 0, y: 540 });

  const at90 = clickAtFraction(box, 1600, 450, 0.9, 0.9, overrides);
  assert.ok(at90);
  assert.deepEqual(at90.pixel, { x: 1536, y: 972 });

  const at100 = clickAtFraction(box, 1600, 450, 1, 1, overrides);
  assert.ok(at100);
  assert.deepEqual(at100.pixel, { x: 1919, y: 1079 });

  for (const m of [at0, at10, at50, at90, at100]) {
    assert.ok(m.pixel.x >= -1920 && m.pixel.x <= 1919, `x ${m.pixel.x} in [-1920, 1919]`);
    assert.ok(m.pixel.y >= 0 && m.pixel.y <= 1079, `y ${m.pixel.y} in [0, 1079]`);
  }
});

test('monitor:1 (rect.x = 1920) sends absolute pixel coordinates inside [1920, 3839]', () => {
  const rect: PixelRect = { x: 1920, y: 0, width: 1920, height: 1080 };
  const box: ClickBox = { left: 0, top: 0, width: 640, height: 360 };
  const overrides = { captureRect: rect, captureWidth: 1600, captureHeight: 900, screenTarget: true };

  assert.deepEqual(clickAtFraction(box, 1600, 900, 0, 0, overrides)?.pixel, { x: 1920, y: 0 });
  assert.deepEqual(clickAtFraction(box, 1600, 900, 0.1, 0.1, overrides)?.pixel, { x: 2112, y: 108 });
  assert.deepEqual(clickAtFraction(box, 1600, 900, 0.5, 0.5, overrides)?.pixel, { x: 2880, y: 540 });
  assert.deepEqual(clickAtFraction(box, 1600, 900, 0.9, 0.9, overrides)?.pixel, { x: 3648, y: 972 });
  assert.deepEqual(clickAtFraction(box, 1600, 900, 1, 1, overrides)?.pixel, { x: 3839, y: 1079 });

  for (const fx of [0, 0.1, 0.5, 0.9, 1]) {
    const m = clickAtFraction(box, 1600, 900, fx, fx, overrides);
    assert.ok(m);
    assert.ok(m.pixel.x >= 1920 && m.pixel.x <= 3839, `x ${m.pixel.x} in [1920, 3839]`);
    assert.ok(m.pixel.y >= 0 && m.pixel.y <= 1079, `y ${m.pixel.y} in [0, 1079]`);
  }
});

test('window targets keep pixel relative to the window rect origin (rect.x / rect.y are NOT added)', () => {
  // Sandbox window hwnd_2088: rect { x: 120, y: 90, width: 960, height: 600 }.
  const rect: PixelRect = { x: 120, y: 90, width: 960, height: 600 };
  const box: ClickBox = { left: 15, top: 400, width: 480, height: 300 };
  const overrides = { captureRect: rect, captureWidth: 960, captureHeight: 600, screenTarget: false };

  const at50 = clickAtFraction(box, 960, 600, 0.5, 0.5, overrides);
  assert.ok(at50);
  assert.deepEqual(at50.pixel, { x: 480, y: 300 }); // not 600 / 390
  assert.deepEqual(at50.normalized, { x: 500, y: 500 });

  const at90 = clickAtFraction(box, 960, 600, 0.9, 0.9, overrides);
  assert.ok(at90);
  assert.deepEqual(at90.pixel, { x: 864, y: 540 });

  assert.deepEqual(clickAtFraction(box, 960, 600, 0, 0, overrides)?.pixel, { x: 0, y: 0 });
  assert.deepEqual(clickAtFraction(box, 960, 600, 1, 1, overrides)?.pixel, { x: 959, y: 599 });
});

test('falls back to the frame size and origin 0 when cap.rect is absent', () => {
  const box: ClickBox = { left: 0, top: 0, width: 500, height: 400 };
  const at = clickAtFraction(box, 1600, 900, 0.5, 0.5, { captureRect: null, captureWidth: 1600, captureHeight: 900, screenTarget: true });
  assert.ok(at);
  assert.deepEqual(at.pixel, { x: 800, y: 450 });
  assert.deepEqual(at.normalized, { x: 500, y: 500 });
});

test('degenerate boxes / frames yield null instead of NaN coordinates', () => {
  assert.equal(containedDrawnRect({ left: 0, top: 0, width: 0, height: 100 }, 1600, 900), null);
  assert.equal(containedDrawnRect({ left: 0, top: 0, width: 100, height: 100 }, 0, 900), null);
  assert.equal(containedDrawnRect({ left: 0, top: 0, width: Number.NaN, height: 100 }, 1600, 900), null);
  const r = resolveClick({
    clientX: 10,
    clientY: 10,
    box: { left: 0, top: 0, width: 0, height: 0 },
    frameWidth: 1600,
    frameHeight: 900,
    captureRect: { x: 0, y: 0, width: 1920, height: 1080 },
    captureWidth: 1600,
    captureHeight: 900,
    screenTarget: true,
  });
  assert.equal(r, null);
});

test('a click on the black bar of a screen target is ignored (null), even with a negative origin', () => {
  const box: ClickBox = { left: 10, top: 20, width: 768, height: 356.8 };
  // 1600×450 (32:9) inside a 768×356.8 box fits by width → 216px tall picture, 70.4px top/bottom bars.
  const drawn = containedDrawnRect(box, 1600, 450);
  assert.ok(drawn);
  near(drawn.width, 768, 1e-6);
  near(drawn.height, 216, 1e-6);
  assert.ok(drawn.height < box.height - 100, 'top/bottom bars present');
  const overrides = {
    captureRect: { x: -1920, y: 0, width: 3840, height: 1080 },
    captureWidth: 1600,
    captureHeight: 450,
    screenTarget: true,
  };
  assert.equal(resolveClick({ clientX: box.left + box.width / 2, clientY: box.top + 2, box, frameWidth: 1600, frameHeight: 450, ...overrides }), null);
  assert.equal(resolveClick({ clientX: box.left + box.width / 2, clientY: box.top + box.height - 2, box, frameWidth: 1600, frameHeight: 450, ...overrides }), null);
  assert.equal(resolveClick({ clientX: box.left + box.width / 2, clientY: drawn.top - 0.5, box, frameWidth: 1600, frameHeight: 450, ...overrides }), null);
  assert.equal(resolveClick({ clientX: box.left + box.width / 2, clientY: drawn.top + drawn.height + 0.5, box, frameWidth: 1600, frameHeight: 450, ...overrides }), null);
  const inside = resolveClick({ clientX: drawn.left + drawn.width / 2, clientY: drawn.top + drawn.height / 2, box, frameWidth: 1600, frameHeight: 450, ...overrides });
  assert.ok(inside);
  assert.deepEqual(inside.pixel, { x: 0, y: 540 });
});
