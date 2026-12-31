// Wall umbras (§ 11, § 13.3): ground just behind a wall lower than the eye, too close to the wall to be
// seen over it. pf1-lighting carves it out of the observer's view; a token standing in one is hidden
// unless its top clears the wall. Bands are worked out per surface they land on, merged into one carve
// per observer, and cached on its `los`; a short move may merge on the worker (§ 15).

import { edgeBounds, eyeOf, ownerOf, sceneHeightsOn } from "../heights/heights.mjs";
import { floorGeneration } from "../floor-height/floor-height.mjs";
import { surfaces, surfaceGeneration, partitionFor, cellAt } from "./surfaces.mjs";
import { available as workerAvailable, submit as submitToWorker, forgetRings } from "./umbra-worker-client.mjs";
import { includesEdge, sweepConfig } from "./sightline.mjs";
import { isEnabled, umbrasEnabled, seeHeight, workerEnabled } from "./settings.mjs";
import { lighting } from "./lighting.mjs";
import { hiddenInHoles } from "./holes.mjs";
import { tokenSignatures } from "./token-reveals.mjs";

// How far past a wall the floor beneath an umbra is sampled (§ 11.5): regions are drawn on wall
// boundaries, so just past the wall is on the intended side.
const FLOOR_SAMPLE_PX = 2;

// § 15: a move longer than this, in grid squares, is a jump: its umbras are worked out before it shows.
const WORKER_MAX_STEP_SQUARES = 4;

/** Wall umbras hide tokens only while pf1-lighting is carving their ground out of view. */
export const umbrasActive = () => !!lighting.withheld && lighting.withheld.active() && umbrasEnabled() && isEnabled();

/* -------------------------------------------- */
/*  Wall umbras (§ 11)                          */
/* -------------------------------------------- */

// Bumped when anything other than an observer's `los` changes the umbras: floors, roofs, the setting.
export let umbraGeneration = 0;

/** @type {WeakMap<object, {los: object, generation: number, floors: number, umbras: object[]}>} */
const umbraCache = new WeakMap();

export const umbraStats = { syncWhy: {}, builds: 0, deferred: 0, applied: 0, reused: 0, hits: 0, rejected: 0, underRoof: 0, roofCovered: 0, doorRejected: 0, clipped: 0, lastBuild: null };

export function bumpUmbras() {
  umbraGeneration++;
  lighting.withheld?.invalidate();
  // Reveals depend on the same inputs (surfaces, walls, settings) and are cached on `los` too.
  lighting.revealed?.invalidate();
  // So do roofs seen from above (§ 12.16): a roof edit lands here through invalidateRoofs.
  lighting.unexplored?.invalidate();
}

// Just past a segment's midpoint, on the side away from the observer: where its umbra starts.
function sampleBeyond(a, b, origin) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  let nx = -(b.y - a.y);
  let ny = b.x - a.x;
  const length = Math.hypot(nx, ny) || 1;
  nx /= length;
  ny /= length;
  if (((mx - origin.x) * nx) + ((my - origin.y) * ny) < 0) {
    nx = -nx;
    ny = -ny;
  }
  return { x: mx + (nx * FLOOR_SAMPLE_PX), y: my + (ny * FLOOR_SAMPLE_PX) };
}

/**
 * One segment's umbra on a floor at `floor`: the band between it scaled about the observer by k1 and
 * by k2 (§ 11.2).
 * Wound positive, so the union pf1-lighting takes under non-zero fill never cancels two overlaps.
 * The probe is the same band starting just past the caster, for § 12.12's overlap test.
 * @returns {{floor: number, k1: number, k2: number, polygon: PIXI.Polygon, probe: PIXI.Polygon}|null}
 */
function umbraOf(a, b, bottom, top, origin, eye, maxScale, floor) {
  // A wall reaching the eye is in the height engine's flat sweep already; one above it is overhead.
  if (!(top < eye) || !(bottom < eye)) return null;
  if (!(top > floor)) return null;

  const k1 = (eye - floor) / (eye - Math.max(bottom, floor));
  // § 11.2: the limit as the top reaches the eye is truncated by the scene, not branched on.
  const k2 = Math.min((eye - floor) / (eye - top), maxScale);
  if (!(k2 > k1)) return null;

  const scale = (p, k) => [origin.x + ((p.x - origin.x) * k), origin.y + ((p.y - origin.y) * k)];
  const band = (from) => new PIXI.Polygon([...scale(a, from), ...scale(b, from), ...scale(b, k2), ...scale(a, k2)]);
  const polygon = band(k1);
  const area = polygon.signedArea();
  // Collinear with the observer: no area, nothing hidden.
  if (Math.abs(area) < 1) return null;
  if (area < 0) polygon.reverseOrientation();
  return { floor, k1, k2, polygon, probe: band(k1 + ((k2 - k1) * PROBE_OFFSET)) };
}

// How far into a band its probe starts, as a fraction of the band: clear of the caster's own edge.
const PROBE_OFFSET = 1e-3;

// Collinear wall segments closer than this (px) along their line join into one caster.
const JOIN_GAP = 1;

/**
 * § 12.14: walls split at every joint cast one band each, and the merge's cost tracks band count.
 * Segments on one line with the same bottom, top, and floor behind them cast exactly the band of their
 * joined length, so they are joined first. Different floors stay apart, which keeps it exact.
 * @param {{edge: object, a: object, b: object, bottom: number, top: number, floor: number}[]} segments
 */
function joinCollinear(segments) {
  const lines = new Map();
  for (const s of segments) {
    let dx = s.b.x - s.a.x;
    let dy = s.b.y - s.a.y;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    dx /= length;
    dy /= length;
    if ((dx < 0) || ((dx === 0) && (dy < 0))) {
      dx = -dx;
      dy = -dy;
    }
    const offset = (dx * s.a.y) - (dy * s.a.x);
    const key = `${Math.round(Math.atan2(dy, dx) * 1e4)}|${Math.round(offset)}|${s.bottom}|${s.top}|${s.floor}`;
    let line = lines.get(key);
    if (!line) lines.set(key, line = { dx, dy, runs: [] });
    const ta = (s.a.x * dx) + (s.a.y * dy);
    const tb = (s.b.x * dx) + (s.b.y * dy);
    line.runs.push(ta <= tb ? { s, t0: ta, t1: tb, p0: s.a, p1: s.b } : { s, t0: tb, t1: ta, p0: s.b, p1: s.a });
  }

  const joined = [];
  for (const { runs } of lines.values()) {
    runs.sort((x, y) => x.t0 - y.t0);
    let current = null;
    for (const run of runs) {
      if (current && (run.t0 <= current.t1 + JOIN_GAP)) {
        if (run.t1 > current.t1) {
          current.t1 = run.t1;
          current.p1 = run.p1;
        }
        current.count++;
        continue;
      }
      if (current) joined.push(current);
      current = { ...run, count: 1 };
    }
    if (current) joined.push(current);
  }
  return joined.map(({ s, p0, p1, count }) => ({ ...s, a: p0, b: p1, joined: count }));
}

// One Clipper op over integer paths, non-zero fill on both sides. Counted, for the drag recorder.
export function clipperOp(clipType, subject, clip) {
  umbraStats.clipped++;
  const c = new ClipperLib.Clipper();
  c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  if (clip.length) c.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
  const solution = new ClipperLib.Paths();
  c.Execute(clipType, solution, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return solution;
}

/* -------------------------------------------- */
/*  Umbras per surface (§ 13.3)                 */
/* -------------------------------------------- */

/** Even-odd across a partition cell's rings: cells never overlap, so parity is membership. */
function cellContains(cell, x, y) {
  let inside = false;
  for (let i = 0; i < cell.polygons.length; i++) {
    if (cell.bounds[i].contains(x, y) && cell.polygons[i].contains(x, y)) inside = !inside;
  }
  return inside;
}

/**
 * Does an umbra's probe leave its starting cell? A vertex outside it, a cell vertex inside the probe
 * (a smaller surface swallowed whole), or crossing edges. Only rings whose bounds meet the probe count.
 */
function leavesCell(probe, cell) {
  const q = probe.points;
  for (let i = 0; i < q.length; i += 2) {
    if (!cellContains(cell, q[i], q[i + 1])) return true;
  }
  const box = probe.getBounds();
  for (let r = 0; r < cell.polygons.length; r++) {
    if (!cell.bounds[r].intersects(box)) continue;
    const p = cell.polygons[r].points;
    for (let j = 0; j < p.length; j += 2) {
      if (probe.contains(p[j], p[j + 1])) return true;
      const c = { x: p[j], y: p[j + 1] };
      const d = { x: p[(j + 2) % p.length], y: p[(j + 3) % p.length] };
      for (let i = 0; i < q.length; i += 2) {
        const a = { x: q[i], y: q[i + 1] };
        const b = { x: q[(i + 2) % q.length], y: q[(i + 3) % q.length] };
        if (foundry.utils.lineSegmentIntersection(a, b, c, d)) return true;
      }
    }
  }
  return false;
}

/** A polygon scaled about a point; a positive scale keeps its winding. */
function scaledAbout(polygon, origin, k) {
  const p = polygon.points;
  const out = new Array(p.length);
  for (let i = 0; i < p.length; i += 2) {
    out[i] = origin.x + ((p[i] - origin.x) * k);
    out[i + 1] = origin.y + ((p[i + 1] - origin.y) * k);
  }
  return new PIXI.Polygon(out);
}

// The walls that can cast a band, with their heights, until a wall changes.
let bandWallList = null;
let bandWallGeneration = -1;
let bandWallSize = -1;

/** § 15: `getEdges` walks the quadtree, and from a roof its rect is most of the scene on every step. */
function bandWalls() {
  if (bandWallList && (bandWallGeneration === wallGeneration) && (bandWallSize === canvas.edges.size)) return bandWallList;
  bandWallList = [];
  for (const edge of canvas.edges.values()) {
    if ((edge.type !== "wall") || !ownerOf(edge) || edge.isLimited("sight")) continue;
    const { bottom, top } = edgeBounds(edge);
    bandWallList.push({ edge, bottom, top });
  }
  bandWallGeneration = wallGeneration;
  bandWallSize = canvas.edges.size;
  return bandWallList;
}

/**
 * § 13.3: every caster's umbra on the cells below its top. A wall's band is made for the cell just past
 * it; one that stays inside that cell passes whole, and one that leaves it is remade at each other
 * cell height it reaches. A surface below the eye casts its own outline, scaled about the observer, on
 * every lower cell. Everything bound for cells of one height is clipped to them in one Clipper op, then
 * all of it is merged in one union, as § 12.13 does.
 */
function bandsBySurface(visionSource, { eye, origin, config, bounds, maxScale }) {
  const started = performance.now();
  const bands = bandContext(visionSource, { eye, origin, bounds, maxScale });
  const { segments, candidates } = wallCasters(bands, config);
  for (const segment of segments) castWall(bands, segment);
  castSurfaces(bands);
  castHoles(bands, visionSource.object);
  return bandResult(bands, { candidates, started });
}

/** What one observer's casters share, and the bands they add to. */
function bandContext(visionSource, { eye, origin, bounds, maxScale }) {
  const cells = partitionFor(eye);
  // § 12.7: a surface the observer stands under with its eye through it is no surface for it.
  const feet = visionSource.object?.document?.elevation ?? 0;
  return {
    eye, origin, bounds, maxScale, cells,
    heights: [...new Set(cells.map((c) => c.elevation))],
    // § 17: each cell is tested at this height above it. Cells stay keyed by their own elevation.
    lift: seeHeight(),
    skipped: (surface) => !!surface && (feet < surface.elevation) && surface.contains(origin),
    // Height -> what lands on cells of that height, and which cells it reaches.
    groups: new Map(),
    umbras: [],
    whole: [],
    // § 14.5: every band that lands or passes whole, for the depth mesh: walls as {a, b, k1, k2, top,
    // floor, height}, planes as {surface, k, top, floor, height}. `height` is the cell's own elevation,
    // `floor` the plane it was tested at (§ 17). Built here because the merge discards them.
    shaded: [],
    straddled: 0,
    planesCast: 0,
  };
}

/** Polygons bound for cells of one height, kept with the cells their bounds reach; false if none. */
function land(bands, height, polygons) {
  const box = polygons[0].getBounds();
  for (const p of polygons.slice(1)) box.enlarge(p.getBounds());
  const reached = bands.cells.filter((c) => (c.elevation === height) && c.bounds.some((b) => b.intersects(box)));
  if (!reached.length) return false;
  let group = bands.groups.get(height);
  if (!group) bands.groups.set(height, group = { subject: [], cells: new Set() });
  group.subject.push(...polygons);
  for (const cell of reached) group.cells.add(cell);
  return true;
}

/** The cell at a point, looking past any skipped surface (§ 12.7) at whatever lies beneath. */
function cellFor(bands, point) {
  let cell = cellAt(point, bands.eye);
  while (cell && bands.skipped(cell.surface)) cell = cellAt(point, cell.elevation);
  return cell;
}

/** Walls below the eye that can cast here, joined as § 12.14 does, with the floor taken from the cell past each. */
function wallCasters(bands, config) {
  const { eye, origin, bounds } = bands;
  const right = bounds.x + bounds.width;
  const bottomEdge = bounds.y + bounds.height;
  const segments = [];
  let candidates = 0;
  for (const { edge, bottom, top } of bandWalls()) {
    const box = edge.bounds;
    if ((box.x > right) || (box.y > bottomEdge) || ((box.x + box.width) < bounds.x) || ((box.y + box.height) < bounds.y)) continue;
    if (!includesEdge(edge, origin, config.edgeTypes, config)) continue;
    candidates++;
    if (!(top < eye) || !(bottom < eye)) continue;
    const cell = cellFor(bands, sampleBeyond(edge.a, edge.b, origin));
    // Off the scene: nothing there to hide.
    if (!cell) continue;
    segments.push({ edge, a: edge.a, b: edge.b, bottom, top, floor: cell.elevation, cell });
  }
  return { segments: joinCollinear(segments), candidates };
}

/** One joined wall's bands: whole on the cell past it, or remade for each cell height it reaches. */
function castWall(bands, s) {
  const { eye, origin, heights, lift, umbras, shaded } = bands;
  const scale = bands.maxScale(s.a, s.b);
  const bandAt = (height) => umbraOf(s.a, s.b, s.bottom, s.top, origin, eye, scale, height + lift);
  const shade = (band, height) => shaded.push({ a: s.a, b: s.b, k1: band.k1, k2: band.k2, top: s.top, floor: band.floor, height });

  // § 13.3.2: the cell past the wall is a surface at least as high as the wall (a back wall under its
  // roof's eave, a wall on a stage). Nothing lands there, but the wall still hides lower cells its band
  // reaches beyond that surface: the ground past the eave. Heights whose band stays inside the cell
  // land nowhere, and are skipped without Clipper. A wall no taller than the see height above its
  // cell (§ 17) is the same case.
  if (!(s.top > s.floor + lift)) {
    let cast = false;
    for (const height of heights) {
      if (!(height < s.top)) continue;
      const band = bandAt(height);
      if (!band || !leavesCell(band.probe, s.cell)) continue;
      if (!land(bands, height, [band.polygon])) continue;
      shade(band, height);
      if (!cast) {
        cast = true;
        umbras.push({ edge: s.edge, surface: null, top: s.top, joined: s.joined, under: true, ...band });
      }
    }
    if (cast) bands.straddled++;
    return;
  }

  const umbra = bandAt(s.floor);
  if (!umbra) return;
  umbras.push({ edge: s.edge, surface: null, top: s.top, joined: s.joined, ...umbra });
  if (!leavesCell(umbra.probe, s.cell)) {
    bands.whole.push(umbra.polygon);
    shade(umbra, s.floor);
    return;
  }
  bands.straddled++;
  for (const height of heights) {
    if (!(height < s.top)) continue;
    const band = (height === s.floor) ? umbra : bandAt(height);
    if (band && land(bands, height, [band.polygon])) shade(band, height);
  }
}

/**
 * Surfaces below the eye cast their own outline on every lower cell (§ 13.3, planes). One the observer
 * stands under with its eye through it is skipped, as roofsFor skips it (§ 12.7).
 */
function castSurfaces(bands) {
  const { eye, origin, bounds, heights, lift, umbras, shaded } = bands;
  for (const surface of surfaces()) {
    if (!(surface.elevation < eye)) break;
    if (bands.skipped(surface)) continue;
    if (!surface.bounds.intersects(bounds)) continue;
    const nearest = Math.max(1, Math.min(...surface.polygons.flatMap((p) => {
      const out = [];
      for (let i = 0; i < p.points.length; i += 2) out.push(Math.hypot(p.points[i] - origin.x, p.points[i + 1] - origin.y));
      return out;
    })));
    const cap = (canvas.dimensions.maxR / nearest) + 1;
    for (const height of heights) {
      const plane = height + lift;
      if (!(plane < surface.elevation)) continue;
      const k = Math.min((eye - plane) / (eye - surface.elevation), cap);
      const projected = surface.polygons.map((p) => scaledAbout(p, origin, k));
      if (land(bands, height, projected)) {
        bands.planesCast++;
        shaded.push({ surface, k, top: surface.elevation, floor: plane, height });
        umbras.push({ edge: null, surface, top: surface.elevation, floor: plane, k1: 1, k2: k,
          polygon: projected[0] });
      }
    }
  }
}

/** § 19.1: what the near edge of a hole hides of its floor, at one depth throughout. */
function castHoles(bands, token) {
  const { eye, origin, bounds } = bands;
  bands.holes = hiddenInHoles({ eye, origin, token, bounds });
  for (const { top, bottom, polygons } of bands.holes) {
    bands.whole.push(...polygons);
    bands.shaded.push({ polygons, top, floor: bottom, height: top });
  }
}

/** The bands as umbraSetFor and the merge take them. */
function bandResult(bands, { candidates, started }) {
  const { cells, groups, bounds, skipped, umbras } = bands;
  // Rings wholly outside the view can't change the carve inside it, and nothing reads it elsewhere.
  const landed = [...groups.values()].map(({ subject, cells: reached }) => ({
    subject,
    clip: [...reached].flatMap((cell) => cell.polygons.filter((_, i) => cell.bounds[i].intersects(bounds))),
  }));
  // § 14.5: a skipped surface's umbras lie on what is beneath it, so it is no floor here. The partition's
  // own array when nothing is skipped, which is what clearedAbove caches on.
  const floors = cells.some((c) => skipped(c.surface)) ? cells.filter((c) => !skipped(c.surface)) : cells;
  return {
    umbras, whole: bands.whole, groups: landed, shaded: bands.shaded, holes: bands.holes, floors, bandsMs: performance.now() - started,
    report: { candidates, cells: cells.length, umbras: umbras.length, straddled: bands.straddled, planes: bands.planesCast,
      groups: groups.size },
  };
}

/** Clipper winds every outer ring alike; match umbraOf's positive, keeping holes opposite. */
export function normalizedCarve(polygons) {
  const carve = polygons.filter((p) => Math.abs(p.signedArea()) >= 1);
  const largest = carve.reduce((m, p) => ((Math.abs(p.signedArea()) > Math.abs(m?.signedArea() ?? 0)) ? p : m), null);
  if (largest && (largest.signedArea() < 0)) for (const p of carve) p.reverseOrientation();
  return carve;
}

/** The bands merged into the carve on this thread. */
function mergeBands({ whole, groups }) {
  const scalingFactor = CONST.CLIPPER_SCALING_FACTOR;
  const toPath = (p) => p.toClipperPoints({ scalingFactor });
  const pieces = whole.map(toPath);
  for (const { subject, clip } of groups) {
    pieces.push(...clipperOp(ClipperLib.ClipType.ctIntersection, subject.map(toPath), clip.map(toPath)));
  }
  if ((pieces.length === 1) && !groups.length) return [whole[0]];
  if (!pieces.length) return [];
  return normalizedCarve(clipperOp(ClipperLib.ClipType.ctUnion, pieces, [])
    .map((path) => PIXI.Polygon.fromClipperPoints(path, { scalingFactor })));
}

/**
 * § 15: a merged carve has come back. It goes on the observer's newest set either way, nearer than what
 * that set holds, unless the geometry it was built from has since changed. Only the newest job asks for
 * a refresh: during a move the next step picks the carve up without one.
 */
function applyCarve(visionSource, jobSet, key, polygons) {
  jobSet.merging = false;
  const entry = umbraCache.get(visionSource);
  if (!entry || (entry.generation !== key.generation) || (entry.floors !== key.floors)
    || (entry.surfaces !== key.surfaces) || (entry.set.eye !== jobSet.eye)) return;
  entry.set.carve = polygons;
  entry.set.carveBounds = polygons.map((p) => p.getBounds());
  umbraStats.applied++;
  if (entry.set !== jobSet) return;
  lighting.withheld?.invalidate();
  // Tokens over umbras read the carve (§ 13.13); with none raised, reveals haven't changed.
  if (tokenSignatures.size) lighting.revealed?.invalidate();
}

/** § 15: pf1-lighting holds a moving observer's visuals for this, so they change together. */
export const umbrasPending = (visionSource) => !!umbraCache.get(visionSource)?.set.merging;

const sameBox = (a, b) => (a.x === b.x) && (a.y === b.y) && (a.width === b.width) && (a.height === b.height);

/** § 15: any wall or door changing rules out reusing an observer's umbras where it stands. */
let wallGeneration = 0;
export const bumpWalls = () => {
  wallGeneration++;
};

/** § 15: may this observer show its last carve while the new one is merged? Only for a short move. */
function canDefer(hit, { generation, floors, surfaces: surfacesNow, eye, origin }) {
  const why = (reason) => {
    umbraStats.syncWhy[reason] = (umbraStats.syncWhy[reason] ?? 0) + 1;
    return false;
  };
  if (!hit) return why("first");
  if (!workerEnabled()) return why("off");
  if ((hit.generation !== generation) || (hit.floors !== floors) || (hit.surfaces !== surfacesNow)) return why("geometry");
  const last = hit.set;
  const moved = Math.hypot(origin.x - last.origin.x, origin.y - last.origin.y);
  if (!(moved > 0) && (last.eye === eye)) return why("inPlace");
  if (moved > (WORKER_MAX_STEP_SQUARES * canvas.dimensions.size)) return why("far");
  return workerAvailable() || why("noWorker");
}

/** The partition's rings live in the worker; a new partition means new rings. */
let workerSurfaces = null;

const EMPTY_UMBRAS = Object.freeze({ umbras: [], carve: [], carveBounds: [], shaded: [], floors: [], depth: null });

/** Every wall umbra for one observer, as the band records. See {@link umbraSetFor}. */
export const umbrasFor = (visionSource) => umbraSetFor(visionSource).umbras;

/**
 * One observer's bands and their merged carve. Cached on its `los` (replaced whenever it moves, its
 * elevation changes, or a wall or door changes), the floor generation, and this module's own (§ 11.5).
 * @returns {{umbras: object[], carve: PIXI.Polygon[], carveBounds: PIXI.Rectangle[]}}
 */
export function umbraSetFor(visionSource) {
  const los = visionSource?.los;
  const config = sweepConfig(los);
  const eye = eyeOf(visionSource?.object);
  if (!config || !Number.isFinite(eye)) return EMPTY_UMBRAS;

  const floors = floorGeneration();
  const surfacesNow = surfaceGeneration();
  const hit = umbraCache.get(visionSource);
  if (hit && (hit.los === los) && (hit.generation === umbraGeneration) && (hit.floors === floors)
    && (hit.surfaces === surfacesNow)) {
    umbraStats.hits++;
    return hit.set;
  }

  const t0 = performance.now();
  const origin = visionSource.origin;
  const bounds = los.getBounds();
  const feet = visionSource.object?.document?.elevation ?? 0;
  // § 15: re-initialised where it stood. A new `los` and nothing else, so the same umbras.
  if (hit && (hit.generation === umbraGeneration) && (hit.floors === floors) && (hit.surfaces === surfacesNow)
    && (hit.walls === wallGeneration) && (hit.set.eye === eye) && (hit.set.feet === feet)
    && (hit.set.origin.x === origin.x) && (hit.set.origin.y === origin.y) && sameBox(hit.set.bounds, bounds)) {
    hit.los = los;
    umbraStats.reused++;
    return hit.set;
  }
  // Far enough that a scaled point always leaves the scene; see umbraOf.
  const reach = canvas.dimensions.maxR;
  const maxScale = (a, b) => (reach / Math.max(1, Math.min(Math.hypot(a.x - origin.x, a.y - origin.y),
    Math.hypot(b.x - origin.x, b.y - origin.y)))) + 1;

  const key = { generation: umbraGeneration, floors, surfaces: surfacesNow };
  const bands = bandsBySurface(visionSource, { eye, origin, config, bounds, maxScale });
  const { umbras, shaded, floors: floorCells, report } = bands;
  // A lone band or nothing needs no merge; the rest may wait for the worker on a short move (§ 15).
  const mergeable = bands.groups.length || (bands.whole.length > 1);
  const defer = mergeable && canDefer(hit, { ...key, eye, origin });
  const carve = defer ? hit.set.carve : mergeBands(bands);
  // `depth` is built on first request (§ 14.5); undefined until then.
  // A copy of the origin: core writes the source's own in place.
  const set = { umbras, holes: bands.holes, carve, carveBounds: defer ? hit.set.carveBounds : carve.map((p) => p.getBounds()), shaded,
    floors: floorCells, eye,
    origin: { x: origin.x, y: origin.y }, feet, bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    depth: undefined };
  umbraCache.set(visionSource, { los, walls: wallGeneration, ...key, set });
  umbraStats.builds++;
  umbraStats.lastBuild = { observer: visionSource.object?.name, ...report, deferred: defer, rings: carve.length,
    bandsMs: +bands.bandsMs.toFixed(2), ms: +(performance.now() - t0).toFixed(3) };
  if (defer) {
    umbraStats.deferred++;
    if (workerSurfaces !== surfacesNow) {
      if (workerSurfaces !== null) forgetRings();
      workerSurfaces = surfacesNow;
    }
    set.merging = true;
    submitToWorker(visionSource, bands, (flat) => {
      // Null when the worker failed: this thread does what it would have.
      const polygons = flat ? normalizedCarve(flat.map((points) => new PIXI.Polygon(Array.from(points)))) : mergeBands(bands);
      applyCarve(visionSource, set, key, polygons);
    });
  }
  return set;
}

/** pf1-lighting's provider (its §4.3.2): the merged rings, fail-open on any fault. */
export function provideUmbras(visionSource) {
  if (!umbrasEnabled() || !isEnabled()) return null;
  if (!sceneHeightsOn(canvas.scene)) return null;
  return umbraSetFor(visionSource).carve;
}

/**
 * The band whose umbra a point lies in for this observer, if any. Membership is the merged carve,
 * even-odd across its rings (Clipper's output does not overlap); the band is found afterward, for
 * diagnostics, as the first one containing the point.
 */
export function umbraAt(visionSource, point) {
  const set = umbraSetFor(visionSource);
  if (!inCarve(set, point)) return null;
  return set.umbras.find((u) => u.polygon.contains(point.x, point.y)) ?? { edge: null, surface: null };
}

/** The membership half of {@link umbraAt}, for hot paths: finding the band costs more than the answer. */
export function inCarve({ carve, carveBounds }, point) {
  let inside = false;
  for (let i = 0; i < carve.length; i++) {
    if (carveBounds[i].contains(point.x, point.y) && carve[i].contains(point.x, point.y)) inside = !inside;
  }
  return inside;
}
