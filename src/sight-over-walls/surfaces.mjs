// ===========================================================================
// Surfaces – the horizontal planes of a scene, and how they stack (§ 13.2).
//
// A surface is bare ground, a Floor Height region's top, or a tile above
// elevation 0, each a plane with a shape. Seen from an eye, overlapping
// surfaces resolve to the highest one below it: the partition. Phase 2 of
// § 13 builds the list, the partition, and their diagnostics; nothing reads
// them for vision yet.
//
// Also home to the tile-outline tracer (§ 12.2), shared with roofs.
// ===========================================================================

import { floorRegions, CHANGED_HOOK as FLOOR_CHANGED_HOOK } from "../floor-height/floor-height.mjs";

import { MODULE_ID } from "../const.mjs";
import { eyeOf } from "../heights/heights.mjs";

// Ground outside every surface: the viewed level's base (floor-height's base floor). Surfaces, roofs
// and umbras are modeled within the viewed level only (v14-migration plan, CS-7).
const groundElevation = () => globalThis.canvas?.level?.elevation.base ?? 0;

/** Whether a tile or region belongs to the viewed level. */
export const onViewedLevel = (doc) => !canvas.level || doc.includedInLevel(canvas.level);

/* -------------------------------------------- */
/*  Tile outlines (§ 12.2)                      */
/* -------------------------------------------- */

// Core's resolution for tile alpha data (PrimarySpriteMesh#getTextureAlpha).
const ALPHA_RESOLUTION = 0.25;

// Douglas-Peucker tolerance for a traced outline, in alpha pixels: a one-pixel stairstep is straight.
const OUTLINE_TOLERANCE = 1.5;

// Traced loops smaller than this, in alpha pixels squared, are specks in the art.
const OUTLINE_MIN_AREA = 4;

// Douglas-Peucker on an open run of points [x0, y0, ...], iterative so long outlines cannot overflow.
function simplifyRun(p, tolerance) {
  const n = p.length / 2;
  if (n < 3) return p.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const ax = p[2 * i];
    const ay = p[(2 * i) + 1];
    const dx = p[2 * j] - ax;
    const dy = p[(2 * j) + 1] - ay;
    const len = Math.hypot(dx, dy) || 1;
    let worst = -1;
    let index = -1;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs((dx * (p[(2 * k) + 1] - ay)) - (dy * (p[2 * k] - ax))) / len;
      if (d > worst) {
        worst = d;
        index = k;
      }
    }
    if (worst > tolerance) {
      keep[index] = 1;
      stack.push([i, index], [index, j]);
    }
  }
  const out = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(p[2 * k], p[(2 * k) + 1]);
  return out;
}

// A closed loop, split at the point farthest from its first so both halves are open runs.
export function simplifyLoop(p, tolerance) {
  const n = p.length / 2;
  let far = 0;
  let best = -1;
  for (let k = 1; k < n; k++) {
    const d = Math.hypot(p[2 * k] - p[0], p[(2 * k) + 1] - p[1]);
    if (d > best) {
      best = d;
      far = k;
    }
  }
  const first = simplifyRun(p.slice(0, (2 * far) + 2), tolerance);
  const second = simplifyRun([...p.slice(2 * far), p[0], p[1]], tolerance);
  return [...first.slice(0, -2), ...second.slice(0, -2)];
}

/**
 * The outline of the opaque cells in core's alpha data (§ 12.2), in alpha pixels: every cell side
 * between an opaque cell and a clear one, chained into closed loops, then straightened. Holes come out
 * as loops of their own; containment is even-odd across all of them.
 * @returns {number[][]} Flat [x0, y0, x1, y1, ...] per loop
 */
function traceOutline(alpha, threshold) {
  const { data, minX, minY, maxX, maxY } = alpha;
  const w = maxX - minX;
  const h = maxY - minY;
  if ((w <= 0) || (h <= 0)) return [];
  // Core's test is alpha / 255 >= threshold.
  const cut = threshold * 255;
  const opaque = (i, j) => (i >= 0) && (j >= 0) && (i < w) && (j < h) && (data[(j * w) + i] >= cut);

  // Directed cell sides, clockwise around each opaque cell on screen; a vertex has at most two out.
  const W = w + 1;
  const outA = new Int32Array(W * (h + 1)).fill(-1);
  const outB = new Int32Array(W * (h + 1)).fill(-1);
  const add = (from, to) => {
    if (outA[from] < 0) outA[from] = to;
    else outB[from] = to;
  };
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (!opaque(i, j)) continue;
      const v = (j * W) + i;
      if (!opaque(i, j - 1)) add(v, v + 1);
      if (!opaque(i + 1, j)) add(v + 1, v + 1 + W);
      if (!opaque(i, j + 1)) add(v + 1 + W, v + W);
      if (!opaque(i - 1, j)) add(v + W, v);
    }
  }

  // At a vertex with two ways out (cells touching only at a corner), turn right, keeping them apart.
  const take = (v, dx, dy) => {
    let to = outA[v];
    const b = outB[v];
    if ((b >= 0) && ((b % W) - (v % W) === -dy) && (Math.floor(b / W) - Math.floor(v / W) === dx)) {
      to = b;
      outB[v] = -1;
    } else {
      outA[v] = b;
      outB[v] = -1;
    }
    return to;
  };

  const loops = [];
  for (let start = 0; start < outA.length; start++) {
    while (outA[start] >= 0) {
      const points = [];
      let v = start;
      let dx = 0;
      let dy = 0;
      do {
        const to = take(v, dx, dy);
        const nx = (to % W) - (v % W);
        const ny = Math.floor(to / W) - Math.floor(v / W);
        if ((nx !== dx) || (ny !== dy)) points.push((v % W) + minX, Math.floor(v / W) + minY);
        dx = nx;
        dy = ny;
        v = to;
      } while (v !== start);
      const loop = simplifyLoop(points, OUTLINE_TOLERANCE);
      if ((loop.length >= 6) && (Math.abs(new PIXI.Polygon(loop).signedArea()) >= OUTLINE_MIN_AREA)) loops.push(loop);
    }
  }
  return loops;
}

// Traced outlines per alpha data (core caches one per texture frame) and threshold.
const outlineCache = new WeakMap();

function outlineOf(alpha, threshold) {
  let byThreshold = outlineCache.get(alpha);
  if (!byThreshold) outlineCache.set(alpha, byThreshold = new Map());
  let loops = byThreshold.get(threshold);
  if (!loops) byThreshold.set(threshold, loops = traceOutline(alpha, threshold));
  return loops;
}

/** Outer rings positive, holes opposite: the trace winds them so, and a mirrored tile flips both. */
function normalize(loops) {
  const largest = loops.reduce((m, p) => ((Math.abs(p.signedArea()) > Math.abs(m.signedArea())) ? p : m));
  if (largest.signedArea() < 0) for (const loop of loops) loop.reverseOrientation();
  return loops;
}

function boundsOf(polygons) {
  const bounds = polygons[0].getBounds();
  for (const p of polygons.slice(1)) bounds.enlarge(p.getBounds());
  return bounds;
}

/**
 * A tile's opaque art as canvas polygons (§ 12.2): its traced outline at the tile's own alpha
 * threshold, through the mesh's transform, so rotation, scale, fit, and anchor match what is drawn.
 * § 13.6's reveals ask for full resolution and a harder cutoff.
 * @param {object} [options]
 * @param {number} [options.resolution]  Alpha data resolution; core's 0.25 by default
 * @param {number} [options.threshold]   Opacity a pixel needs; the tile's own alpha threshold by default
 * @returns {{loops: PIXI.Polygon[], bounds: PIXI.Rectangle}|null} Outer rings positive, holes opposite
 */
export function tileShape(tile, { resolution = ALPHA_RESOLUTION, threshold: cutoff } = {}) {
  const mesh = tile.mesh;
  const texture = mesh?.texture;
  if (!mesh?.parent || !texture?.valid) return null;
  mesh.updateCanvasTransform();
  const { width, height } = texture;
  const ax = mesh.anchor.x * width;
  const ay = mesh.anchor.y * height;
  const toCanvas = (x, y) => {
    const p = mesh.canvasTransform.apply(new PIXI.Point(x - ax, y - ay));
    return [p.x, p.y];
  };

  // A zero threshold makes the whole texture solid, as core's containsCanvasPoint has it.
  let loops;
  const threshold = cutoff ?? mesh.textureAlphaThreshold ?? 0;
  if (!(threshold > 0)) {
    loops = [new PIXI.Polygon([...toCanvas(0, 0), ...toCanvas(width, 0), ...toCanvas(width, height),
      ...toCanvas(0, height)])];
  } else {
    // Core's own data serves its resolution; another resolution is extracted (and cached by core).
    const alpha = ((resolution === ALPHA_RESOLUTION) ? mesh._textureAlphaData : null)
      ?? foundry.canvas.TextureLoader.getTextureAlphaData(texture, resolution);
    if (!alpha) return null;
    const sx = width / alpha.width;
    const sy = height / alpha.height;
    loops = outlineOf(alpha, threshold).map((loop) => {
      const points = [];
      for (let k = 0; k < loop.length; k += 2) points.push(...toCanvas(loop[k] * sx, loop[k + 1] * sy));
      return new PIXI.Polygon(points);
    });
  }
  if (!loops.length) return null;
  return { loops: normalize(loops), bounds: boundsOf(loops) };
}

/* -------------------------------------------- */
/*  The surface list (§ 13.2)                   */
/* -------------------------------------------- */

/**
 * @typedef {object} Surface
 * @property {string} id         `tile.<id>` or `region.<id>`
 * @property {"tile"|"region"} kind
 * @property {number} elevation  The plane's height
 * @property {object} source     The Tile placeable or the RegionDocument
 * @property {PIXI.Polygon[]} polygons  Outer rings positive, holes opposite
 * @property {PIXI.Rectangle} bounds
 * @property {(p: {x: number, y: number}) => boolean} contains
 */

/** @type {Surface[]|null} Every surface, lowest first; rebuilt lazily after any edit. */
let surfaceCache = null;
let generation = 0;

const stats = { listBuilds: 0, partitionBuilds: 0, partitionHits: 0, lastList: null, lastPartition: null };

// Which tiles are surfaces: every visible, fully opaque tile above the ground on the viewed level
// (§ 13.1). A tile below full opacity shows what is under it, so it is no horizontal wall.
export const isSurfaceTile = (doc) => !doc.hidden && (doc.alpha >= 1) && Number.isFinite(doc.elevation)
  && (doc.elevation > groundElevation()) && onViewedLevel(doc);

// § 13.2.1: gaps in a surface's art narrower than this, in grid squares, are closed.
const SURFACE_CLOSE_SQUARES = 0.5;

/**
 * § 13.2.1: a surface's outline with narrow gaps closed (grown by half the width, then shrunk back), so
 * the cracks between a boardwalk's planks are not ground the umbras reach up through. Core's vision blur
 * and pf1-lighting's mask dilation would spread those hairline strips across the boards. A gap as wide as
 * the cutoff or wider (a stairwell, a courtyard) survives, its corners rounded no more than miter joins do.
 */
function closedLoops(loops) {
  const s = scale();
  const half = (canvas.dimensions.size * SURFACE_CLOSE_SQUARES) / 2;
  if (!(half > 0)) return loops;
  const offset = (paths, d) => {
    const o = new ClipperLib.ClipperOffset(2, 0.25 * s);
    o.AddPaths(paths, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
    const out = new ClipperLib.Paths();
    o.Execute(out, d * s);
    return out;
  };
  const closed = fromPaths(offset(offset(toPaths(loops), half), -half));
  return closed.length ? closed : loops;
}

function tileSurface(tile) {
  const shape = tileShape(tile);
  if (!shape) return null;
  const loops = closedLoops(shape.loops);
  const bounds = boundsOf(loops);
  return {
    id: `tile.${tile.id}`, kind: "tile", elevation: tile.document.elevation, source: tile, polygons: loops, bounds,
    // Even-odd across the trace's loops, so holes count (§ 12.2).
    contains: (p) => {
      if (!bounds.contains(p.x, p.y)) return false;
      let inside = false;
      for (const loop of loops) if (loop.contains(p.x, p.y)) inside = !inside;
      return inside;
    },
  };
}

function regionSurface(region, top) {
  if (!onViewedLevel(region)) return null;
  const polygons = region.polygons.filter((p) => p.points.length >= 6);
  if (!polygons.length) return null;
  const bounds = region.bounds;
  return {
    id: `region.${region.id}`, kind: "region", elevation: top, source: region, polygons, bounds,
    contains: (p) => bounds.contains(p.x, p.y) && region.polygonTree.testPoint(p),
  };
}

const solidProviders = new Map();

/**
 * Add solids to the surface list: `provider(scene)` returns `[{ region, top, kind? }]`, each the
 * region's outline as a plane at `top`. Call {@link invalidateSurfaces} when the answer changes.
 */
export function registerSolids(id, provider) {
  solidProviders.set(id, provider);
  invalidate();
}

const openingProviders = new Map();
let openingCache = null;

/**
 * § 19: holes through surfaces, such as a pit dug in a raised floor: `provider(scene)` returns
 * `[{ bottom, top, contains(x, y), polygons? }]`. With its outline as `polygons` (holes wound against their
 * outer ring), its near edge hides its floor from above (§ 19.1). No surface from above `bottom` up to `top` is there inside one.
 * Call {@link invalidateSurfaces} when the answer changes.
 */
export function registerOpenings(id, provider) {
  openingProviders.set(id, provider);
  invalidate();
}

/** Every opening on the viewed level. */
export function openings() {
  if (!openingCache) {
    openingCache = [];
    for (const [id, provider] of openingProviders) {
      try {
        openingCache.push(...(provider(canvas.scene) ?? []));
      } catch (err) {
        console.error(`${MODULE_ID} | surfaces: opening provider "${id}" failed.`, err);
      }
    }
  }
  return openingCache;
}

/** Whether a surface at this elevation is open at a point. */
export function openAt(p, elevation) {
  if (!openingProviders.size) return false;
  return openings().some((o) => (elevation > o.bottom) && (elevation <= o.top + 1e-6) && o.contains(p.x, p.y));
}

// Set while core tests sight from one level to another, which no hole opens: a pit has a floor.
let betweenLevels = false;

/** Wraps `DetectionMode._testCollision`, which every sense's line test goes through. */
export function sightCollision(wrapped, visionSource, test, ...args) {
  const was = betweenLevels;
  betweenLevels = !!visionSource.level && !!test.level && (visionSource.level !== test.level);
  try {
    return wrapped(visionSource, test, ...args);
  } finally {
    betweenLevels = was;
  }
}

/**
 * § 19: core's Define Surface floors are open there too. Wraps `Scene#testSurfaceCollision`, and only where
 * core finds a collision: crossings inside an opening are dropped. Openings are the viewed level's.
 */
export function surfaceCollision(wrapped, origin, destination, config = {}) {
  const result = wrapped(origin, destination, config);
  if (betweenLevels || !openingProviders.size || !result || (result.length === 0) || (this !== canvas.scene)) return result;
  const level = config.level?.id ?? config.level;
  if (level && canvas.level && (level !== canvas.level.id)) return result;

  // "all" is in order along the ray, so its first is the closest.
  const { mode = "any" } = config;
  const all = (mode === "all") ? result : wrapped(origin, destination, { ...config, mode: "all" });
  const solid = all.filter((p) => !openAt(p, p.elevation));
  if (solid.length === all.length) return result;
  if (mode === "all") return solid;
  return (mode === "any") ? solid.length > 0 : solid[0] ?? null;
}

/** Drop the list and partitions; for solid providers whose answer changed. */
export const invalidateSurfaces = () => invalidate();

/** Every surface on the viewed scene, lowest first. */
export function surfaces() {
  if (surfaceCache) return surfaceCache;
  if (!canvas?.ready) return [];
  const t0 = performance.now();
  const list = [];
  for (const tile of canvas.tiles.placeables) {
    if (!isSurfaceTile(tile.document)) continue;
    try {
      const surface = tileSurface(tile);
      if (surface) list.push(surface);
    } catch (err) {
      // Fail open: a tile that cannot be shaped is not a surface.
      console.error(`${MODULE_ID} | surfaces: could not shape tile ${tile.id}.`, err);
    }
  }
  // A floor that casts no shadows is no surface: walls cast onto the ground beneath it (floor-height § 2.1).
  for (const { region, top, castShadows } of floorRegions(canvas.scene)) {
    if (!castShadows) continue;
    const surface = regionSurface(region, top);
    if (surface) list.push(surface);
  }
  // Solids other features add as regions with a top, such as fog volumes (area-effects § 8).
  for (const [id, provider] of solidProviders) {
    try {
      for (const { region, top, kind } of provider(canvas.scene) ?? []) {
        const surface = regionSurface(region, top);
        if (surface) list.push(kind ? { ...surface, id: `${kind}.${region.id}`, kind } : surface);
      }
    } catch (err) {
      console.error(`${MODULE_ID} | surfaces: solid provider "${id}" failed.`, err);
    }
  }
  list.sort((a, b) => (a.elevation - b.elevation) || a.id.localeCompare(b.id));
  surfaceCache = list;
  stats.listBuilds++;
  stats.lastList = { surfaces: list.length, ms: +(performance.now() - t0).toFixed(2) };
  return list;
}

/** Bumped whenever the list or anything derived from it is dropped. */
export const surfaceGeneration = () => generation;

function invalidate() {
  surfaceCache = null;
  openingCache = null;
  partitions.clear();
  generation++;
}

/* -------------------------------------------- */
/*  The partition (§ 13.2)                      */
/* -------------------------------------------- */

/**
 * @typedef {object} Cell
 * @property {Surface|null} surface  null for bare ground
 * @property {number} elevation
 * @property {PIXI.Polygon[]} polygons  Outer rings positive, holes opposite; cells never overlap
 * @property {PIXI.Rectangle[]} bounds  One per polygon
 */

/** Partitions by how many surfaces lie below the eye: the list is sorted, so that is a prefix. */
const partitions = new Map();

// How many surfaces lie strictly below an eye: the first index at or above it.
function countBelow(list, eye) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].elevation < eye) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const scale = () => CONST.CLIPPER_SCALING_FACTOR;
const toPaths = (polygons) => polygons.map((p) => p.toClipperPoints({ scalingFactor: scale() }));

function difference(subject, clip) {
  const c = new ClipperLib.Clipper();
  c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  if (clip.length) c.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
  const solution = new ClipperLib.Paths();
  c.Execute(ClipperLib.ClipType.ctDifference, solution, ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero);
  return solution;
}

/** Clipper output as polygons, outer rings positive, holes opposite. */
function fromPaths(paths) {
  const polygons = paths.map((path) => PIXI.Polygon.fromClipperPoints(path, { scalingFactor: scale() }))
    .filter((p) => Math.abs(p.signedArea()) >= 1);
  return polygons.length ? normalize(polygons) : polygons;
}

function cellOf(surface, elevation, polygons) {
  return { surface, elevation, polygons, bounds: polygons.map((p) => p.getBounds()) };
}

/**
 * The partition for an eye: each surface below it minus every higher one, highest first, then bare
 * ground as the scene minus all of them. A surface no higher one overlaps is its own cell, with no
 * Clipper op. Ties go to the surface sorted later (higher id).
 */
function buildPartition(below) {
  const t0 = performance.now();
  let ops = 0;
  const cells = [];
  const above = [];
  for (let i = below.length - 1; i >= 0; i--) {
    const surface = below[i];
    const covering = above.filter((s) => s.bounds.intersects(surface.bounds));
    let polygons = surface.polygons;
    if (covering.length) {
      ops++;
      polygons = fromPaths(difference(toPaths(surface.polygons), toPaths(covering.flatMap((s) => s.polygons))));
    }
    if (polygons.length) cells.push(cellOf(surface, surface.elevation, polygons));
    above.push(surface);
  }
  const rect = canvas.dimensions.sceneRect;
  const scene = new PIXI.Polygon([rect.x, rect.y, rect.right, rect.y, rect.right, rect.bottom, rect.x, rect.bottom]);
  let ground = [scene];
  if (below.length) {
    ops++;
    ground = fromPaths(difference(toPaths([scene]), toPaths(below.flatMap((s) => s.polygons))));
  }
  if (ground.length) cells.push(cellOf(null, groundElevation(), ground));
  stats.partitionBuilds++;
  stats.lastPartition = { below: below.length, cells: cells.length, ops, ms: +(performance.now() - t0).toFixed(2) };
  return cells;
}

/** The partition seen from an eye height. Cached per count of surfaces below it. */
export function partitionFor(eye) {
  const list = surfaces();
  const count = countBelow(list, eye);
  let cells = partitions.get(count);
  if (cells) {
    stats.partitionHits++;
    return cells;
  }
  cells = buildPartition(list.slice(0, count));
  partitions.set(count, cells);
  return cells;
}

/* -------------------------------------------- */
/*  Point queries                               */
/* -------------------------------------------- */

/** The surface seen at a point from an eye height: the highest below the eye containing it, or null for ground. */
export function surfaceAt(point, eye) {
  const list = surfaces();
  for (let i = countBelow(list, eye) - 1; i >= 0; i--) {
    if (list[i].contains(point)) return list[i];
  }
  return null;
}

/** The partition cell containing a point; agrees with {@link surfaceAt} away from cell edges. */
export function cellAt(point, eye) {
  for (const cell of partitionFor(eye)) {
    let inside = false;
    for (let i = 0; i < cell.polygons.length; i++) {
      if (cell.bounds[i].contains(point.x, point.y) && cell.polygons[i].contains(point.x, point.y)) inside = !inside;
    }
    if (inside) return cell;
  }
  return null;
}

/* -------------------------------------------- */
/*  Diagnostics                                 */
/* -------------------------------------------- */

/** Every surface: id, kind, elevation, rings, vertices, bounds. */
export function listSurfaces() {
  return surfaces().map((s) => ({
    id: s.id, kind: s.kind, elevation: s.elevation, rings: s.polygons.length,
    vertices: s.polygons.reduce((n, p) => n + (p.points.length / 2), 0),
    bounds: [s.bounds.x, s.bounds.y, s.bounds.width, s.bounds.height].map((v) => Math.round(v)),
  }));
}

/** One observer's partition: each cell's surface, elevation, and rings. */
export function describePartition(token) {
  const eye = eyeOf(token);
  if (!Number.isFinite(eye)) return { error: "Token has no eye height." };
  return {
    eye,
    cells: partitionFor(eye).map((c) => ({ surface: c.surface?.id ?? "ground", elevation: c.elevation, rings: c.polygons.length })),
  };
}

let overlay = null;

/** Draw an observer's partition, colored by elevation, labeled with each cell's height. */
export function drawSurfaces(token) {
  clearSurfaces();
  const eye = eyeOf(token);
  if (!Number.isFinite(eye)) return 0;
  const cells = partitionFor(eye);
  const top = Math.max(1, ...cells.map((c) => c.elevation));
  overlay = new PIXI.Container();
  const graphics = overlay.addChild(new PIXI.Graphics());
  for (const cell of cells) {
    // Low cells blue, high cells red.
    const t = Math.max(0, Math.min(1, cell.elevation / top));
    const color = (Math.round(255 * t) << 16) | (Math.round(80 + (60 * (1 - t))) << 8) | Math.round(255 * (1 - t));
    for (const ring of cell.polygons) {
      if (ring.signedArea() > 0) graphics.lineStyle(2, color, 1).beginFill(color, 0.2).drawPolygon(ring.points).endFill();
      else graphics.lineStyle(2, color, 1).drawPolygon(ring.points);
    }
    if (!cell.surface) continue;
    const b = cell.surface.bounds;
    const label = overlay.addChild(new PIXI.Text(`${cell.elevation} ft`, { fill: 0xffffff, fontSize: 24, stroke: 0x000000, strokeThickness: 4 }));
    label.anchor.set(0.5);
    label.position.set(b.x + (b.width / 2), b.y + (b.height / 2));
  }
  canvas.interface.addChild(overlay);
  return cells.length;
}

export function clearSurfaces() {
  if (!overlay) return;
  overlay.parent?.removeChild(overlay);
  overlay.destroy({ children: true });
  overlay = null;
}

export const surfaceStats = () => ({ ...stats, generation, partitionsCached: partitions.size });

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

// Tile refreshes that move or reshape a surface.
const SHAPE_REFRESH_FLAGS = ["refreshPosition", "refreshRotation", "refreshSize", "refreshMesh", "refreshElevation"];

function onRefreshTile(tile, flags) {
  if (tile.isPreview) return;
  if (SHAPE_REFRESH_FLAGS.some((f) => flags[f])) invalidate();
}

Hooks.once("init", () => {
  for (const hook of ["createTile", "updateTile", "deleteTile", "canvasReady", FLOOR_CHANGED_HOOK]) {
    Hooks.on(hook, invalidate);
  }
  Hooks.on("refreshTile", onRefreshTile);
});
