// ===========================================================================
// Draw order – tokens over low solid tiles.
//
// Core draws the primary canvas by mesh elevation first, so a token at 0 is
// under a 4 ft crate however tall it is. A token's mesh elevation is raised to
// the top of any overlapping Solid tile no higher than a share of the token's
// height above its feet. Only the mesh: the document, movement, sight, and
// roof occlusion keep the token's own elevation. Only tiles on the token's
// own Scene Level count. Another module can lift a token too (`registerDrawLift`).
//
// As built: DESIGN-tile-options.md § 8.
// ===========================================================================

import { surfaces, surfaceGeneration, onViewedLevel } from "../sight-over-walls/surfaces.mjs";
import { tokenHeights } from "../heights/heights.mjs";
import { qualifies } from "./solid-walls.mjs";

import { MODULE_ID } from "../const.mjs";
const SETTING_SHARE = "tokenOverLowTiles";
const DEFAULT_SHARE = 75;

/* -------------------------------------------- */
/*  State                                       */
/* -------------------------------------------- */

// refreshToken runs every animation frame; game.settings.get is a linear scan.
let shareCache = null;

function share() {
  if (shareCache === null) {
    try {
      shareCache = Number(game.settings.get(MODULE_ID, SETTING_SHARE)) / 100;
    } catch (_) {
      return DEFAULT_SHARE / 100;
    }
  }
  return shareCache;
}

// Solid tile surfaces of the viewed level, rebuilt when the surface list is.
let tileCache = null;
let tileGeneration = -1;

function solidTiles() {
  const gen = surfaceGeneration();
  if (tileCache && (tileGeneration === gen)) return tileCache;
  tileCache = surfaces().filter((s) => (s.kind === "tile") && qualifies(s.source.document))
    .map(({ source, elevation, bounds }) => ({ id: source.id, doc: source.document, elevation, bounds }));
  tileGeneration = surfaceGeneration();
  return tileCache;
}

/* -------------------------------------------- */
/*  Rule                                        */
/* -------------------------------------------- */

const overlaps = (a, b) => (a.x < b.x + b.width) && (b.x < a.x + a.width)
  && (a.y < b.y + b.height) && (b.y < a.y + a.height);

/**
 * The elevation a token draws at: its feet, or the highest top among `tiles` overlapping `rect`
 * that is above the feet by at most `fraction` of its height. Ties draw the token on top (sort layer).
 * @param {{bottom: number, height: number, rect: {x, y, width, height}}} token
 * @param {{elevation: number, bounds: {x, y, width, height}}[]} tiles
 * @param {number} fraction
 */
export function drawElevation({ bottom, height, rect }, tiles, fraction) {
  if (!(fraction > 0) || !(height > 0)) return bottom;
  const reach = bottom + (fraction * height);
  let best = bottom;
  for (const { elevation, bounds } of tiles) {
    if ((elevation <= best) || (elevation > reach)) continue;
    if (overlaps(rect, bounds)) best = elevation;
  }
  return best;
}

// The token's art footprint: its grid bounds scaled by its texture about the center.
function artRect(token) {
  const b = token.bounds;
  const sx = Math.max(1, Math.abs(token.document.texture?.scaleX ?? 1));
  const sy = Math.max(1, Math.abs(token.document.texture?.scaleY ?? 1));
  const width = b.width * sx;
  const height = b.height * sy;
  return { x: b.x + ((b.width - width) / 2), y: b.y + ((b.height - height) / 2), width, height };
}

function inputsFor(token) {
  const { bottom, top } = tokenHeights(token);
  return { bottom, height: top - bottom, rect: artRect(token) };
}

// The surface list holds the viewed level's tiles only; a token elsewhere keeps core's order.
function tilesFor(token) {
  if (!onViewedLevel(token.document)) return [];
  const level = token.document.level;
  return solidTiles().filter((t) => t.doc.includedInLevel(level));
}

function apply(token) {
  const mesh = token.mesh;
  if (!mesh || mesh.destroyed) return;
  const feet = token.document.elevation;
  let elevation = feet;
  try {
    elevation = drawElevation(inputsFor(token), tilesFor(token), share());
  } catch (err) {
    // Fail open: core's order.
    console.error(`${MODULE_ID} | draw-order: could not place token ${token.id}.`, err);
  }
  mesh.elevation = liftedElevation(token, Number.isFinite(elevation) ? elevation : feet);
}

/* -------------------------------------------- */
/*  Lifts from other modules                    */
/* -------------------------------------------- */

const lifts = new Map(); // id -> (token) => number|null

/** The highest of `elevation` and what each lift asks for; a lift that fails is left out. */
export function liftedElevation(token, elevation) {
  let best = elevation;
  for (const [id, lift] of lifts) {
    try {
      const z = lift(token);
      if (Number.isFinite(z) && z > best) best = z;
    } catch (err) {
      console.error(`${MODULE_ID} | draw-order: "${id}" could not lift token ${token.id}.`, err);
    }
  }
  return best;
}

/**
 * Let another module draw tokens above their feet. Drawing only, as for low tiles.
 * @param {string} id - Unique; registering it again replaces it.
 * @param {(token: Token) => number|null} lift - The least elevation to draw at, or null. Runs every
 *   animation frame.
 */
export function registerDrawLift(id, lift) {
  lifts.set(id, lift);
  scheduleAll();
}

/* -------------------------------------------- */
/*  Refresh                                     */
/* -------------------------------------------- */

// Position, not just elevation: animation frames refresh position only.
const TOKEN_FLAGS = ["refreshPosition", "refreshElevation", "refreshSize", "refreshMesh"];
const TILE_FLAGS = ["refreshPosition", "refreshRotation", "refreshSize", "refreshMesh", "refreshElevation"];

function onRefreshToken(token, flags) {
  if (TOKEN_FLAGS.some((f) => flags[f])) apply(token);
}

let scheduled = false;

// Tile changes arrive in bursts; one pass a frame, after the surface list has dropped.
function scheduleAll() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    if (canvas?.ready) for (const token of canvas.tokens.placeables) apply(token);
  });
}

function onRefreshTile(tile, flags) {
  if (!tile.isPreview && TILE_FLAGS.some((f) => flags[f])) scheduleAll();
}

function onUpdateToken(doc, changed) {
  if (("level" in changed) && doc.object) apply(doc.object);
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

/** Called from tile-options' init once it is not standing down. */
export function registerDrawOrder() {
  game.settings.register(MODULE_ID, SETTING_SHARE, {
    name: "PF1CS.Settings.TokenOverLowTiles.Name",
    hint: "PF1CS.Settings.TokenOverLowTiles.Hint",
    scope: "world",
    config: true,
    type: Number,
    range: { min: 0, max: 100, step: 5 },
    default: DEFAULT_SHARE,
    onChange: (value) => {
      shareCache = Number(value) / 100;
      scheduleAll();
    },
  });
  Hooks.on("refreshToken", onRefreshToken);
  Hooks.on("refreshTile", onRefreshTile);
  Hooks.on("updateToken", onUpdateToken);
  for (const hook of ["createTile", "updateTile", "deleteTile", "canvasReady", "createLevel", "updateLevel",
    "deleteLevel"]) Hooks.on(hook, scheduleAll);
}

/** Tokens drawn above their feet: id, feet, draw elevation, and the tile lifting each. */
export function explainDrawOrder() {
  if (!canvas?.ready) return [];
  return canvas.tokens.placeables.map((token) => {
    const tiles = tilesFor(token);
    const inputs = inputsFor(token);
    const drawn = drawElevation(inputs, tiles, share());
    return {
      id: token.id, name: token.name, feet: inputs.bottom, height: inputs.height,
      drawnAt: token.mesh?.elevation ?? null, expected: drawn,
      tile: tiles.find((t) => (t.elevation === drawn) && overlaps(inputs.rect, t.bounds))?.id ?? null,
    };
  }).filter((r) => (r.expected !== r.feet) || (r.drawnAt !== r.feet));
}
