// The viewed scene as cover geometry's plain data (DESIGN.md § 3.2, § 3.3): walls near two tokens,
// and tokens as bodies.

import { MODULE_ID } from "../const.mjs";
import { edgeBounds, tokenHeights } from "../heights/wall-height.mjs";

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
  const override = edge.object?.document?.flags?.[MODULE_ID]?.[LOE_FLAG];
  if (override === "none") return "none";
  if (override === "cover") return "cover";
  // Movement stands in for line of effect: what stops a body stops an arrow.
  if (!(edge.move > CONST.WALL_SENSE_TYPES.NONE)) return "none";
  if (edge.direction && origin) {
    const side = edge.orientPoint(origin);
    if (side === edge.direction) return "none";
  }
  return "block";
}

/** Walls within the box around two bodies, as geometry walls seen from the first. */
export function wallsBetween(a, b) {
  const minX = Math.min(a.bounds.x, b.bounds.x);
  const minY = Math.min(a.bounds.y, b.bounds.y);
  const maxX = Math.max(a.bounds.x + a.bounds.width, b.bounds.x + b.bounds.width);
  const maxY = Math.max(a.bounds.y + a.bounds.height, b.bounds.y + b.bounds.height);
  const rect = new PIXI.Rectangle(minX, minY, maxX - minX, maxY - minY).pad(2);
  const origin = { x: a.bounds.x + a.bounds.width / 2, y: a.bounds.y + a.bounds.height / 2 };
  const out = [];
  for (const edge of canvas.edges.getEdges(rect, { includeOuterBounds: false })) {
    const loe = lineOfEffectOf(edge, origin);
    if (loe === "none") continue;
    const { bottom, top } = edgeBounds(edge);
    out.push({ id: edge.id, a: { x: edge.a.x, y: edge.a.y }, b: { x: edge.b.x, y: edge.b.y }, bottom, top, loe });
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
    downed: !!(actor?.statuses?.has("prone") || actor?.statuses?.has("dead") || actor?.statuses?.has(CONFIG.specialStatusEffects?.DEFEATED)),
  };
}

/** Every other token on the scene that could stand in a line between the two (soft cover). */
export function creaturesNear(a, b) {
  const minX = Math.min(a.bounds.x, b.bounds.x);
  const minY = Math.min(a.bounds.y, b.bounds.y);
  const maxX = Math.max(a.bounds.x + a.bounds.width, b.bounds.x + b.bounds.width);
  const maxY = Math.max(a.bounds.y + a.bounds.height, b.bounds.y + b.bounds.height);
  const out = [];
  for (const token of canvas.tokens.placeables) {
    if (token.id === a.id || token.id === b.id || !token.actor) continue;
    const r = token.bounds;
    if (r.x > maxX || r.x + r.width < minX || r.y > maxY || r.y + r.height < minY) continue;
    const body = bodyOf(token);
    if (body) out.push(body);
  }
  return out;
}
