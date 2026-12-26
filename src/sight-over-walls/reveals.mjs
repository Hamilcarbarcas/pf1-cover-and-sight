// ===========================================================================
// Tile reveals – raised tiles shown over the walls that hide them (§ 13.4).
//
// A tile above an observer's eye, behind a wall the height engine's flat sweep stops
// at, is fogged even where the observer could see it over that wall. Each tile
// has a mode: Whole tile (the default; once any of its art is seen, all of it
// shows, as Better Roofs did), Seen part (only what clears the walls in the
// way), or Off. Reveals go to pf1-lighting's `revealed` regions, which draw
// them lit by real lights and never explored (its §4.3.3).
//
// Design: DESIGN-sight-over-walls.md § 13.4 to 13.6.
// ===========================================================================

import { tileShape, surfaces, surfaceGeneration } from "./surfaces.mjs";

import { MODULE_ID, flagOf } from "../const.mjs";
import { eyeOf } from "../heights/heights.mjs";
export const FLAG_REVEAL = "revealMode";
export const REVEAL_MODES = Object.freeze({ WHOLE: "whole", SEEN: "seen", OFF: "off" });

// § 13.6: reveal shapes come from full-resolution alpha, and only from pixels this opaque. 0.99 split
// real roofs into speckle (§ 13.4.2): shingle art is rarely fully opaque throughout.
const REVEAL_RESOLUTION = 1;
const REVEAL_CUTOFF = 0.9;

// The trace's straightening tolerance (1.5 alpha pixels) plus one pixel: the inset that keeps the
// reveal inside the art.
const INSET_TEXTURE_PX = 2.5;

// Gaps this narrow between opaque pieces are closed before the inset, in texture pixels.
const CLOSE_TEXTURE_PX = 2;

// Traced rings smaller than this, as a fraction of a grid square, are dropped: specks of art, and
// holes too small to matter, which are filled.
const MIN_RING_SQUARES = 1 / 16;

// A Whole tile counts as seen in 3D once one sample of a grid this fine (per grid-square side) clears
// the walls: a sliver about half a square deep. Was 4 (§ 13.4.3).
const SAMPLE_PER_SQUARE = 2;

// Better Roofs' rule: a los point counts as on the tile once pushed this far past it.
const SEEN_NUDGE_PX = 5;

// How often a los edge is sampled for the Whole tile test, in pixels.
const EDGE_SAMPLE_PX = 20;

/** The reveal mode a tile carries; Whole tile unless set. */
export const revealModeOf = (doc) => flagOf(doc, FLAG_REVEAL) ?? REVEAL_MODES.WHOLE;

const stats = { builds: 0, shapes: 0, reachClips: 0, lastBuild: null };

/** § 13.4.4: per elevation, the union of the Whole tiles revealed there, while the same tiles are. */
const wholeUnions = new Map();

/* -------------------------------------------- */
/*  Reveal shapes (§ 13.6)                      */
/* -------------------------------------------- */

const scale = () => CONST.CLIPPER_SCALING_FACTOR;
const toPath = (p) => p.toClipperPoints({ scalingFactor: scale() });
const signedAreaOf = (paths) => paths.reduce((n, path) => n + ClipperLib.Clipper.Area(path), 0);

/** Clipper paths back to polygons, outer rings positive, holes opposite. */
function toPolygons(paths) {
  const polygons = paths.map((path) => PIXI.Polygon.fromClipperPoints(path, { scalingFactor: scale() }))
    .filter((p) => Math.abs(p.signedArea()) >= 1);
  const largest = polygons.reduce((m, p) => ((Math.abs(p.signedArea()) > Math.abs(m?.signedArea() ?? 0)) ? p : m), null);
  if (largest && (largest.signedArea() < 0)) for (const p of polygons) p.reverseOrientation();
  return polygons;
}

/**
 * A polygon set closed by `close` canvas pixels (grown, merging pieces across narrower gaps) and then
 * shrunk by `close + delta`. ClipperOffset grows on a positive delta whatever the winding, fixing
 * orientation from the lowest ring (`FixOrientations`).
 */
function inset(polygons, delta, close = 0) {
  const offset = (paths, d) => {
    const o = new ClipperLib.ClipperOffset(2, 0.25 * scale());
    o.AddPaths(paths, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
    const out = new ClipperLib.Paths();
    o.Execute(out, d * scale());
    return out;
  };
  let paths = polygons.map(toPath);
  if (close > 0) paths = offset(paths, close);
  return toPolygons(offset(paths, -(close + delta)));
}

// § 13.4.5: the light-perception ray Limits spends along the way.
const LIMIT_MODE = { id: "lightPerception" };
const LIMIT_SAMPLES = 24;

/** The closest point on a ring's outline to a point. */
function closestOnRing(points, x, y) {
  let best = Infinity;
  let bestX = points[0];
  let bestY = points[1];
  for (let i = 0; i < points.length; i += 2) {
    const j = (i + 2) % points.length;
    const dx = points[j] - points[i];
    const dy = points[j + 1] - points[i + 1];
    const t = Math.max(0, Math.min(1, (((x - points[i]) * dx) + ((y - points[i + 1]) * dy)) / (((dx * dx) + (dy * dy)) || 1)));
    const px = points[i] + (t * dx);
    const py = points[i + 1] + (t * dy);
    const d = ((x - px) ** 2) + ((y - py) ** 2);
    if (d < best) {
      best = d;
      bestX = px;
      bestY = py;
    }
  }
  return [bestX, bestY];
}

/** Limits' answer for one point. No range of our own: sight range is applied elsewhere. */
function withinLimits(visionSource, point) {
  return visionSource._testLimit(LIMIT_MODE.id, Infinity, point, visionSource.level);
}

/** Does any of this shape lie within what Limits regions leave of the observer's sight? § 13.4.5. */
function limitsReach(visionSource, shape, elevation) {
  if (typeof visionSource._testLimit !== "function") return true;
  const point = { x: 0, y: 0, elevation };
  const reaches = (x, y) => {
    point.x = x;
    point.y = y;
    return withinLimits(visionSource, point);
  };
  for (const { points } of shape.polygons) {
    const stride = Math.max(1, Math.floor(points.length / (2 * LIMIT_SAMPLES))) * 2;
    for (let i = 0; i < points.length; i += stride) {
      if (reaches(points[i], points[i + 1])) return true;
    }
  }
  const { x, y } = visionSource.origin;
  return shape.polygons.some(({ points }) => reaches(...closestOnRing(points, x, y)));
}

// § 13.4.6: rays around the eye for the reach outline, and halvings per ray (reach to 1/4096 of the
// farthest ring point).
const REACH_RAYS = 120;
const REACH_STEPS = 12;

/**
 * § 13.4.6: rings with whatever lies past Limits' reach cut away, at the rings' height. Limits'
 * reach along one ray only shrinks with distance (range spent never comes back), so each ray is
 * halved to its last reachable point and the rays make a star around the eye. Only rays toward the
 * rings are cast. Returns the same array when nothing is past reach.
 */
function clipToReach(visionSource, rings, elevation) {
  if (!rings.length || (typeof visionSource._testLimit !== "function")) return rings;
  const { x: ox, y: oy } = visionSource.origin;
  const box = rings[0].getBounds();
  for (const ring of rings.slice(1)) box.enlarge(ring.getBounds());
  const corners = [[box.x, box.y], [box.right, box.y], [box.right, box.bottom], [box.x, box.bottom]];
  const far = Math.max(...corners.map(([x, y]) => Math.hypot(x - ox, y - oy)));
  if (!(far > 0)) return rings;

  // The rings' angular span about the eye, with a ray's margin; all rays if the eye is inside the box.
  const step = (Math.PI * 2) / REACH_RAYS;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  let center = null;
  let lo = -Math.PI;
  let hi = Math.PI;
  if (!box.contains(ox, oy)) {
    center = Math.atan2(box.center.y - oy, box.center.x - ox);
    const deltas = corners.map(([x, y]) => wrap(Math.atan2(y - oy, x - ox) - center));
    lo = Math.min(...deltas) - step;
    hi = Math.max(...deltas) + step;
  }

  const point = { x: 0, y: 0, elevation };
  const reaches = (cos, sin, r) => {
    point.x = ox + (r * cos);
    point.y = oy + (r * sin);
    return withinLimits(visionSource, point);
  };
  const radii = new Float64Array(REACH_RAYS);
  let cut = false;
  for (let k = 0; k < REACH_RAYS; k++) {
    const angle = k * step;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    // Outside the span: nothing to cut, so past every ring.
    if ((center !== null) && !((wrap(angle - center) >= lo) && (wrap(angle - center) <= hi))) {
      radii[k] = far * 2;
      continue;
    }
    if (reaches(cos, sin, far)) {
      radii[k] = far * 2;
      continue;
    }
    cut = true;
    let a = 0;
    let b = far;
    for (let s = 0; s < REACH_STEPS; s++) {
      const m = (a + b) / 2;
      if (reaches(cos, sin, m)) a = m;
      else b = m;
    }
    radii[k] = a;
  }
  if (!cut) return rings;

  const star = [];
  for (let k = 0; k < REACH_RAYS; k++) {
    star.push(ox + (radii[k] * Math.cos(k * step)), oy + (radii[k] * Math.sin(k * step)));
  }
  const c = new ClipperLib.Clipper();
  c.AddPaths(rings.map(toPath), ClipperLib.PolyType.ptSubject, true);
  c.AddPath(toPath(new PIXI.Polygon(star)), ClipperLib.PolyType.ptClip, true);
  const out = new ClipperLib.Paths();
  c.Execute(ClipperLib.ClipType.ctIntersection, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  stats.reachClips++;
  return toPolygons(out);
}

// Tile id -> {generation, polygons, bounds}: the inset reveal shape, rebuilt when surfaces change.
const shapes = new Map();

/** A tile's reveal shape: its art at full resolution and a hard cutoff, cleaned, inset (§ 13.6). */
function revealShape(tile) {
  const generation = surfaceGeneration();
  const hit = shapes.get(tile.id);
  if (hit && (hit.generation === generation)) return hit;
  const shape = tileShape(tile, { resolution: REVEAL_RESOLUTION, threshold: REVEAL_CUTOFF });
  let entry = { generation, polygons: [], bounds: null };
  if (shape) {
    // Texture pixels to canvas pixels, from the mesh's own transform.
    const m = tile.mesh.canvasTransform;
    const perPixel = Math.hypot(m.a, m.b) || 1;
    const minArea = MIN_RING_SQUARES * (canvas.dimensions.size ** 2);
    const loops = shape.loops.filter((p) => Math.abs(p.signedArea()) >= minArea);
    const polygons = loops.length ? inset(loops, INSET_TEXTURE_PX * perPixel, CLOSE_TEXTURE_PX * perPixel) : [];
    if (polygons.length) {
      const bounds = polygons[0].getBounds();
      for (const p of polygons.slice(1)) bounds.enlarge(p.getBounds());
      entry = { generation, polygons, bounds };
      entry.grid = sampleGrid(entry);
    }
  }
  shapes.set(tile.id, entry);
  stats.shapes++;
  return entry;
}

/**
 * The Whole tile test's sample points over a shape's bounds, which of them fall inside the shape, and a
 * summed-area table of those for counting any block in O(1). Observer independent, so built with the
 * shape (§ 13.4.3): testing the traced art per sample per refresh was most of a refresh outside the
 * town wall.
 */
function sampleGrid(shape) {
  const b = shape.bounds;
  const step = canvas.dimensions.size / SAMPLE_PER_SQUARE;
  const x0 = b.x + (step / 2);
  const y0 = b.y + (step / 2);
  const nx = Math.max(0, Math.ceil((b.right - x0) / step));
  const ny = Math.max(0, Math.ceil((b.bottom - y0) / step));
  const w = nx + 1;
  const sat = new Int32Array(w * (ny + 1));
  for (let j = 0; j < ny; j++) {
    let row = 0;
    for (let i = 0; i < nx; i++) {
      if (shapeContains(shape, x0 + (i * step), y0 + (j * step))) row++;
      sat[((j + 1) * w) + i + 1] = sat[(j * w) + i + 1] + row;
    }
  }
  return { x0, y0, step, nx, ny, sat, inside: sat[(ny * w) + nx] };
}

/** Samples inside the shape among columns `i0..i1 - 1` and rows `j0..j1 - 1`. */
function insideCount(grid, i0, j0, i1, j1) {
  const { sat, nx } = grid;
  const w = nx + 1;
  return sat[(j1 * w) + i1] - sat[(j0 * w) + i1] - sat[(j1 * w) + i0] + sat[(j0 * w) + i0];
}

function shapeContains(shape, x, y) {
  if (!shape.bounds?.contains(x, y)) return false;
  let inside = false;
  for (const p of shape.polygons) if (p.contains(x, y)) inside = !inside;
  return inside;
}

/* -------------------------------------------- */
/*  Never under a cut-away tile (§ 13.6)        */
/* -------------------------------------------- */

/**
 * Is this tile faded, hovered, or cut away anywhere on this client? Then nothing is revealed for it:
 * whatever is under it would show through the opening. Conservative for Radial: any occluding token
 * below it whose circle meets the tile's bounds counts. Vision cuts away only inside a token's `los`,
 * ground this client already shows, so only a token without vision (drawn as a circle) counts.
 */
export const tileOpened = (tile) => openedReason(tile) !== null;

/** Why a tile counts as opened (see {@link tileOpened}), or null. */
function openedReason(tile) {
  const mesh = tile.mesh;
  if (!mesh) return "no mesh";
  const mask = canvas.masks.occlusion;
  if (mesh.occluded || mask.occluded.has(mesh)) return "faded (occluded)";
  const hover = mesh._hoverFadeState;
  if (hover && (hover.hovered || (hover.occlusion > 0))) return "hovered";
  // A union of mode bits (`primary-occludable-object.mjs`); Vision and Radial cut per pixel.
  const M = CONST.OCCLUSION_MODES;
  const mode = mesh.occlusionMode;
  const radial = !!(mode & M.RADIAL);
  const vision = !!(mode & M.VISION);
  if (!radial && !vision) return null;
  const box = tile.bounds;
  for (const token of canvas.tokens._getOccludableTokens()) {
    // § 12.15: a token occludes by its eye, which the occlusion pass now reads as its elevation.
    if (Math.max(eyeOf(token) ?? 0, token.document.elevation) >= tile.document.elevation) continue;
    if (!radial && token.vision?.active) continue;
    const r = Math.max(token.externalRadius, token.getLightRadius(token.document.occludable.radius));
    const c = token.center;
    if (new PIXI.Rectangle(c.x - r, c.y - r, 2 * r, 2 * r).intersects(box)) {
      return `cut open around ${token.name}`;
    }
  }
  return null;
}

/* -------------------------------------------- */
/*  Whole tile (§ 13.4)                         */
/* -------------------------------------------- */

/**
 * Is any of the tile's art in the observer's view? Better Roofs' test, extended: each `los` vertex,
 * and points every 20 px along each `los` edge, that fall within the tile's bounds, pushed 5 px away
 * from the observer, inside the reveal shape. No Clipper.
 */
function artSeen(los, origin, shape) {
  const p = los.points;
  const box = shape.bounds;
  const pad = SEEN_NUDGE_PX + 1;
  const near = (x, y) => (x >= box.x - pad) && (x <= box.right + pad) && (y >= box.y - pad) && (y <= box.bottom + pad);
  const test = (x, y) => {
    const dx = x - origin.x;
    const dy = y - origin.y;
    const d = Math.hypot(dx, dy) || 1;
    return shapeContains(shape, x + ((dx / d) * SEEN_NUDGE_PX), y + ((dy / d) * SEEN_NUDGE_PX));
  };
  for (let i = 0; i < p.length; i += 2) {
    const ax = p[i];
    const ay = p[i + 1];
    const bx = p[(i + 2) % p.length];
    const by = p[(i + 3) % p.length];
    // Skip an edge whose box misses the tile's.
    if ((Math.max(ax, bx) < box.x - pad) || (Math.min(ax, bx) > box.right + pad)
      || (Math.max(ay, by) < box.y - pad) || (Math.min(ay, by) > box.bottom + pad)) continue;
    if (near(ax, ay) && test(ax, ay)) return true;
    const steps = Math.floor(Math.hypot(bx - ax, by - ay) / EDGE_SAMPLE_PX);
    for (let s = 1; s < steps; s++) {
      const x = ax + (((bx - ax) * s) / steps);
      const y = ay + (((by - ay) * s) / steps);
      if (near(x, y) && test(x, y)) return true;
    }
  }
  return false;
}

/* -------------------------------------------- */
/*  Seen part (§ 13.4)                          */
/* -------------------------------------------- */

/**
 * What hides a tile's plane at height `f` from an eye at `E`: each sight-blocking edge's region behind
 * it from `K1 = (f − E) / (t − E)` (at least 1) to `K2` (its bottom, if above the eye, else the scene),
 * and each surface strictly between eye and plane, scaled by `(f − E) / (p − E)`. Exact for any number
 * of casters once unioned.
 *
 * One group per caster, `{rings, bounds}`: an edge's band is one ring; a surface keeps all its rings,
 * holes included, so a point test can apply even-odd per surface (a courtyard hides nothing).
 */
/**
 * The edges that can hide anything above this eye, gathered once per observer: sight-blocking, with a
 * top above the eye. `hidersFor` filters them per tile by span and plane height.
 */
function candidateEdges(visionSource, eye, helpers) {
  const { includesEdge, edgeBounds, sweepConfig } = helpers;
  const origin = visionSource.origin;
  const config = sweepConfig(visionSource.los);
  if (!config) return null;
  const out = [];
  for (const edge of (visionSource.los.level?.edges ?? canvas.edges).values()) {
    if ((edge.type === "outerBounds") || (edge.type === "innerBounds")) continue;
    if (!includesEdge(edge, origin, config.edgeTypes, config)) continue;
    const { bottom, top } = edgeBounds(edge);
    // A rising sightline is never lower than the eye.
    if (!(top > eye)) continue;
    out.push({ edge, bottom, top,
      x0: Math.min(edge.a.x, edge.b.x), x1: Math.max(edge.a.x, edge.b.x),
      y0: Math.min(edge.a.y, edge.b.y), y1: Math.max(edge.a.y, edge.b.y) });
  }
  return out;
}

function hidersFor(visionSource, eye, f, shapeBounds, helpers, candidates = candidateEdges(visionSource, eye, helpers)) {
  if (!candidates) return null;
  const origin = visionSource.origin;
  const reach = canvas.dimensions.maxR;
  const sx0 = Math.min(origin.x, shapeBounds.x);
  const sy0 = Math.min(origin.y, shapeBounds.y);
  const sx1 = Math.max(origin.x, shapeBounds.right);
  const sy1 = Math.max(origin.y, shapeBounds.bottom);
  const scaleAbout = (pt, k) => [origin.x + ((pt.x - origin.x) * k), origin.y + ((pt.y - origin.y) * k)];

  const hiders = [];
  for (const { edge, bottom, top, x0, x1, y0, y1 } of candidates) {
    // Between the observer and the tile, and lower than the plane.
    if ((x1 < sx0) || (x0 > sx1) || (y1 < sy0) || (y0 > sy1) || !(bottom < f)) continue;
    const near = Math.max(1, Math.min(Math.hypot(edge.a.x - origin.x, edge.a.y - origin.y),
      Math.hypot(edge.b.x - origin.x, edge.b.y - origin.y)));
    const cap = (reach / near) + 1;
    const k1 = Math.max(1, (f - eye) / (top - eye));
    const k2 = (bottom > eye) ? Math.min(cap, (f - eye) / (bottom - eye)) : cap;
    if (!(k2 > k1)) continue;
    const polygon = new PIXI.Polygon([...scaleAbout(edge.a, k1), ...scaleAbout(edge.b, k1),
      ...scaleAbout(edge.b, k2), ...scaleAbout(edge.a, k2)]);
    if (Math.abs(polygon.signedArea()) < 1) continue;
    if (polygon.signedArea() < 0) polygon.reverseOrientation();
    const bounds = polygon.getBounds();
    // A band is a trapezoid: its two cut edges are the wall scaled about the eye, so parallel.
    if (bounds.intersects(shapeBounds)) hiders.push({ rings: [polygon], bounds, convex: true });
  }
  for (const surface of surfaces()) {
    if (!(surface.elevation > eye)) continue;
    if (!(surface.elevation < f)) break;
    const k = (f - eye) / (surface.elevation - eye);
    // The projection is a scale about the origin, so its bounds are the surface's, scaled.
    const b = surface.bounds;
    const x0 = origin.x + ((b.x - origin.x) * k);
    const y0 = origin.y + ((b.y - origin.y) * k);
    const bounds = new PIXI.Rectangle(x0, y0, b.width * k, b.height * k);
    if (!bounds.intersects(shapeBounds)) continue;
    const rings = surface.polygons.map((p) => {
      const pts = p.points;
      const out = new Array(pts.length);
      for (let i = 0; i < pts.length; i += 2) {
        out[i] = origin.x + ((pts[i] - origin.x) * k);
        out[i + 1] = origin.y + ((pts[i + 1] - origin.y) * k);
      }
      return new PIXI.Polygon(out);
    });
    hiders.push({ rings, bounds });
  }
  return hiders;
}

/**
 * Does any of a reveal shape clear its hiders? True when one of its grid samples (`SAMPLE_PER_SQUARE`
 * per grid-square side, inside the shape) lies outside every hider (even-odd per hider group). Replaced
 * a Clipper `difference` per tile for Whole tile (§ 13.4.3: 75 ms per vision refresh on the town).
 *
 * Searched as a quadtree over the grid, which gives the same answer as testing every sample: a block
 * whose four corner samples lie in one band (convex) is hidden whole, a block with no sample inside the
 * shape is skipped, and each block carries only the hiders whose bounds meet it. A roof deep behind a
 * town wall's many bands then costs tests along the seams between bands, not one per sample.
 */
function clearsWalls(shape, hiders) {
  if (!hiders.length) return true;
  const g = shape.grid;
  if (!g?.inside) return false;
  const { x0, y0, step } = g;
  const search = (i0, j0, i1, j1, list) => {
    if (!insideCount(g, i0, j0, i1, j1)) return false;
    const ax = x0 + (i0 * step);
    const ay = y0 + (j0 * step);
    const bx = x0 + ((i1 - 1) * step);
    const by = y0 + ((j1 - 1) * step);
    const near = [];
    for (const h of list) {
      const r = h.bounds;
      if ((bx < r.x) || (ax > r.right) || (by < r.y) || (ay > r.bottom)) continue;
      if (h.convex) {
        const ring = h.rings[0];
        if (ring.contains(ax, ay) && ring.contains(bx, ay) && ring.contains(bx, by) && ring.contains(ax, by)) return false;
      }
      near.push(h);
    }
    if (!near.length) return true;
    if ((i1 - i0 === 1) && (j1 - j0 === 1)) {
      // One sample, inside the shape, outside every band near it: hidden only by a surface.
      for (const h of near) {
        if (h.convex) continue;
        let inside = false;
        for (const ring of h.rings) if (ring.contains(ax, ay)) inside = !inside;
        if (inside) return false;
      }
      return true;
    }
    if ((i1 - i0) >= (j1 - j0)) {
      const mid = (i0 + i1) >> 1;
      return search(i0, j0, mid, j1, near) || search(mid, j0, i1, j1, near);
    }
    const mid = (j0 + j1) >> 1;
    return search(i0, j0, i1, mid, near) || search(i0, mid, i1, j1, near);
  };
  return search(0, 0, g.nx, g.ny, hiders);
}

/**
 * The part of a reveal shape that clears everything between it and the eye, as Clipper paths, or null
 * when the observer has no sweep config. One Clipper `difference` when anything hides it.
 */
function seenPart(visionSource, eye, f, shape, helpers, candidates) {
  const hiders = hidersFor(visionSource, eye, f, shape.bounds, helpers, candidates);
  if (!hiders) return null;
  const paths = shape.polygons.map(toPath);
  if (!hiders.length) return { paths, hiders: 0, ops: 0 };
  const c = new ClipperLib.Clipper();
  c.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  c.AddPaths(hiders.flatMap((h) => h.rings).map(toPath), ClipperLib.PolyType.ptClip, true);
  const out = new ClipperLib.Paths();
  c.Execute(ClipperLib.ClipType.ctDifference, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return { paths: out, hiders: hiders.length, ops: 1 };
}

/* -------------------------------------------- */
/*  The provider                                */
/* -------------------------------------------- */

/**
 * pf1-lighting's `revealed` provider: every reveal for one observer, merged into a few rings per tile
 * elevation, each ring tagged with that `elevation` so pf1-lighting lights it only by what reaches that
 * height (its §4.3.3). Called once per `los` (pf1-lighting caches on it), so the work here runs when
 * the observer's view changes.
 */
export function revealsFor(visionSource, helpers) {
  const t0 = performance.now();
  const eye = eyeOf(visionSource.object);
  if (!Number.isFinite(eye) || !visionSource.los?.points?.length) return null;
  const counts = { whole: 0, whole3d: 0, seen: 0, skipped: 0, clipped: 0, ops: 0 };
  const rings = [];
  for (const [elevation, piece] of revealedPieces(visionSource, eye, helpers, counts)) {
    rings.push(...revealRings(visionSource, elevation, piece, counts));
  }
  stats.builds++;
  stats.lastBuild = { observer: visionSource.object?.name, ...counts, rings: rings.length,
    ms: +(performance.now() - t0).toFixed(2) };
  return rings;
}

/** Elevation -> what one observer sees of the tiles at that height: whole shapes, and clipped paths. */
function revealedPieces(visionSource, eye, helpers, counts) {
  const { los, origin } = visionSource;
  const pieces = new Map();
  const pieceAt = (elevation) => {
    if (!pieces.has(elevation)) pieces.set(elevation, { shapes: [], paths: [] });
    return pieces.get(elevation);
  };
  // Gathered on first need, then shared by every tile.
  let edges;
  const candidates = () => (edges ??= candidateEdges(visionSource, eye, helpers));
  for (const surface of surfaces()) {
    if ((surface.kind !== "tile") || !(surface.elevation > eye)) continue;
    const tile = surface.source;
    const mode = revealModeOf(tile.document);
    if (mode === REVEAL_MODES.OFF) continue;
    if (tileOpened(tile)) {
      counts.skipped++;
      continue;
    }
    const shape = revealShape(tile);
    if (!shape.polygons.length) continue;
    if (!limitsReach(visionSource, shape, surface.elevation)) {
      counts.skipped++;
      continue;
    }

    // Whole tile: the flat view touching the art (Better Roofs' eave rule, no Clipper), or else any of
    // it clearing the walls in 3D, as over a town wall (§ 13.4.2).
    if (mode === REVEAL_MODES.WHOLE) {
      if (artSeen(los, origin, shape)) {
        pieceAt(surface.elevation).shapes.push(shape);
        counts.whole++;
        continue;
      }
      const hiders = hidersFor(visionSource, eye, surface.elevation, shape.bounds, helpers, candidates());
      if (!hiders || !clearsWalls(shape, hiders)) continue;
      pieceAt(surface.elevation).shapes.push(shape);
      counts.whole3d++;
      continue;
    }

    // Seen part: the shape minus everything that hides its plane from this eye.
    const part = seenPart(visionSource, eye, surface.elevation, shape, helpers, candidates());
    counts.ops += part?.ops ?? 0;
    if (part?.paths.length) {
      pieceAt(surface.elevation).paths.push(...part.paths);
      counts.seen++;
    }
  }
  return pieces;
}

/** One elevation's pieces as merged rings, cut to Limits' reach. */
function revealRings(visionSource, elevation, piece, counts) {
  // § 13.4.4: the same rings for the same tiles, so everything downstream can tell nothing changed.
  const wholeOnly = !piece.paths.length;
  const known = wholeOnly ? wholeUnions.get(elevation) : null;
  let made;
  if (known && (known.shapes.length === piece.shapes.length) && known.shapes.every((s, i) => s === piece.shapes[i])) {
    made = known.rings;
  } else {
    const c = new ClipperLib.Clipper();
    c.AddPaths([...piece.paths, ...piece.shapes.flatMap((shape) => shape.polygons.map(toPath))], ClipperLib.PolyType.ptSubject, true);
    const out = new ClipperLib.Paths();
    c.Execute(ClipperLib.ClipType.ctUnion, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
    counts.ops++;
    made = toPolygons(out);
    for (const ring of made) ring.elevation = elevation;
    if (wholeOnly) wholeUnions.set(elevation, { shapes: piece.shapes, rings: made });
  }
  // § 13.4.6: nothing past Limits' reach, in any mode.
  const shown = clipToReach(visionSource, made, elevation);
  if (shown !== made) {
    counts.ops++;
    counts.clipped++;
    for (const ring of shown) ring.elevation = elevation;
  }
  return shown;
}

/**
 * Console: why each surface tile is or is not revealed to one observer. One row per tile; `area` is
 * the revealed area in square grid units, before pf1-lighting trims it.
 */
export function explainReveals(visionSource, helpers) {
  const eye = eyeOf(visionSource?.object);
  const los = visionSource?.los;
  if (!Number.isFinite(eye) || !los?.points?.length) return [];
  const origin = visionSource.origin;
  const cell = canvas.dimensions.size ** 2;
  const areaOf = (paths) => Math.round(Math.abs(signedAreaOf(paths)) / (scale() ** 2) / cell * 10) / 10;
  const rows = [];
  for (const surface of surfaces()) {
    if (surface.kind !== "tile") continue;
    const tile = surface.source;
    const mode = revealModeOf(tile.document);
    const row = { tile: tile.id, art: tile.document.texture?.src?.split("/").pop(), elevation: surface.elevation,
      eye: Math.round(eye * 100) / 100, occlusion: tile.mesh?.occlusionMode, mode, result: "", area: 0 };
    rows.push(row);
    if (!(surface.elevation > eye)) {
      row.result = "below the eye: seen directly, never revealed";
      continue;
    }
    if (mode === REVEAL_MODES.OFF) {
      row.result = "Reveal is Off";
      continue;
    }
    const opened = openedReason(tile);
    if (opened) {
      row.result = `opened: ${opened}`;
      continue;
    }
    const shape = revealShape(tile);
    const raw = tileShape(tile, { resolution: REVEAL_RESOLUTION, threshold: REVEAL_CUTOFF });
    const box = (r) => (r ? [r.x, r.y, r.width, r.height].map((v) => Math.round(v)) : null);
    row.tileBounds = box(tile.bounds);
    row.tracedRings = raw?.loops.length ?? 0;
    row.tracedBounds = box(raw?.bounds);
    row.shapeRings = shape.polygons.length;
    row.shapeBounds = box(shape.bounds);
    if (!shape.polygons.length) {
      row.result = raw ? "no reveal shape: the inset removed it all" : "no reveal shape: nothing traced at the 0.99 cutoff";
      continue;
    }
    // How many los vertices lie within the shape's bounds (padded as artSeen pads them).
    const pad = SEEN_NUDGE_PX + 1;
    let near = 0;
    for (let i = 0; i < los.points.length; i += 2) {
      const x = los.points[i];
      const y = los.points[i + 1];
      if ((x >= shape.bounds.x - pad) && (x <= shape.bounds.right + pad) && (y >= shape.bounds.y - pad) && (y <= shape.bounds.bottom + pad)) near++;
    }
    row.losVerticesNear = near;
    const flat = (mode === REVEAL_MODES.WHOLE) && artSeen(los, origin, shape);
    const part = flat ? null : seenPart(visionSource, eye, surface.elevation, shape, helpers);
    const clear = part ? areaOf(part.paths) : 0;
    row.hiders = part?.hiders ?? 0;
    row.clearsWalls = clear;
    if (mode === REVEAL_MODES.WHOLE) {
      if (flat) row.result = "revealed whole: its art is in the flat view";
      else if (part && clearsWalls(shape, hidersFor(visionSource, eye, surface.elevation, shape.bounds, helpers) ?? [])) {
        row.result = "revealed whole: part of it clears the walls";
      }
      else {
        row.result = `not revealed: none of it clears the walls (${row.hiders} hiders)`;
        continue;
      }
      row.area = areaOf(shape.polygons.map(toPath));
      continue;
    }
    row.area = clear;
    row.result = clear ? `seen part, ${row.hiders} hiders` : `seen part: all hidden by ${row.hiders} hiders`;
  }
  return rows;
}

let shapeOverlay = null;

/** Console: draw every surface tile's reveal shape (green) over its bounds (gray); returns the count. */
export function drawRevealShapes() {
  clearRevealShapeOverlay();
  shapeOverlay = new PIXI.Graphics();
  let count = 0;
  for (const surface of surfaces()) {
    if (surface.kind !== "tile") continue;
    const tile = surface.source;
    const b = tile.bounds;
    shapeOverlay.lineStyle(2, 0x888888, 1).drawRect(b.x, b.y, b.width, b.height);
    for (const p of revealShape(tile).polygons) {
      if (p.signedArea() > 0) shapeOverlay.lineStyle(3, 0x33dd55, 1).beginFill(0x33dd55, 0.2).drawPolygon(p.points).endFill();
      else shapeOverlay.lineStyle(3, 0xdd3355, 1).drawPolygon(p.points);
    }
    count++;
  }
  canvas.interface.addChild(shapeOverlay);
  return count;
}

export function clearRevealShapeOverlay() {
  if (!shapeOverlay) return;
  shapeOverlay.parent?.removeChild(shapeOverlay);
  shapeOverlay.destroy();
  shapeOverlay = null;
}

/* -------------------------------------------- */
/*  Keeping pf1-lighting current                */
/* -------------------------------------------- */

// pf1-lighting caches a provider's answer on `los`, so anything else that changes a reveal must call
// `invalidate`: a tile being opened or closed (occlusion, hover), the setting, surfaces changing.
let lastOpenSignature = "";

/** The tiles that could reveal, opened or not, as a string; compared to catch any change. */
function openSignature() {
  const parts = [];
  for (const surface of surfaces()) {
    if (surface.kind !== "tile") continue;
    const tile = surface.source;
    if (revealModeOf(tile.document) === REVEAL_MODES.OFF) continue;
    if (tileOpened(tile)) parts.push(tile.id);
  }
  return parts.join(",");
}

/** Call after occlusion updates and on each frame's hover check; invalidates only on a change. */
export function checkOpened(invalidate) {
  if (!canvas?.ready) return;
  const signature = openSignature();
  if (signature === lastOpenSignature) return;
  lastOpenSignature = signature;
  invalidate();
}

/**
 * Trace every reveal shape ahead of need, one tile per idle slice (§ 13.4.3): a full-resolution trace
 * is a GPU readback plus a trace and an inset per texture, which otherwise lands on the first token
 * click after a load.
 */
export function warmRevealShapes() {
  const idle = globalThis.requestIdleCallback ?? ((fn) => setTimeout(fn, 50));
  const queue = surfaces().filter((s) => (s.kind === "tile") && (revealModeOf(s.source.document) !== REVEAL_MODES.OFF));
  const next = () => {
    const surface = queue.shift();
    if (!surface || !canvas?.ready) return;
    try {
      revealShape(surface.source);
    } catch (error) {
      console.error(`${MODULE_ID} | sight-over-walls: reveal shape warm-up failed`, error);
    }
    idle(next);
  };
  idle(next);
}

/** Drop the cached reveal shapes (tile edits are caught by the surface generation). */
export function clearRevealShapes() {
  shapes.clear();
  wholeUnions.clear();
}

export const revealStats = () => ({ ...stats, shapesCached: shapes.size });
