// Holes seen from above (§ 19.1): the part of a pit's floor its near edge hides. A point down there shows
// when the line from the eye crosses the rim's plane inside the opening, so what shows is the opening
// scaled about the eye. Reckoned from the corners of the observer's space too: a creature standing at the
// edge can lean over and see all of it.

import { openings } from "./surfaces.mjs";
import { seeHeight } from "./settings.mjs";
import { clipperOp, normalizedCarve } from "./umbras.mjs";

// Scale cap for an eye barely over the rim, whose lines land nowhere but straight below.
const MAX_SCALE = 1000;

/** The center and corners of the observer's space. */
function eyePoints({ x, y }, token) {
  const w = (token?.w ?? 0) / 2;
  const h = (token?.h ?? 0) / 2;
  return [[x, y], [x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]];
}

/**
 * What the edges of each hole hide from one observer.
 * @returns {{top: number, bottom: number, polygons: PIXI.Polygon[]}[]}  Outer rings positive, holes opposite
 */
export function hiddenInHoles({ eye, origin, token, bounds }) {
  const out = [];
  const scalingFactor = CONST.CLIPPER_SCALING_FACTOR;
  const { ctUnion, ctDifference } = ClipperLib.ClipType;
  for (const { top, bottom, polygons } of openings()) {
    // An eye at or under the rim: the hole's walls are in its flat sweep.
    if (!polygons?.length || !(eye > top)) continue;
    if (bounds && !polygons.some((p) => p.getBounds().intersects(bounds))) continue;
    const floor = bottom + seeHeight();
    if (!(floor < top)) continue;
    const k = Math.min((eye - floor) / (eye - top), MAX_SCALE);
    const area = clipperOp(ctUnion, polygons.map((p) => p.toClipperPoints({ scalingFactor })), []);
    // The offset is constant: scaling about a point is scaling about zero, then a shift.
    const shows = eyePoints(origin, token).flatMap(([x, y]) => area.map((path) => path.map(({ X, Y }) => ({
      X: Math.round((X * k) - (x * scalingFactor * (k - 1))),
      Y: Math.round((Y * k) - (y * scalingFactor * (k - 1))),
    }))));
    const hidden = normalizedCarve(clipperOp(ctDifference, area, clipperOp(ctUnion, shows, []))
      .map((path) => PIXI.Polygon.fromClipperPoints(path, { scalingFactor })));
    if (hidden.length) out.push({ top, bottom, polygons: hidden });
  }
  return out;
}

/** Whether a token there is over a hole rather than down in it, so what the edge hides isn't under its feet. */
export const overHole = ({ holes }, { x, y }, feet) => !!holes?.some(({ top, polygons }) =>
  (feet >= top - 1e-6) && polygons.reduce((inside, p) => (p.contains(x, y) ? !inside : inside), false));
