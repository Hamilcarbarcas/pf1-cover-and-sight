// ===========================================================================
// Floor Height – regions that raise the ground.
//
// A Region carrying the Floor Height behavior is a solid whose top is a floor.
// Tokens standing on the ground step up onto it and back down off it, inside
// the move, and floorAt() answers "how high is the ground here" for anything
// else that asks. Solid tiles within a token's Vault Height are stepped onto
// the same way (§ 10); floorAt() leaves those out.
//
// See DESIGN-floor-height.md. Section markers below point into it.
// ===========================================================================

import { MODULE_ID } from "../const.mjs";
import { stepTopOf } from "../heights/heights.mjs";

const BEHAVIOR_TYPE = `${MODULE_ID}.floorHeight`;
const SETTING_ENABLED = "floorHeight";
const SETTING_TILES = "stepOntoTiles";
/** Fired with the new generation whenever floors may have changed. */
export const CHANGED_HOOK = `${MODULE_ID}.floorHeightChanged`;

// Ground outside every floor region is the base of the level a token stands on (§ 7). A scene with no
// level to go by has its ground at 0.
const BASE_FLOOR = 0;

/** A scene's level by id, or by default the viewed level on the viewed scene, else its initial level. */
function levelOf(scene, level) {
  if (level && (typeof level !== "string")) return level;
  if (level) return scene.levels?.get(level) ?? null;
  if (scene.isView && canvas.level) return canvas.level;
  return scene.initialLevel ?? null;
}

// Crossings this close to a segment's ends belong to the neighboring segment.
const T_EPSILON = 1e-6;

/* -------------------------------------------- */
/*  State                                       */
/* -------------------------------------------- */

// _preUpdate runs on every token update; game.settings.get is a linear scan.
let enabledCache = null;

function isEnabled() {
  if (enabledCache === null) {
    try {
      enabledCache = game.settings.get(MODULE_ID, SETTING_ENABLED);
    } catch (_) {
      return false;
    }
  }
  return enabledCache;
}

let tilesCache = null;

function tilesEnabled() {
  if (tilesCache === null) {
    try {
      tilesCache = game.settings.get(MODULE_ID, SETTING_TILES);
    } catch (_) {
      return false;
    }
  }
  return tilesCache;
}

// Floor regions per scene and level, highest top first, so the first containing one wins.
const index = new Map();
let generation = 0;
const warned = new Set();

/** Anything caching on floors compares this (sight-over-walls' wall umbras). */
export const floorGeneration = () => generation;

/** Drop the index; anything caching on floors compares `generation`. */
function invalidate() {
  index.clear();
  generation++;
  Hooks.callAll(CHANGED_HOOK, generation);
}

function warnNoTop(region) {
  if (warned.has(region.uuid)) return;
  warned.add(region.uuid);
  const message = `Floor Height: region "${region.name}" has no elevation top, so it cannot be a floor.`;
  console.error(`${MODULE_ID} | ${message}`);
  if (game.user.isGM) ui.notifications.warn(message);
}

/**
 * The floor regions on one level of a scene, with that level's base as `floors.base`.
 * @param {Scene} scene
 * @param {Level|string} [level]  See {@link levelOf}.
 * @returns {{region: RegionDocument, bottom: number, top: number, castShadows: boolean}[] & {base: number}}
 */
function floorsOf(scene, level) {
  const on = levelOf(scene, level);
  const key = `${scene.id}.${on?.id ?? ""}`;
  let floors = index.get(key);
  if (floors) return floors;
  floors = [];
  floors.base = on?.elevation.base ?? BASE_FLOOR;
  for (const region of scene.regions) {
    if (on && !region.includedInLevel(on)) continue;
    const behaviors = region.behaviors.filter((b) => (b.type === BEHAVIOR_TYPE) && !b.disabled);
    if (!behaviors.length) continue;
    // § 2: the region's own top is the floor.
    const top = region.elevation.top;
    if (!Number.isFinite(top)) {
      warnNoTop(region);
      continue;
    }
    // § 2.2: a token below the bottom is under the region, not on it.
    const bottom = Number.isFinite(region.elevation.bottom) ? region.elevation.bottom : -Infinity;
    // § 2.1: any one behavior casting shadows makes the region a surface.
    const castShadows = behaviors.some((b) => b.system.castShadows);
    floors.push({ region, bottom, top, castShadows });
  }
  floors.sort((a, b) => b.top - a.top);
  index.set(key, floors);
  return floors;
}

/* -------------------------------------------- */
/*  Floor lookup (§ 4)                          */
/* -------------------------------------------- */

/** The highest floor at a point among regions whose bottom is at or below `elevation` (§ 2.2). */
function floorIn(floors, point, elevation = Infinity) {
  for (const { region, bottom, top } of floors) {
    if (bottom > elevation + T_EPSILON) continue;
    if (!region.bounds.contains(point.x, point.y)) continue;
    if (region.polygonTree.testPoint(point)) return top;
  }
  return floors.base ?? BASE_FLOOR;
}

/** The floor regions on a scene's level (the viewed one by default), highest top first (sight-over-walls' surfaces). */
export function floorRegions(scene = canvas?.scene, level) {
  if (!scene || !isEnabled()) return [];
  return floorsOf(scene, level);
}

/**
 * The floor elevation at a point on a scene. Given an elevation, only regions whose bottom is at or
 * below it count, so a point under a raised walkway answers the ground (§ 2.2).
 */
export function floorAt(point, scene = canvas?.scene, elevation = Infinity, level) {
  if (!scene) return BASE_FLOOR;
  if (!isEnabled()) return levelOf(scene, level)?.elevation.base ?? BASE_FLOOR;
  return floorIn(floorsOf(scene, level), point, elevation);
}

/* -------------------------------------------- */
/*  Low tiles (§ 10)                            */
/* -------------------------------------------- */

/** Set by solid-walls, so this file needs nothing from the tile features. */
let stepTiles = null;

/**
 * Say which tiles tokens may step onto: `provider()` returns the viewed scene's, each with
 * `{ elevation, bounds, polygons, contains(point) }`.
 */
export function registerStepTiles(provider) {
  stepTiles = provider;
}

/**
 * What a token can stand on in its scene on one level (its own by default): the floor regions, and
 * the low tiles in the same shape, highest top first. Tiles need their art, so only the viewed level
 * has any.
 */
function groundFor(doc, level = doc._source.level) {
  const scene = doc.parent;
  const ground = { doc, level, floors: floorsOf(scene, level), tiles: [] };
  if (!stepTiles || !tilesEnabled() || (scene !== canvas?.scene) || (canvas.level && (level !== canvas.level.id))) return ground;
  ground.tiles = stepTiles().map(({ elevation, bounds, polygons, contains }) => ({ top: elevation,
    region: { bounds, polygons, polygonTree: { testPoint: contains } } })).sort((a, b) => b.top - a.top);
  return ground;
}

/**
 * Where the token would stand at a point, coming from `elevation`: the floor there, or the highest
 * tile it can step onto from that floor or from where it is.
 * @returns {{floor: number, tile: boolean}}
 */
function standAt(ground, point, elevation) {
  const floor = floorIn(ground.floors, point, elevation);
  const reach = ground.tiles.length ? stepTopOf(ground.doc, Math.max(floor, elevation)) : floor;
  for (const { region, top } of ground.tiles) {
    if (top <= floor) break;
    if ((top <= reach) && region.polygonTree.testPoint(point)) return { floor: top, tile: true };
  }
  return { floor, tile: false };
}

/**
 * Is the token on the ground? Standing on what is under it, or still at the height of the floor
 * beneath a low tile it could step onto (one placed under it, or it under one).
 */
const isStanding = (ground, at, point, elevation) => (at.floor === elevation)
  || (at.tile && (floorIn(ground.floors, point, elevation) === elevation));

/* -------------------------------------------- */
/*  Floor along a path (§ 3)                    */
/* -------------------------------------------- */

const lerp = (a, b, t) => ({ x: a.x + ((b.x - a.x) * t), y: a.y + ((b.y - a.y) * t) });

// Core's elevation snap (`BaseToken#getSnappedPosition`).
const snapElevation = (elevation, grid) => Math.round(elevation / grid.distance) * grid.distance;

/** Interior parameters along a→b where it crosses a floor region's boundary, ascending. */
function crossings(a, b, floors) {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  const ts = [];
  for (const { region } of floors) {
    const r = region.bounds;
    if ((r.right < minX) || (r.x > maxX) || (r.bottom < minY) || (r.y > maxY)) continue;
    for (const polygon of region.polygons) {
      const p = polygon.points;
      const n = p.length;
      for (let i = 0; i < n; i += 2) {
        const c = { x: p[i], y: p[i + 1] };
        const d = { x: p[(i + 2) % n], y: p[(i + 3) % n] };
        const hit = foundry.utils.lineSegmentIntersection(a, b, c, d);
        if (hit && (hit.t0 > T_EPSILON) && (hit.t0 < 1 - T_EPSILON)) ts.push(hit.t0);
      }
    }
  }
  // Adjacent regions share an edge, which crosses twice at one t. Merged, or the zero-length gap
  // between the two is sampled on the boundary itself, inside neither region, as bare ground.
  ts.sort((x, y) => x - y);
  return ts.filter((t, i) => (i === 0) || (t - ts[i - 1] > T_EPSILON));
}

// The floor along a→b as runs, each starting at its t, for a token setting out at `elevation`.
// Sampled at interval midpoints, never on a boundary, so re-processing a path that already carries
// hops at its crossings is a no-op. Each interval is judged from the floor the token reached in the
// one before, so it climbs stairs onto a landing but walks on under one it started below (§ 2.2).
// Off a tile too tall to step down from, it keeps its height: no silent fall (§ 10).
function profile(a, b, ground, elevation) {
  const cuts = [0, ...crossings(a, b, [...ground.floors, ...ground.tiles]), 1];
  const runs = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const last = runs.at(-1);
    const at = standAt(ground, lerp(a, b, (cuts[i] + cuts[i + 1]) / 2), last?.floor ?? elevation);
    if (last?.tile && (last.floor > stepTopOf(ground.doc, at.floor))) continue;
    if (last?.floor === at.floor) last.tile = at.tile;
    else runs.push({ t: cuts[i], ...at });
  }
  return runs;
}

/**
 * Insert a zero-cost `displace` hop wherever a standing token's path crosses a floor change.
 * @returns {object[]|null} The edited waypoints, or null when nothing changed
 */
function followFloors(doc, waypoints, groundOf) {
  const s = doc._source;
  const grid = doc.parent.grid;
  let prev = { x: s.x, y: s.y, elevation: s.elevation, width: s.width, height: s.height, depth: s.depth,
    shape: s.shape, level: s.level, action: doc.movementAction };
  const out = [];
  let edited = false;
  for (const raw of waypoints) {
    const next = resolvedWaypoint(raw, prev);
    if (followStep(doc, { raw, prev, next, grid, groundOf }, out)) edited = true;
    prev = next;
  }
  return edited ? out : null;
}

/** A waypoint resolved the way core cleans waypoints: anything unset carries over from the previous one. */
function resolvedWaypoint(raw, prev) {
  return {
    x: raw.x ?? prev.x, y: raw.y ?? prev.y, elevation: raw.elevation ?? prev.elevation,
    width: raw.width ?? prev.width, height: raw.height ?? prev.height, depth: raw.depth ?? prev.depth,
    shape: raw.shape ?? prev.shape, level: raw.level ?? prev.level, action: raw.action ?? prev.action
  };
}

/** One waypoint of followFloors onto `out`, with any hops before it. Sets `next.elevation`; true if edited. */
function followStep(doc, { raw, prev, next, grid, groundOf }, out) {
  // A step onto another level is the user's (or core's level change), like an elevation change.
  if (next.level !== prev.level) {
    out.push(raw);
    return false;
  }
  const ground = groundOf(next.level);
  if (next.action === "displace") return displaceStep(doc, { raw, prev, next, floors: ground.floors }, out);

  // An elevation change is the user's, unless it is only core's snap of the current elevation to
  // the grid (keyboard moves start from the snapped position, so 2.5 arrives as 5). § 9.
  const snapOnly = raw.snapped && (next.elevation === snapElevation(prev.elevation, grid));
  if ((next.elevation !== prev.elevation) && !snapOnly) {
    out.push(raw);
    return false;
  }
  return walkStep(doc, { raw, prev, next, ground }, out);
}

/**
 * `displace` is core's own repositioning, and these hops. A relocation that lands inside a floor
 * region, below its top, is put on the top: core's Teleport Token clamps the arriving elevation into
 * the destination region, so 0 into a 12 to 15 stair arrives at 12 (§ 2.3). The hops are zero-length
 * and already on their floor. Regions only: a rider is carried by `displace`, and goes where its mount
 * does.
 */
function displaceStep(doc, { raw, prev, next, floors }, out) {
  if ((next.x !== prev.x) || (next.y !== prev.y)) {
    const floor = floorIn(floors, doc.getCenterPoint(next), next.elevation);
    if (floor > next.elevation) {
      next.elevation = floor;
      out.push({ ...raw, elevation: floor });
      return true;
    }
  }
  out.push(raw);
  return false;
}

/** A walk (or a teleporting action) from `prev` to `next`, on whatever floors it crosses. */
function walkStep(doc, { raw, prev, next, ground }, out) {
  const a = doc.getCenterPoint(prev);
  const b = doc.getCenterPoint(next);
  const teleport = !!CONFIG.Token.movement.actions[next.action]?.teleport;
  const runs = teleport
    ? [{ t: 0, ...standAt(ground, a, prev.elevation) }, { t: 1, ...standAt(ground, b, prev.elevation) }]
    : profile(a, b, ground, prev.elevation);

  // Only a token standing on the floor it is leaving follows the floor; a flyer keeps its height,
  // and keeps core's snap with it.
  if (!isStanding(ground, runs[0], a, prev.elevation)) {
    out.push(raw);
    return false;
  }

  const edited = !teleport && pushHops({ prev, next, runs }, out);
  const floor = runs.at(-1).floor;
  const changed = floor !== next.elevation;
  next.elevation = floor;
  // The action is set explicitly, or an unset one would inherit the hop's `displace`.
  out.push({ ...raw, elevation: floor, action: next.action });
  return edited || changed;
}

/** A hop at each floor change along a walk: up onto a low tile first, then one per later run. True if any. */
function pushHops({ prev, next, runs }, out) {
  let edited = false;
  let elevation = prev.elevation;
  // Under a low tile already: up onto it first.
  if (runs[0].floor !== elevation) {
    elevation = runs[0].floor;
    out.push({ x: prev.x, y: prev.y, elevation, action: "displace" });
    edited = true;
  }
  for (const run of runs.slice(1)) {
    const at = lerp(prev, next, run.t);
    const x = Math.round(at.x);
    const y = Math.round(at.y);
    out.push({ x, y, elevation, width: next.width, height: next.height, depth: next.depth,
      shape: next.shape, level: next.level, action: next.action });
    out.push({ x, y, elevation: run.floor, action: "displace" });
    elevation = run.floor;
    edited = true;
  }
  return edited;
}

/* -------------------------------------------- */
/*  The movement seam (§ 3)                     */
/* -------------------------------------------- */

/**
 * Fill each waypoint's unset fields from the previous one, as core's cleaning does, and undo core's
 * keyboard snap (2.5 arriving as 5) for a token standing on a floor. Done before the wall check,
 * which interpolates a collision point's elevation from these values. § 9.
 * @returns {{waypoints: object[], normalized: boolean}}
 */
function resolveWaypoints(doc, waypoints, groundOf) {
  const s = doc._source;
  const grid = doc.parent.grid;
  let prev = { x: s.x, y: s.y, elevation: s.elevation, width: s.width, height: s.height, depth: s.depth,
    shape: s.shape, level: s.level, action: doc.movementAction };
  let normalized = false;
  const out = waypoints.map((raw) => {
    const next = {
      ...raw,
      x: raw.x ?? prev.x, y: raw.y ?? prev.y, elevation: raw.elevation ?? prev.elevation,
      width: raw.width ?? prev.width, height: raw.height ?? prev.height, depth: raw.depth ?? prev.depth,
      shape: raw.shape ?? prev.shape, level: raw.level ?? prev.level, action: raw.action ?? prev.action
    };
    const snapOnly = raw.snapped && (next.level === prev.level) && (next.elevation !== prev.elevation)
      && (next.elevation === snapElevation(prev.elevation, grid));
    if (snapOnly) {
      const center = doc.getCenterPoint(prev);
      const ground = groundOf(prev.level);
      if (isStanding(ground, standAt(ground, center, prev.elevation), center, prev.elevation)) {
        next.elevation = prev.elevation;
        normalized = true;
      }
    }
    prev = next;
    return next;
  });
  return { waypoints: out, normalized };
}

/**
 * Where core's wall check will stop this path. Hops placed on the requested path can end up on the
 * wrong side of where the token actually stops: stepping toward a wall off a raised floor would drop
 * the token, then the wall push it back onto the floor at ground height.
 * @returns {object[]|null} The constrained path without its origin, or null if not constrained
 */
function constrained(doc, waypoints, constrainOptions) {
  if (!doc.rendered || constrainOptions?.ignoreWalls) return null;
  const s = doc._source;
  const origin = { x: s.x, y: s.y, elevation: s.elevation, width: s.width, height: s.height, depth: s.depth,
    shape: s.shape, level: s.level };
  // Cost is left to core: terrain costs do not move wall collisions.
  const [path, wasConstrained] = doc.object.constrainMovementPath([origin, ...waypoints],
    { ...constrainOptions, preview: false, ignoreCost: true });
  if (!wasConstrained) return null;
  path.shift();
  return path;
}

function applyFloors(doc, changed, options) {
  if (!isEnabled() || options.isUndo || options.isPaste) return;
  const scene = doc.parent;
  if (!scene) return;
  // What the token can stand on, per level the path is on.
  const grounds = new Map();
  const groundOf = (level) => {
    let ground = grounds.get(level);
    if (!ground) grounds.set(level, (ground = groundFor(doc, level)));
    return ground;
  };

  // Every interactive route arrives as waypoints, edited here before core reads and freezes them.
  // A plain position update (a macro, the API) gets the waypoint core would infer for it, so it
  // takes the same route and keeps its walls.
  const movement = options.movement?.[doc.id];
  let requested = movement?.waypoints;
  if (!requested?.length) {
    if (("elevation" in changed) || !foundry.documents.TokenDocument._isMovementUpdate(changed)) return;
    const s = doc._source;
    requested = [{
      x: changed.x ?? s.x, y: changed.y ?? s.y,
      width: changed.width ?? s.width, height: changed.height ?? s.height, depth: changed.depth ?? s.depth,
      shape: changed.shape ?? s.shape, level: changed.level ?? s.level,
      snapped: false, explicit: false, checkpoint: true
    }];
  }
  const levels = new Set([doc._source.level, ...requested.map((w) => w.level).filter(Boolean)]);
  if (![...levels].some((level) => groundOf(level).floors.length || groundOf(level).tiles.length)) return;

  const resolved = resolveWaypoints(doc, requested, groundOf);
  // Core also takes constrain options at the top level of the update options.
  const walked = constrained(doc, resolved.waypoints, movement?.constrainOptions ?? options.constrainOptions);
  // Stopped before taking a step: core will find the same, and there is nothing to follow.
  if (walked && !walked.length) return;

  const path = walked ?? resolved.waypoints;
  const edited = followFloors(doc, path, groundOf);
  // Nothing to change: leave the request as made, and core's own wall check reaches the same stop.
  if (!edited && !resolved.normalized) return;

  const result = edited ?? path;
  if (movement) movement.waypoints = result;
  else {
    options.movement ??= {};
    options.movement[doc.id] = { waypoints: result };
  }
}

function preUpdate(wrapped, changed, options, user) {
  try {
    applyFloors(this, changed, options);
  } catch (err) {
    // Fail open: the move goes ahead exactly as requested.
    console.error(`${MODULE_ID} | floor-height: could not follow the floor for "${this.name}".`, err);
  }
  return wrapped(changed, options, user);
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, SETTING_ENABLED, {
    name: "PF1CS.Settings.FloorHeight.Name",
    hint: "PF1CS.Settings.FloorHeight.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: (value) => {
      enabledCache = value;
      invalidate();
    },
  });

  game.settings.register(MODULE_ID, SETTING_TILES, {
    name: "PF1CS.Settings.StepOntoTiles.Name",
    hint: "PF1CS.Settings.StepOntoTiles.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: (value) => (tilesCache = value),
  });

  // § 2: the region's own elevation range is the solid; § 2.1: whether it casts shadows. Labels come
  // from lang/en.json.
  CONFIG.RegionBehavior.dataModels[BEHAVIOR_TYPE] = class FloorHeightRegionBehaviorType
    extends foundry.data.regionBehaviors.RegionBehaviorType {
    static defineSchema() {
      return {
        castShadows: new foundry.data.fields.BooleanField({
          initial: false,
          label: "PF1CS.FloorHeight.CastShadows.Label",
          hint: "PF1CS.FloorHeight.CastShadows.Hint",
        }),
      };
    }
  };
  CONFIG.RegionBehavior.typeIcons[BEHAVIOR_TYPE] = "fa-solid fa-stairs";

  // A level's base is the ground outside its floors.
  for (const hook of ["createRegion", "updateRegion", "deleteRegion",
    "createRegionBehavior", "updateRegionBehavior", "deleteRegionBehavior", "createLevel", "updateLevel", "deleteLevel"]) {
    Hooks.on(hook, invalidate);
  }
});

// At setup, after every module's init. The base class, so the edit lands immediately before core's
// own movement handling whatever subclass PF1 or another module installs.
Hooks.once("setup", () => {
  if (!game.modules.get("lib-wrapper")?.active) {
    console.error(`${MODULE_ID} | floor-height: libWrapper not active; tokens will not follow floors.`);
    return;
  }
  libWrapper.register(MODULE_ID, "foundry.documents.TokenDocument.prototype._preUpdate", preUpdate, "WRAPPER");
});

/** Console and API surface (pf1-cover-and-sight `api.floorHeight`). */
export const floorHeightApi = {
  /**
   * The floor elevation at a point, on the viewed scene unless one is given; for feet at `elevation` if
   * given; on `level` (a Level or its id), else the viewed level, else the scene's initial level.
   */
  floorAt: (point, scene, elevation, level) => floorAt(point, scene, elevation, level),
  /** The floor regions on a scene's level, highest first. */
  regions: (scene = canvas?.scene, level) => (scene ? floorsOf(scene, level).map(({ region, bottom, top, castShadows }) =>
    ({ id: region.id, name: region.name, bottom, top, castShadows })) : []),
  /** Where a token stands now, and how high it can step: for "why didn't it step up?". */
  explain(token) {
    const doc = token?.document ?? token;
    const ground = groundFor(doc);
    const center = doc.getCenterPoint(doc._source);
    const { elevation } = doc._source;
    const at = standAt(ground, center, elevation);
    return { elevation, ...at, standing: isStanding(ground, at, center, elevation), stepsUpTo: stepTopOf(doc, elevation),
      tilesHere: ground.tiles.filter((t) => t.region.polygonTree.testPoint(center)).map((t) => t.top) };
  },
  /** Bumped whenever floors may have changed; also announced on the hook below. */
  get generation() {
    return generation;
  },
  CHANGED_HOOK,
};
