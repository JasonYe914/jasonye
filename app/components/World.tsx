"use client";

import { useEffect, useRef } from "react";
import {
  createFloor,
  drawFloor,
  floorAdded,
  floorChanged,
  floorDropped,
  tileKey,
  type FloorFrame,
  type Tile,
} from "./floor";
import {
  aimFloorLift,
  createFloorLift,
  drawFloorLift,
  stepFloorLift,
} from "./floorLift";
import { HALF_H, HALF_W, project, tileCenter } from "./iso";
import { INTRO_LANDED_EVENT, INTRO_SKIPPED_EVENT, intro } from "./introState";
import { drawMinimap, mapFrame, mapToWorld, type MapFrame } from "./minimap";
import { HOME, NAME_TILES, drawName, fitZoom, overviewZoom } from "./name";
import { blockedAt } from "./obstacles";
import { lowEndTouch, pixelRatio } from "./pixelRatio";
import { clampToWorld, inFloor, minZoomToFill } from "./worldEdge";
import {
  drawMini,
  miniSpot,
  spawnMinis,
  updateMinis,
  type Mini,
} from "./minis";
import {
  drawPlaceFloor,
  drawPlaceSolids,
  placeMiddle,
  placesIn,
  type Place,
} from "./places";
import { drawProp, propAtPoint, propsIn } from "./props";
import { readPalette, watchTheme, type Palette } from "./theme";
import {
  boardFloorAt,
  drawVillageFloors,
  demosPlaying,
  drawVillageSolids,
  hoverBoards,
  hoverMatters,
  readVillageInk,
  stepBoardTilts,
  setImageReadyHandler,
  whenFontsReady,
  visiblePlans,
  type VillageInk,
} from "./villageDraw";
import { PLANS, planAt, type VillagePlan } from "./villageLayout";
import { LOT } from "./villages";
import { worldSettings } from "./worldSettings";
import {
  TRAVEL_EVENT,
  WORLD_COVER_EVENT,
  ZOOM_EVENT,
  isWorldCovered,
  villageStore,
} from "./villageStore";

/** How long a new block takes to rise out of the fog. */
const RISE_MS = 600;
/** How far below the floor a new block starts. */
const RISE_PX = 48;
/** Height of a block's side, which only shows while the block is rising. */
const LIP = 5;
/** Wait after the intro hands over before the props pop up and the world takes input. */
const HANDOVER_MS = 250;
/** How long a prop takes to pop up out of the floor. */
const PROP_POP_MS = 480;
/**
 * Once the intro is over the props pop up in a ripple out from the middle of
 * the name, this much later per tile away, up to a limit.
 */
const PROP_RIPPLE_MS = 40;
const PROP_RIPPLE_MAX_MS = 900;
/** How long the view takes to ease out to fit a village, or back in. */
const ZOOM_MS = 700;
/**
 * The view a village needs, in world pixels: its lot is about 1830 wide and
 * 1390 tall on screen counting its tallest buildings, plus a margin.
 */
const VILLAGE_VIEW = { width: 2100, height: 1500 };
/** How far above the lot's middle the view centres, for the tall things. */
const VILLAGE_LIFT = 140;
/**
 * A village's facts: how long after arriving they start to fade in (so the
 * zoom has mostly settled), how long each takes, how much later each line
 * follows the one above, and how long they take to fade out on leaving.
 */
const FACTS_DELAY_MS = 350;
const FACTS_IN_MS = 320;
const FACTS_STAGGER_MS = 70;
const FACTS_OUT_MS = 200;
/** How long the view takes to ease to a new wheel zoom. */
const WHEEL_ZOOM_MS = 180;
/** Zoom per pixel scrolled, so a notch of about 100 px is about 14%. */
const WHEEL_RATE = 0.0015;
/** The furthest the wheel may zoom out, as a share of the settled zoom. */
const MIN_WHEEL_SCALE = 0.6;
/**
 * The furthest the wheel may zoom in, as a share of the settled zoom. The
 * home view starts well zoomed out, so this reaches past the name's own fit.
 */
const MAX_WHEEL_SCALE = 4;
/** How long the view takes to pull back to the overview after the intro. */
const OVERVIEW_MS = 1400;
/** The lowest zoom the view will ever use, wheel or not. */
const MIN_VIEW_ZOOM = 0.15;
/**
 * Edge scrolling on the minimap, as in a strategy game: with the mouse
 * within this many pixels of the map's edge, the view slides that way.
 */
const EDGE_PX = 14;
/** How fast it slides with the mouse right at the edge, in window pixels a second. */
const EDGE_SPEED = 1100;
/** How long the camera's box on the minimap takes to brighten on hover. */
const MAP_HOVER_MS = 200;
/** How often blocks left behind by a slide are dropped, at most. */
const EDGE_CULL_MS = 800;
/**
 * How long a full-page panel takes to fade in over the world. The world
 * keeps drawing until then, since it still shows through, and stops after.
 */
const COVER_FADE_MS = 260;

/**
 * Blocks that have already risen once this visit. When the view comes back
 * to them (after zooming in and out again, panning away and back, or
 * leaving for a project's page and coming back) they are simply there,
 * without rising a second time. Outside the world, so it outlives the
 * world being taken down and set up again; only a reload clears it.
 */
const risen = new Set<number>();

/**
 * Where the view was when the world was last taken down (on leaving for a
 * project's page), so coming back opens right there rather than at the
 * name. Only a reload clears it.
 */
let savedView: { x: number; y: number; wheelScale: number } | null = null;

/**
 * A press that strays less than this many window pixels is a click (mouse)
 * or a tap (finger, if it also lifts within TAP_MS); further, it drags the
 * view. A fingertip wobbles more than a mouse.
 */
const CLICK_SLOP = 4;
const TAP_SLOP = 10;
const TAP_MS = 500;

type Bounds = { x0: number; x1: number; y0: number; y1: number };

/** Something drawn in depth order. */
type Paint = { depth: number; paint: () => void };

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

function progress(start: number, duration: number, now: number) {
  return duration <= 0 ? 1 : clamp01((now - start) / duration);
}

function easeOutCubic(t: number) {
  return 1 - (1 - t) ** 3;
}

/** Overshoots a little before settling, for a pop. */
function easeOutBack(t: number) {
  return 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2;
}

/** The minimap's canvas and the coordinates shown under it. */
type MapParts = { canvas: HTMLCanvasElement; coords: HTMLElement };

/**
 * Runs the scene on a canvas. The floor is a cached pattern fill (see
 * floor.ts) and the rest is drawn directly each frame. Frames are only
 * scheduled while something is actually moving.
 */
function startWorld(canvas: HTMLCanvasElement, map: MapParts) {
  const context = canvas.getContext("2d");
  if (!context) return () => {};
  const ctx = context;
  const mapCtx = map.canvas.getContext("2d");
  let shownCoords = "";
  /** What the minimap last showed, so unchanged frames can skip it. */
  const shownMap: { key: string; colors: Palette | null } = {
    key: "",
    colors: null,
  };

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const animated = (ms: number) => (reducedMotion.matches ? 0 : ms);

  // The scene is scaled so the whole name fits the window. `width` and
  // `height` are the size of the view in world pixels, not window pixels.
  let zoom = 1;
  let width = 0;
  let height = 0;
  let colors: Palette = readPalette();
  let ink: VillageInk = readVillageInk();
  let frame = 0;
  // The zoom of the home view: fitted to the name while the intro plays,
  // then pulled back to take in the villages round it. Inside a village the
  // view eases to fit the whole village, and back on leaving.
  let baseZoom = 1;
  /** Whether the intro is over, so home is the wider overview. */
  let overview = false;
  const zooming = {
    from: 1,
    to: 1,
    start: -Infinity,
    active: false,
    ms: ZOOM_MS,
  };
  /** How far the wheel has zoomed from the settled view; 1 is none. */
  let wheelScale = 1;
  /** The little Claudes hopping about. */
  const minis: Mini[] = [];
  /** The village whose lot the view is centred on, if any: its facts show, and E opens its details. */
  let inVillage: VillagePlan | null = null;
  /**
   * Villages whose facts are fading in or shown (`on`), or fading out from
   * `from`. A village leaves the map once faded out. `factsFor` is the
   * village they were last set for, so a change of village is noticed.
   */
  const facts = new Map<VillagePlan, { on: boolean; at: number; from: number }>();
  let factsFor: VillagePlan | null = null;
  let factsMoving = false;

  const tiles = new Map<number, Tile>();
  /**
   * When a full-page panel last covered the world, or null while the world
   * shows. Covered from the start if the world mounts under an open panel.
   */
  let coveredAt: number | null = isWorldCovered() ? -Infinity : null;
  /** The settled floor's cached path. */
  const floor = createFloor();
  // The view opens on the name.
  const camera = { x: HOME.x, y: HOME.y };
  /** The tile the props ripple out from as they pop up: the middle of the name. */
  const homeTile = tileAtWorld(HOME.x, HOME.y);
  /**
   * Until the intro is over the props stay hidden and the world takes no
   * input; then the props pop up in a ripple out from the middle of the name.
   */
  let propsFrom = Infinity;
  /**
   * Edge scrolling: which way the mouse is pushing the view, each from -1
   * to 1, and when the slide last moved and last dropped blocks.
   */
  const edge = { x: 0, y: 0, last: 0, culled: 0 };
  /** Easing the minimap out on hover and back: 0 is at rest, 1 pulled back. */
  const mapHover = { from: 0, to: 0, at: -Infinity };
  /** The minimap's framing as a drag on it began, kept for the drag. */
  let mapDrag: { frame: MapFrame; pointer: number } | null = null;
  /** A phone or tablet, where new floor appears at once rather than rising as the view slides. */
  const touchScreen = window.matchMedia("(pointer: coarse)");
  /** The mouse button or fingers pressed on the world, by pointer id: where each was last seen. */
  const presses = new Map<number, { x: number; y: number }>();
  /**
   * What the presses on the world are doing: maybe a click or tap (where
   * and when it began), dragging the view, or pinching to zoom.
   */
  let gesture:
    | { kind: "tap"; x: number; y: number; at: number }
    | { kind: "drag" }
    | { kind: "pinch" }
    | null = null;
  /** Where the mouse last was over the world, in window pixels; null once it leaves. */
  let mouse: { x: number; y: number } | null = null;
  /** The floor squares lifting under the mouse or a finger. */
  const floorLift = createFloorLift();

  /** Everything a view centred on (cx, cy) can show, with room for edges. */
  function viewBounds(cx: number, cy: number): Bounds {
    return {
      x0: cx - width / 2 - HALF_W,
      x1: cx + width / 2 + HALF_W,
      y0: cy - height / 2 - HALF_H - LIP,
      y1: cy + height / 2 + HALF_H,
    };
  }

  function addTile(col: number, row: number, born: number, fixed: boolean) {
    const { x, y } = tileCenter(col, row);
    const tile: Tile = { col, row, x, y, born, fixed, settled: false };
    tiles.set(tileKey(col, row), tile);
    floorAdded(floor, tile);
  }

  // The floor under the name is always there, so the letters never hang
  // over the fog while blocks rise back in around them.
  for (let row = NAME_TILES.r0; row < NAME_TILES.r1; row++) {
    for (let col = NAME_TILES.c0; col < NAME_TILES.c1; col++) {
      addTile(col, row, -Infinity, true);
    }
  }

  /**
   * The area last filled with blocks. Everything inside it is known to be
   * there (until a cull trims it), so a fill only has to scan the strips
   * of a new area that reach outside it.
   */
  let filled: Bounds | null = null;

  /**
   * Adds any missing blocks inside `area`; existing ones are left alone.
   * Blocks seen before come back already in place; new ones rise.
   */
  function fill(
    area: Bounds,
    now: number,
    delay: (x: number, y: number) => number,
  ) {
    const known = filled;
    if (!known || known.x0 >= known.x1 || known.y0 >= known.y1) {
      fillArea(area, now, delay);
    } else {
      // The parts of `area` outside `known`: a band above, a band below,
      // and the two sides of the middle.
      const midY0 = Math.max(area.y0, known.y0);
      const midY1 = Math.min(area.y1, known.y1);
      if (area.y0 < known.y0)
        fillArea(
          { ...area, y1: Math.min(area.y1, known.y0 + HALF_H) },
          now,
          delay,
        );
      if (area.y1 > known.y1)
        fillArea(
          { ...area, y0: Math.max(area.y0, known.y1 - HALF_H) },
          now,
          delay,
        );
      if (midY0 < midY1) {
        if (area.x0 < known.x0)
          fillArea(
            {
              x0: area.x0,
              x1: Math.min(area.x1, known.x0 + HALF_W),
              y0: midY0,
              y1: midY1,
            },
            now,
            delay,
          );
        if (area.x1 > known.x1)
          fillArea(
            {
              x0: Math.max(area.x0, known.x1 - HALF_W),
              x1: area.x1,
              y0: midY0,
              y1: midY1,
            },
            now,
            delay,
          );
      }
    }
    filled = area;
  }

  /** Adds any missing blocks inside `area`, scanning all of it. */
  function fillArea(
    area: Bounds,
    now: number,
    delay: (x: number, y: number) => number,
  ) {
    // A tile's centre sits at x = (col - row) * HALF_W, y = (col + row + 1) * HALF_H.
    const uMin = Math.ceil(area.x0 / HALF_W);
    const uMax = Math.floor(area.x1 / HALF_W);
    const vMin = Math.ceil(area.y0 / HALF_H) - 1;
    const vMax = Math.floor(area.y1 / HALF_H) - 1;

    for (let v = vMin; v <= vMax; v++) {
      for (let u = uMin; u <= uMax; u++) {
        if ((u + v) % 2 !== 0) continue;
        const col = (u + v) / 2;
        const row = (v - u) / 2;
        if (!inFloor(col, row)) continue;
        const key = tileKey(col, row);
        if (tiles.has(key)) continue;
        if (risen.has(key)) {
          addTile(col, row, -Infinity, false);
          continue;
        }
        const delayMs = delay(u * HALF_W, (v + 1) * HALF_H);
        addTile(col, row, now + animated(delayMs), false);
      }
    }
  }

  /** Drops every block outside `area`, except the ones under the name. */
  function cull(area: Bounds) {
    // Only what is still inside both is known to be filled now.
    if (filled) {
      filled = {
        x0: Math.max(filled.x0, area.x0),
        x1: Math.min(filled.x1, area.x1),
        y0: Math.max(filled.y0, area.y0),
        y1: Math.min(filled.y1, area.y1),
      };
    }
    let dropped = false;
    const now = performance.now();
    for (const [key, tile] of tiles) {
      if (tile.fixed) continue;
      if (
        tile.x < area.x0 ||
        tile.x > area.x1 ||
        tile.y < area.y0 ||
        tile.y > area.y1
      ) {
        // Anything that has started rising has been seen, even if the view
        // slid off it mid-rise (as edge scrolling and the minimap do), so
        // it comes back already in place. Only blocks still waiting their
        // turn, never shown, rise when next seen.
        if (tile.settled || tile.born <= now) risen.add(key);
        tiles.delete(key);
        floorDropped(floor, tile);
        dropped = true;
      }
    }
    if (dropped) floorChanged(floor);
  }

  /** The zoom at which a village fits the window. */
  function villageZoom() {
    return Math.max(
      0.2,
      Math.min(
        window.innerWidth / VILLAGE_VIEW.width,
        window.innerHeight / VILLAGE_VIEW.height,
      ),
    );
  }

  /** The zoom the view settles at: the home view's, times the wheel's. */
  function settledZoom() {
    return Math.max(MIN_VIEW_ZOOM, fillZoom(), baseZoom * wheelScale);
  }

  /** The least zoom that keeps the whole window over the world's floor. */
  function fillZoom() {
    return minZoomToFill(window.innerWidth, window.innerHeight);
  }

  /** The window's size in world pixels at the zoom the view is heading for. */
  function targetView(): [number, number] {
    const z = Math.max(zooming.active ? zooming.to : zoom, fillZoom());
    return [window.innerWidth / z, window.innerHeight / z];
  }

  function setZoom(value: number) {
    zoom = Math.max(value, fillZoom());
    width = window.innerWidth / zoom;
    height = window.innerHeight / zoom;
  }

  function zoomTo(target: number, now: number, ms = ZOOM_MS) {
    if (Math.abs(target - zoom) < 1e-3) {
      zooming.active = false;
      setZoom(target);
      return;
    }
    zooming.ms = ms;
    zooming.from = zoom;
    zooming.to = target;
    zooming.start = now;
    zooming.active = true;
  }

  /** Where the view centres to show a whole village. */
  function villageFrame(plan: VillagePlan) {
    const middle = project(plan.col + LOT / 2, plan.row + LOT / 2);
    return { x: middle.x, y: middle.y - VILLAGE_LIFT };
  }

  /** Finds the village the view is centred on, for its facts and for E, and tells the cards. */
  function updateFocus() {
    const centre = tileAtWorld(camera.x, camera.y);
    inVillage = planAt(centre.col, centre.row);
    villageStore.setFocus(inVillage ? { villageId: inVillage.village.id } : null);
  }

  /** How shown line `line` of a village's facts is, from 0 to 1. */
  function factShown(plan: VillagePlan, line: number, now: number) {
    const state = facts.get(plan);
    if (!state) return 0;
    if (state.on) {
      return progress(state.at + animated(FACTS_STAGGER_MS) * line, animated(FACTS_IN_MS), now);
    }
    return state.from * (1 - progress(state.at, animated(FACTS_OUT_MS), now));
  }

  /**
   * Fades the facts in for the village the view has just centred on and out
   * for the one it left, and drops those that have faded out.
   */
  function stepFacts(now: number) {
    if (inVillage !== factsFor) {
      if (factsFor) {
        facts.set(factsFor, { on: false, at: now, from: factShown(factsFor, 0, now) });
      }
      if (inVillage) {
        facts.set(inVillage, { on: true, at: now + animated(FACTS_DELAY_MS), from: 0 });
      }
      factsFor = inVillage;
    }
    factsMoving = false;
    for (const [plan, state] of facts) {
      if (state.on) {
        const lines = plan.flats.filter((f) => f.kind === "text" && f.reveal !== undefined).length;
        if (factShown(plan, Math.max(0, lines - 1), now) < 1) factsMoving = true;
      } else if (factShown(plan, 0, now) > 0) {
        factsMoving = true;
      } else {
        facts.delete(plan);
      }
    }
  }

  function draw(now: number) {
    frame = 0;
    updateMinis(minis, now, blockedAt);
    stepEdgeScroll(now);
    stepZoom(now);
    // Whatever moved the view, the window stays wholly over the world.
    const kept = clampToWorld(camera.x, camera.y, width, height);
    camera.x = kept.x;
    camera.y = kept.y;
    updateFocus();

    const scale = pixelRatio() * zoom;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.translate(width / 2 - camera.x, height / 2 - camera.y);
    ctx.lineJoin = "round";
    // Grid lines stay one window pixel wide whatever the zoom.
    ctx.lineWidth = 1 / zoom;
    ctx.strokeStyle = colors.line;

    // The floor: one pattern fill for the settled blocks, a few batches for
    // those still rising. See floor.ts.
    const view = viewBounds(camera.x, camera.y);
    const floorFrame: FloorFrame = {
      now,
      view,
      riseMs: animated(RISE_MS),
      risePx: RISE_PX,
      lip: LIP,
      scale,
      zoom,
      colors,
    };
    const rising = drawFloor(ctx, floor, tiles, floorFrame);

    // Villages: their plazas, roads, plaques and painted words lie on the
    // floor; their pictures float, and are drawn last.
    const villages = visiblePlans(view);
    // Pictures tip towards the mouse. Found again every frame, so one
    // still under a resting mouse keeps up as the view moves.
    hoverBoards(villages, tiltPoint());
    const tilting = stepBoardTilts(now);
    ctx.lineWidth = 1 / zoom;
    stepFacts(now);
    drawVillageFloors(ctx, villages, ink, (plan, line) => factShown(plan, line, now));

    // Props, places and minis pop up once their floor is in place, in a
    // ripple out from the middle of the name. Returns how grown the thing on
    // tile (col, row) is: 0 while still hidden.
    let popping = false;
    const popGrow = (col: number, row: number) => {
      const tile = tiles.get(tileKey(col, row));
      if (!tile) return 0;
      const ripple = Math.min(
        Math.hypot(col - homeTile.col, row - homeTile.row) * PROP_RIPPLE_MS,
        PROP_RIPPLE_MAX_MS,
      );
      const start = Math.max(
        tile.born + animated(RISE_MS) * 0.5,
        propsFrom + animated(ripple),
      );
      if (now < start) {
        if (propsFrom !== Infinity) popping = true;
        return 0;
      }
      const t = progress(start, animated(PROP_POP_MS), now);
      if (t < 1) popping = true;
      return easeOutBack(t);
    };

    // The courts, the library and the restaurant: their shadows and labels
    // lie with the ground; their floating cards are drawn with the props
    // below.
    const places: [Place, number][] = [];
    for (const place of placesIn(view)) {
      const middle = placeMiddle(place);
      const grow = popGrow(middle.col, middle.row);
      if (grow > 0) places.push([place, grow]);
    }
    for (const [place, grow] of places) drawPlaceFloor(ctx, place, grow, ink);

    drawName(ctx, colors);

    // Right after everything lying on the floor, which it copies to lift, and before anything standing on or floating over it.
    aimLift();
    const lifting = stepFloorLift(floorLift, tiles, now);
    drawFloorLift(ctx, floorLift, floorFrame, colors);

    drawStanding(view, places, popGrow, now, scale);
    ctx.lineWidth = 1 / zoom;
    drawVillageSolids(ctx, villages, ink);

    drawMap(now);
    showCoords();

    const busy =
      rising ||
      zooming.active ||
      popping ||
      lifting ||
      tilting ||
      factsMoving ||
      minis.length > 0 ||
      demosPlaying() ||
      edge.x !== 0 ||
      edge.y !== 0 ||
      now - mapHover.at < MAP_HOVER_MS;
    if (busy) schedule();
  }

  /** Eases the zoom on, filling in floor as the view widens. */
  function stepZoom(now: number) {
    if (!zooming.active) return;
    const t = progress(zooming.start, animated(zooming.ms), now);
    setZoom(zooming.from + (zooming.to - zooming.from) * easeOutCubic(t));
    // Floor fills in at once as the view widens; the fog hides the edge.
    fill(viewBounds(camera.x, camera.y), now, () => 0);
    if (t < 1) return;
    zooming.active = false;
    cull(viewBounds(camera.x, camera.y));
  }

  /** Slides the view while the mouse pushes at the minimap's edge. */
  function stepEdgeScroll(now: number) {
    if (edge.x === 0 && edge.y === 0) {
      edge.last = 0;
      return;
    }
    const dt = edge.last ? Math.min(50, now - edge.last) : 16;
    edge.last = now;
    const distance = (EDGE_SPEED / zoom) * (dt / 1000);
    panTo(camera.x + edge.x * distance, camera.y + edge.y * distance, now);
  }

  /** Props, places' cards and minis, back to front. */
  function drawStanding(
    view: Bounds,
    places: [Place, number][],
    popGrow: (col: number, row: number) => number,
    now: number,
    scale: number,
  ) {
    const items: Paint[] = [];
    for (const prop of propsIn(view)) {
      const grow = popGrow(prop.col, prop.row);
      if (grow <= 0) continue;
      items.push({
        depth: prop.col + prop.row + 1,
        paint: () => drawProp(ctx, prop, grow, colors.shadow, scale),
      });
    }
    for (const [place, grow] of places) {
      items.push({
        depth: place.col + place.row + (place.w + place.d) / 2,
        paint: () => drawPlaceSolids(ctx, place, grow, ink),
      });
    }
    for (const mini of minis) {
      const spot = miniSpot(mini, now);
      items.push({
        depth: spot.col + spot.row,
        paint: () => drawMini(ctx, mini, now, colors.shadow, scale),
      });
    }
    items.sort((a, b) => a.depth - b.depth);
    ctx.lineWidth = 1 / zoom;
    for (const item of items) item.paint();
  }

  /** Redraws the minimap, unless nothing it shows has changed since last time. */
  function drawMap(now: number) {
    if (!mapCtx) return;
    const hover = mapHoverAt(now);
    const key = `${camera.x.toFixed(1)}|${camera.y.toFixed(1)}|${width}|${height}|${pixelRatio()}|${hover.toFixed(3)}`;
    if (key === shownMap.key && colors === shownMap.colors) return;
    shownMap.key = key;
    shownMap.colors = colors;
    drawMinimap(
      map.canvas,
      mapCtx,
      {
        cameraX: camera.x,
        cameraY: camera.y,
        viewWidth: width,
        viewHeight: height,
        viewAlpha: 0.55 + 0.45 * hover,
      },
      colors,
    );
  }

  /** Shows the tile at the middle of the view in the minimap's corner. */
  function showCoords() {
    const centre = tileAtWorld(camera.x, camera.y);
    // x runs east, y runs north, matching the map's orientation.
    const x = centre.col;
    const y = -centre.row || 0;
    const coords = `${x},${y}`;
    if (coords === shownCoords) return;
    shownCoords = coords;
    const value = (n: number) => String(n).replace("-", "−");
    const label = (text: string) => {
      const element = document.createElement("b");
      element.textContent = text;
      return element;
    };
    map.coords.replaceChildren(label("X"), value(x), " ", label("Y"), value(y));
    map.coords.setAttribute("aria-label", `View position: x ${x}, y ${y}`);
  }

  /** The world point the pictures tip towards: under the mouse, unless it is away or dragging the view. */
  function tiltPoint() {
    if (!mouse || mapDrag || gesture?.kind === "drag" || animated(1) === 0) {
      return null;
    }
    return worldAt(mouse.x, mouse.y);
  }

  /** Whether the floor lifts under the pointer: not with reduced motion, nor on a weak phone. */
  function liftEnabled() {
    return !reducedMotion.matches && !lowEndTouch();
  }

  /** Where the floor lifts, in window pixels: under the mouse, or under a lone finger on the world. */
  function liftPoint() {
    if (!liftEnabled() || mapDrag || performance.now() < propsFrom) return null;
    if (mouse) return mouse;
    if (presses.size !== 1 || gesture?.kind === "pinch") return null;
    return presses.values().next().value ?? null;
  }

  /** Points the floor's lift at the tile under it now; true if that moved it to another square. */
  function aimLift() {
    const at = liftPoint();
    if (!at) return aimFloorLift(floorLift, null);
    const point = worldAt(at.x, at.y);
    return aimFloorLift(floorLift, tileAtWorld(point.x, point.y));
  }

  /** Whether a panel has covered the world long enough that none of it shows. */
  function hidden(now: number) {
    return coveredAt !== null && now - coveredAt >= COVER_FADE_MS;
  }

  function schedule() {
    // Nothing is drawn behind a panel; uncovering schedules a frame again.
    if (hidden(performance.now())) return;
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function onCover(event: Event) {
    if ((event as CustomEvent<boolean>).detail) {
      coveredAt = performance.now();
    } else {
      coveredAt = null;
      schedule();
    }
  }

  /**
   * Puts the view's centre straight at (x, y), for dragging, edge scrolling
   * and the minimap. Floor rises in at once where the view now reaches, and
   * blocks left behind are dropped every so often rather than every frame.
   * On a touch screen new floor is simply there instead of rising: a phone
   * sliding the view fast can't keep up with hundreds of blocks rising.
   */
  function panTo(toX: number, toY: number, now: number) {
    const [w, h] = targetView();
    const { x, y } = clampToWorld(toX, toY, w, h);
    camera.x = x;
    camera.y = y;
    fill(viewBounds(x, y), now, touchScreen.matches ? () => -Infinity : () => 0);
    if (now - edge.culled > EDGE_CULL_MS) {
      edge.culled = now;
      cull(viewBounds(x, y));
    }
    schedule();
  }

  /** How hard the mouse at `at` pushes towards an edge `size` away: -1 to 1. */
  function edgePush(at: number, size: number) {
    const push = (depth: number) => 0.35 + 0.65 * Math.min(1, depth / EDGE_PX);
    if (at < EDGE_PX) return -push(EDGE_PX - at);
    if (at > size - EDGE_PX) return push(at - (size - EDGE_PX));
    return 0;
  }

  /**
   * Edge scrolling: the mouse in the thin band round the minimap's edge
   * slides the view that way. The map is drawn the way the screen is, so
   * its edges are the screen's.
   */
  function onWindowPointerMove(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    const over =
      event.target === map.canvas &&
      !mapDrag &&
      performance.now() >= propsFrom &&
      worldSettings.get().edgePan;
    if (!over) {
      setEdge(0, 0);
      return;
    }
    const box = map.canvas.getBoundingClientRect();
    const x = edgePush(event.clientX - box.left, box.width);
    const y = edgePush(event.clientY - box.top, box.height);
    // Corners push both ways at once, no faster than an edge.
    const length = Math.hypot(x, y);
    const scale = length > 0 ? Math.max(Math.abs(x), Math.abs(y)) / length : 0;
    setEdge(x * scale, y * scale);
  }

  function setEdge(x: number, y: number) {
    const was = edge.x !== 0 || edge.y !== 0;
    edge.x = x;
    edge.y = y;
    if (x !== 0 || y !== 0) schedule();
    else if (was) cull(viewBounds(camera.x, camera.y));
  }

  /** The mouse has left the window: stop sliding. */
  function onWindowPointerOut(event: PointerEvent) {
    if (!event.relatedTarget) setEdge(0, 0);
  }

  /** How far the camera's box has brightened for a hover, 0 to 1. */
  function mapHoverAt(now: number) {
    const t = progress(mapHover.at, animated(MAP_HOVER_MS), now);
    return mapHover.from + (mapHover.to - mapHover.from) * easeOutCubic(t);
  }

  function setMapHover(to: number) {
    const now = performance.now();
    mapHover.from = mapHoverAt(now);
    mapHover.to = to;
    mapHover.at = now;
    schedule();
  }

  function onMapPointerEnter(event: PointerEvent) {
    if (event.pointerType === "mouse") setMapHover(1);
  }

  function onMapPointerLeave() {
    if (!mapDrag) setMapHover(0);
  }

  /** How the minimap is laid over the world right now. */
  /** How the minimap is laid over the world right now. */
  function currentMapFrame() {
    return mapFrame(map.canvas.clientWidth, map.canvas.clientHeight, {
      cameraX: camera.x,
      cameraY: camera.y,
      viewWidth: width,
      viewHeight: height,
    });
  }

  /** The world point under a window point on the minimap, for a framing. */
  function mapPoint(frame: MapFrame, clientX: number, clientY: number) {
    const box = map.canvas.getBoundingClientRect();
    return mapToWorld(
      frame,
      box.width,
      box.height,
      clientX - box.left,
      clientY - box.top,
    );
  }

  /**
   * Left-press on the minimap centres the view there, and dragging carries
   * it along, as in a strategy game. The map's framing is held for the
   * drag, so the point under the mouse stays put while the view moves.
   */
  function onMapPointerDown(event: PointerEvent) {
    if (event.button !== 0 || performance.now() < propsFrom) return;
    event.preventDefault();
    setEdge(0, 0);
    mapDrag = { frame: currentMapFrame(), pointer: event.pointerId };
    map.canvas.setPointerCapture(event.pointerId);
    mapDragTo(event);
  }

  function mapDragTo(event: PointerEvent) {
    if (!mapDrag || event.pointerId !== mapDrag.pointer) return;
    const at = mapPoint(mapDrag.frame, event.clientX, event.clientY);
    panTo(at.x, at.y, performance.now());
  }

  function onMapPointerUp(event: PointerEvent) {
    if (!mapDrag || event.pointerId !== mapDrag.pointer) return;
    mapDrag = null;
    cull(viewBounds(camera.x, camera.y));
    // Let go outside the map: its box can dim again now.
    const box = map.canvas.getBoundingClientRect();
    const inside =
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom;
    if (!inside) setMapHover(0);
  }

  function onPointerLeave() {
    mouse = null;
    schedule();
  }

  /** Where a window point is in world pixels, undoing zoom and pan. */
  function worldAt(clientX: number, clientY: number) {
    const box = canvas.getBoundingClientRect();
    return {
      x: (clientX - box.left) / zoom - width / 2 + camera.x,
      y: (clientY - box.top) / zoom - height / 2 + camera.y,
    };
  }

  /** The floor tile under world point (x, y), in world pixels. */
  function tileAtWorld(x: number, y: number): { col: number; row: number } {
    return {
      col: Math.floor((x / HALF_W + y / HALF_H) / 2),
      row: Math.floor((y / HALF_H - x / HALF_W) / 2),
    };
  }

  /** Scrolling zooms the view in or out about its centre. */
  function onWheel(event: WheelEvent) {
    event.preventDefault();
    const unit =
      event.deltaMode === 1
        ? 16
        : event.deltaMode === 2
          ? window.innerHeight
          : 1;
    zoomBy(Math.exp(-event.deltaY * unit * WHEEL_RATE), WHEEL_ZOOM_MS);
  }

  /** The zoom buttons in the settings: a factor, or 0 to reset. */
  function onZoomEvent(event: Event) {
    const factor = (event as CustomEvent<number>).detail;
    if (factor === 0) zoomBy(1 / wheelScale, ZOOM_MS / 2);
    else zoomBy(factor, ZOOM_MS / 2);
  }

  /** The window lost focus: stop sliding. */
  function onBlur() {
    setEdge(0, 0);
  }

  /** Shows `cursor` over the world, unless it already is. */
  function setCursor(cursor: string) {
    if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
  }

  /** The village under world point `point`: one of its pictures, or its lot's floor. */
  function villageAt(point: { x: number; y: number }) {
    const board = boardFloorAt(visiblePlans(viewBounds(camera.x, camera.y)), point);
    if (board) return planAt(Math.floor(board.col), Math.floor(board.row));
    const tile = tileAtWorld(point.x, point.y);
    return planAt(tile.col, tile.row);
  }

  /** The cursor over world point `point`: a hand where a click opens something, else one ready to drag. */
  function cursorAt(point: { x: number; y: number }) {
    if (performance.now() < propsFrom) return "";
    const onClaude = propAtPoint(point.x, point.y)?.kind.id === "claude";
    return onClaude || villageAt(point) ? "pointer" : "grab";
  }

  /**
   * A click or tap on the world: on a Claude it sends little ones out; on a
   * village it opens that village's details; on bare floor it closes them.
   */
  function clickAt(point: { x: number; y: number }, now: number) {
    const prop = propAtPoint(point.x, point.y);
    if (prop?.kind.id === "claude") {
      spawnMinis(minis, prop, now);
      schedule();
      return;
    }
    const village = villageAt(point);
    if (village) villageStore.openSheet(village.village.id);
    else villageStore.closeSheet();
  }

  /**
   * The mouse over the world: the floor lifts under it, pictures tip
   * towards it, and the cursor shows what a click there would do.
   */
  function onMouseMove(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    mouse = { x: event.clientX, y: event.clientY };
    const point = worldAt(event.clientX, event.clientY);
    // Over the floor a move only shows once it reaches another square.
    const liftMoved = aimLift();
    if (liftMoved || hoverMatters(visiblePlans(viewBounds(camera.x, camera.y)), point)) {
      schedule();
    }
    if (gesture?.kind !== "drag") setCursor(cursorAt(point));
  }

  /** The distance between the first two fingers, in window pixels. */
  function pressSpan() {
    const [a, b] = [...presses.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  /**
   * A press on the world, with the left mouse button or a finger. One
   * dragged pans the view, the world following it as a map does; two
   * fingers pinch to zoom, as the wheel does. A press that hardly moves is
   * a click or tap.
   */
  function onPressDown(event: PointerEvent) {
    const isMouse = event.pointerType === "mouse";
    if (isMouse && (event.button !== 0 || event.ctrlKey)) return;
    if (performance.now() < propsFrom) return;
    // Keeps a mouse drag from selecting text on the page.
    if (isMouse) event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    presses.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (presses.size === 1) {
      gesture = { kind: "tap", x: event.clientX, y: event.clientY, at: performance.now() };
    } else {
      gesture = { kind: "pinch" };
    }
    schedule();
  }

  function onPressMove(event: PointerEvent) {
    const press = presses.get(event.pointerId);
    if (!press || !gesture) return;
    if (gesture.kind === "pinch") {
      const before = pressSpan();
      press.x = event.clientX;
      press.y = event.clientY;
      const after = pressSpan();
      if (before > 0 && after > 0) zoomBy(after / before, 0);
      return;
    }
    let fromX = press.x;
    let fromY = press.y;
    if (gesture.kind === "tap") {
      const slop = event.pointerType === "mouse" ? CLICK_SLOP : TAP_SLOP;
      if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) <= slop) return;
      // Strayed too far for a click: the drag starts from where the press began.
      fromX = gesture.x;
      fromY = gesture.y;
      gesture = { kind: "drag" };
      setCursor("grabbing");
    }
    press.x = event.clientX;
    press.y = event.clientY;
    panTo(
      camera.x - (event.clientX - fromX) / zoom,
      camera.y - (event.clientY - fromY) / zoom,
      performance.now(),
    );
  }

  function onPressUp(event: PointerEvent) {
    if (!presses.delete(event.pointerId)) return;
    const was = gesture;
    if (presses.size > 0) {
      // A pinch down to one finger carries on as a drag.
      gesture = { kind: "drag" };
      return;
    }
    gesture = null;
    schedule();
    const now = performance.now();
    const isClick =
      event.type === "pointerup" &&
      was?.kind === "tap" &&
      (event.pointerType === "mouse" || now - was.at < TAP_MS);
    if (isClick) {
      clickAt(worldAt(event.clientX, event.clientY), now);
    } else {
      // Done moving the view: drop the blocks it left behind.
      cull(viewBounds(camera.x, camera.y));
    }
    if (event.pointerType === "mouse") {
      setCursor(cursorAt(worldAt(event.clientX, event.clientY)));
    }
  }

  /** Zooms the view by `factor` about its centre, within the wheel's limits. */
  function zoomBy(factor: number, ms: number) {
    const now = performance.now();
    if (now < propsFrom) return;
    // Never further out than keeps the screen covered with floor.
    const next = Math.min(
      MAX_WHEEL_SCALE,
      Math.max(MIN_WHEEL_SCALE, fillZoom() / baseZoom, wheelScale * factor),
    );
    if (Math.abs(next - wheelScale) < 1e-4) return;
    wheelScale = next;
    zoomTo(settledZoom(), now, ms);
    schedule();
  }

  /** The village a link like /#gofleet asks for, if it names one. */
  function hashVillage() {
    const id = window.location.hash.slice(1);
    return PLANS.some((plan) => plan.village.id === id) ? id : null;
  }

  /** A link like /#gofleet goes straight to that village. */
  function travelFromHash() {
    const id = hashVillage();
    if (id) {
      travel(new CustomEvent(TRAVEL_EVENT, { detail: id }));
      return true;
    }
    return false;
  }

  /** Puts the view back where it was when the world was last taken down. False if there is nowhere saved. */
  function restoreView() {
    if (!savedView) return false;
    wheelScale = savedView.wheelScale;
    camera.x = savedView.x;
    camera.y = savedView.y;
    return true;
  }

  /** Shows the facts of the village in view straight away, without fading them in. */
  function showFactsAtOnce() {
    updateFocus();
    if (inVillage) facts.set(inVillage, { on: true, at: -Infinity, from: 0 });
    factsFor = inVillage;
  }

  /** The intro is over: pull back from the name to show the villages round it, as the overlay fades away. */
  function onIntroLanded() {
    propsFrom = performance.now() + HANDOVER_MS;
    overview = true;
    baseZoom = overviewZoom(window.innerWidth, window.innerHeight);
    zoomTo(settledZoom(), performance.now(), OVERVIEW_MS);
    schedule();
    travelFromHash();
  }

  /**
   * The intro has played already this page load, or was passed over: open
   * straight onto the settled overview, floor down and everything in place,
   * with no rise, pop or pull-back.
   */
  function settleWithoutIntro() {
    const now = performance.now();
    propsFrom = -Infinity;
    overview = true;
    baseZoom = overviewZoom(window.innerWidth, window.innerHeight);
    zooming.active = false;
    // Back from another page: where the visitor left off, unless the link
    // asks for a village of its own.
    const restored = !hashVillage() && restoreView();
    setZoom(settledZoom());
    if (restored) {
      // The window may have changed size meanwhile.
      const at = clampToWorld(camera.x, camera.y, width, height);
      camera.x = at.x;
      camera.y = at.y;
      cull(viewBounds(camera.x, camera.y));
      showFactsAtOnce();
    }
    for (const tile of tiles.values()) tile.born = -Infinity;
    fill(viewBounds(camera.x, camera.y), now, () => -Infinity);
    travelFromHash();
    schedule();
  }

  function recolor() {
    colors = readPalette();
    ink = readVillageInk();
    cancelAnimationFrame(frame);
    draw(performance.now());
  }

  function resize() {
    const first = width === 0;
    const dpr = pixelRatio();
    baseZoom = (overview ? overviewZoom : fitZoom)(
      window.innerWidth,
      window.innerHeight,
    );
    zooming.active = false;
    setZoom(settledZoom());
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);

    const now = performance.now();
    const view = viewBounds(camera.x, camera.y);
    if (first) {
      // Opening: the floor ripples out from the middle of the view.
      fill(view, now, (x, y) =>
        Math.min(Math.hypot(x - camera.x, y - camera.y) * 0.5, 600),
      );
    } else {
      fill(view, now, () => 0);
    }
    schedule();
  }

  /**
   * Sends the view straight to a village, framing the whole of it, or home
   * to the name. The floor ripples in around it as on arrival.
   */
  function travel(event: Event) {
    const id = (event as CustomEvent<string>).detail;
    const plan = PLANS.find((p) => p.village.id === id) ?? null;
    if (id !== "home" && !plan) return;
    const now = performance.now();
    zooming.active = false;
    // A village is framed by zooming to fit it; home is the overview's own zoom.
    wheelScale = plan ? villageZoom() / baseZoom : 1;
    setZoom(settledZoom());
    const target = plan ? villageFrame(plan) : HOME;
    camera.x = target.x;
    camera.y = target.y;
    const view = viewBounds(target.x, target.y);
    cull(view);
    fill(view, now, (x, y) =>
      Math.min(Math.hypot(x - target.x, y - target.y) * 0.35, 450),
    );
    villageStore.closeSheet();
    schedule();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "escape") {
      villageStore.closeSheet();
      return;
    }
    if (key !== "e" || event.repeat) return;
    const { focus, sheet } = villageStore.get();
    if (sheet) villageStore.closeSheet();
    else if (focus) villageStore.openSheet(focus.villageId);
  }

  resize();
  if (intro.played()) settleWithoutIntro();

  window.addEventListener("resize", resize);
  window.addEventListener(INTRO_LANDED_EVENT, onIntroLanded);
  window.addEventListener(INTRO_SKIPPED_EVENT, settleWithoutIntro);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("blur", onBlur);
  window.addEventListener(TRAVEL_EVENT, travel);
  window.addEventListener(ZOOM_EVENT, onZoomEvent);
  window.addEventListener(WORLD_COVER_EVENT, onCover);
  window.addEventListener("hashchange", travelFromHash);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("pointermove", onMouseMove);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("pointerdown", onPressDown);
  canvas.addEventListener("pointermove", onPressMove);
  canvas.addEventListener("pointerup", onPressUp);
  canvas.addEventListener("pointercancel", onPressUp);
  window.addEventListener("pointermove", onWindowPointerMove);
  window.addEventListener("pointerout", onWindowPointerOut);
  map.canvas.addEventListener("pointerdown", onMapPointerDown);
  map.canvas.addEventListener("pointerenter", onMapPointerEnter);
  map.canvas.addEventListener("pointerleave", onMapPointerLeave);
  map.canvas.addEventListener("pointermove", mapDragTo);
  map.canvas.addEventListener("pointerup", onMapPointerUp);
  map.canvas.addEventListener("pointercancel", onMapPointerUp);
  setImageReadyHandler(schedule);
  // The floor's words are set in a web font; redraw once it has arrived,
  // so nothing stays in the fallback face.
  whenFontsReady(ink.fun, schedule);
  const unwatchTheme = watchTheme(recolor);

  return () => {
    cancelAnimationFrame(frame);
    // Remember every block already shown, so a world set up again (back
    // from a project's page) has them in place instead of rising again.
    const now = performance.now();
    for (const [key, tile] of tiles) {
      if (!tile.fixed && (tile.settled || tile.born < now)) risen.add(key);
    }
    // And where the view was, to come back to.
    savedView = { x: camera.x, y: camera.y, wheelScale };
    window.removeEventListener(TRAVEL_EVENT, travel);
    window.removeEventListener(ZOOM_EVENT, onZoomEvent);
    window.removeEventListener(WORLD_COVER_EVENT, onCover);
    window.removeEventListener("hashchange", travelFromHash);
    canvas.removeEventListener("wheel", onWheel);
    canvas.removeEventListener("pointermove", onMouseMove);
    canvas.removeEventListener("pointerleave", onPointerLeave);
    canvas.removeEventListener("pointerdown", onPressDown);
    canvas.removeEventListener("pointermove", onPressMove);
    canvas.removeEventListener("pointerup", onPressUp);
    canvas.removeEventListener("pointercancel", onPressUp);
    window.removeEventListener("pointermove", onWindowPointerMove);
    window.removeEventListener("pointerout", onWindowPointerOut);
    map.canvas.removeEventListener("pointerdown", onMapPointerDown);
    map.canvas.removeEventListener("pointerenter", onMapPointerEnter);
    map.canvas.removeEventListener("pointerleave", onMapPointerLeave);
    map.canvas.removeEventListener("pointermove", mapDragTo);
    map.canvas.removeEventListener("pointerup", onMapPointerUp);
    map.canvas.removeEventListener("pointercancel", onMapPointerUp);
    setImageReadyHandler(() => {});
    window.removeEventListener("resize", resize);
    window.removeEventListener(INTRO_LANDED_EVENT, onIntroLanded);
    window.removeEventListener(INTRO_SKIPPED_EVENT, settleWithoutIntro);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("blur", onBlur);
    unwatchTheme();
  };
}

export default function World() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<HTMLCanvasElement>(null);
  const coordsRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (canvasRef.current && mapRef.current && coordsRef.current) {
      return startWorld(canvasRef.current, {
        canvas: mapRef.current,
        coords: coordsRef.current,
      });
    }
  }, []);

  return (
    <>
      <canvas
        ref={canvasRef}
        className="fixed inset-0 h-full w-full touch-none"
        role="img"
        aria-label="The name Jason Ye in huge metallic letters lying flat on an endless grid floor, among a landmark for each part of his résumé. Drag to look around, scroll or pinch to zoom, and click or tap a landmark, or press E, for its details."
      />
      {/* Fog thickens toward the window edges, so new blocks rise out of it. */}
      <div className="fog pointer-events-none fixed inset-0" />

      {/* The whole world in miniature, with the camera boxed. */}
      <figure className="world-map chrome fixed right-4 bottom-4 z-30 m-0 rounded-lg p-1.5">
        <div className="relative">
          <canvas
            ref={mapRef}
            className="block size-[168px] touch-none rounded-[3px] sm:size-[240px]"
            role="img"
            aria-label="Minimap of the whole world, with the area on screen boxed. Click or drag to move the view there."
          />
          {/* The coordinates of the middle of the view, tucked into the map's corner. */}
          <span
            ref={coordsRef}
            className="map-coords pointer-events-none absolute top-1.5 right-1.5 rounded-[3px] px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums"
            aria-label="View position: x 0, y 0"
          >
            <b>X</b>0{" "}
            <b>Y</b>0
          </span>
        </div>
      </figure>
    </>
  );
}
