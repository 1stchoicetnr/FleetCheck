import assert from "node:assert/strict";
import test from "node:test";
import {
  DOUBLE_TAP_ZOOM,
  MAX_SCALE,
  MIN_SCALE,
  RESET_VIEW,
  cancelGesture,
  clampView,
  idleGesture,
  panView,
  pinchView,
  pointerDown,
  pointerMove,
  pointerUp,
  toggleDoubleTapZoom,
  zoomViewAround,
  type ZoomLayout,
  type ZoomView,
} from "./photo-zoom.ts";

const LAYOUT: ZoomLayout = {
  stage: { width: 400, height: 800 },
  image: { width: 400, height: 300 },
};

function view(scale: number, x = 0, y = 0): ZoomView {
  return { scale, x, y };
}

test("zoom stays inside 1x to 4x and 1x is always centered", () => {
  assert.deepEqual(clampView(view(0.2, 40, -12), LAYOUT), RESET_VIEW);
  assert.equal(clampView(view(9, 0, 0), LAYOUT).scale, MAX_SCALE);
  assert.deepEqual(clampView(view(1, 80, 20), LAYOUT), RESET_VIEW);
});

test("panning a zoomed photo stops at the photo edges", () => {
  const zoomed = clampView(view(2), LAYOUT);
  // 400x300 photo at 2x is 800x600. Stage is 400x800, so only X can pan.
  assert.deepEqual(panView(zoomed, 500, 500, LAYOUT), view(2, 200, 0));
  assert.deepEqual(panView(zoomed, -500, -500, LAYOUT), view(2, -200, 0));
  assert.deepEqual(panView(zoomed, 40, 10, LAYOUT), view(2, 40, 0));
});

test("a photo that still fits on one axis stays centered on that axis", () => {
  const tall: ZoomLayout = {
    stage: { width: 400, height: 800 },
    image: { width: 200, height: 700 },
  };
  // 200x700 at 1.5x is 300x1050. Height can pan, width cannot.
  assert.deepEqual(panView(view(1.5), 80, 90, tall), view(1.5, 0, 90));
  assert.deepEqual(clampView(view(1.5, 50, 400), tall), view(1.5, 0, 125));
});

test("zooming around a tap keeps that point under the finger", () => {
  const tap = { x: 320, y: 400 };
  const zoomed = zoomViewAround(RESET_VIEW, 2, tap, LAYOUT);
  // Stage center is (200, 400). Focal zoom: offset = (1 - 2) * (tap - center).
  assert.deepEqual(zoomed, view(2, -120, 0));

  const imagePointX = (tap.x - 200 - 0) / 1;
  const afterX = 200 + zoomed.x + zoomed.scale * imagePointX;
  assert.equal(afterX, tap.x);
});

test("pinch zooms toward the midpoint between the fingers, not the photo center", () => {
  const mid = { x: 320, y: 400 };
  const pinched = pinchView(RESET_VIEW, mid, mid, 80, 160, LAYOUT);
  assert.equal(pinched.scale, 2);
  assert.equal(pinched.x, -120);
  assert.equal(pinched.y, 0);
  assert.notEqual(pinched.x, 0);
});

test("moving both fingers while pinching pans the photo", () => {
  const start = { x: 200, y: 400 };
  const moved = { x: 240, y: 430 };
  const pinched = pinchView(view(2, 0, 0), start, moved, 100, 100, LAYOUT);
  assert.deepEqual(pinched, view(2, 40, 0));
});

test("double-tap zooms toward the tapped point and a second double-tap resets", () => {
  const tap = { x: 80, y: 400 };
  const zoomed = toggleDoubleTapZoom(RESET_VIEW, tap, LAYOUT);
  assert.equal(zoomed.scale, DOUBLE_TAP_ZOOM);
  assert.equal(zoomed.x, (1 - DOUBLE_TAP_ZOOM) * (tap.x - 200));
  assert.deepEqual(toggleDoubleTapZoom(zoomed, tap, LAYOUT), RESET_VIEW);
});

test("one finger at 1x is a press that can become a swipe", () => {
  let state = idleGesture();
  state = pointerDown(state, { id: 1, x: 200, y: 400, t: 0, onImage: true }, LAYOUT);
  assert.equal(state.mode, "press");
  state = pointerMove(state, { id: 1, x: 140, y: 404 }, LAYOUT);
  assert.equal(state.mode, "swipe");
  const up = pointerUp(state, { id: 1, x: 140, y: 404, t: 40, onImage: true }, LAYOUT);
  assert.equal(up.action, "next");
  assert.equal(up.state.mode, "idle");
  assert.deepEqual(up.state.view, RESET_VIEW);
});

test("a short horizontal drag at 1x does not change photos", () => {
  let state = idleGesture();
  state = pointerDown(state, { id: 1, x: 200, y: 400, t: 0, onImage: true }, LAYOUT);
  state = pointerMove(state, { id: 1, x: 170, y: 400 }, LAYOUT);
  const up = pointerUp(state, { id: 1, x: 170, y: 400, t: 30, onImage: true }, LAYOUT);
  assert.equal(up.action, "none");
});

test("two fingers start a pinch and zoom toward the midpoint", () => {
  let state = idleGesture();
  state = pointerDown(state, { id: 1, x: 280, y: 400, t: 0, onImage: true }, LAYOUT);
  state = pointerDown(state, { id: 2, x: 360, y: 400, t: 10, onImage: true }, LAYOUT);
  assert.equal(state.mode, "pinch");
  state = pointerMove(state, { id: 2, x: 440, y: 400 }, LAYOUT);
  assert.equal(state.mode, "pinch");
  assert.ok(state.view.scale > 1.5);
  assert.ok(state.view.x < 0);
});

test("lifting both pinch fingers keeps the zoom and does not count as a tap", () => {
  let state = idleGesture();
  state = pointerDown(state, { id: 1, x: 160, y: 400, t: 0, onImage: true }, LAYOUT);
  state = pointerDown(state, { id: 2, x: 240, y: 400, t: 10, onImage: true }, LAYOUT);
  state = pointerMove(state, { id: 2, x: 280, y: 400 }, LAYOUT);
  const firstUp = pointerUp(state, { id: 2, x: 280, y: 400, t: 30, onImage: false }, LAYOUT);
  assert.equal(firstUp.action, "none");
  assert.equal(firstUp.state.mode, "pan");
  const secondUp = pointerUp(
    firstUp.state,
    { id: 1, x: 160, y: 400, t: 40, onImage: false },
    LAYOUT
  );
  assert.equal(secondUp.action, "none");
  assert.ok(secondUp.state.view.scale > 1);
  assert.equal(secondUp.state.mode, "idle");
});

test("lifting one pinch finger while zoomed continues as a pan", () => {
  let state = idleGesture(view(2, 0, 0));
  state = pointerDown(state, { id: 1, x: 160, y: 400, t: 0, onImage: true }, LAYOUT);
  state = pointerDown(state, { id: 2, x: 240, y: 400, t: 10, onImage: true }, LAYOUT);
  assert.equal(state.mode, "pinch");
  const lifted = pointerUp(state, { id: 2, x: 240, y: 400, t: 20, onImage: true }, LAYOUT);
  assert.equal(lifted.action, "none");
  assert.equal(lifted.state.mode, "pan");
  const panned = pointerMove(lifted.state, { id: 1, x: 200, y: 400 }, LAYOUT);
  assert.equal(panned.mode, "pan");
  assert.equal(panned.view.x, 40);
});

test("one finger pans when zoomed and does not swipe to the next photo", () => {
  let state = idleGesture(view(2, 0, 0));
  state = pointerDown(state, { id: 1, x: 200, y: 400, t: 0, onImage: true }, LAYOUT);
  assert.equal(state.mode, "pan");
  state = pointerMove(state, { id: 1, x: 80, y: 400 }, LAYOUT);
  assert.equal(state.view.x, -120);
  const up = pointerUp(state, { id: 1, x: 80, y: 400, t: 50, onImage: true }, LAYOUT);
  assert.equal(up.action, "none");
  assert.equal(up.state.view.scale, 2);
});

test("double-tap gesture zooms in, then a second double-tap resets to 1x", () => {
  let state = idleGesture();
  state = pointerDown(state, { id: 1, x: 320, y: 400, t: 0, onImage: true }, LAYOUT);
  let up = pointerUp(state, { id: 1, x: 320, y: 400, t: 20, onImage: true }, LAYOUT);
  assert.equal(up.state.view.scale, MIN_SCALE);
  state = pointerDown(up.state, { id: 1, x: 322, y: 401, t: 80, onImage: true }, LAYOUT);
  up = pointerUp(state, { id: 1, x: 322, y: 401, t: 100, onImage: true }, LAYOUT);
  assert.equal(up.state.view.scale, DOUBLE_TAP_ZOOM);
  assert.ok(up.state.view.x < 0);

  state = pointerDown(up.state, { id: 1, x: 200, y: 400, t: 400, onImage: true }, LAYOUT);
  up = pointerUp(state, { id: 1, x: 200, y: 400, t: 420, onImage: true }, LAYOUT);
  state = pointerDown(up.state, { id: 1, x: 201, y: 400, t: 480, onImage: true }, LAYOUT);
  up = pointerUp(state, { id: 1, x: 201, y: 400, t: 500, onImage: true }, LAYOUT);
  assert.deepEqual(up.state.view, RESET_VIEW);
});

test("tapping the backdrop closes, tapping the photo does not", () => {
  let state = idleGesture();
  state = pointerDown(state, { id: 1, x: 10, y: 10, t: 0, onImage: false }, LAYOUT);
  let up = pointerUp(state, { id: 1, x: 10, y: 10, t: 20, onImage: false }, LAYOUT);
  assert.equal(up.action, "close");

  state = idleGesture();
  state = pointerDown(state, { id: 1, x: 200, y: 400, t: 0, onImage: true }, LAYOUT);
  up = pointerUp(state, { id: 1, x: 200, y: 400, t: 20, onImage: true }, LAYOUT);
  assert.equal(up.action, "none");
});

test("canceling a gesture keeps the current zoom and drops the pointers", () => {
  let state = idleGesture(view(2, 30, 0));
  state = pointerDown(state, { id: 1, x: 200, y: 400, t: 0, onImage: true }, LAYOUT);
  state = cancelGesture(state, LAYOUT);
  assert.equal(state.mode, "idle");
  assert.equal(state.pointers.length, 0);
  assert.deepEqual(state.view, view(2, 30, 0));
});
