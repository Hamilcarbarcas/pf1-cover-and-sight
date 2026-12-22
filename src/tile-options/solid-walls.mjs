// ===========================================================================
// Solid tiles – walls that belong to a tile.
//
// A tile marked Solid (the default) gets wall edges along the outline of its
// art, from the floor under it up to its elevation. They go straight into
// canvas.edges, where hand-drawn walls end up, carrying wall-height's height
// flags, so core and wall-height treat them as walls for vision, light, sound,
// and movement. They are rebuilt whenever the tile moves, turns, resizes,
// changes elevation or art, and go with it. No Wall documents exist.
//
// Design: DESIGN-sight-over-walls.md § 13.5. As built: DESIGN-tile-options.md § 6.
// ===========================================================================

import { tileShape, simplifyLoop, surfaces } from "../sight-over-walls/surfaces.mjs";
import { floorAt, registerStepTiles, CHANGED_HOOK as FLOOR_CHANGED_HOOK } from "../floor-height/floor-height.mjs";

import { MODULE_ID, flagOf } from "../const.mjs";
import { WALL_HEIGHT_ID, heightsReady, wallBounds } from "../heights/heights.mjs";
export const FLAG_SOLID = "solid";

// Every edge this feature owns is keyed under this, so it never touches a drawn wall.
const EDGE_PREFIX = `${MODULE_ID}.solid`;

// A solid tile's outline is simplified harder than a roof's: every vertex is an edge in every sweep
// near the tile. As a fraction of a grid square.
const OUTLINE_TOLERANCE = 0.05;

// Tile refreshes that move or reshape a tile.
const SHAPE_REFRESH_FLAGS = ["refreshPosition", "refreshRotation", "refreshSize", "refreshMesh", "refreshElevation"];

/** Solid unless unchecked: the flag is only ever written false to opt out. */
export const isSolid = (doc) => flagOf(doc, FLAG_SOLID) !== false;

// A solid tile needs a height and must be a surface (§ 13.1): visible and fully opaque.
export const qualifies = (doc) => isSolid(doc) && !doc.hidden && (doc.alpha >= 1)
  && Number.isFinite(doc.elevation) && (doc.elevation > 0);

/** Tile id -> {ids: Set of edge ids, signature} */
const owned = new Map();

const stats = { rebuilds: 0, perceptionUpdates: 0, lastBatch: null };

/* -------------------------------------------- */
/*  Edges                                       */
/* -------------------------------------------- */

/**
 * The walls a tile should have: one edge per side of its simplified outline (holes included), as a
 * wall from the floor under the tile's center to its elevation.
 * @returns {{edges: object[], signature: string}}
 */
function edgesFor(tile) {
  const doc = tile.document;
  if (!qualifies(doc)) return { edges: [], signature: "" };
  const shape = tileShape(tile);
  if (!shape) return { edges: [], signature: "" };

  // The floor under the art's center, so a crate on a stage stands on the stage.
  const top = doc.elevation;
  const b = shape.bounds;
  const bottom = floorAt({ x: b.x + (b.width / 2), y: b.y + (b.height / 2) }, canvas.scene);
  if (!(top > bottom)) return { edges: [], signature: "" };

  // Stands in for a Wall wherever an edge's owner is read: heights.mjs, wall-height's getWallBounds and
  // pf1-lighting's wall mask read only `document.flags["wall-height"]`.
  const object = {
    id: `${EDGE_PREFIX}.${tile.id}`,
    tile,
    document: { id: tile.id, flags: { [WALL_HEIGHT_ID]: { top, bottom } } },
  };

  const tolerance = canvas.dimensions.size * OUTLINE_TOLERANCE;
  const Edge = foundry.canvas.geometry.edges.Edge;
  const NORMAL = CONST.WALL_SENSE_TYPES.NORMAL;
  const edges = [];
  const parts = [top, bottom];
  shape.loops.forEach((loop, l) => {
    const p = simplifyLoop(loop.points, tolerance);
    if (p.length < 6) return;
    for (let i = 0; i < p.length; i += 2) {
      const a = { x: p[i], y: p[i + 1] };
      const b = { x: p[(i + 2) % p.length], y: p[(i + 3) % p.length] };
      const id = `${EDGE_PREFIX}.${tile.id}.${l}.${i / 2}`;
      edges.push(new Edge(a, b, {
        id, object, type: "wall", direction: CONST.WALL_DIRECTIONS.BOTH,
        light: NORMAL, move: NORMAL, sight: NORMAL, sound: NORMAL,
      }));
      parts.push(Math.round(a.x), Math.round(a.y));
    }
  });
  return { edges, signature: parts.join(",") };
}

/** Replace one tile's edges. @returns {boolean} whether anything changed */
function rebuild(tile) {
  const { edges, signature } = edgesFor(tile);
  const previous = owned.get(tile.id);
  if ((previous?.signature ?? "") === signature) return false;
  for (const id of previous?.ids ?? []) canvas.edges.delete(id);
  const ids = new Set();
  for (const edge of edges) {
    canvas.edges.set(edge.id, edge);
    ids.add(edge.id);
  }
  if (ids.size) owned.set(tile.id, { ids, signature });
  else owned.delete(tile.id);
  stats.rebuilds++;
  return true;
}

function remove(tileId) {
  const previous = owned.get(tileId);
  if (!previous) return false;
  for (const id of previous.ids) canvas.edges.delete(id);
  owned.delete(tileId);
  return true;
}

/* -------------------------------------------- */
/*  Lifecycle                                   */
/* -------------------------------------------- */

// Core rebuilds canvas.edges from walls, then calls this hook (`edges.mjs:56-71`) and refreshes
// intersections itself, so nothing else is requested here.
function onInitializeEdges() {
  owned.clear();
  if (!canvas?.tiles) return;
  for (const tile of canvas.tiles.placeables) {
    try {
      rebuild(tile);
    } catch (err) {
      // Fail open: a tile that cannot be shaped gets no walls.
      console.error(`${MODULE_ID} | solid-walls: could not build walls for tile ${tile.id}.`, err);
    }
  }
}

// Tile changes arrive in bursts (a multi-select move, a canvas draw): coalesced to one batch a frame,
// then one perception re-initialization, the cost of editing a wall.
const pending = new Set();
let scheduled = false;
let all = false;

function schedule(tileId) {
  if (tileId) pending.add(tileId);
  else all = true;
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(flush);
}

function flush() {
  scheduled = false;
  if (!canvas?.ready) {
    pending.clear();
    all = false;
    return;
  }
  const t0 = performance.now();
  // A full pass also visits every tile holding walls, so one deleted meanwhile loses them.
  const ids = all ? [...new Set([...canvas.tiles.placeables.map((t) => t.id), ...owned.keys()])] : [...pending];
  pending.clear();
  all = false;
  let changed = false;
  for (const id of ids) {
    const tile = canvas.tiles.get(id);
    try {
      changed = (tile ? rebuild(tile) : remove(id)) || changed;
    } catch (err) {
      console.error(`${MODULE_ID} | solid-walls: could not rebuild walls for tile ${id}.`, err);
    }
  }
  stats.lastBatch = { tiles: ids.length, changed, ms: +(performance.now() - t0).toFixed(2) };
  if (!changed) return;
  stats.perceptionUpdates++;
  canvas.perception.update({
    refreshEdges: true, initializeVision: true, initializeLighting: true, initializeSounds: true,
  });
}

function onRefreshTile(tile, flags) {
  if (tile.isPreview) return;
  if (SHAPE_REFRESH_FLAGS.some((f) => flags[f])) schedule(tile.id);
}

/* -------------------------------------------- */
/*  Diagnostics                                 */
/* -------------------------------------------- */

/** Every tile that has walls: its id, edge count, and height span. */
export function listSolidWalls() {
  return [...owned].map(([tileId, { ids }]) => {
    const edge = canvas.edges.get([...ids][0]);
    const { top, bottom } = edge ? wallBounds(edge.object) : {};
    return { tile: tileId, edges: ids.size, bottom, top };
  });
}

export const solidWallStats = () => ({ ...stats, tiles: owned.size,
  edges: [...owned.values()].reduce((n, { ids }) => n + ids.size, 0) });

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

/** Called from tile-options' init once it is not standing down. */
export function registerSolidWalls() {
  // Without heights these would be walls of unlimited height around every tile.
  if (!heightsReady()) {
    console.error(`${MODULE_ID} | solid-walls: no wall heights (neither wall-height nor libWrapper is active); solid tiles get no walls.`);
    return;
  }
  // Low ones are stepped onto (DESIGN-floor-height.md § 10). The surface list is cached until a tile changes.
  registerStepTiles(() => surfaces().filter((s) => (s.kind === "tile") && qualifies(s.source.document)));
  Hooks.on("initializeEdges", onInitializeEdges);
  Hooks.on("refreshTile", onRefreshTile);
  Hooks.on("createTile", (doc) => schedule(doc.id));
  Hooks.on("updateTile", (doc) => schedule(doc.id));
  Hooks.on("deleteTile", (doc) => schedule(doc.id));
  // A floor region under a tile moves its walls' bottom.
  Hooks.on(FLOOR_CHANGED_HOOK, () => schedule(null));
}
