// ===========================================================================
// Solid tiles – walls that belong to a tile.
//
// A tile marked Solid (the default) gets wall edges along the outline of its
// art, from the floor under it up to its elevation. They go straight into the
// edge set of each level the tile is on, where hand-drawn walls end up, carrying
// the height flags (heights.mjs), so core and the height engine treat them as
// walls for vision, light, darkness, sound, and movement. They are rebuilt
// whenever the tile moves, turns, resizes, changes elevation, art or levels,
// and go with it. No Wall documents exist.
//
// A level's edge set lives as long as its Scene (v14), not one canvas draw: the
// edges stay while another scene is viewed, and are forgotten only when core
// resets the scene's edges.
//
// Design: DESIGN-sight-over-walls.md § 13.5. As built: DESIGN-tile-options.md § 6.
// ===========================================================================

import { tileShape, simplifyLoop, surfaces } from "../sight-over-walls/surfaces.mjs";
import { floorAt, registerStepTiles, CHANGED_HOOK as FLOOR_CHANGED_HOOK } from "../floor-height/floor-height.mjs";

import { MODULE_ID, flagOf } from "../const.mjs";
import { WALL_HEIGHT_ID, wallBounds } from "../heights/heights.mjs";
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

// A solid tile needs a height above its level's ground and must be a surface (§ 13.1): visible and
// fully opaque.
export const qualifies = (doc, level = canvas.level) => isSolid(doc) && !doc.hidden && (doc.alpha >= 1)
  && Number.isFinite(doc.elevation) && (doc.elevation > (level?.elevation.base ?? 0));

/** The levels of a scene a tile is on. */
const levelsOf = (doc) => (doc.parent?.levels ?? []).filter((level) => doc.includedInLevel(level));

/** Scene id -> tile id -> {ids: Set of edge ids, levels: Level[], signature} */
const owned = new Map();

const ownedIn = (scene) => {
  let tiles = owned.get(scene.id);
  if (!tiles) owned.set(scene.id, (tiles = new Map()));
  return tiles;
};

const stats = { rebuilds: 0, perceptionUpdates: 0, lastBatch: null };

/* -------------------------------------------- */
/*  Edges                                       */
/* -------------------------------------------- */

/**
 * The walls a tile should have on one level: one edge per side of its simplified outline (holes
 * included), as a wall from the floor under the tile's center on that level to its elevation.
 * @returns {{edges: object[], signature: string}}
 */
function edgesFor(tile, level) {
  const doc = tile.document;
  if (!qualifies(doc, level)) return { edges: [], signature: "" };
  const shape = tileShape(tile);
  if (!shape) return { edges: [], signature: "" };

  // The floor under the art's center, so a crate on a stage stands on the stage.
  const top = doc.elevation;
  const b = shape.bounds;
  const bottom = floorAt({ x: b.x + (b.width / 2), y: b.y + (b.height / 2) }, doc.parent, Infinity, level);
  if (!(top > bottom)) return { edges: [], signature: "" };

  // Stands in for a WallDocument wherever an edge's owner is read (heights.mjs `ownerOf`): the flags on
  // the object itself, as on a wall edge, and `document` pointing back for readers of `edge.object.document`.
  const object = {
    id: `${EDGE_PREFIX}.${tile.id}`,
    tile,
    flags: { [WALL_HEIGHT_ID]: { top, bottom } },
  };
  object.document = object;

  const tolerance = canvas.dimensions.size * OUTLINE_TOLERANCE;
  const Edge = foundry.canvas.geometry.edges.Edge;
  const NORMAL = CONST.EDGE_SENSE_TYPES.NORMAL;
  const edges = [];
  const parts = [level?.id ?? "", top, bottom];
  shape.loops.forEach((loop, l) => {
    const p = simplifyLoop(loop.points, tolerance);
    if (p.length < 6) return;
    for (let i = 0; i < p.length; i += 2) {
      const a = { x: p[i], y: p[i + 1] };
      const b = { x: p[(i + 2) % p.length], y: p[(i + 3) % p.length] };
      const id = `${EDGE_PREFIX}.${tile.id}.${l}.${i / 2}`;
      edges.push(new Edge(a, b, {
        id, object, type: "wall", direction: CONST.EDGE_DIRECTIONS.BOTH,
        light: NORMAL, darkness: NORMAL, move: NORMAL, sight: NORMAL, sound: NORMAL,
      }));
      parts.push(Math.round(a.x), Math.round(a.y));
    }
  });
  return { edges, signature: parts.join(",") };
}

/** Take a tile's edges out of the levels they were put in. */
function dropEdges(entry) {
  for (const level of entry.levels) {
    for (const id of entry.ids) level.edges.delete(id);
  }
}

/** Replace one tile's edges on each level it is on. @returns {boolean} whether anything changed */
function rebuild(tile) {
  const scene = tile.document.parent;
  if (!scene?.initializedEdges) return false;
  const built = levelsOf(tile.document).map((level) => ({ level, ...edgesFor(tile, level) }))
    .filter((b) => b.edges.length);
  const signature = built.map((b) => b.signature).join("|");
  const tiles = ownedIn(scene);
  const previous = tiles.get(tile.id);
  if ((previous?.signature ?? "") === signature) return false;
  if (previous) dropEdges(previous);
  const ids = new Set();
  for (const { level, edges } of built) {
    for (const edge of edges) {
      level.edges.set(edge.id, edge);
      ids.add(edge.id);
    }
  }
  if (ids.size) tiles.set(tile.id, { ids, levels: built.map((b) => b.level), signature });
  else tiles.delete(tile.id);
  stats.rebuilds++;
  return true;
}

/** Drop a tile's edges, on any scene, viewed or not. */
function remove(scene, tileId) {
  const tiles = owned.get(scene.id);
  const previous = tiles?.get(tileId);
  if (!previous) return false;
  dropEdges(previous);
  tiles.delete(tileId);
  return true;
}

/* -------------------------------------------- */
/*  Lifecycle                                   */
/* -------------------------------------------- */

// Core clears a scene's edge sets when it resets them, then fires this once the walls are back
// (`documents/scene.mjs`, `_resetEdges` and `initializeEdges`). That is before the canvas draws its
// tiles, so this forgets what the sets held; the edges come back with the draw (`canvasReady`), or at
// once on a reset of the drawn scene.
function onInitializeEdges(scene) {
  owned.delete(scene.id);
  if (scene.isView && canvas?.ready) schedule(null);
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
  const scene = canvas.scene;
  const ids = all ? [...new Set([...canvas.tiles.placeables.map((t) => t.id), ...ownedIn(scene).keys()])] : [...pending];
  pending.clear();
  all = false;
  let changed = false;
  for (const id of ids) {
    const tile = canvas.tiles.get(id);
    try {
      changed = (tile ? rebuild(tile) : remove(scene, id)) || changed;
    } catch (err) {
      console.error(`${MODULE_ID} | solid-walls: could not rebuild walls for tile ${id}.`, err);
    }
  }
  stats.lastBatch = { tiles: ids.length, changed, ms: +(performance.now() - t0).toFixed(2) };
  if (!changed) return;
  stats.perceptionUpdates++;
  canvas.perception.update({ initializeVision: true, initializeLighting: true, initializeSounds: true });
  // What a wall edit does besides (`WallDocument#_onEdgeChange`): planned paths and restricted regions.
  canvas.tokens.recalculatePlannedMovementPaths();
  for (const level of scene.levels) level.updateRegionShapeConstraints();
}

function onRefreshTile(tile, flags) {
  if (tile.isPreview) return;
  if (SHAPE_REFRESH_FLAGS.some((f) => flags[f])) schedule(tile.id);
}

/* -------------------------------------------- */
/*  Diagnostics                                 */
/* -------------------------------------------- */

/** Every tile that has walls: its id, edge count, and height span. */
/** Every tile on the viewed scene that has walls: its id, edge count, levels, and height span there. */
export function listSolidWalls() {
  return [...ownedIn(canvas.scene)].map(([tileId, { ids, levels }]) => {
    const edge = levels[0]?.edges.get([...ids][0]);
    const { top, bottom } = edge ? wallBounds(edge.object) : {};
    return { tile: tileId, edges: ids.size, levels: levels.map((l) => l.id), bottom, top };
  });
}

export const solidWallStats = () => {
  const tiles = [...owned.values()].flatMap((m) => [...m.values()]);
  return { ...stats, scenes: owned.size, tiles: tiles.length, edges: tiles.reduce((n, { ids }) => n + ids.size, 0) };
};

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

/** Called from tile-options' init once it is not standing down. */
export function registerSolidWalls() {
  // Low ones are stepped onto (DESIGN-floor-height.md § 10). The surface list is cached until a tile changes.
  registerStepTiles(() => surfaces().filter((s) => (s.kind === "tile") && qualifies(s.source.document)));
  Hooks.on("initializeEdges", onInitializeEdges);
  // Tiles exist only once the canvas has drawn them; one pass then.
  Hooks.on("canvasReady", () => schedule(null));
  Hooks.on("refreshTile", onRefreshTile);
  Hooks.on("createTile", (doc) => schedule(doc.id));
  Hooks.on("updateTile", (doc) => schedule(doc.id));
  Hooks.on("deleteTile", (doc) => {
    if (doc.parent?.isView) schedule(doc.id);
    else if (doc.parent) remove(doc.parent, doc.id);
  });
  // A level's base is the ground a tile's walls stand on.
  for (const hook of ["createLevel", "updateLevel", "deleteLevel"]) Hooks.on(hook, () => schedule(null));
  // A floor region under a tile moves its walls' bottom.
  Hooks.on(FLOOR_CHANGED_HOOK, () => schedule(null));
}
