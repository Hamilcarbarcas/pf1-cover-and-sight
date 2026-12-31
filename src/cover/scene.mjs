// The viewed scene as cover geometry's plain data (DESIGN.md § 3.2, § 3.3): walls near two tokens,
// and tokens as bodies. All on the viewed level: cover between levels is not modeled yet (v14-migration
// plan, CS-7).

import { MODULE_ID } from "../const.mjs";
import { edgeBounds, lyingDown, ownerOf, sceneHeightsOn, tokenHeights } from "../heights/heights.mjs";
import { floorRegions } from "../floor-height/floor-height.mjs";
import { hullBetween, segmentMeetsHull } from "./geometry.mjs";

/** Per-wall override in Wall Config (§ 3.2, Q8): "auto", "cover", or "none". */
export const LOE_FLAG = "lineOfEffect";
/** Stored value → lang key under PF1CS.Wall.LineOfEffect. */
export const LOE_CHOICES = Object.freeze({ auto: "Auto", cover: "Cover", none: "None" });

const MEDIUM = 4;

/* -------------------------------------------- */
/*  Walls                                       */
/* -------------------------------------------- */

/** "block", "cover", or "none" for an edge, as seen from `origin` (one-way walls). */
export function lineOfEffectOf(edge, origin) {
  if (edge.type !== "wall") return "none";
  const override = ownerOf(edge)?.flags?.[MODULE_ID]?.[LOE_FLAG];
  if (override === "none") return "none";
  if (override === "cover") return "cover";
  // Movement stands in for line of effect: what stops a body stops an arrow.
  if (!(edge.move > CONST.EDGE_SENSE_TYPES.NONE)) return "none";
  if (edge.direction && origin) {
    const side = edge.orientPoint(origin);
    if (side === edge.direction) return "none";
  }
  return "block";
}

/** An edge's heights; unlimited on a scene with heights turned off. */
const boundsOf = (edge) => (sceneHeightsOn() ? edgeBounds(edge) : { bottom: -Infinity, top: Infinity });

/** Walls within the box around two bodies, as geometry walls seen from the first. */
export function wallsBetween(a, b) {
  const minX = Math.min(a.bounds.x, b.bounds.x);
  const minY = Math.min(a.bounds.y, b.bounds.y);
  const maxX = Math.max(a.bounds.x + a.bounds.width, b.bounds.x + b.bounds.width);
  const maxY = Math.max(a.bounds.y + a.bounds.height, b.bounds.y + b.bounds.height);
  const rect = new PIXI.Rectangle(minX, minY, maxX - minX, maxY - minY).pad(2);
  const origin = { x: a.bounds.x + a.bounds.width / 2, y: a.bounds.y + a.bounds.height / 2 };
  // § 10.18: only walls reaching the hull of the two; the box holds many more on a diagonal.
  const hull = hullBetween(a, b);
  const out = [];
  for (const edge of canvas.edges.getEdges(rect, { includeOuterBounds: false })) {
    if (!segmentMeetsHull(hull, edge.a, edge.b)) continue;
    const loe = lineOfEffectOf(edge, origin);
    if (loe === "none") continue;
    const { bottom, top } = boundsOf(edge);
    out.push({ id: edge.id, a: { x: edge.a.x, y: edge.a.y }, b: { x: edge.b.x, y: edge.b.y }, bottom, top, loe });
  }
  out.push(...floorEdges(rect, hull));
  return out;
}

/**
 * Walls that hide what's behind them without giving cover (§ 10.11, § 10.25): curtains, illusory walls,
 * vegetation drawn as limited sight. Sight-restricting, no cover from `a`, and not waived by a
 * proximity threshold.
 */
export function concealingWallsBetween(a, b) {
  const minX = Math.min(a.bounds.x, b.bounds.x);
  const minY = Math.min(a.bounds.y, b.bounds.y);
  const maxX = Math.max(a.bounds.x + a.bounds.width, b.bounds.x + b.bounds.width);
  const maxY = Math.max(a.bounds.y + a.bounds.height, b.bounds.y + b.bounds.height);
  const rect = new PIXI.Rectangle(minX, minY, maxX - minX, maxY - minY).pad(2);
  const origin = { x: a.bounds.x + a.bounds.width / 2, y: a.bounds.y + a.bounds.height / 2 };
  const hull = hullBetween(a, b);
  const out = [];
  for (const edge of canvas.edges.getEdges(rect, { includeOuterBounds: false })) {
    if (edge.type !== "wall" || !(edge.sight > CONST.EDGE_SENSE_TYPES.NONE)) continue;
    if (!segmentMeetsHull(hull, edge.a, edge.b)) continue;
    if (lineOfEffectOf(edge, origin) !== "none") continue;
    if (edge.direction && edge.orientPoint(origin) === edge.direction) continue;
    if (edge.applyThreshold?.("sight", origin)) continue;
    const { bottom, top } = boundsOf(edge);
    out.push({ id: edge.id, a: { x: edge.a.x, y: edge.a.y }, b: { x: edge.b.x, y: edge.b.y }, bottom, top });
  }
  return out;
}

/**
 * § 10.9: every Floor Height region's outline is a wall from its bottom to its top, for cover only.
 * floorRegions gives the viewed level's.
 */
function floorEdges(rect, hull) {
  const out = [];
  for (const { region, top } of floorRegions(canvas.scene)) {
    const r = region.bounds;
    if (r.x > rect.x + rect.width || r.x + r.width < rect.x || r.y > rect.y + rect.height || r.y + r.height < rect.y) continue;
    const bottom = Number.isFinite(region.elevation?.bottom) ? region.elevation.bottom : -Infinity;
    region.polygons.forEach((polygon, k) => {
      const p = polygon.points;
      for (let i = 0; i < p.length; i += 2) {
        const a = { x: p[i], y: p[i + 1] };
        const b = { x: p[(i + 2) % p.length], y: p[(i + 3) % p.length] };
        if (hull && !segmentMeetsHull(hull, a, b)) continue;
        out.push({ id: `floor.${region.id}.${k}.${i / 2}`, a, b, bottom, top, loe: "block" });
      }
    });
  }
  return out;
}

/* -------------------------------------------- */
/*  Bodies                                      */
/* -------------------------------------------- */

const tokenOf = (t) => t?.object ?? t ?? null;

/** The grid squares a token covers; its bounds on gridless and hex scenes. */
function squaresOf(token) {
  const b = token.bounds;
  const grid = canvas.grid;
  if (!grid?.isSquare) return [{ x: b.x, y: b.y, width: b.width, height: b.height }];
  const size = grid.size;
  const out = [];
  for (let y = b.y; y < b.y + b.height - 1; y += size) {
    for (let x = b.x; x < b.x + b.width - 1; x += size) {
      out.push({ x, y, width: Math.min(size, b.x + b.width - x), height: Math.min(size, b.y + b.height - y) });
    }
  }
  return out.length ? out : [{ x: b.x, y: b.y, width: b.width, height: b.height }];
}

/** A token as a geometry body. */
export function bodyOf(tokenLike) {
  const token = tokenOf(tokenLike);
  if (!token?.document) return null;
  const actor = token.actor;
  const b = token.bounds;
  const sizeIndex = actor?.system?.traits?.size?.value;
  const { bottom, top, eye } = tokenHeights(token);
  return {
    id: token.id,
    token,
    squares: squaresOf(token),
    bounds: { x: b.x, y: b.y, width: b.width, height: b.height },
    bottom, top, eye,
    size: Number.isFinite(sizeIndex) ? sizeIndex : MEDIUM,
    downed: lyingDown(actor),
  };
}

/**
 * Every other token on the scene that could stand in a line between the two (soft cover), less the
 * token ids in `excluded` (§ 10.22: a rider's mount).
 */
export function creaturesNear(a, b, excluded = null) {
  const minX = Math.min(a.bounds.x, b.bounds.x);
  const minY = Math.min(a.bounds.y, b.bounds.y);
  const maxX = Math.max(a.bounds.x + a.bounds.width, b.bounds.x + b.bounds.width);
  const maxY = Math.max(a.bounds.y + a.bounds.height, b.bounds.y + b.bounds.height);
  const out = [];
  const level = canvas.level?.id;
  for (const token of canvas.tokens.placeables) {
    if (token.id === a.id || token.id === b.id || !token.actor || excluded?.has(token.id)) continue;
    // A creature a floor up or down stands in no line on this one.
    if (level && (token.document.level !== level)) continue;
    const r = token.bounds;
    if (r.x > maxX || r.x + r.width < minX || r.y > maxY || r.y + r.height < minY) continue;
    const body = bodyOf(token);
    if (body) out.push(body);
  }
  return out;
}
