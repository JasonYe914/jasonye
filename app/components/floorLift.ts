/**
 * The floor lifting under the pointer. The square under it rises and the
 * squares round it rise less the further away they are; once the pointer
 * moves on they sink smoothly back down. Every square lifts with whatever
 * is painted on it: the floor as painted this frame (its ruling, the name,
 * the villages' plazas and words) is copied once, and each lifted square's
 * own piece of that copy is drawn again higher up. Drawn after everything
 * lying on the floor and before anything standing or floating over it, so
 * a lifted square hides the floor behind it as a raised block would.
 */

import { tileKey, type FloorFrame, type Tile } from "./floor";
import { GRID_TILES, project } from "./iso";
import { mixHex, type Palette } from "./theme";

/**
 * How high the square under the pointer lifts, in world pixels. A little
 * under HALF_H (33), half a tile's height on screen and a fifth of a floor
 * square's: a clear step even at the zoomed-out overview, without the
 * square standing up like a pillar.
 */
const LIFT_PX = 28;
/** How fast the lift falls off, in tiles between square middles: this far away a square lifts about a third as high. */
const SPREAD_TILES = 2.5;
/** Squares this far away or more, in tiles, don't lift: only the square under the pointer and the eight round it do, which keeps each frame cheap. */
const REACH_TILES = 4;
/**
 * Roughly how long a square takes to rise to its height, and to sink back:
 * the smoothing time of a critically damped spring, which starts and stops
 * gently and carries its speed on when the pointer moves mid-rise.
 */
const RISE_MS = 140;
const SINK_MS = 280;
/** A square this close to its height, in world pixels, and slower than SETTLE_SPEED world pixels a second, has arrived. */
const SETTLE_PX = 0.1;
const SETTLE_SPEED = 2;
/** How much darker a lifted square's right side is than its left, so the two read as two faces. */
const RIGHT_SIDE_SHADE = 0.1;

type Point = { x: number; y: number };
type Square = { col: number; row: number };
/** A floor square on its way up or down; `col` and `row` are its top-left tile, `speed` is in world pixels per millisecond. */
type LiftedSquare = Square & { height: number; speed: number };
type Corners = Record<"back" | "right" | "front" | "left", Point>;
/** A box in world pixels, or in whole device pixels once placed on the canvas. */
type PixelBox = { x: number; y: number; w: number; h: number };
/** Part of the canvas copied before any square is drawn lifted, and where on the canvas it came from. */
type FloorCopy = { canvas: HTMLCanvasElement; x: number; y: number };
/** How a lifted top is shaded and edged. */
type TopLook = Pick<Palette, "here" | "hereEdge"> & { blend: GlobalCompositeOperation };

export type FloorLift = {
  /** The square under the pointer, by its top-left tile; null while the pointer is away. */
  hovered: Square | null;
  /** Squares lifted or on their way back down, by the tileKey of their top-left tile. */
  squares: Map<number, LiftedSquare>;
  /** When the lift last moved, so each step eases by the time since; 0 while at rest. */
  steppedAt: number;
};

/** Reused for every frame's copy of the floor; it only ever grows. */
let copyCanvas: HTMLCanvasElement | null = null;

export function createFloorLift(): FloorLift {
  return { hovered: null, squares: new Map(), steppedAt: 0 };
}

/**
 * Points the lift at the square holding `tile`, or nowhere when it is null.
 * Returns whether that is another square than before, so the caller knows a
 * new frame is needed.
 */
export function aimFloorLift(lift: FloorLift, tile: Square | null): boolean {
  const next = tile ? squareHolding(tile) : null;
  const same = next?.col === lift.hovered?.col && next?.row === lift.hovered?.row;
  if (same) return false;
  lift.hovered = next;
  return true;
}

/** How high the square holding `tile` stands right now, in world pixels; 0 when it isn't lifted. */
export function floorLiftAt(lift: FloorLift, tile: Square): number {
  const { col, row } = squareHolding(tile);
  return lift.squares.get(tileKey(col, row))?.height ?? 0;
}

/**
 * Eases every square towards its height. `tiles` is the world's floor: only
 * blocks that have finished rising may lift. Returns whether any square is
 * still moving.
 */
export function stepFloorLift(lift: FloorLift, tiles: Map<number, Tile>, now: number): boolean {
  const dt = lift.steppedAt ? Math.min(64, now - lift.steppedAt) : 16;
  lift.steppedAt = now;
  addSquaresInReach(lift, tiles);
  let moving = false;
  for (const [key, square] of lift.squares) {
    const target = canLift(square, tiles) ? heightFor(square, lift.hovered) : 0;
    const smoothMs = target > square.height ? RISE_MS : SINK_MS;
    springTowards(square, target, dt, smoothMs);
    if (target === 0 && square.height === 0) {
      lift.squares.delete(key);
      continue;
    }
    if (square.height !== target) moving = true;
  }
  if (!moving) lift.steppedAt = 0;
  return moving;
}

/**
 * Draws the lifted squares back to front, each as a raised block: its two
 * front sides, then its own piece of the floor raised to its height,
 * shaded more the higher it stands. `highlight` is the shade and edge of
 * the square under the pointer.
 */
export function drawFloorLift(
  ctx: CanvasRenderingContext2D,
  lift: FloorLift,
  frame: FloorFrame,
  highlight: Pick<Palette, "here" | "hereEdge">,
) {
  // The world transform only scales and moves: a and d are device pixels
  // per world pixel, e and f where the world's origin lands.
  const toDevice = ctx.getTransform();
  const shown = [...lift.squares.values()].filter((square) => square.height * toDevice.d >= 1);
  if (shown.length === 0) return;
  // Copied before any square is drawn, so each one lifts the floor as it was painted.
  const copy = copyFloor(ctx, shown, toDevice);
  if (!copy) return;
  const look: TopLook = { ...highlight, blend: blendFor(highlight.here, frame.colors.top) };
  const sides = { left: frame.colors.side, right: mixHex(frame.colors.side, "#000000", RIGHT_SIDE_SHADE) };
  shown.sort((a, b) => a.col + a.row - (b.col + b.row));
  ctx.save();
  ctx.lineWidth = 1 / frame.zoom;
  ctx.lineJoin = "round";
  ctx.strokeStyle = frame.colors.line;
  ctx.imageSmoothingEnabled = false;
  for (const square of shown) {
    // Whole device pixels, so the raised piece lands on the pixel grid and stays sharp.
    const rise = Math.round(square.height * toDevice.d) / toDevice.d;
    drawSides(ctx, square, rise, sides);
    drawTop(ctx, square, rise, copy, toDevice, look);
  }
  ctx.restore();
}

/**
 * Moves a square one frame towards `target` as a critically damped spring.
 * This is the closed-form step from Game Programming Gems 4, "Critically
 * Damped Ease-In/Ease-Out Smoothing", which stays stable whatever the
 * frame time.
 */
function springTowards(square: LiftedSquare, target: number, dt: number, smoothMs: number) {
  const omega = 2 / smoothMs;
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const offset = square.height - target;
  const pull = (square.speed + omega * offset) * dt;
  square.speed = (square.speed - omega * pull) * decay;
  square.height = target + (offset + pull) * decay;
  const overshot = (square.height - target) * offset < 0;
  const arrived = Math.abs(square.height - target) < SETTLE_PX && Math.abs(square.speed) * 1000 < SETTLE_SPEED;
  if (overshot || arrived) {
    square.height = target;
    square.speed = 0;
  }
}

/** The top-left tile of the floor square holding `tile`. */
function squareHolding(tile: Square): Square {
  return {
    col: Math.floor(tile.col / GRID_TILES) * GRID_TILES,
    row: Math.floor(tile.row / GRID_TILES) * GRID_TILES,
  };
}

/** Starts lifting every square near enough the hovered one that may lift. */
function addSquaresInReach(lift: FloorLift, tiles: Map<number, Tile>) {
  const hovered = lift.hovered;
  if (!hovered) return;
  const reach = Math.floor(REACH_TILES / GRID_TILES);
  for (let dc = -reach; dc <= reach; dc++) {
    for (let dr = -reach; dr <= reach; dr++) {
      const square = { col: hovered.col + dc * GRID_TILES, row: hovered.row + dr * GRID_TILES };
      const key = tileKey(square.col, square.row);
      if (lift.squares.has(key)) continue;
      if (heightFor(square, hovered) === 0 || !canLift(square, tiles)) continue;
      lift.squares.set(key, { ...square, height: 0, speed: 0 });
    }
  }
}

/** How high a square stands with the pointer over `hovered`: LIFT_PX there, falling off smoothly with distance. */
function heightFor(square: Square, hovered: Square | null) {
  if (!hovered) return 0;
  const distance = Math.hypot(square.col - hovered.col, square.row - hovered.row);
  if (distance >= REACH_TILES) return 0;
  return LIFT_PX * Math.exp(-((distance / SPREAD_TILES) ** 2));
}

/** Whether all of a square's blocks have finished rising out of the fog. */
function canLift(square: Square, tiles: Map<number, Tile>) {
  for (let dc = 0; dc < GRID_TILES; dc++) {
    for (let dr = 0; dr < GRID_TILES; dr++) {
      if (!tiles.get(tileKey(square.col + dc, square.row + dr))?.settled) return false;
    }
  }
  return true;
}

/** Copies the canvas under the squares, as painted so far this frame. Null if none of it is on the canvas. */
function copyFloor(ctx: CanvasRenderingContext2D, squares: Square[], toDevice: DOMMatrix): FloorCopy | null {
  const area = onCanvas(toDevice, boundsOf(squares), ctx.canvas);
  if (area.w <= 0 || area.h <= 0) return null;
  copyCanvas ??= document.createElement("canvas");
  if (copyCanvas.width < area.w) copyCanvas.width = area.w;
  if (copyCanvas.height < area.h) copyCanvas.height = area.h;
  const copy = copyCanvas.getContext("2d");
  if (!copy) return null;
  copy.clearRect(0, 0, area.w, area.h);
  copy.drawImage(ctx.canvas, area.x, area.y, area.w, area.h, 0, 0, area.w, area.h);
  return { canvas: copyCanvas, x: area.x, y: area.y };
}

/** A square's corners on the floor, in world pixels. */
function cornersOf(square: Square): Corners {
  return {
    back: project(square.col, square.row),
    right: project(square.col + GRID_TILES, square.row),
    front: project(square.col + GRID_TILES, square.row + GRID_TILES),
    left: project(square.col, square.row + GRID_TILES),
  };
}

/** The box round a square's footprint, in world pixels. */
function footprintOf({ back, right, front, left }: Corners): PixelBox {
  return { x: left.x, y: back.y, w: right.x - left.x, h: front.y - back.y };
}

/** The box round all the squares' footprints, in world pixels. */
function boundsOf(squares: Square[]): PixelBox {
  const boxes = squares.map((square) => footprintOf(cornersOf(square)));
  const x0 = Math.min(...boxes.map((box) => box.x));
  const y0 = Math.min(...boxes.map((box) => box.y));
  const x1 = Math.max(...boxes.map((box) => box.x + box.w));
  const y1 = Math.max(...boxes.map((box) => box.y + box.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** A world-pixel box in whole device pixels on the canvas, a pixel larger all round and cut to the canvas. */
function onCanvas(toDevice: DOMMatrix, box: PixelBox, canvas: HTMLCanvasElement): PixelBox {
  const x = Math.max(0, Math.floor(toDevice.a * box.x + toDevice.e) - 1);
  const y = Math.max(0, Math.floor(toDevice.d * box.y + toDevice.f) - 1);
  const right = Math.min(canvas.width, Math.ceil(toDevice.a * (box.x + box.w) + toDevice.e) + 1);
  const bottom = Math.min(canvas.height, Math.ceil(toDevice.d * (box.y + box.h) + toDevice.f) + 1);
  return { x, y, w: right - x, h: bottom - y };
}

/** The two sides facing the camera, from the lifted top's front edges down to the floor. */
function drawSides(ctx: CanvasRenderingContext2D, square: Square, rise: number, sides: { left: string; right: string }) {
  const { right, front, left } = cornersOf(square);
  drawSide(ctx, left, front, rise, sides.left);
  drawSide(ctx, front, right, rise, sides.right);
}

/** One side: the band under the lifted top's edge from `a` to `b`, down to the floor. */
function drawSide(ctx: CanvasRenderingContext2D, a: Point, b: Point, rise: number, color: string) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y - rise);
  ctx.lineTo(b.x, b.y - rise);
  ctx.lineTo(b.x, b.y);
  ctx.lineTo(a.x, a.y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.stroke();
}

/**
 * The lifted top: the square's own piece of the floor copy, put back on
 * the very device pixels it came from but `rise` higher, then shaded by
 * how high it stands.
 */
function drawTop(
  ctx: CanvasRenderingContext2D,
  square: LiftedSquare,
  rise: number,
  copy: FloorCopy,
  toDevice: DOMMatrix,
  look: TopLook,
) {
  const corners = cornersOf(square);
  const piece = onCanvas(toDevice, footprintOf(corners), ctx.canvas);
  ctx.save();
  ctx.translate(0, -rise);
  traceDiamond(ctx, corners);
  if (piece.w > 0 && piece.h > 0) {
    ctx.save();
    ctx.clip();
    ctx.drawImage(
      copy.canvas,
      piece.x - copy.x,
      piece.y - copy.y,
      piece.w,
      piece.h,
      (piece.x - toDevice.e) / toDevice.a,
      (piece.y - toDevice.f) / toDevice.d,
      piece.w / toDevice.a,
      piece.h / toDevice.d,
    );
    ctx.restore();
  }
  ctx.globalAlpha = Math.min(1, square.height / LIFT_PX);
  ctx.globalCompositeOperation = look.blend;
  ctx.fillStyle = look.here;
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";
  ctx.strokeStyle = look.hereEdge;
  ctx.stroke();
  ctx.restore();
}

function traceDiamond(ctx: CanvasRenderingContext2D, { back, right, front, left }: Corners) {
  ctx.beginPath();
  ctx.moveTo(back.x, back.y);
  ctx.lineTo(right.x, right.y);
  ctx.lineTo(front.x, front.y);
  ctx.lineTo(left.x, left.y);
  ctx.closePath();
}

/**
 * How the shade goes over a lifted top: multiplied where it is darker than
 * the floor (the light theme), screened where it is lighter (the dark
 * theme), so it tints whatever is painted there without hiding it.
 */
function blendFor(here: string, floor: string): GlobalCompositeOperation {
  return brightness(here) < brightness(floor) ? "multiply" : "screen";
}

/** The sum of a #rrggbb colour's channels. */
function brightness(hex: string) {
  const value = parseInt(hex.slice(1, 7), 16);
  return ((value >> 16) & 255) + ((value >> 8) & 255) + (value & 255);
}
