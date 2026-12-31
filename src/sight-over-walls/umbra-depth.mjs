// Depth shading for wall umbras (§ 14.5): each band as a mesh carrying the height its hidden part
// reaches, for pf1-lighting to fog by depth.

import { sceneHeightsOn } from "../heights/heights.mjs";
import { isEnabled, umbrasEnabled, fullDepth } from "./settings.mjs";
import { umbraSetFor } from "./umbras.mjs";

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

  const flat = (polygon, depth) => {
    const p = polygon.points;
    const base = points.length / 2;
    for (let i = 0; i < p.length; i += 2) {
      points.push(p[i], p[i + 1]);
      depths.push(depth);
    }
    for (const index of PIXI.utils.earcut(p)) indices.push(base + index);
  };

  for (const band of bands) {
    // § 19.1: a hole's floor. Its inner rings are filled too, but the carve leaves them out.
    if (band.polygons) {
      for (const polygon of band.polygons) flat(polygon, (band.top - band.floor) / full);
      continue;
    }
    if (!band.surface) {
      quad(band.a, band.b, band.k1, band.k2, band.top, band.floor);
      continue;
    }
    const footDepth = (band.top - band.floor) / full;
    for (const polygon of band.surface.polygons) {
      const p = polygon.points;
      flat(polygon, footDepth);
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
export function provideUmbraDepth(visionSource) {
  if (!umbrasEnabled() || !isEnabled()) return null;
  if (!sceneHeightsOn(canvas.scene)) return null;
  return depthMeshFor(umbraSetFor(visionSource));
}
