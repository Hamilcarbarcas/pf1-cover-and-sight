// ===========================================================================
// Sight Over Walls – a 3D sightline past wall-height walls.
//
// wall-height flattens each observer's view to its eye height: a wall that
// spans the eye blocks outright, one that does not is ignored. A token raised
// past a wall's top sees over it, but an observer below that top never sees
// the raised token back. Tokens core hides get a second, center-only
// visibility pass in which a failed line-of-sight test is retried as one 3D
// ray; a token found that way is drawn above the fog with an outline.
//
// The reverse (§ 11): ground behind a wall lower than the eye, too close to
// the wall to be seen over it, is a wall umbra. pf1-lighting carves it out of
// the observer's view; a token standing in one is hidden unless its top
// clears the wall, and then shows outlined like any other.
//
// Roofs (§ 12): a Restricts Light tile is a horizontal surface. A sightline
// through one is blocked, a token under one is hidden from an observer above
// it. Every surface (§ 13.3), roof or floor, is a floor walls cast umbras onto,
// and one below the eye casts its own outline onto the lower ones. A token
// under a roof is never drawn outlined over roof art this client still draws.
// Door icons take the same point test in place of wall-height's (§ 12.17).
//
// See DESIGN-sight-over-walls.md. Section markers below point into it.
// ===========================================================================

import { askedAbout, seenOverWalls } from "./over-walls.mjs";
import { lineOfEffectOf } from "../cover/scene.mjs";
import { floorAt, floorGeneration, CHANGED_HOOK as FLOOR_CHANGED_HOOK } from "../floor-height/floor-height.mjs";
import {
  tileShape, listSurfaces, describePartition, drawSurfaces, clearSurfaces, surfaceStats,
  surfaces, surfaceGeneration, isSurfaceTile, partitionFor, cellAt, onViewedLevel,
} from "./surfaces.mjs";
import {
  revealsFor, checkOpened, clearRevealShapes, revealStats, explainReveals, drawRevealShapes, clearRevealShapeOverlay,
  warmRevealShapes,
} from "./reveals.mjs";
import { available as workerAvailable, submit as submitToWorker, forgetRings, workerStats } from "./umbra-worker-client.mjs";

import { MODULE_ID } from "../const.mjs";
import {
  WALL_HEIGHT_ID, edgeBounds, eyeHeight, eyeOf, ownerOf, sceneHeightsOn, wallBounds,
} from "../heights/heights.mjs";
const LIGHTING_ID = "pf1-lighting";
const SETTING_ENABLED = "sightOverWalls";
const SETTING_UMBRAS = "wallUmbras";
const SETTING_REVEALS = "revealTiles";
const SETTING_DEPTH = "umbraFullDepth";
const SETTING_SEE_HEIGHT = "umbraSeeHeight";
const SETTING_WORKER = "umbraWorker";
const REVEAL_PROVIDER_ID = `${MODULE_ID}.tileReveals`;
const UNEXPLORED_PROVIDER_ID = `${MODULE_ID}.roofsFromAbove`;
const PROVIDER_ID = `${MODULE_ID}.wallUmbras`;

// How far past a wall the floor beneath an umbra is sampled (§ 11.5): regions are drawn on wall
// boundaries, so just past the wall is on the intended side.
const FLOOR_SAMPLE_PX = 2;

// Ground outside every surface (surfaces.mjs' groundElevation): the viewed level's base. A token above
// it can stand over a lower cell.
const groundElevation = () => canvas.level?.elevation.base ?? 0;

// § 15: how long an observer's newest umbras wait for another step before everything is refreshed with them.

// § 15: a move longer than this, in grid squares, is a jump: its umbras are worked out before it shows.
const WORKER_MAX_STEP_SQUARES = 4;

// Warm amber: distinct from PF1's blue blindsight and core's tremor and invisibility tints.
const OUTLINE_COLOR = [1, 0.8, 0.35, 1];

/* -------------------------------------------- */
/*  State                                       */
/* -------------------------------------------- */

// isVisible runs for every token on every visibility refresh; game.settings.get
// is a linear scan, so the value is cached and refreshed from onChange.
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

let umbrasCache = null;

function umbrasEnabled() {
  if (umbrasCache === null) {
    try {
      umbrasCache = game.settings.get(MODULE_ID, SETTING_UMBRAS);
    } catch (_) {
      return false;
    }
  }
  return umbrasCache;
}

// § 13.4: tile reveals, a world switch of their own (one switch per failure mode).
let revealsCache = null;

// § 14.5: the clearance (ft) at which an umbra is fogged like ground behind a full wall; 0 is flat.
let depthCache = null;

function fullDepth() {
  if (depthCache === null) {
    try {
      depthCache = Number(game.settings.get(MODULE_ID, SETTING_DEPTH)) || 0;
    } catch (_) {
      return 0;
    }
  }
  return depthCache;
}

// § 17: ground counts as seen when the sightline reaches this height (ft) above it.
let seeHeightCache = null;

function seeHeight() {
  if (seeHeightCache === null) {
    try {
      seeHeightCache = Math.max(0, Number(game.settings.get(MODULE_ID, SETTING_SEE_HEIGHT)) || 0);
    } catch (_) {
      return 0;
    }
  }
  return seeHeightCache;
}

// § 15: a client switch, since the choice only affects this client's frame rate.
let workerCache = null;

function workerEnabled() {
  if (workerCache === null) {
    try {
      workerCache = game.settings.get(MODULE_ID, SETTING_WORKER);
    } catch (_) {
      return false;
    }
  }
  return workerCache;
}

function revealsEnabled() {
  if (revealsCache === null) {
    try {
      revealsCache = game.settings.get(MODULE_ID, SETTING_REVEALS);
    } catch (_) {
      return false;
    }
  }
  return revealsCache;
}

// Set once pf1-lighting has accepted the reveal provider (its §4.3.3).
let revealedApi = null;

// § 12.16: pf1-lighting's `unexplored` regions, where it has them.
let unexploredApi = null;

// Set once pf1-lighting has accepted the provider (§ 11.4: a hard dependency).
let withheldApi = null;

/** Wall umbras hide tokens only while pf1-lighting is carving their ground out of view. */
const umbrasActive = () => !!withheldApi && withheldApi.active() && umbrasEnabled() && isEnabled();

// The token under re-test during the second pass (§ 3). Outside it, the _testLOS
// wrapper only ever narrows core's answer (§ 11.4's first question).
let pending = null;

let outlineFilter = null;

function getOutlineFilter() {
  if (!outlineFilter) {
    outlineFilter = foundry.canvas.rendering.filters.OutlineOverlayFilter.create({
      outlineColor: OUTLINE_COLOR,
      knockout: false,
      wave: false,
    });
    outlineFilter.animated = false;
  }
  return outlineFilter;
}

/** The per-scene height switch (heights.mjs). */
const advancedVision = sceneHeightsOn;

/* -------------------------------------------- */
/*  Roofs (§ 12)                                */
/* -------------------------------------------- */

// Tile refreshes that move or reshape a roof.
const ROOF_REFRESH_FLAGS = ["refreshPosition", "refreshRotation", "refreshSize", "refreshMesh", "refreshElevation"];

/** @type {{tile: object, elevation: number, loops: PIXI.Polygon[], bounds: PIXI.Rectangle}[]|null} */
let roofCache = null;

/** § 12.1: Restricts Light, fully opaque, not hidden. Area Templates reads roofs the same way. */
export function isRoof(doc) {
  return !!doc.restrictions?.light && !doc.hidden && (doc.alpha >= 1) && Number.isFinite(doc.elevation);
}

/** Every roof on the viewed level, rebuilt lazily after any tile change (§ 12.9). */
function roofs() {
  if (roofCache) return roofCache;
  if (!canvas?.ready) return [];
  roofCache = [];
  for (const tile of canvas.tiles.placeables) {
    if (!isRoof(tile.document) || !onViewedLevel(tile.document)) continue;
    try {
      // Outer rings positive, holes opposite, so § 12.12's non-zero clip reads holes as holes.
      const shape = tileShape(tile);
      if (!shape) continue;
      roofCache.push({ tile, elevation: tile.document.elevation, loops: shape.loops, bounds: shape.bounds });
    } catch (err) {
      // Fail open: a tile that cannot be shaped is not a roof.
      console.error(`${MODULE_ID} | sight-over-walls: could not shape roof tile ${tile.id}.`, err);
    }
  }
  return roofCache;
}

// § 13.3: every surface is a plane for tokens, in the roof shape the
// rules below read. A region has no tile, so no art and no occlusion: only its outline.
let planeCache = null;
let planeGeneration = -1;

function surfacePlanes() {
  const generation = surfaceGeneration();
  if (planeCache && (planeGeneration === generation)) return planeCache;
  planeCache = surfaces().map((s) => ({
    tile: (s.kind === "tile") ? s.source : null, surface: s, elevation: s.elevation, loops: s.polygons, bounds: s.bounds,
  }));
  planeGeneration = generation;
  return planeCache;
}

/** The horizontal planes tokens are judged against: every surface (§ 13.3). */
const planes = surfacePlanes;

/** The roof's traced outline, as the fog geometry uses it: even-odd across loops, so holes count. */
function onRoof(roof, p) {
  if (!roof.bounds.contains(p.x, p.y)) return false;
  let inside = false;
  for (const loop of roof.loops) if (loop.contains(p.x, p.y)) inside = !inside;
  return inside;
}

/** The roof's opaque art, as tokens are judged against it (§ 12.2). */
function roofHolds(roof, p) {
  if (!roof.bounds.contains(p.x, p.y)) return false;
  return roof.tile?.mesh?.containsCanvasPoint(p) ?? onRoof(roof, p);
}

/**
 * § 12.11: whether this client draws the roof cut away at a point, as core's occlusion mask does.
 * Hover fade is left out: it is the pointer's, and nothing re-tests visibility when it changes.
 */
function roofOpenAt(roof, p) {
  const mesh = roof.tile?.mesh;
  if (!mesh) return false;
  // A union of mode bits: Fade and Vision, say, combine (`primary-occludable-object.mjs`).
  const M = CONST.OCCLUSION_MODES;
  const mode = mesh.occlusionMode;
  if (!mode) return false;
  const mask = canvas.masks.occlusion;
  const vision = !!(mode & M.VISION);
  const radial = !!(mode & M.RADIAL);
  const visionMode = vision && mask.vision;
  // Whole-tile fade: FADE, and VISION while no occluding token has vision. Read before its debounce.
  if (((mode & M.FADE) || (vision && !visionMode)) && mask.occluded.has(mesh)) return true;
  if (!radial && !visionMode) return false;

  // RADIAL and VISION are per pixel, from the tokens below the roof. Core draws a token without vision
  // into the vision channel as its radial circle.
  for (const token of occluders()) {
    if (occluderHeight(token) >= roof.elevation) continue;
    const sees = !!token.vision?.active;
    if (visionMode && sees && token.vision.los?.contains(p.x, p.y)) return true;
    if (!radial && !(visionMode && !sees)) continue;
    const radius = Math.max(token.externalRadius, token.getLightRadius(token.document.occludable.radius));
    if (Math.hypot(p.x - token.center.x, p.y - token.center.y) <= radius) return true;
  }
  return false;
}

// The tokens core last drew occlusion for, refreshed when it does.
let occluderCache = null;

const occluders = () => (occluderCache ??= canvas.tokens._getOccludableTokens());

/** § 12.11: a token standing under a roof's art that this client draws uncut there. */
function coveredByRoof(token) {
  const feet = token.document.elevation;
  const point = token.center;
  for (const roof of planes()) {
    // A region is solid ground with no art drawn over a token, so it never covers one here.
    if (!roof.tile || !(feet < roof.elevation) || !roofHolds(roof, point)) continue;
    if (!roofOpenAt(roof, point)) return roof;
  }
  return null;
}

/**
 * § 12.15: core decides which tiles a token occludes by its feet (`testOcclusion`, and the elevation
 * written into the occlusion mask), while this model sees from its eye. A token whose feet are below a
 * roof but whose eye is above it sees the roof's top, so the roof must not cut away along its view.
 * For the duration of core's occlusion pass, each occluding token's elevation reads as its eye.
 */
function withEyeElevations(fn) {
  if (!isEnabled() || !advancedVision(canvas.scene)) return fn();
  const raised = [];
  try {
    for (const token of canvas.tokens?._getOccludableTokens?.() ?? []) {
      const doc = token.document;
      const eye = eyeOf(token);
      if (!Number.isFinite(eye) || !(eye > doc.elevation)) continue;
      raised.push([doc, doc.elevation]);
      doc.elevation = eye;
    }
    return fn();
  } finally {
    for (const [doc, elevation] of raised) doc.elevation = elevation;
  }
}

/** A token's height for occlusion: its eye under this model (§ 12.15), its feet otherwise. */
const occluderHeight = (token) => {
  const eye = isEnabled() ? eyeOf(token) : undefined;
  return Number.isFinite(eye) ? Math.max(eye, token.document.elevation) : token.document.elevation;
};

// Per token under a roof: whether its roof was cut away there at the last occlusion update.
const lastOpen = new WeakMap();

// After core redraws occlusion, a token under a roof re-tests if its roof was cut away or restored
// there; core only re-tests visibility on vision changes. Only on a change: in core's Visible token
// occlusion mode a visibility refresh requests an occlusion refresh, which would otherwise loop.
function onOcclusionUpdate(wrapped, ...args) {
  const result = withEyeElevations(() => wrapped(...args));
  occluderCache = null;
  // § 15: core asks for both wrapped methods on every frame a token moves, and these needn't keep up.
  // The pass below always follows the last.
  const now = performance.now();
  if ((now - lastRecheck) >= RECHECK_MIN_MS) {
    lastRecheck = now;
    recheckRoofTokens();
    checkReveals();
  }
  // Fade modes, Vision with no occluder seeing, follow `occluded`, which core sets 50 ms later
  // through a debounce (`primary-occludable-object.mjs:179`). A second pass after it catches those.
  clearTimeout(recheckTimer);
  recheckTimer = setTimeout(() => {
    recheckRoofTokens();
    checkReveals();
  }, OCCLUDED_DEBOUNCE_MS + 10);
  return result;
}

// Core's debounce on a mesh's `occluded` flag.
const OCCLUDED_DEBOUNCE_MS = 50;
const RECHECK_MIN_MS = 100;
let recheckTimer = null;
let lastRecheck = -Infinity;

function recheckRoofTokens() {
  if (!isEnabled() || !canvas?.ready) return;
  const list = planes();
  if (!list.length) return;
  try {
    for (const token of canvas.tokens.placeables) {
      const feet = token.document.elevation;
      const point = token.center;
      const roof = list.find((r) => r.tile && (feet < r.elevation) && roofHolds(r, point));
      if (!roof) {
        lastOpen.delete(token);
        continue;
      }
      const open = roofOpenAt(roof, point);
      if (lastOpen.get(token) === open) continue;
      lastOpen.set(token, open);
      token.renderFlags.set({ refreshVisibility: true });
    }
  } catch (err) {
    console.error(`${MODULE_ID} | sight-over-walls: roof occlusion re-test failed.`, err);
  }
}

/**
 * The roofs that are surfaces for this observer (§ 12.7): all but one it stands under with its eye
 * through it, where wall-height's behavior is kept.
 */
function roofsFor(visionSource) {
  const all = planes();
  if (!all.length) return all;
  const feet = visionSource.object?.document?.elevation ?? 0;
  const eye = visionSource.object ? eyeOf(visionSource.object) : feet;
  const origin = visionSource.origin;
  return all.filter((r) => !((feet < r.elevation) && (r.elevation <= eye) && onRoof(r, origin)));
}

/**
 * Where the sightline from height z0 at a to height z1 at b passes through a roof's art, if it does.
 * `inclusiveEnd` counts b lying on the roof's plane as through it.
 */
function throughRoof(roof, a, b, z0, z1, inclusiveEnd = false) {
  const h = roof.elevation;
  const atEnd = inclusiveEnd && (h === z1);
  const between = (z0 < z1) ? ((h > z0) && ((h < z1) || atEnd)) : ((h < z0) && ((h > z1) || atEnd));
  if (!between || (z0 === z1)) return null;
  const t = (h - z0) / (z1 - z0);
  const p = { x: a.x + ((b.x - a.x) * t), y: a.y + ((b.y - a.y) * t) };
  return roofHolds(roof, p) ? p : null;
}

/**
 * § 12.5: the roof hiding where a token stands. Looking down, the point is under it; looking up, the
 * sightline to the token's feet passes through it (feet on the roof count).
 */
function roofOver(visionSource, point, feet) {
  const eye = eyeOf(visionSource.object);
  if (!Number.isFinite(eye) || !Number.isFinite(feet)) return null;
  for (const roof of roofsFor(visionSource)) {
    const h = roof.elevation;
    if ((feet < h) && (h < eye)) {
      if (roofHolds(roof, point)) return roof;
    } else if ((eye < h) && throughRoof(roof, visionSource.origin, point, eye, feet, true)) return roof;
  }
  return null;
}

function invalidateRoofs() {
  roofCache = null;
  bumpUmbras();
  if (canvas?.ready) canvas.perception.update({ refreshVision: true });
}

function onRefreshTile(tile, flags) {
  if (tile.isPreview) return;
  // Roofs, and every surface tile (the umbras and reveals read them).
  if (!isRoof(tile.document) && !isSurfaceTile(tile.document)) return;
  if (ROOF_REFRESH_FLAGS.some((f) => flags[f])) invalidateRoofs();
}

/* -------------------------------------------- */
/*  Sightline (§ 4)                             */
/* -------------------------------------------- */

// Core's ClockwiseSweepPolygon#_testEdgeInclusion, minus wall-height's height
// filter: every wall in the plane is a candidate, heights are judged per
// crossing instead. Mode 2 is the scene boundary, which never sits between
// two points inside the scene.
function includesEdge(edge, origin, edgeTypes, config) {
  const edgeType = edgeTypes[edge.type];
  if (edgeType?.mode !== 1) return false;
  if (edge.priority < edgeType.priority) return false;
  if (edge.sight === CONST.EDGE_SENSE_TYPES.NONE) return false;

  const side = edge.orientPoint(origin);
  if (!side) return false;

  const wdm = CONST.EDGE_DIRECTION_MODES;
  const mode = config.edgeDirectionMode ?? wdm.NORMAL;
  if (edge.direction && (mode !== wdm.BOTH) && ((mode === wdm.NORMAL) === (side === edge.direction))) return false;

  if (config.useThreshold && edge.applyThreshold("sight", origin, config.externalRadius ?? 0)) return false;
  return true;
}

// A sweep's resolved edge types. Core keeps them only in the protected `_edgeTypes` (v14 no longer
// writes them into `config`), so they are read there once per polygon and served with its config.
const sweepConfigs = new WeakMap();

/** A sight polygon's config with its resolved `edgeTypes`, or null without one. */
export function sweepConfig(los) {
  if (!los?.config || !los._edgeTypes) return null;
  let entry = sweepConfigs.get(los);
  if (!entry || (entry.edgeTypes !== los._edgeTypes) || (entry.base !== los.config)) {
    entry = { base: los.config, edgeTypes: los._edgeTypes, config: { ...los.config, edgeTypes: los._edgeTypes } };
    sweepConfigs.set(los, entry);
  }
  return entry.config;
}

/** The edges a sight polygon was computed against: its level's, else the viewed level's. */
const edgesOf = (los) => los?.level?.edges ?? canvas.edges;

/**
 * Every sight-restricting edge and roof the observer-to-point segment crosses,
 * with the sightline's height at the crossing. Null when the observer's polygon
 * config is unavailable, which callers treat as blocked.
 */
function traceSightline(visionSource, point, eye, top) {
  const origin = visionSource.origin;
  const config = sweepConfig(visionSource.los);
  if (!config) return null;

  const rect = new PIXI.Rectangle(
    Math.min(origin.x, point.x),
    Math.min(origin.y, point.y),
    Math.abs(point.x - origin.x),
    Math.abs(point.y - origin.y)
  ).pad(1);

  const crossings = [];
  for (const edge of edgesOf(visionSource.los).getEdges(rect, { includeOuterBounds: false })) {
    if (!includesEdge(edge, origin, config.edgeTypes, config)) continue;
    const hit = foundry.utils.lineSegmentIntersection(origin, point, edge.a, edge.b);
    if (!hit || hit.t0 <= 0) continue;

    const z = eye + hit.t0 * (top - eye);
    const bounds = edgeBounds(edge);
    crossings.push({
      edge,
      x: hit.x,
      y: hit.y,
      z,
      bottom: bounds.bottom,
      top: bounds.top,
      blocks: z >= bounds.bottom && z <= bounds.top,
      limited: edge.isLimited("sight"),
    });
  }

  // § 12.4: a roof is a surface; passing through its plane over its art blocks.
  for (const roof of roofsFor(visionSource)) {
    if (!roof.bounds.intersects(rect)) continue;
    const p = throughRoof(roof, origin, point, eye, top);
    if (!p) continue;
    const h = roof.elevation;
    crossings.push({ edge: null, roof, x: p.x, y: p.y, z: h, bottom: h, top: h, blocks: true, limited: false });
  }
  return crossings;
}

// Core's limited-wall rule, applied to the crossings the sightline actually
// hits: one limited wall is seen past, a second blocks. Joints of two walls
// count once, as core keys collisions by point.
function sightlineClears(crossings) {
  if (!crossings) return false;
  const limited = new Set();
  for (const c of crossings) {
    if (!c.blocks) continue;
    if (!c.limited) return false;
    limited.add(`${Math.round(c.x)},${Math.round(c.y)}`);
  }
  return limited.size < 2;
}

/* -------------------------------------------- */
/*  Landing spots (§ 16)                        */
/* -------------------------------------------- */

// What traceSightline reads off a vision source, for a token that may not have one: an uncomputed sight
// polygon from its eye, on its own level.
function sightlineSource(token) {
  const doc = token.document;
  const origin = { x: token.center.x, y: token.center.y, elevation: eyeOf(token) };
  const polygon = new CONFIG.Canvas.polygonBackends.sight();
  polygon.initialize(origin, {
    type: "sight",
    level: doc.parent?.levels?.get(doc.level) ?? canvas.level,
    source: { object: token, elevation: origin.elevation },
    useThreshold: true,
    externalRadius: token.externalRadius,
  });
  return { object: token, origin: polygon.origin, los: polygon };
}

// § 16.1: the highest roof below the eye at the point, else the floor, and any roofs above the eye. A
// roof's top can only be seen from above, and one the token stands under with its eye through it is
// not a surface for it (§ 12.7).
function landingCandidates(source, point, eye) {
  const feet = source.object.document.elevation;
  const floor = floorAt(point);
  let elevation = floor;
  const above = [];
  for (const roof of roofs()) {
    const h = roof.elevation;
    if ((h <= floor) || !roofHolds(roof, point)) continue;
    if ((feet < h) && (h <= eye) && onRoof(roof, source.origin)) continue;
    if (h >= eye) above.push(h);
    else if (h > elevation) elevation = h;
  }
  return { elevation, above: above.sort((a, b) => a - b) };
}

// § 16.2: how tall an actor's token will stand, from its prototype token, before it is on the scene.
const actorTokenHeight = (actor) => eyeHeight(actor.prototypeToken);

/**
 * Where something set down at a point lands for this token, and whether the token can see that spot,
 * or the top of the space an actor would fill there. Null when heights don't apply here, which callers
 * treat as no answer.
 * @param {Token} token
 * @param {{x: number, y: number}} point
 * @param {object} [options]
 * @param {Actor} [options.actor]  What is being set down; without one, only the ground is tested.
 * @returns {{elevation: number, clear: boolean}|null}
 */
function landing(token, point, { actor } = {}) {
  if (!token || !isEnabled() || !advancedVision(canvas.scene)) return null;
  const eye = eyeOf(token);
  if (!Number.isFinite(eye)) return null;
  try {
    const source = sightlineSource(token);
    const { elevation, above } = landingCandidates(source, point, eye);
    const clears = (top) => sightlineClears(traceSightline(source, point, eye, top));
    const height = actor ? actorTokenHeight(actor) : 0;
    // § 17: the ground counts as seen at the see height above it, as umbras draw it.
    if (clears(elevation + seeHeight()) ||((height > 0) && clears(elevation + height))) return { elevation, clear: true };

    // § 16.3: the near edge of a roof overhead. Only the top counts: a line to the roof's own surface
    // arrives from beneath it, and only a roof's plane above the end of a line stops it.
    if (height > 0) {
      const edge = above.find((h) => clears(h + height));
      if (edge !== undefined) return { elevation: edge, clear: true };
    }
    return { elevation, clear: false };
  } catch (err) {
    console.error(`${MODULE_ID} | sight-over-walls: landing test failed.`, err);
    return null;
  }
}

/* -------------------------------------------- */
/*  Wall umbras (§ 11)                          */
/* -------------------------------------------- */

// Bumped when anything other than an observer's `los` changes the umbras: floors, roofs, the setting.
let umbraGeneration = 0;

/** @type {WeakMap<object, {los: object, generation: number, floors: number, umbras: object[]}>} */
const umbraCache = new WeakMap();

const umbraStats = { syncWhy: {}, builds: 0, deferred: 0, applied: 0, reused: 0, hits: 0, rejected: 0, underRoof: 0, roofCovered: 0, doorRejected: 0, clipped: 0, lastBuild: null };

function bumpUmbras() {
  umbraGeneration++;
  withheldApi?.invalidate();
  // Reveals depend on the same inputs (surfaces, walls, settings) and are cached on `los` too.
  revealedApi?.invalidate();
  // So do roofs seen from above (§ 12.16): a roof edit lands here through invalidateRoofs.
  unexploredApi?.invalidate();
}

/**
 * pf1-lighting's `unexplored` provider (§ 12.16): every roof below the observer's eye. Seen from
 * above, the roof is what shows; the room under it is not, but fog's exploration is planar and would
 * record it. A roof here also needs an occlusion mode: building art drawn as Restricts Light tiles at
 * ground level is under every eye, and kept every room unexplored. Counted whether or not the roof
 * is faded or hovered at the moment.
 */
function provideUnexplored(visionSource) {
  if (!isEnabled() || !advancedVision(canvas.scene)) return null;
  const eye = eyeOf(visionSource.object);
  if (!Number.isFinite(eye)) return null;
  const out = [];
  for (const roof of roofs()) {
    if (!(roof.elevation < eye) || !roof.tile.document.occlusion.modes.size) continue;
    out.push(...roof.loops);
  }
  return out;
}

/** pf1-lighting's `revealed` provider (§ 13.4, § 13.13): fail-open per its registry. */
function provideReveals(visionSource) {
  if (!isEnabled() || !advancedVision(canvas.scene)) return null;
  const tiles = revealsEnabled() ? revealsFor(visionSource, { includesEdge, edgeBounds, sweepConfig }) : null;
  const tokens = umbrasEnabled() ? tokensOverUmbras(visionSource) : null;
  if (!tokens?.length) return tiles;
  return tiles?.length ? [...tiles, ...tokens] : tokens;
}

// A tile opening or closing (occlusion, hover) changes reveals without changing any `los`.
const checkReveals = () => {
  if (revealedApi && revealsEnabled()) checkOpened(() => revealedApi.invalidate());
};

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
  // A wall reaching the eye is in wall-height's flat sweep already; one above it is overhead.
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
function clipperOp(clipType, subject, clip) {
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
  const right = bounds.x + bounds.width;
  const bottomEdge = bounds.y + bounds.height;
  const tBands = performance.now();
  const cells = partitionFor(eye);
  const heights = [...new Set(cells.map((c) => c.elevation))];
  // § 17: each cell is tested at this height above it. Cells stay keyed by their own elevation.
  const lift = seeHeight();

  // Height -> what lands on cells of that height, and which cells it reaches.
  const groups = new Map();
  const land = (height, polygons) => {
    const box = polygons[0].getBounds();
    for (const p of polygons.slice(1)) box.enlarge(p.getBounds());
    const reached = cells.filter((c) => (c.elevation === height) && c.bounds.some((b) => b.intersects(box)));
    if (!reached.length) return false;
    let group = groups.get(height);
    if (!group) groups.set(height, group = { subject: [], cells: new Set() });
    group.subject.push(...polygons);
    for (const cell of reached) group.cells.add(cell);
    return true;
  };

  const umbras = [];
  const whole = [];
  // § 14.5: every band that lands or passes whole, for the depth mesh: walls as {a, b, k1, k2, top,
  // floor, height}, planes as {surface, k, top, floor, height}. `height` is the cell's own elevation,
  // `floor` the plane it was tested at (§ 17). Built here because the merge below discards them.
  const shaded = [];
  let candidates = 0;
  let straddled = 0;

  // § 12.7: a surface the observer stands under with its eye through it is no surface for it. Where
  // the cell past a wall is one, look again from just under it, at whatever lies beneath.
  const feet = visionSource.object?.document?.elevation ?? 0;
  const skipped = (surface) => !!surface && (feet < surface.elevation) && surface.contains(origin);
  const cellFor = (point) => {
    let cell = cellAt(point, eye);
    while (cell && skipped(cell.surface)) cell = cellAt(point, cell.elevation);
    return cell;
  };

  // Walls, joined as § 12.14 does, with the floor taken from the cell past each.
  const segments = [];
  for (const { edge, bottom, top } of bandWalls()) {
    const box = edge.bounds;
    if ((box.x > right) || (box.y > bottomEdge) || ((box.x + box.width) < bounds.x) || ((box.y + box.height) < bounds.y)) continue;
    if (!includesEdge(edge, origin, config.edgeTypes, config)) continue;
    candidates++;
    if (!(top < eye) || !(bottom < eye)) continue;
    const sample = sampleBeyond(edge.a, edge.b, origin);
    const cell = cellFor(sample);
    // Off the scene: nothing there to hide.
    if (!cell) continue;
    segments.push({ edge, a: edge.a, b: edge.b, bottom, top, floor: cell.elevation, cell });
  }
  for (const s of joinCollinear(segments)) {
    const scale = maxScale(s.a, s.b);

    // § 13.3.2: the cell past the wall is a surface at least as high as the wall (a back wall under its
    // roof's eave, a wall on a stage). Nothing lands there, but the wall still hides lower cells its band
    // reaches beyond that surface: the ground past the eave. Heights whose band stays inside the cell
    // land nowhere, and are skipped without Clipper. A wall no taller than the see height above its
    // cell (§ 17) is the same case.
    if (!(s.top > s.floor + lift)) {
      let cast = false;
      for (const height of heights) {
        if (!(height < s.top)) continue;
        const band = umbraOf(s.a, s.b, s.bottom, s.top, origin, eye, scale, height + lift);
        if (!band || !leavesCell(band.probe, s.cell)) continue;
        if (!land(height, [band.polygon])) continue;
        shaded.push({ a: s.a, b: s.b, k1: band.k1, k2: band.k2, top: s.top, floor: band.floor, height });
        if (!cast) {
          cast = true;
          umbras.push({ edge: s.edge, surface: null, top: s.top, joined: s.joined, under: true, ...band });
        }
      }
      if (cast) straddled++;
      continue;
    }

    const umbra = umbraOf(s.a, s.b, s.bottom, s.top, origin, eye, scale, s.floor + lift);
    if (!umbra) continue;
    umbras.push({ edge: s.edge, surface: null, top: s.top, joined: s.joined, ...umbra });
    if (!leavesCell(umbra.probe, s.cell)) {
      whole.push(umbra.polygon);
      shaded.push({ a: s.a, b: s.b, k1: umbra.k1, k2: umbra.k2, top: s.top, floor: umbra.floor,
        height: s.floor });
      continue;
    }
    straddled++;
    for (const height of heights) {
      if (!(height < s.top)) continue;
      const band = (height === s.floor) ? umbra : umbraOf(s.a, s.b, s.bottom, s.top, origin, eye, scale, height + lift);
      if (band && land(height, [band.polygon])) {
        shaded.push({ a: s.a, b: s.b, k1: band.k1, k2: band.k2, top: s.top, floor: band.floor, height });
      }
    }
  }

  // Surfaces below the eye cast their own outline on every lower cell (§ 13.3, planes). One the
  // observer stands under with its eye through it is skipped, as roofsFor skips it (§ 12.7).
  let planesCast = 0;
  for (const surface of surfaces()) {
    if (!(surface.elevation < eye)) break;
    if (skipped(surface)) continue;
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
      if (land(height, projected)) {
        planesCast++;
        shaded.push({ surface, k, top: surface.elevation, floor: plane, height });
        umbras.push({ edge: null, surface, top: surface.elevation, floor: plane, k1: 1, k2: k,
          polygon: projected[0] });
      }
    }
  }

  // Rings wholly outside the view can't change the carve inside it, and nothing reads it elsewhere.
  const landed = [...groups.values()].map(({ subject, cells: reached }) => ({
    subject,
    clip: [...reached].flatMap((cell) => cell.polygons.filter((_, i) => cell.bounds[i].intersects(bounds))),
  }));
  // § 14.5: a skipped surface's umbras lie on what is beneath it, so it is no floor here. The partition's
  // own array when nothing is skipped, which is what clearedAbove caches on.
  const floors = cells.some((c) => skipped(c.surface)) ? cells.filter((c) => !skipped(c.surface)) : cells;
  return {
    umbras, whole, groups: landed, shaded, floors, bandsMs: performance.now() - tBands,
    report: { candidates, cells: cells.length, umbras: umbras.length, straddled, planes: planesCast, groups: groups.size },
  };
}

/** Clipper winds every outer ring alike; match umbraOf's positive, keeping holes opposite. */
function normalizedCarve(polygons) {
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

/** § 15: observers whose newest umbras have arrived and await a refresh. */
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
  withheldApi?.invalidate();
  // Tokens over umbras read the carve (§ 13.13); with none raised, reveals haven't changed.
  if (tokenSignatures.size) revealedApi?.invalidate();
}

/** § 15: pf1-lighting holds a moving observer's visuals for this, so they change together. */
const umbrasPending = (visionSource) => !!umbraCache.get(visionSource)?.set.merging;

const sameBox = (a, b) => (a.x === b.x) && (a.y === b.y) && (a.width === b.width) && (a.height === b.height);

/** § 15: any wall or door changing rules out reusing an observer's umbras where it stands. */
let wallGeneration = 0;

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
const umbrasFor = (visionSource) => umbraSetFor(visionSource).umbras;

/**
 * One observer's bands and their merged carve. Cached on its `los` (replaced whenever it moves, its
 * elevation changes, or a wall or door changes), the floor generation, and this module's own (§ 11.5).
 * @returns {{umbras: object[], carve: PIXI.Polygon[], carveBounds: PIXI.Rectangle[]}}
 */
function umbraSetFor(visionSource) {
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
  const set = { umbras, carve, carveBounds: defer ? hit.set.carveBounds : carve.map((p) => p.getBounds()), shaded,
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
/** Partition cells -> height -> the rings of every cell at or above it. */
const clearedCache = new WeakMap();

/**
 * § 14.5: what a height's depth mesh starts clean on: every cell at or above it, each wound alike. The
 * same array for the same partition, so pf1-lighting keeps what it built from one while an observer moves.
 */
function clearedAbove(cells, height) {
  let byHeight = clearedCache.get(cells);
  if (!byHeight) clearedCache.set(cells, byHeight = new Map());
  let rings = byHeight.get(height);
  if (!rings) byHeight.set(height, rings = cells.filter((c) => c.elevation >= height).flatMap(({ polygons }) => {
    const largest = polygons.reduce((m, p) => ((Math.abs(p.signedArea()) > Math.abs(m.signedArea())) ? p : m));
    if (largest.signedArea() > 0) return polygons;
    // Copies: a region's rings are core's own.
    return polygons.map((p) => {
      const copy = p.clone();
      copy.reverseOrientation();
      return copy;
    });
  }));
  return rings;
}

/**
 * § 14.5: one observer's umbras as depth meshes for pf1-lighting (its §4.3.5): every band's corners
 * carry the height the hidden part reaches there, over the full-depth setting. Behind one straight edge
 * at constant height that height is affine across the band (constant along lines parallel to the edge,
 * falling linearly with the scale `t` about the observer), so interpolating corner values is exact:
 * `h(t) = eye − (eye − top)·t − floor`. A plane casts its footprint at its full height and one band per
 * outline edge, which together are its projection. Cached on the umbra set, so on `los`.
 *
 * One mesh per floor height, lowest first. A band made for a floor also crosses higher floors, where its
 * depth is too great, so each mesh after the first clears every cell at or above its height before it
 * draws. It may cross lower floors too: there it is the shallower, and the deepest wins.
 * @returns {{points: Float32Array, depths: Float32Array, indices: Uint16Array|Uint32Array,
 *   clear?: PIXI.Polygon[]}[]|null}
 */
function depthMeshFor(set) {
  if (set.depth !== undefined) return set.depth;
  const full = fullDepth();
  if (!(full > 0) || !set.shaded?.length) return (set.depth = null);

  const byHeight = new Map();
  for (const band of set.shaded) {
    const bands = byHeight.get(band.height);
    if (bands) bands.push(band);
    else byHeight.set(band.height, [band]);
  }
  const heights = [...byHeight.keys()].sort((a, b) => a - b);
  return (set.depth = heights.map((height, i) => {
    const mesh = depthMeshOf(set, byHeight.get(height), full);
    if (i) mesh.clear = clearedAbove(set.floors, height);
    return mesh;
  }));
}

/** The depth mesh of some of a set's bands. */
function depthMeshOf({ eye, origin }, bands, full) {
  const points = [];
  const depths = [];
  const indices = [];
  const at = (p, t) => [origin.x + ((p.x - origin.x) * t), origin.y + ((p.y - origin.y) * t)];
  const depthAt = (t, top, floor) => (eye - ((eye - top) * t) - floor) / full;
  const quad = (a, b, t1, t2, top, floor) => {
    const base = points.length / 2;
    const d1 = depthAt(t1, top, floor);
    const d2 = depthAt(t2, top, floor);
    points.push(...at(a, t1), ...at(b, t1), ...at(b, t2), ...at(a, t2));
    depths.push(d1, d1, d2, d2);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  for (const band of bands) {
    if (!band.surface) {
      quad(band.a, band.b, band.k1, band.k2, band.top, band.floor);
      continue;
    }
    const footDepth = (band.top - band.floor) / full;
    for (const polygon of band.surface.polygons) {
      const p = polygon.points;
      const base = points.length / 2;
      const triangles = PIXI.utils.earcut(p);
      for (let i = 0; i < p.length; i += 2) {
        points.push(p[i], p[i + 1]);
        depths.push(footDepth);
      }
      for (const index of triangles) indices.push(base + index);
      for (let i = 0; i < p.length; i += 2) {
        const a = { x: p[i], y: p[i + 1] };
        const b = { x: p[(i + 2) % p.length], y: p[(i + 3) % p.length] };
        quad(a, b, 1, band.k, band.top, band.floor);
      }
    }
  }

  const vertexCount = points.length / 2;
  return {
    points: new Float32Array(points),
    depths: new Float32Array(depths),
    indices: (vertexCount > 65535) ? new Uint32Array(indices) : new Uint16Array(indices),
  };
}

/** pf1-lighting's depth provider (§ 14.5), beside the carve; fail-open like it. */
function provideUmbraDepth(visionSource) {
  if (!umbrasEnabled() || !isEnabled()) return null;
  if (!advancedVision(canvas.scene)) return null;
  return depthMeshFor(umbraSetFor(visionSource));
}

/** pf1-lighting's provider (its §4.3.2): the merged rings, fail-open on any fault. */
function provideUmbras(visionSource) {
  if (!umbrasEnabled() || !isEnabled()) return null;
  if (!advancedVision(canvas.scene)) return null;
  return umbraSetFor(visionSource).carve;
}

/**
 * The band whose umbra a point lies in for this observer, if any. Membership is the merged carve,
 * even-odd across its rings (Clipper's output does not overlap); the band is found afterward, for
 * diagnostics, as the first one containing the point.
 */
function umbraAt(visionSource, point) {
  const set = umbraSetFor(visionSource);
  if (!inCarve(set, point)) return null;
  return set.umbras.find((u) => u.polygon.contains(point.x, point.y)) ?? { edge: null, surface: null };
}

/** The membership half of {@link umbraAt}, for hot paths: finding the band costs more than the answer. */
function inCarve({ carve, carveBounds }, point) {
  let inside = false;
  for (let i = 0; i < carve.length; i++) {
    if (carveBounds[i].contains(point.x, point.y) && carve[i].contains(point.x, point.y)) inside = !inside;
  }
  return inside;
}

/* -------------------------------------------- */
/*  Tokens over umbras (§ 13.13)                */
/* -------------------------------------------- */

// Per raised token: where it stood and whether it showed when reveals were last re-collected for it.
const tokenSignatures = new Map();

const tokenSignature = (token) => {
  const b = token.bounds;
  return `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)},${Math.round(b.height)},`
    + `${token.document.elevation},${token.visible},${token.document.texture.src}`;
};

/**
 * § 13.13: an umbra is a hole in the vision mask, and core fogs everything in the primary group over
 * a hole, tokens included. A visible token whose art overhangs cells lower than its feet (a token on
 * a crate, over the crate's own shadow) gets its art silhouette back as a reveal, clipped to those
 * lower cells. An umbra on the token's own level still covers it, as on the ground.
 */
// Per raised token, its art over lower cells. Nothing here depends on where the observer stands.
const overhangs = new WeakMap();

function overhangOf(token, cells) {
  const signature = `${tokenSignature(token)},${token.document.rotation}`;
  const known = overhangs.get(token);
  if (known && (known.cells === cells) && (known.signature === signature)) return known.polygons;

  const scalingFactor = CONST.CLIPPER_SCALING_FACTOR;
  const toPath = (p) => p.toClipperPoints({ scalingFactor });
  const box = token.bounds;
  const feet = token.document.elevation;
  const lowerRings = cells.filter((c) => c.elevation < feet)
    .flatMap((c) => c.polygons.filter((_, i) => c.bounds[i].intersects(box)));
  const shape = lowerRings.length ? tileShape(token) : null;
  const polygons = shape
    ? clipperOp(ClipperLib.ClipType.ctIntersection, shape.loops.map(toPath), lowerRings.map(toPath))
      .map((path) => PIXI.Polygon.fromClipperPoints(path, { scalingFactor }))
      .filter((p) => Math.abs(p.signedArea()) >= 1)
    : [];
  overhangs.set(token, { cells, signature, polygons });
  return polygons;
}

function tokensOverUmbras(visionSource) {
  const eye = eyeOf(visionSource.object);
  const los = visionSource.los;
  if (!Number.isFinite(eye) || !los) return null;
  const { carve, carveBounds } = umbraSetFor(visionSource);
  if (!carve.length) return null;

  let cells = null;
  const out = [];
  for (const token of canvas.tokens.placeables) {
    if (token.isPreview) continue;
    const feet = token.document.elevation;
    if (!token.visible || !token.mesh?.visible || !(feet > groundElevation())) continue;
    const box = token.bounds;
    if (!carveBounds.some((r) => r.intersects(box))) continue;
    // Seen by this observer in its own right, not only through a detection mode's copy above the fog.
    const center = token.center;
    if ((token !== visionSource.object) && (!los.contains(center.x, center.y) || inCarve(umbraSetFor(visionSource), center))) continue;

    cells ??= partitionFor(eye);
    out.push(...overhangOf(token, cells));
  }
  // Clipper winds every outer ring alike; pf1-lighting unions reveals under non-zero fill, so positive.
  const largest = out.reduce((m, p) => ((Math.abs(p.signedArea()) > Math.abs(m?.signedArea() ?? 0)) ? p : m), null);
  if (largest && (largest.signedArea() < 0)) for (const p of out) p.reverseOrientation();
  return out;
}

// A token moving, or turning visible, changes no observer's `los`, so reveals are re-collected here
// once its animation settles. Only on a change from the recorded state: the perception update this
// asks for refreshes every token's visibility, which lands back here.
const recheckTokenReveals = foundry.utils.debounce(() => {
  if (!revealedApi || !canvas?.ready) return;
  let changed = false;
  const present = new Set();
  for (const token of canvas.tokens.placeables) {
    if (token.isPreview) continue;
    const raised = token.document.elevation > groundElevation();
    if (!raised && !tokenSignatures.has(token.id)) continue;
    present.add(token.id);
    const signature = tokenSignature(token);
    if (tokenSignatures.get(token.id) === signature) continue;
    changed = true;
    if (raised) tokenSignatures.set(token.id, signature);
    else tokenSignatures.delete(token.id);
  }
  // Deleted tokens, and tokens of a scene left behind.
  for (const id of tokenSignatures.keys()) {
    if (present.has(id)) continue;
    tokenSignatures.delete(id);
    changed = true;
  }
  if (changed) revealedApi.invalidate();
}, 50);

function onRefreshToken(token, flags) {
  if (token.isPreview || !umbrasEnabled() || !isEnabled()) return;
  // What the recheck looks at. Every token refreshes on every vision step, so a debounce per token adds up.
  if (!(token.document.elevation > groundElevation()) && !tokenSignatures.has(token.id)) return;
  if (flags.refreshPosition || flags.refreshVisibility || flags.refreshMesh || flags.refreshElevation) {
    recheckTokenReveals();
  }
}

/* -------------------------------------------- */
/*  Wrappers (§ 3)                              */
/* -------------------------------------------- */

/** § 12.17: a door icon is judged where the door stands: its bottom, the ground when it has none. */
function doorFeet(doorControl) {
  const { bottom } = wallBounds(doorControl.wall);
  return Number.isFinite(bottom) ? bottom : 0;
}

/** § 10.25: what a visibility question from outside asks here, where it can be answered; else null. */
function questionAbout(target, point) {
  const mode = askedAbout(target, point);
  if (!mode || (canvas.level && (target.document.level !== canvas.level.id))) return null;
  // Over walls: only where the outline pass runs. Past cover: always, since cover walls drop out.
  return (mode === "pastCover") || (isEnabled() && advancedVision(canvas.scene)) ? mode : null;
}

function testLOS(wrapped, visionSource, mode, target, test) {
  const result = wrapped(visionSource, mode, target, test);
  const isDoor = target instanceof foundry.canvas.containers.DoorControl;
  if (!isDoor && !(target instanceof foundry.canvas.placeables.Token)) return result;
  const question = isDoor ? null : questionAbout(target, test.point);
  const second = (target === pending) || !!question;
  // Core's own pass, where core says no: never widened outside the second pass.
  if (!result && !second) return result;

  // Sight modes that walls constrain; others never consult the flat polygon.
  if (!this.walls || this.type !== foundry.canvas.perception.DetectionMode.DETECTION_TYPES.SIGHT) return result;
  if (visionSource.constructor.sourceType !== "sight" || visionSource.blinded?.darkness) return result;
  if (!this._testAngle(visionSource, mode, target, test)) return result;

  // § 11.4: a point in this observer's wall umbra stands on fogged ground, so it is not seen there.
  // § 12.5: nor is a point a roof hides; the roof is drawn over it, so this needs no carve.
  let inUmbra = false;
  let underRoof = false;
  try {
    if (umbrasActive()) inUmbra = inCarve(umbraSetFor(visionSource), test.point);
    if (isEnabled() && advancedVision(canvas.scene)) {
      underRoof = !!roofOver(visionSource, test.point, isDoor ? doorFeet(target) : target.document.elevation);
    }
  } catch (err) {
    // Fail open: core's answer stands.
    console.error(`${MODULE_ID} | sight-over-walls: wall umbra or roof test failed.`, err);
  }

  if (isDoor) {
    if (inUmbra || underRoof) umbraStats.doorRejected++;
    return result && !inUmbra && !underRoof;
  }
  if (!second) {
    if (inUmbra) umbraStats.rejected++;
    if (underRoof) umbraStats.underRoof++;
    return result && !inUmbra && !underRoof;
  }
  if (result && !inUmbra && !underRoof) return true;

  // The second pass: blocked by a tall wall, in a wall umbra, or under a roof. Can its top be seen?
  const eye = eyeOf(visionSource.object);
  // A question's point carries the feet there, which on a path may not be where the token stands now.
  const top = question ? test.point.elevation + eyeHeight(target) : eyeOf(target);
  if (!Number.isFinite(eye) || !Number.isFinite(top)) return false;

  let crossings = traceSightline(visionSource, test.point, eye, top);
  if (question === "pastCover") {
    crossings = crossings?.filter((c) => !c.edge || lineOfEffectOf(c.edge, visionSource.origin) === "none") ?? null;
  }
  return sightlineClears(crossings);
}

// Core's pass runs untouched. Only a token it hides gets the second pass, so
// any success there came through the sightline and earns the outline.
function isVisible(wrapped) {
  const visible = wrapped();
  if (visible || pending || !isEnabled()) return visible;
  if (this.document.hidden && !game.user.isGM) return visible;
  // Core's own "no": a config preview, a filtered-out token, one culled while vision is off.
  if ((this._preview?._previewType === "config") || this.isFilteredOut || !canvas.visibility.tokenVision) return visible;
  if (!advancedVision(canvas.scene)) return visible;
  // § CS-7: sightlines between levels are not modeled yet.
  if (canvas.level && (this.document.level !== canvas.level.id)) return visible;

  pending = this;
  let seen;
  try {
    const { x, y } = this.center;
    seen = canvas.visibility.testVisibility({ x, y, elevation: eyeOf(this) }, { tolerance: 0, object: this });
  } finally {
    pending = null;
  }
  if (!seen) return false;

  // § 12.11: the outlined copy is drawn above every roof, so it never shows over roof art this client
  // has not cut away.
  try {
    if (coveredByRoof(this)) {
      umbraStats.roofCovered++;
      return false;
    }
  } catch (err) {
    console.error(`${MODULE_ID} | sight-over-walls: roof occlusion test failed.`, err);
  }

  // A special mode that succeeded keeps its own filter (§ 5).
  this.detectionFilter ??= getOutlineFilter();
  return true;
}

// Core re-tests a token's visibility on move and resize, not on a height change,
// which is irrelevant in 2D but decides the sightline here (§ 6).
function onUpdateToken(doc, changes) {
  if (!isEnabled()) return;
  const heightChanged = ("elevation" in changes)
    || foundry.utils.hasProperty(changes, `flags.${WALL_HEIGHT_ID}.tokenHeight`);
  if (heightChanged) doc.object?.renderFlags.set({ refreshVisibility: true });
}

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
  const crossings = traceSightline(visionSource, target.center, eye, top);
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
      type: c.roof ? "roof" : c.edge.type,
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

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, SETTING_ENABLED, {
    name: "Sight over walls",
    hint: "Tokens see each other over walls lower than the sightline between them.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: (value) => {
      enabledCache = value;
      bumpUmbras();
      if (canvas?.ready) canvas.perception.update({ refreshVision: true });
    },
  });

  game.settings.register(MODULE_ID, SETTING_REVEALS, {
    name: "Reveal tiles",
    hint: "Raised tiles above a token's eyes show over the walls that hide them, per each tile's Reveal setting. Needs pf1-lighting.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: (value) => {
      revealsCache = value;
      revealedApi?.invalidate();
    },
  });

  game.settings.register(MODULE_ID, SETTING_DEPTH, {
    name: "Wall umbra full-fog height",
    hint: "How high (ft) the hidden part of a wall umbra must reach before it is fogged like ground behind a full wall; lower parts fade lighter. 0 draws every umbra at its lightest. Needs pf1-lighting.",
    scope: "world",
    config: true,
    type: Number,
    default: 6,
    onChange: (value) => {
      depthCache = Number(value) || 0;
      bumpUmbras();
    },
  });

  game.settings.register(MODULE_ID, SETTING_SEE_HEIGHT, {
    name: "Minimum height to see",
    hint: "Ground behind a low wall shows once a token can see this high (ft) above it. 0 = the ground itself.",
    scope: "world",
    config: true,
    type: Number,
    default: 0,
    onChange: (value) => {
      seeHeightCache = Math.max(0, Number(value) || 0);
      bumpUmbras();
      if (canvas?.ready) canvas.perception.update({ refreshVision: true });
    },
  });

  game.settings.register(MODULE_ID, SETTING_WORKER, {
    name: "Work out wall umbras in the background",
    hint: "Keeps movement smoother on busy scenes by working out wall umbras on a separate thread. They trail a moving token by a moment, and catch up when it stops.",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    onChange: (value) => {
      workerCache = value;
    },
  });

  game.settings.register(MODULE_ID, SETTING_UMBRAS, {
    name: "Wall umbras",
    hint: "Ground just behind a wall lower than a token's eyes stays fogged, and tokens standing there show only if tall enough to see. Needs pf1-lighting and Sight over walls.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: (value) => {
      umbrasCache = value;
      bumpUmbras();
      if (canvas?.ready) canvas.perception.update({ refreshVision: true });
    },
  });

  if (!game.modules.get("lib-wrapper")?.active) {
    console.error(`${MODULE_ID} | sight-over-walls: libWrapper not active; walls keep blocking at full height.`);
    return;
  }

  libWrapper.register(
    MODULE_ID,
    "foundry.canvas.perception.DetectionMode.prototype._testLOS",
    testLOS,
    "WRAPPER",
    { perf_mode: "FAST" }
  );
  libWrapper.register(MODULE_ID, "foundry.canvas.placeables.Token.prototype.isVisible", isVisible, "WRAPPER");
  // § 12.11: occlusion changes do not re-test visibility on their own. Each of core's three occlusion
  // steps reads token elevations: the mask, the occluded objects, and the occluded surfaces.
  for (const method of ["_updateOcclusionMask", "_updateOccludedObjects", "_updateOccludedSurfaces"]) {
    libWrapper.register(MODULE_ID, `foundry.canvas.layers.CanvasOcclusionMask.prototype.${method}`,
      onOcclusionUpdate, "WRAPPER");
  }

  Hooks.on("updateToken", onUpdateToken);
  for (const hook of ["createWall", "updateWall", "deleteWall", "canvasReady"]) Hooks.on(hook, () => wallGeneration++);

  // § 12.9: roofs are rebuilt lazily after any change to a tile's data or shape.
  for (const hook of ["createTile", "updateTile", "deleteTile", "canvasReady"]) Hooks.on(hook, invalidateRoofs);
  Hooks.on("refreshTile", onRefreshTile);
});

// § 11.5: pf1-lighting publishes its API during its own init, which may run after this module's.
Hooks.once("setup", () => {
  if (!game.modules.get("lib-wrapper")?.active) return;
  const api = game.modules.get(LIGHTING_ID)?.active ? game.modules.get(LIGHTING_ID).api : null;
  if (!api?.withheld) {
    console.error(`${MODULE_ID} | sight-over-walls: pf1-lighting with withheld regions not active; wall umbras off.`);
    return;
  }
  // § 14: drawn as obstructed ground (lit, lighter fog), shaded by depth (§ 14.5). Older pf1-lighting
  // ignores both options; one without depth support ignores `depth` and draws umbras flat.
  api.withheld.register(PROVIDER_ID, provideUmbras, { treatment: "obstructed", depth: provideUmbraDepth, pending: umbrasPending });
  withheldApi = api.withheld;
  Hooks.on(FLOOR_CHANGED_HOOK, bumpUmbras);

  // § 12.16: roofs seen from above stay out of fog.
  if (api.unexplored) {
    api.unexplored.register(UNEXPLORED_PROVIDER_ID, provideUnexplored);
    unexploredApi = api.unexplored;
  } else {
    console.error(`${MODULE_ID} | sight-over-walls: pf1-lighting without unexplored regions; interiors under roofs seen from above get explored.`);
  }

  // § 13.4: tile reveals, through pf1-lighting's `revealed` regions where it has them.
  if (!api.revealed) {
    console.error(`${MODULE_ID} | sight-over-walls: pf1-lighting without revealed regions; tile reveals off.`);
    return;
  }
  api.revealed.register(REVEAL_PROVIDER_ID, provideReveals);
  revealedApi = api.revealed;
  // § 13.13: tokens over umbras follow token moves, not just observers'.
  Hooks.on("refreshToken", onRefreshToken);
  Hooks.on("deleteToken", () => recheckTokenReveals());
  Hooks.on("canvasReady", () => tokenSignatures.clear());
  Hooks.on("canvasReady", () => {
    clearRevealShapes();
    if (revealsEnabled() && isEnabled() && advancedVision(canvas.scene)) warmRevealShapes();
  });
  // Hover fade has no hook; checked a few times a second, and only a change costs anything.
  let frame = 0;
  Hooks.once("canvasReady", () => canvas.app.ticker.add(() => {
    if ((++frame % 6) === 0) checkReveals();
  }));
});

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
