// Wall and token heights (DESIGN.md § 10.5). Every height read in this module, and the `api.heights`
// readers other modules use, go through here.
//
// Core v14 has Scene Levels but no numeric wall height, so this module is the height engine
// (height-engine.mjs). The data keeps the wall-height module's layout for now: `flags.wall-height.top`
// and `.bottom` on walls, `.tokenHeight` on tokens, `.advancedVision` on scenes. Flags are stored per
// package id whether or not that package is installed, so worlds carry over with no data change. Moving
// them under this module's own scope is a later step (v14-migration plan § 5, Step B), done through the
// constants here.

import { MODULE_ID, flagOf } from "../const.mjs";

/** The flag scope wall and token heights are stored under (wall-height's layout). */
export const WALL_HEIGHT_ID = "wall-height";

/** Our world settings for token heights and wall labels, and wall-height's stored key for each. */
export const SETTING_KEYS = {
  autoTokenHeight: "autoLOSHeight",
  defaultTokenHeight: "defaultLosHeight",
  tokenHeightMultiplier: "losHeightMulti",
  wallHeightLabels: "enableWallText",
};

/** wall-height's defaults, which ours share. */
export const SETTING_DEFAULTS = {
  autoTokenHeight: true,
  defaultTokenHeight: 6,
  tokenHeightMultiplier: 0.89,
  wallHeightLabels: true,
};

/** Whether heights work: the engine needs libWrapper, which the manifest requires. */
export const heightsReady = () => !!game.modules.get("lib-wrapper")?.active;

/** Which module answers height questions. Always this one on v14; kept for other modules' checks. */
export const provider = () => MODULE_ID;

/** The per-scene switch in Scene Config. On unless a scene turns it off. */
export const sceneHeightsOn = (scene = globalThis.canvas?.scene) => scene?.flags?.[WALL_HEIGHT_ID]?.advancedVision ?? true;

/* -------------------------------------------- */
/*  Walls                                       */
/* -------------------------------------------- */

const UNBOUNDED = Object.freeze({ bottom: -Infinity, top: Infinity });

/** A stored height, else the fallback. Blank, null and non-numbers count as unset; 0 is a height. */
function bound(value, fallback) {
  if ((value === null) || (value === undefined) || (value === "")) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * The document behind an edge: on v14 `edge.object` is the WallDocument itself; a solid tile's stand-in
 * carries its flags on the object. Undefined for edges with no owner.
 * @param {Edge} edge
 */
export const ownerOf = (edge) => edge?.object?.document ?? edge?.object;

/**
 * A wall's bottom and top in scene units, ±Infinity where unset.
 * @param {Wall|WallDocument|{flags: object}} wall  A Wall, its document, or a solid tile's stand-in.
 * @returns {{bottom: number, top: number}}
 */
export function wallBounds(wall) {
  const flags = (wall?.document ?? wall)?.flags?.[WALL_HEIGHT_ID];
  if (!flags) return { ...UNBOUNDED };
  return { bottom: bound(flags.bottom, -Infinity), top: bound(flags.top, Infinity) };
}

/** An edge's bottom and top. Only walls (and solid tiles' wall stand-ins) carry heights; other edges block at any height. */
export function edgeBounds(edge) {
  if (edge?.type !== "wall") return { ...UNBOUNDED };
  return wallBounds(ownerOf(edge));
}

/* -------------------------------------------- */
/*  Tokens                                      */
/* -------------------------------------------- */

let cachedSettings = null;

/** Our token height settings, read once until one changes. */
function ownSettings() {
  if (cachedSettings) return cachedSettings;
  try {
    const get = (key) => game.settings.get(MODULE_ID, key) ?? SETTING_DEFAULTS[key];
    cachedSettings = {
      auto: !!get("autoTokenHeight"),
      fallback: Number(get("defaultTokenHeight")) || 0,
      multiplier: Number(get("tokenHeightMultiplier")) || 0,
    };
  } catch (_) {
    // Before init registers them.
    return { auto: SETTING_DEFAULTS.autoTokenHeight, fallback: SETTING_DEFAULTS.defaultTokenHeight,
      multiplier: SETTING_DEFAULTS.tokenHeightMultiplier };
  }
  return cachedSettings;
}

export function invalidateHeightSettings() {
  cachedSettings = null;
}

/** A Token placeable's document; a TokenDocument or PrototypeToken as it is. */
const docOf = (tokenOrDoc) => tokenOrDoc?.document ?? tokenOrDoc;

/**
 * How far above its feet a token sees from, in scene units: its own Token Height, else the default from
 * the settings (automatic: multiplier × grid distance × size × texture scale).
 * @param {Token|TokenDocument|PrototypeToken} tokenOrDoc
 * @param {{width?: number, height?: number}} [size]  Dimensions to use in place of the document's.
 * @returns {number}
 */
export function eyeHeight(tokenOrDoc, size = {}) {
  const doc = docOf(tokenOrDoc);
  if (!doc) return 0;
  const own = Number(doc.flags?.[WALL_HEIGHT_ID]?.tokenHeight) || 0;
  if (own) return own;
  const s = ownSettings();
  if (!s.auto) return s.fallback;
  // A TokenDocument's parent is its Scene; a PrototypeToken's is its Actor, which has no grid.
  const distance = (doc.parent?.grid ?? globalThis.canvas?.scene?.grid)?.distance ?? game.system?.grid?.distance ?? 5;
  const scaleX = Math.abs(doc.texture?.scaleX ?? 1);
  const scaleY = Math.abs(doc.texture?.scaleY ?? 1);
  const width = size.width ?? doc.width ?? 1;
  const height = size.height ?? doc.height ?? 1;
  return s.multiplier * distance * Math.max(width, height) * ((scaleX + scaleY) / 2);
}

/**
 * The elevation a token sees from: its feet plus its eye height. Undefined without a token.
 * @param {Token|TokenDocument} tokenOrDoc
 * @returns {number|undefined}
 */
export function eyeOf(tokenOrDoc) {
  const doc = docOf(tokenOrDoc);
  if (!doc) return undefined;
  return (doc.elevation ?? 0) + eyeHeight(doc);
}

/**
 * The highest wall top a token steps over: its feet plus its Vault Height, else plus its eye height.
 * @param {Token|TokenDocument} tokenOrDoc
 * @param {number} [feet]  Elevation to measure from; the token's own by default.
 */
export function vaultTopOf(tokenOrDoc, feet) {
  const doc = docOf(tokenOrDoc);
  if (!doc) return undefined;
  const base = feet ?? doc.elevation ?? 0;
  const vault = Number(flagOf(doc, "vaultHeight")) || 0;
  return base + ((vault > 0) ? vault : eyeHeight(doc));
}

// Vault Height is the tallest top a token can step over, so a top at exactly that height counts as
// stepped over; Token Height, its fallback, steps only over lower ones, as wall-height has it.
const STEP_EPSILON = 1e-4;

/**
 * {@link vaultTopOf}, nudged so a plain `top <= stepTopOf(token)` (or a sweep's `t <= top` the other
 * way) decides an exact match. Walls and stepping onto tiles both use it, so they never disagree.
 */
export function stepTopOf(tokenOrDoc, feet) {
  const vault = Number(flagOf(docOf(tokenOrDoc), "vaultHeight")) || 0;
  return vaultTopOf(tokenOrDoc, feet) + ((vault > 0) ? STEP_EPSILON : -STEP_EPSILON);
}

/**
 * A token's vertical extent in scene units: its feet, and its eye, which also stands for the top of
 * its body. Without any eye height, about a Medium creature's eye per square.
 */
export function tokenHeights(token) {
  const doc = token.document;
  const bottom = doc.elevation ?? 0;
  const fallback = 5.7 * Math.max(doc.width ?? 1, doc.height ?? 1);
  const eye = eyeOf(token);
  const top = Number.isFinite(eye) ? eye : bottom + fallback;
  return { bottom, top: Math.max(top, bottom + 0.01), eye: top };
}

/** `api.heights` readers for other modules. `active(scene)` is the per-scene switch. */
export const heightReaders = {
  provider, ready: heightsReady, sceneOn: sceneHeightsOn, active: sceneHeightsOn,
  ownerOf, wallBounds, edgeBounds, eyeHeight, eyeOf, vaultTopOf,
};
