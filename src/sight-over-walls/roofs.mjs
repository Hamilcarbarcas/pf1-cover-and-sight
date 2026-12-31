// Roofs (§ 12): Restricts Light tiles as horizontal surfaces. A sightline through one is blocked, and
// a token under one is hidden from an observer above it. Also core's occlusion pass at eye height
// (§ 12.15) and pf1-lighting's `unexplored` provider (§ 12.16).

import { MODULE_ID } from "../const.mjs";
import { eyeOf, sceneHeightsOn } from "../heights/heights.mjs";
import { tileShape, surfaces, openAt, surfaceGeneration, isSurfaceTile, onViewedLevel } from "./surfaces.mjs";
import { isEnabled } from "./settings.mjs";
import { bumpUmbras } from "./umbras.mjs";
import { checkReveals } from "./token-reveals.mjs";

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
export function roofs() {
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
export function onRoof(roof, p) {
  if (!roof.bounds.contains(p.x, p.y)) return false;
  let inside = false;
  for (const loop of roof.loops) if (loop.contains(p.x, p.y)) inside = !inside;
  return inside;
}

/** The roof's opaque art, as tokens are judged against it (§ 12.2). */
export function roofHolds(roof, p) {
  if (!roof.bounds.contains(p.x, p.y) || openAt(p, roof.elevation)) return false;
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
export function coveredByRoof(token) {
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
  if (!isEnabled() || !sceneHeightsOn(canvas.scene)) return fn();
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
export function onOcclusionUpdate(wrapped, ...args) {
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
 * through it, where the flat sweep's answer stands.
 */
export function roofsFor(visionSource) {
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
export function throughRoof(roof, a, b, z0, z1, inclusiveEnd = false) {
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
export function roofOver(visionSource, point, feet) {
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

export function invalidateRoofs() {
  roofCache = null;
  bumpUmbras();
  if (canvas?.ready) canvas.perception.update({ refreshVision: true });
}

export function onRefreshTile(tile, flags) {
  if (tile.isPreview) return;
  // Roofs, and every surface tile (the umbras and reveals read them).
  if (!isRoof(tile.document) && !isSurfaceTile(tile.document)) return;
  if (ROOF_REFRESH_FLAGS.some((f) => flags[f])) invalidateRoofs();
}

/**
 * pf1-lighting's `unexplored` provider (§ 12.16): every roof below the observer's eye. Seen from
 * above, the roof is what shows; the room under it is not, but fog's exploration is planar and would
 * record it. A roof here also needs an occlusion mode: building art drawn as Restricts Light tiles at
 * ground level is under every eye, and kept every room unexplored. Counted whether or not the roof
 * is faded or hovered at the moment.
 */
export function provideUnexplored(visionSource) {
  if (!isEnabled() || !sceneHeightsOn(canvas.scene)) return null;
  const eye = eyeOf(visionSource.object);
  if (!Number.isFinite(eye)) return null;
  const out = [];
  for (const roof of roofs()) {
    if (!(roof.elevation < eye) || !roof.tile.document.occlusion.modes.size) continue;
    out.push(...roof.loops);
  }
  return out;
}
