import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_LIVE_BUFFER,
  backSlot,
  commitLiveFrame,
  slotVisibility,
  type LiveBufferState,
  type LiveSlot,
} from './liveView';

test('live double buffer keeps exactly one slot visible at every step (never blank)', () => {
  let state: LiveBufferState = INITIAL_LIVE_BUFFER;
  assert.equal(slotVisibility(state, 0), 'visible');
  assert.equal(slotVisibility(state, 1), 'hidden');
  assert.equal(backSlot(state.front), 1);

  for (let i = 0; i < 8; i++) {
    const target = backSlot(state.front);
    // The hidden back slot receives the new frame; the front slot must still be the visible one.
    assert.equal(slotVisibility(state, target), 'hidden');
    assert.equal(slotVisibility(state, state.front), 'visible');

    const next = commitLiveFrame(state, 1600, 900);
    assert.notEqual(next, state);
    assert.equal(next.front, target);
    assert.equal(next.hasFrame, true);
    assert.equal(next.aspectRatio, '1600 / 900');

    const visibleSlots = ([0, 1] as LiveSlot[]).filter((slot) => slotVisibility(next, slot) === 'visible');
    assert.deepEqual(visibleSlots, [next.front], `step ${i}: exactly one canvas visible`);
    state = next;
  }
});

test('live double buffer alternates front slots 0 → 1 → 0 → 1', () => {
  let state = INITIAL_LIVE_BUFFER;
  const fronts: number[] = [];
  for (let i = 0; i < 4; i++) {
    state = commitLiveFrame(state, 1280, 720);
    fronts.push(state.front);
  }
  assert.deepEqual(fronts, [1, 0, 1, 0]);
});

test('live double buffer rejects degenerate frames and keeps the last valid one', () => {
  const committed = commitLiveFrame(INITIAL_LIVE_BUFFER, 1920, 1080);
  assert.deepEqual(commitLiveFrame(committed, 0, 1080), committed);
  assert.deepEqual(commitLiveFrame(committed, 1920, 0), committed);
  assert.deepEqual(commitLiveFrame(committed, -10, -10), committed);
  assert.deepEqual(commitLiveFrame(committed, Number.NaN, 720), committed);
  assert.equal(commitLiveFrame(committed, 1, 1).aspectRatio, '1 / 1');
});

test('a frame drawn into the back slot never disturbs the frame on screen until commit', () => {
  // Model of the two canvases: the visible slot always holds the last committed frame.
  const buffers: [string, string] = ['', ''];
  let state = INITIAL_LIVE_BUFFER;
  buffers[0] = 'frame-0';
  buffers[1] = 'stale';

  for (let i = 1; i <= 5; i++) {
    const target = backSlot(state.front);
    buffers[target] = `frame-${i}`; // draw into the back slot
    // While the new frame is being rasterised, the screen still shows the previous frame.
    assert.equal(buffers[state.front], `frame-${i - 1}`);
    assert.equal(slotVisibility(state, target), 'hidden');

    state = commitLiveFrame(state, 1600, 900);
    assert.equal(slotVisibility(state, target), 'visible');
    assert.equal(buffers[state.front], `frame-${i}`);
  }
});
