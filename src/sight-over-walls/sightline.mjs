// The 3D sightline (§ 4): every sight-restricting wall and roof between an observer and a point, with
// the sightline's height at each crossing.

import { edgeBounds, isRim, ownerOf, wallBounds } from "../heights/heights.mjs";
import { roofsFor, throughRoof } from "./roofs.mjs";
import { openings } from "./surfaces.mjs";

/* -------------------------------------------- */
/*  Sightline (§ 4)                             */
/* -------------------------------------------- */

// Core's ClockwiseSweepPolygon#_testEdgeInclusion, minus the height engine's height
// filter: every wall in the plane is a candidate, heights are judged per
// crossing instead. Mode 2 is the scene boundary, which never sits between
// two points inside the scene.
export function includesEdge(edge, origin, edgeTypes, config) {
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
export function traceSightline(visionSource, point, eye, top, origin = visionSource.origin) {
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
      rim: isRim(ownerOf(edge)),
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

  // § 19.1: down into a hole, the line has to pass the rim's plane inside the opening. Its walls can't
  // tell: a pit's are one-way, and stop only what looks out.
  for (const hole of openings()) {
    const h = hole.top;
    if (!hole.polygons?.length || !(eye > h) || !(top < h) || !hole.contains(point.x, point.y)) continue;
    const t = (eye - h) / (eye - top);
    const x = origin.x + (t * (point.x - origin.x));
    const y = origin.y + (t * (point.y - origin.y));
    if (hole.contains(x, y)) continue;
    crossings.push({ edge: null, hole, x, y, z: h, bottom: hole.bottom, top: h, blocks: true, limited: false, rim: true });
  }
  return crossings;
}

// Core's limited-wall rule, applied to the crossings the sightline actually
// hits: one limited wall is seen past, a second blocks. Joints of two walls
// count once, as core keys collisions by point.
export function sightlineClears(crossings) {
  if (!crossings) return false;
  const limited = new Set();
  for (const c of crossings) {
    if (!c.blocks) continue;
    if (!c.limited) return false;
    limited.add(`${Math.round(c.x)},${Math.round(c.y)}`);
  }
  return limited.size < 2;
}

/** The point of a token's space nearest the observer, with its center at `center`. */
function nearestOf(target, center, origin) {
  const halfW = target.w / 2;
  const halfH = target.h / 2;
  return {
    x: Math.min(Math.max(origin.x, center.x - halfW), center.x + halfW),
    y: Math.min(Math.max(origin.y, center.y - halfH), center.y + halfH),
  };
}

/**
 * The sightline to a token's top at its center. Where the side of a hole blocks that (§ 19), the one to
 * the near edge of its space instead: a creature beside a pit can be seen at its edge from any depth.
 * And from the near edge of the observer's, looking down over the side: that creature sees all of the pit.
 * @param {(crossing: object) => boolean} [keep]  Which crossings count; all by default
 */
export function traceToToken(visionSource, target, center, eye, top, keep = () => true) {
  const crossings = traceSightline(visionSource, center, eye, top)?.filter(keep) ?? null;
  if (sightlineClears(crossings) || !crossings?.some((c) => c.blocks && c.rim)) return crossings;

  // Looking out from below the rim. Never for looking down: the near edge of a space in the hole can lie on
  // the hole's own outline, where whether it is inside depends on the side.
  if (crossings.some((c) => c.blocks && c.rim && !(eye > c.top))) {
    const near = traceSightline(visionSource, nearestOf(target, center, visionSource.origin), eye, top)?.filter(keep) ?? null;
    return sightlineClears(near) ? near : crossings;
  }

  // Leaning over reaches past the rim only, so everything else on the line from the center still counts.
  const observer = visionSource.object;
  if (!observer) return crossings;
  if (!sightlineClears(crossings.filter((c) => !c.rim))) return crossings;
  const lean = nearestOf(observer, visionSource.origin, center);
  const over = traceSightline(visionSource, center, eye, top, lean)?.filter(keep) ?? null;
  return sightlineClears(over) ? over : crossings;
}

/** § 12.17: a door icon is judged where the door stands: its bottom, the ground when it has none. */
export function doorFeet(doorControl) {
  const { bottom } = wallBounds(doorControl.wall);
  return Number.isFinite(bottom) ? bottom : 0;
}
