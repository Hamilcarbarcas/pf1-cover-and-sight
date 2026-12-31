// Console tools for sight over walls, and the `api.sightOverWalls` surface.

import { MODULE_ID } from "../const.mjs";
import { edgeBounds, eyeOf, ownerOf, wallBounds } from "../heights/heights.mjs";
import { listSurfaces, describePartition, drawSurfaces, clearSurfaces, surfaceStats } from "./surfaces.mjs";
import { revealsFor, revealStats, explainReveals, drawRevealShapes, clearRevealShapeOverlay } from "./reveals.mjs";
import { workerStats } from "./umbra-worker-client.mjs";
import { seenOverWalls } from "./over-walls.mjs";
import { includesEdge, sweepConfig, traceToToken, sightlineClears } from "./sightline.mjs";
import { roofs, roofsFor, roofOver, coveredByRoof, provideUnexplored } from "./roofs.mjs";
import { umbrasActive, umbraStats, umbraGeneration, umbrasFor, umbraSetFor, umbraAt } from "./umbras.mjs";
import { seeHeight } from "./settings.mjs";
import { doorFeet } from "./sightline.mjs";
import { landing } from "./landing.mjs";

/* -------------------------------------------- */
/*  Diagnostics                                 */
/* -------------------------------------------- */

// A plane for the console: its tile id for a tile (as before § 13), its surface id for a region.
const planeId = (plane) => (plane ? (plane.tile?.id ?? plane.surface?.id ?? null) : null);

/** Every crossing between two tokens, for console use (§ 8, § 11.9). */
function explain(observer, target) {
  const visionSource = observer?.vision;
  if (!visionSource?.active) return { error: "Observer has no active vision source." };

  const eye = eyeOf(observer);
  const top = eyeOf(target);
  const crossings = traceToToken(visionSource, target, target.center, eye, top);
  const umbra = umbraAt(visionSource, target.center);
  const roof = roofOver(visionSource, target.center, target.document.elevation);
  const covering = coveredByRoof(target);
  return {
    eye,
    top,
    clears: sightlineClears(crossings),
    inWallUmbra: !!umbra,
    umbraWall: umbra?.edge ? (ownerOf(umbra.edge)?.id ?? umbra.edge.id) : null,
    umbraRoof: umbra?.surface?.id ?? null,
    underRoof: planeId(roof),
    coveredByRoof: planeId(covering),
    crossings: (crossings ?? []).map((c) => ({
      wall: c.edge ? (ownerOf(c.edge)?.id ?? c.edge.id) : null,
      roof: planeId(c.roof),
      type: c.roof ? "roof" : c.hole ? "hole" : c.edge.type,
      sightlineHeight: Math.round(c.z * 100) / 100,
      bottom: c.bottom,
      top: c.top,
      blocks: c.blocks,
      limited: c.limited,
    })),
  };
}

/** § 12.17: a door icon's two test points from one observer: flat sight, umbra, roof. */
function explainDoor(observer, wallOrId) {
  const visionSource = observer?.vision;
  if (!visionSource?.active) return { error: "Observer has no active vision source." };
  const wall = (typeof wallOrId === "string") ? canvas.walls.get(wallOrId) : wallOrId;
  const control = wall?.doorControl;
  if (!control) return { error: "No door control for that wall." };
  const { bottom, top } = wallBounds(wall);
  const ray = wall.toRay();
  const [x, y] = wall.midpoint;
  const [dx, dy] = [-ray.dy, ray.dx];
  const t = 3 / (Math.abs(dx) + Math.abs(dy));
  const feet = doorFeet(control);
  const sides = [1, -1].map((s) => {
    const point = { x: x + (s * t * dx), y: y + (s * t * dy) };
    return {
      point: { x: Math.round(point.x), y: Math.round(point.y) },
      inLos: !!visionSource.los?.contains(point.x, point.y),
      inWallUmbra: umbrasActive() && !!umbraAt(visionSource, point),
      underRoof: planeId(roofOver(visionSource, point, feet)),
    };
  });
  return { eye: eyeOf(observer), bottom, top, feet, visible: control.isVisible, sides };
}

/** One observer's wall umbras, with the numbers that made them (§ 11.9). */
function wallUmbras(observer) {
  const visionSource = observer?.vision;
  if (!visionSource?.active) return { error: "Observer has no active vision source." };
  // § 17: a record's `floor` is the plane it was tested at, the see height above the cell.
  const lift = seeHeight();
  return umbrasFor(visionSource).map(({ edge, surface, top: casterTop, floor: plane, k1, k2, polygon, under }) => {
    const { bottom, top } = edge ? edgeBounds(edge) : { bottom: -Infinity, top: casterTop };
    return { wall: edge ? (ownerOf(edge)?.id ?? edge.id) : null, surface: surface?.id ?? null, bottom, top, floor: plane - lift, plane,
      k1: +k1.toFixed(3), k2: +k2.toFixed(3), under: !!under, points: polygon.points.map((v) => Math.round(v)) };
  });
}

/** The roofs on the viewed scene: tile, elevation, and the traced outline of its art (§ 12.2). */
function listRoofs() {
  return roofs().map(({ tile, elevation, loops }) => ({ tile: tile.id, elevation,
    loops: loops.map((loop) => loop.points.map((v) => Math.round(v))) }));
}

let overlay = null;

/** Draw an observer's wall umbras, and the roofs it treats as surfaces, on the canvas (§ 11.9). */
function drawWallUmbras(observer) {
  clearWallUmbras();
  const visionSource = observer?.vision;
  if (!visionSource?.active) return 0;
  overlay = new PIXI.Graphics();
  const umbras = umbrasFor(visionSource);
  for (const ring of umbraSetFor(visionSource).carve) {
    // Holes, wound opposite, are outlined only.
    if (ring.signedArea() > 0) overlay.lineStyle(3, 0xff8800, 1).beginFill(0xff8800, 0.25).drawPolygon(ring.points).endFill();
    else overlay.lineStyle(3, 0xff8800, 1).drawPolygon(ring.points);
  }
  for (const { loops } of roofsFor(visionSource)) {
    for (const loop of loops) overlay.lineStyle(3, 0x33ccff, 1).drawPolygon(loop.points);
  }
  canvas.interface.addChild(overlay);
  return umbras.length;
}

let revealOverlay = null;

/** Draw what the reveal provider hands pf1-lighting for a token, in green; returns the ring count. */
function drawReveals(observer) {
  clearReveals();
  const visionSource = observer?.vision;
  if (!visionSource?.active) return 0;
  const rings = revealsFor(visionSource, { includesEdge, edgeBounds, sweepConfig }) ?? [];
  revealOverlay = new PIXI.Graphics();
  for (const ring of rings) {
    if (ring.signedArea() > 0) revealOverlay.lineStyle(3, 0x33dd55, 1).beginFill(0x33dd55, 0.25).drawPolygon(ring.points).endFill();
    else revealOverlay.lineStyle(3, 0x33dd55, 1).drawPolygon(ring.points);
  }
  canvas.interface.addChild(revealOverlay);
  return rings.length;
}

function clearReveals() {
  if (!revealOverlay) return;
  revealOverlay.parent?.removeChild(revealOverlay);
  revealOverlay.destroy();
  revealOverlay = null;
}

function clearWallUmbras() {
  if (!overlay) return;
  overlay.parent?.removeChild(overlay);
  overlay.destroy();
  overlay = null;
}

/** Console and API surface (pf1-cover-and-sight `api.sightOverWalls`). */
export const sightOverWallsApi = {
  /**
   * § 10.25: run `fn` (a pf1-lighting `perceive` / `perceivedAlong` call) with these tokens counting as
   * seen over low walls, as the canvas draws them. `{ points }`: path centers to judge instead.
   */
  seenOverWalls,
  /** Every wall and roof crossing between two tokens' sightline, with heights, any wall umbra, any roof over it. */
  explain: (observer, target) => explain(observer, target),
  /** § 12.17: a door icon's two test points from an observer (wall or wall id): sight, umbra, roof. */
  explainDoor: (observer, wall) => explainDoor(observer, wall),
  /** § 16: where something set down at a point lands for a token, and whether it can see the spot (or `actor`'s top there); null if heights don't apply. */
  landing: (token, point, options) => landing(token, point, options),
  /** One observer's wall umbras: wall or roof, heights, floor, scales, points. */
  wallUmbras: (observer) => wallUmbras(observer),
  /** § 13.2: every surface (tiles above 0, Floor Height regions), lowest first. */
  surfaces: () => listSurfaces(),
  /** § 13.2: the partition seen from a token's eye: which surface is on top where. */
  partition: (token) => describePartition(token),
  /** Overlay a token's partition, colored by elevation; returns the cell count. */
  drawSurfaces: (token) => drawSurfaces(token),
  clearSurfaces: () => clearSurfaces(),
  /** Surface list and partition builds, cache hits, the last of each, Clipper ops, ms. */
  surfaceStats: () => surfaceStats(),
  /** § 13.4: reveal builds, the last one (tiles whole, seen part, skipped as opened), shapes cached. */
  revealStats: () => revealStats(),
  /** Overlay a token's reveals as handed to pf1-lighting (green); returns the ring count. */
  drawReveals: (token) => drawReveals(token),
  /** § 12.16: the roof rings kept out of this token's fog exploration (roofs below its eye). */
  unexplored: (token) => (token?.vision ? (provideUnexplored(token.vision) ?? []).length : 0),
  /** Why each surface tile is or is not revealed to a token; one row per tile. */
  explainReveals: (token) => {
    const rows = explainReveals(token?.vision, { includesEdge, edgeBounds, sweepConfig });
    console.error(`${MODULE_ID} | sight-over-walls: reveals`, rows);
    return rows;
  },
  clearReveals: () => clearReveals(),
  /** Every surface tile's reveal shape (green, holes red) over its bounds (gray). */
  drawRevealShapes: () => drawRevealShapes(),
  clearRevealShapes: () => clearRevealShapeOverlay(),
  /** One observer's merged umbra rings as handed to pf1-lighting (§ 12.13): points per ring. */
  carve: (observer) => (observer?.vision?.active
    ? umbraSetFor(observer.vision).carve.map((p) => p.points.map((v) => Math.round(v))) : []),
  /** The roofs on the viewed scene: tile, elevation, traced outline loops. */
  roofs: () => listRoofs(),
  /** Overlay an observer's merged wall umbras (orange) and roofs (blue) on the canvas; returns the band count. */
  drawWallUmbras: (observer) => drawWallUmbras(observer),
  clearWallUmbras: () => clearWallUmbras(),
  /**
   * Cache hits, builds, Clipper ops (`clipped`), the last build (bands, groups, ops, rings handed
   * over, ms), first-pass points rejected for an umbra or a roof, and door-icon points (`doorRejected`).
   */
  stats: () => ({ ...umbraStats, active: umbrasActive(), generation: umbraGeneration, worker: workerStats() }),
};
