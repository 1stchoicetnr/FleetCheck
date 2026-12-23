/** Zoom and pan math for the full-screen photo viewer. */

export const MIN_SCALE = 1;
export const MAX_SCALE = 4;
export const DOUBLE_TAP_MS = 320;
export const DOUBLE_TAP_ZOOM = 2.5;
export const SWIPE_PX = 48;
export const TAP_SLOP_PX = 8;
export const PAN_SLOP_PX = 4;
export const DOUBLE_TAP_SLOP_PX = 36;

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface ZoomView {
  scale: number;
  x: number;
  y: number;
}

export interface ZoomLayout {
  stage: Size;
  image: Size;
}

export const RESET_VIEW: ZoomView = { scale: MIN_SCALE, x: 0, y: 0 };

export function clamp(n: number, min: number, max: number): number {
  const next = Math.min(max, Math.max(min, n));
  return next === 0 ? 0 : next;
}

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_SCALE;
  return clamp(scale, MIN_SCALE, MAX_SCALE);
}

export function pointerDistance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function axisLimit(stage: number, image: number, scale: number): number {
  if (!(stage > 0) || !(image > 0) || !(scale > 0)) return 0;
  const scaled = image * scale;
  if (!(scaled > stage)) return 0;
  return (scaled - stage) / 2;
}

/** Keep the photo covering the stage: no empty gutters once an axis is larger than the screen. */
export function clampView(view: ZoomView, layout: ZoomLayout): ZoomView {
  const scale = clampScale(view.scale);
  if (scale <= MIN_SCALE) return { ...RESET_VIEW };
  const maxX = axisLimit(layout.stage.width, layout.image.width, scale);
  const maxY = axisLimit(layout.stage.height, layout.image.height, scale);
  return {
    scale,
    x: clamp(view.x, -maxX, maxX),
    y: clamp(view.y, -maxY, maxY),
  };
}

/**
 * Zoom so the stage point under `focal` stays under `focal`.
 * `focal` is in stage coordinates (origin at the stage top-left).
 * Transform is `translate(x, y) scale(scale)` with origin at the photo center.
 */
export function zoomViewAround(
  view: ZoomView,
  nextScale: number,
  focal: Point,
  layout: ZoomLayout
): ZoomView {
  const scale = clampScale(nextScale);
  if (scale <= MIN_SCALE) return { ...RESET_VIEW };
  const from = view.scale > 0 ? view.scale : MIN_SCALE;
  const cx = layout.stage.width / 2;
  const cy = layout.stage.height / 2;
  const ratio = scale / from;
  return clampView(
    {
      scale,
      x: focal.x - cx - ratio * (focal.x - cx - view.x),
      y: focal.y - cy - ratio * (focal.y - cy - view.y),
    },
    layout
  );
}

export function panView(
  view: ZoomView,
  dx: number,
  dy: number,
  layout: ZoomLayout
): ZoomView {
  return clampView({ scale: view.scale, x: view.x + dx, y: view.y + dy }, layout);
}

/** Pinch toward the current midpoint, and follow two-finger movement. */
export function pinchView(
  view: ZoomView,
  prevMid: Point,
  nextMid: Point,
  prevDistance: number,
  nextDistance: number,
  layout: ZoomLayout
): ZoomView {
  if (!(prevDistance > 0) || !(nextDistance > 0)) {
    return panView(view, nextMid.x - prevMid.x, nextMid.y - prevMid.y, layout);
  }
  const zoomed = zoomViewAround(
    view,
    view.scale * (nextDistance / prevDistance),
    prevMid,
    layout
  );
  return panView(zoomed, nextMid.x - prevMid.x, nextMid.y - prevMid.y, layout);
}

export function toggleDoubleTapZoom(
  view: ZoomView,
  tap: Point,
  layout: ZoomLayout
): ZoomView {
  if (view.scale > MIN_SCALE) return { ...RESET_VIEW };
  return zoomViewAround(view, DOUBLE_TAP_ZOOM, tap, layout);
}

export type GestureMode = "idle" | "press" | "pan" | "pinch" | "swipe";

export interface GesturePointer {
  id: number;
  x: number;
  y: number;
}

export interface PhotoGestureState {
  mode: GestureMode;
  view: ZoomView;
  pointers: GesturePointer[];
  press: {
    x: number;
    y: number;
    t: number;
    onImage: boolean;
    view: ZoomView;
  } | null;
  pinch: {
    distance: number;
    mid: Point;
  } | null;
  lastTap: { t: number; x: number; y: number } | null;
  moved: boolean;
}

export type GestureAction = "none" | "close" | "next" | "prev";

export interface PointerUpResult {
  state: PhotoGestureState;
  action: GestureAction;
}

export function idleGesture(view: ZoomView = RESET_VIEW): PhotoGestureState {
  return {
    mode: "idle",
    view: { ...view },
    pointers: [],
    press: null,
    pinch: null,
    lastTap: null,
    moved: false,
  };
}

function copyPointers(pointers: readonly GesturePointer[]): GesturePointer[] {
  return pointers.map((pointer) => ({ ...pointer }));
}

function upsertPointer(
  pointers: readonly GesturePointer[],
  next: GesturePointer
): GesturePointer[] {
  const copy = copyPointers(pointers);
  const at = copy.findIndex((pointer) => pointer.id === next.id);
  if (at >= 0) copy[at] = { ...next };
  else copy.push({ ...next });
  return copy;
}

function pinchFrom(pointers: readonly GesturePointer[]): PhotoGestureState["pinch"] {
  if (pointers.length < 2) return null;
  const a = pointers[0];
  const b = pointers[1];
  if (!a || !b) return null;
  return { distance: pointerDistance(a, b), mid: midpoint(a, b) };
}

function modeAfterRelease(
  view: ZoomView,
  pointers: readonly GesturePointer[]
): GestureMode {
  if (pointers.length >= 2) return "pinch";
  if (pointers.length === 1) return view.scale > MIN_SCALE ? "pan" : "press";
  return "idle";
}

export function pointerDown(
  state: PhotoGestureState,
  pointer: GesturePointer & { t: number; onImage: boolean },
  layout: ZoomLayout
): PhotoGestureState {
  const pointers = upsertPointer(state.pointers, pointer);
  if (pointers.length >= 2) {
    return {
      ...state,
      mode: "pinch",
      pointers,
      press: null,
      pinch: pinchFrom(pointers),
      moved: true,
      view: clampView(state.view, layout),
    };
  }

  const mode: GestureMode = state.view.scale > MIN_SCALE ? "pan" : "press";
  return {
    ...state,
    mode,
    pointers,
    pinch: null,
    moved: false,
    press: {
      x: pointer.x,
      y: pointer.y,
      t: pointer.t,
      onImage: pointer.onImage,
      view: { ...state.view },
    },
    view: clampView(state.view, layout),
  };
}

export function pointerMove(
  state: PhotoGestureState,
  pointer: GesturePointer,
  layout: ZoomLayout
): PhotoGestureState {
  if (!state.pointers.some((item) => item.id === pointer.id)) return state;
  const pointers = upsertPointer(state.pointers, pointer);

  if (pointers.length >= 2) {
    const pinch = pinchFrom(pointers);
    if (!pinch) return { ...state, pointers, mode: "pinch" };
    const prev = state.pinch ?? pinch;
    return {
      ...state,
      mode: "pinch",
      pointers,
      pinch,
      press: null,
      moved: true,
      view: pinchView(
        state.view,
        prev.mid,
        pinch.mid,
        prev.distance,
        pinch.distance,
        layout
      ),
    };
  }

  const current = pointers[0];
  const press = state.press;
  if (!current || !press) {
    return { ...state, pointers, pinch: null };
  }

  const dx = current.x - press.x;
  const dy = current.y - press.y;
  const travel = Math.abs(dx) + Math.abs(dy);

  if (state.view.scale > MIN_SCALE || state.mode === "pan") {
    return {
      ...state,
      mode: "pan",
      pointers,
      pinch: null,
      moved: state.moved || travel > PAN_SLOP_PX,
      view: panView(press.view, dx, dy, layout),
    };
  }

  return {
    ...state,
    mode: travel > TAP_SLOP_PX ? "swipe" : "press",
    pointers,
    pinch: null,
    moved: state.moved || travel > TAP_SLOP_PX,
  };
}

export function pointerUp(
  state: PhotoGestureState,
  pointer: GesturePointer & { t: number; onImage: boolean },
  layout: ZoomLayout
): PointerUpResult {
  const start = state.pointers.find((item) => item.id === pointer.id) ?? pointer;
  const pointers = state.pointers.filter((item) => item.id !== pointer.id);
  const view = clampView(state.view, layout);

  if (pointers.length > 0) {
    const remaining = pointers[0];
    const mode = modeAfterRelease(view, pointers);
    switch (mode) {
      case "pinch":
        return {
          action: "none",
          state: {
            ...state,
            mode,
            view,
            pointers,
            press: null,
            pinch: pinchFrom(pointers),
            moved: true,
          },
        };
      case "pan":
      case "press":
        return {
          action: "none",
          state: {
            ...state,
            mode,
            view,
            pointers,
            pinch: null,
            // A pinch already moved the photo. Lifting the last finger is not a tap.
            moved: state.mode === "pinch" || state.moved,
            press: remaining
              ? {
                  x: remaining.x,
                  y: remaining.y,
                  t: pointer.t,
                  onImage: state.press?.onImage ?? pointer.onImage,
                  view: { ...view },
                }
              : null,
          },
        };
      case "swipe":
      case "idle":
        return {
          action: "none",
          state: {
            ...state,
            mode: "idle",
            view,
            pointers,
            pinch: null,
            press: null,
          },
        };
      default: {
        const exhaustive: never = mode;
        return exhaustive;
      }
    }
  }

  const press = state.press;
  const dx = pointer.x - (press?.x ?? start.x);
  const dy = pointer.y - (press?.y ?? start.y);

  if (
    view.scale <= MIN_SCALE &&
    (state.mode === "swipe" || state.mode === "press") &&
    Math.abs(dx) >= SWIPE_PX &&
    Math.abs(dx) > Math.abs(dy)
  ) {
    return {
      action: dx < 0 ? "next" : "prev",
      state: {
        ...idleGesture(RESET_VIEW),
        lastTap: null,
      },
    };
  }

  if (!state.moved && press) {
    const prevTap = state.lastTap;
    if (
      prevTap &&
      pointer.t - prevTap.t < DOUBLE_TAP_MS &&
      Math.hypot(pointer.x - prevTap.x, pointer.y - prevTap.y) < DOUBLE_TAP_SLOP_PX
    ) {
      return {
        action: "none",
        state: {
          ...idleGesture(toggleDoubleTapZoom(view, { x: pointer.x, y: pointer.y }, layout)),
          lastTap: null,
        },
      };
    }

    // Pointer capture retargets pointerup to the stage, so trust the down target.
    const onImage = press.onImage;
    return {
      action: onImage ? "none" : "close",
      state: {
        ...idleGesture(view),
        lastTap: { t: pointer.t, x: pointer.x, y: pointer.y },
      },
    };
  }

  return {
    action: "none",
    state: {
      ...idleGesture(view),
      lastTap: state.lastTap,
    },
  };
}

export function cancelGesture(
  state: PhotoGestureState,
  layout: ZoomLayout
): PhotoGestureState {
  return {
    ...idleGesture(clampView(state.view, layout)),
    lastTap: state.lastTap,
  };
}
