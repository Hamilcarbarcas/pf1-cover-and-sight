// Cover geometry (DESIGN.md § 10.10). Pure: no Foundry globals, so it runs under node.
//
// Units: x/y in canvas pixels, heights in scene units (feet), `pxPerFt` converts between them.
//
// A wall:     { id, a: {x, y}, b: {x, y}, bottom, top, loe: "block" | "cover" | "none" }
// A body:     { id, squares: Rect[], bounds: Rect, bottom, top, eye, size, downed }
// A Rect:     { x, y, width, height }
// The world:  { walls, creatures, pxPerFt, partialCover, improvedCover, columns,
//               softCover: { downed, downedSizes, body }, thresholds?: { partial, cover, improved },
//               outerCorners?: boolean }

export const GRADES = Object.freeze(["none", "partial", "cover", "improved", "total"]);
export const AC = Object.freeze({ none: 0, partial: 2, cover: 4, improved: 8, total: null });
const RANK = Object.fromEntries(GRADES.map((g, i) => [g, i]));

/** Default average hidden fraction of the lines at which each grade starts (§ 10.10); settings override. */
export const THRESHOLDS = Object.freeze({ partial: 0.2, cover: 0.5, improved: 0.9 });

const EPS = 1e-6;
/** Corners are pulled this far into their square, so walls flush with a token's edge are crossed. */
const INSET = 0.005;
/** Soft cover: a creature's body is the ellipse this fraction of its space across, centered in it. */
export const SOFT_BODY = 0.6;
/** Rays aimed this far (px) either side of a wall's end, to find gaps the samples miss. */
const NUDGE = 0.5;
/** PF1 size index: Tiny. */
const TINY = 2;

/* -------------------------------------------- */
/*  Primitives                                  */
/* -------------------------------------------- */

/** Parameter along p→q where it crosses wall a→b strictly inside p→q, or null. */
export function crossT(p, q, a, b) {
  const rx = q.x - p.x;
  const ry = q.y - p.y;
  const sx = b.x - a.x;
  const sy = b.y - a.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((a.x - p.x) * sy - (a.y - p.y) * sx) / den;
  const u = ((a.x - p.x) * ry - (a.y - p.y) * rx) / den;
  if (t <= EPS || t >= 1 - EPS || u < -1e-9 || u > 1 + 1e-9) return null;
  return t;
}

/** Liang–Barsky: the parameter span of p→q inside an axis-aligned box, or null. */
function clipSegment(p, q, minX, minY, maxX, maxY) {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  let t0 = 0;
  let t1 = 1;
  for (const [pp, qq] of [[-dx, p.x - minX], [dx, maxX - p.x], [-dy, p.y - minY], [dy, maxY - p.y]]) {
    if (pp === 0) {
      if (qq < 0) return null;
      continue;
    }
    const r = qq / pp;
    if (pp < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return null;
  }
  return t1 - t0 > EPS ? [t0, t1] : null;
}

const clipRect = (p, q, r) => clipSegment(p, q, r.x, r.y, r.x + r.width, r.y + r.height);

/** The part [t0, t1] of segment p→q inside the ellipse with center (cx, cy) and radii rx, ry, or null. */
function clipEllipse(p, q, cx, cy, rx, ry) {
  if (rx <= EPS || ry <= EPS) return null;
  const dx = (q.x - p.x) / rx;
  const dy = (q.y - p.y) / ry;
  const ux = (p.x - cx) / rx;
  const uy = (p.y - cy) / ry;
  const a = dx * dx + dy * dy;
  if (a <= EPS * EPS) return null;
  const b = 2 * (ux * dx + uy * dy);
  const c = ux * ux + uy * uy - 1;
  const disc = b * b - 4 * a * c;
  if (disc <= 0) return null;
  const root = Math.sqrt(disc);
  const t0 = Math.max((-b - root) / (2 * a), 0);
  const t1 = Math.min((-b + root) / (2 * a), 1);
  return t1 - t0 > EPS ? [t0, t1] : null;
}

const turn = (o, a, b) => ((a.x - o.x) * (b.y - o.y)) - ((a.y - o.y) * (b.x - o.x));

/** Convex hull of points, monotone chain; every point inside has turn ≥ 0 against each edge. */
function convexHull(points) {
  const pts = [...points].sort((a, b) => (a.x - b.x) || (a.y - b.y));
  if (pts.length < 3) return pts;
  const half = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length >= 2 && turn(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half([...pts].reverse())];
}

const rectCorners = (r, pad) => [
  { x: r.x - pad, y: r.y - pad }, { x: r.x + r.width + pad, y: r.y - pad },
  { x: r.x + r.width + pad, y: r.y + r.height + pad }, { x: r.x - pad, y: r.y + r.height + pad },
];

/**
 * § 10.18: the hull of two bodies' footprints. Every line from one to the other lies inside it, so a
 * wall that doesn't reach it can't matter (the box around both is far larger for a diagonal pair).
 */
export function hullBetween(a, b, pad = 2) {
  return convexHull([...rectCorners(a.bounds, pad), ...rectCorners(b.bounds, pad)]);
}

export function insideHull(hull, p) {
  for (let i = 0; i < hull.length; i++) if (turn(hull[i], hull[(i + 1) % hull.length], p) < 0) return false;
  return true;
}

function segmentsMeet(p, q, a, b) {
  const d1 = turn(a, b, p);
  const d2 = turn(a, b, q);
  const d3 = turn(p, q, a);
  const d4 = turn(p, q, b);
  return ((d1 <= 0 && d2 >= 0) || (d1 >= 0 && d2 <= 0)) && ((d3 <= 0 && d4 >= 0) || (d3 >= 0 && d4 <= 0));
}

/** Does segment a→b reach the hull (an end inside, or crossing an edge)? */
export function segmentMeetsHull(hull, a, b) {
  if (insideHull(hull, a) || insideHull(hull, b)) return true;
  for (let i = 0; i < hull.length; i++) if (segmentsMeet(a, b, hull[i], hull[(i + 1) % hull.length])) return true;
  return false;
}

/** The corners of a rect, pulled slightly toward its center. */
export function cornersOf(rect) {
  const dx = rect.width * INSET;
  const dy = rect.height * INSET;
  return [
    { x: rect.x + dx, y: rect.y + dy },
    { x: rect.x + rect.width - dx, y: rect.y + dy },
    { x: rect.x + rect.width - dx, y: rect.y + rect.height - dy },
    { x: rect.x + dx, y: rect.y + rect.height - dy },
  ];
}

const centerOf = (rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

/** Every distinct corner of a body's squares: where an attacker may aim from. */
function aimPoints(body) {
  const seen = new Map();
  for (const square of body.squares) {
    for (const c of cornersOf(square)) seen.set(`${Math.round(c.x)},${Math.round(c.y)}`, c);
  }
  return [...seen.values()];
}

/**
 * The four outer corners of a body's space, each with the square it belongs to. Without that square, a
 * wall inside the space would not hide the corner behind it.
 */
function outerCornersOf(body) {
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy], i) => {
    const reach = (r) => sx * (r.x + r.width / 2) + sy * (r.y + r.height / 2);
    const square = body.squares.reduce((a, b) => (reach(b) > reach(a) ? b : a));
    return { c: cornersOf(square)[i], square, weight: 1 };
  });
}

/**
 * Every corner of every square of a body, with its square. Squares sharing a grid corner share its
 * weight, so each grid corner counts once; each square keeps its own line to it, since a wall between
 * two of them hides only one side.
 */
function gridCornersOf(body) {
  const out = [];
  const shared = new Map();
  for (const square of body.squares) {
    const { x, y, width, height } = square;
    const at = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
    cornersOf(square).forEach((c, i) => {
      const key = at[i].map(Math.round).join();
      shared.set(key, (shared.get(key) ?? 0) + 1);
      out.push({ c, square, key });
    });
  }
  return out.map(({ c, square, key }) => ({ c, square, weight: 1 / shared.get(key) }));
}

/** Sample columns over a body's footprint, `n` per square side. */
function columnsOf(body, n) {
  const out = [];
  for (const square of body.squares) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        out.push({ x: square.x + ((i + 0.5) / n) * square.width, y: square.y + ((j + 0.5) / n) * square.height });
      }
    }
  }
  return out;
}

/** Length of the union of intervals, clipped to [lo, hi]. */
function unionLength(intervals, lo, hi) {
  const clipped = intervals
    .map(([a, b]) => [Math.max(a, lo), Math.min(b, hi)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of clipped) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
}

const bodyHeight = (body) => Math.max(body.top - body.bottom, 0.01);

/**
 * The heights at the contact point (s = 1) hidden by something at fraction `s` of the way there
 * whose own heights are [bottom, top], seen from `eye`: eye + (z − eye)·s ∈ [bottom, top].
 */
const projected = (eye, s, bottom, top) => [eye + (bottom - eye) / s, eye + (top - eye) / s];

/* -------------------------------------------- */
/*  One line (§ 10.10)                          */
/* -------------------------------------------- */

/**
 * The line from aim point `p` toward target corner `c`, judged where it first touches the target's
 * square. Returns the contact point, the heights hidden there by each kind of obstacle, and which
 * walls and creatures did it. `space`: where the line meets the target, when that is more than the one
 * square; walls inside the space still hide the squares behind them.
 */
function judgeLine(p, eye, c, square, target, { walls, creatures, body = SOFT_BODY }, space = square) {
  const tContact = clipRect(p, c, space)?.[0] ?? 1;
  const tSquare = space === square ? tContact : clipRect(p, c, square)?.[0] ?? 1;
  const contact = { x: p.x + (c.x - p.x) * tContact, y: p.y + (c.y - p.y) * tContact };
  const strong = [];
  const weak = [];
  const weakWalls = [];
  const wallIds = [];
  const creatureIds = [];

  for (const wall of walls) {
    const t = crossT(p, c, wall.a, wall.b);
    // Up to the square, plus a hair: a wall flush with its edge sits right on it.
    if (t === null || t > tSquare + 1e-3) continue;
    const s = Math.min(t / tContact, 1);
    if (s <= EPS) continue;
    const span = projected(eye, s, wall.bottom, wall.top);
    (wall.loe === "block" ? strong : weak).push(span);
    if (wall.loe !== "block") weakWalls.push(span);
    wallIds.push(wall.id);
  }

  for (const creature of creatures) {
    // A body, not its whole space: a line skimming the edge of a neighbor's square doesn't count.
    const r = creature.bounds;
    const inside = clipEllipse(p, contact, r.x + r.width / 2, r.y + r.height / 2, (r.width * body) / 2, (r.height * body) / 2);
    if (!inside) continue;
    const s0 = Math.max(inside[0], EPS);
    const s1 = Math.max(inside[1], EPS);
    // Each end of the projection is monotonic in s, so the union over the span is its two ends' hull.
    const [a0, b0] = projected(eye, s0, creature.bottom, creature.top);
    const [a1, b1] = projected(eye, s1, creature.bottom, creature.top);
    weak.push([Math.min(a0, a1), Math.max(b0, b1)]);
    creatureIds.push(creature.id);
  }

  const lo = target.bottom;
  const hi = target.bottom + bodyHeight(target);
  const h = bodyHeight(target);
  const hidden = unionLength([...strong, ...weak], lo, hi) / h;
  return {
    from: p, to: c, contact,
    hiddenStrong: unionLength(strong, lo, hi) / h,
    hidden,
    hiddenWalls: creatureIds.length ? unionLength([...strong, ...weakWalls], lo, hi) / h : hidden,
    walls: wallIds,
    creatures: creatureIds,
  };
}

/* -------------------------------------------- */
/*  Who counts                                  */
/* -------------------------------------------- */

const coverWalls = (walls) => walls.filter((w) => w.loe === "block" || w.loe === "cover");
const effectWalls = (walls) => walls.filter((w) => w.loe === "block");

/**
 * Creatures that can give the target soft cover (Q10, Q11): not the two involved, not Tiny or
 * smaller, not more than one size smaller than the target, and prone or dead only when at least
 * `downedSizes` larger than the target (if that rule is on).
 */
export function softCoverers(attacker, target, world) {
  const rule = world.softCover ?? { downed: true, downedSizes: 1 };
  return (world.creatures ?? []).filter((c) => {
    if (c.id === attacker.id || c.id === target.id) return false;
    if (c.size <= TINY) return false;
    if (c.size < target.size - 1) return false;
    if (rule.downed && c.downed && c.size < target.size + (rule.downedSizes ?? 1)) return false;
    return true;
  });
}

/* -------------------------------------------- */
/*  Line of effect (C8)                         */
/* -------------------------------------------- */

/** Fraction of the target's height visible at `q` from `p`, past `walls`, in plain perspective. */
function exposedAt(p, eye, q, target, walls) {
  const intervals = [];
  for (const wall of walls) {
    const t = crossT(p, q, wall.a, wall.b);
    if (t !== null) intervals.push(projected(eye, t, wall.bottom, wall.top));
  }
  return 1 - unionLength(intervals, target.bottom, target.bottom + bodyHeight(target)) / bodyHeight(target);
}

/** Points in the target's footprint reached by rays aimed just past each wall end (gaps, slits). */
function gapProbes(p, target, ends) {
  const out = [];
  const reach = 4 * Math.hypot(target.bounds.width, target.bounds.height)
    + Math.hypot(target.bounds.x - p.x, target.bounds.y - p.y);
  for (const end of ends) {
    const dx = end.x - p.x;
    const dy = end.y - p.y;
    const len = Math.hypot(dx, dy);
    if (len < EPS) continue;
    const nx = -dy / len;
    const ny = dx / len;
    for (const side of [-NUDGE, NUDGE]) {
      const aim = { x: end.x + nx * side, y: end.y + ny * side };
      const far = { x: p.x + ((aim.x - p.x) / len) * reach, y: p.y + ((aim.y - p.y) / len) * reach };
      for (const square of target.squares) {
        const span = clipRect(p, far, square);
        if (!span) continue;
        const t = (span[0] + span[1]) / 2;
        out.push({ x: p.x + (far.x - p.x) * t, y: p.y + (far.y - p.y) * t });
      }
    }
  }
  return out;
}

/** Is any part of the target reachable from any part of the attacker past walls that block line of effect? */
export function hasLineOfEffect(attacker, target, world) {
  const walls = effectWalls(world.walls ?? []);
  if (!walls.length) return true;
  const from = [...aimPoints(attacker), ...attacker.squares.map(centerOf)];
  // § 10.18: the cheap samples first, from every point; most pairs with line of effect stop here.
  const columns = columnsOf(target, world.columns ?? 4);
  for (const p of from) {
    for (const q of columns) if (exposedAt(p, attacker.eye, q, target, walls) > EPS) return true;
  }
  // Then gaps the samples miss. A ray past a wall end reaches the target only if that end lies
  // between the two, inside their hull; ends anywhere else can't open a gap.
  const hull = hullBetween(attacker, target, NUDGE + 1);
  const seen = new Set();
  const ends = [];
  for (const wall of walls) {
    for (const end of [wall.a, wall.b]) {
      const key = `${end.x},${end.y}`;
      if (seen.has(key) || !insideHull(hull, end)) continue;
      seen.add(key);
      ends.push(end);
    }
  }
  if (!ends.length) return false;
  for (const p of from) {
    for (const q of gapProbes(p, target, ends)) if (exposedAt(p, attacker.eye, q, target, walls) > EPS) return true;
  }
  return false;
}

/* -------------------------------------------- */
/*  The grade                                   */
/* -------------------------------------------- */

/** The grade an average hidden fraction earns, before line of effect. */
export function gradeFor(hidden, world) {
  const t = { ...THRESHOLDS, ...(world.thresholds ?? {}) };
  if (hidden >= t.improved && world.improvedCover !== false) return "improved";
  if (hidden >= t.cover) return "cover";
  if (hidden >= t.partial) return world.partialCover !== false ? "partial" : "cover";
  return "none";
}

/** Average over the lines by weight (1 when a line has none). */
function mean(lines, key) {
  let sum = 0;
  let total = 0;
  for (const line of lines) {
    const weight = line.weight ?? 1;
    sum += line[key] * weight;
    total += weight;
  }
  return total ? sum / total : 0;
}
const maxRank = (a, b) => (RANK[a] >= RANK[b] ? a : b);
const minRank = (a, b) => (RANK[a] <= RANK[b] ? a : b);

/**
 * One set of lines graded. Walls that block line of effect count in full; "Cover only" walls and
 * creatures can raise the grade at most to cover (soft cover, bars). `hard`: the walls' own share.
 */
function gradeLines(lines, world) {
  const hidden = mean(lines, "hidden");
  const strong = gradeFor(mean(lines, "hiddenStrong"), world);
  const grade = maxRank(strong, minRank(gradeFor(hidden, world), "cover"));
  const hard = maxRank(strong, minRank(gradeFor(mean(lines, "hiddenWalls"), world), "cover"));
  return { grade, hard, hidden, soft: RANK[grade] > RANK[strong] && lines.some((l) => l.creatures.length) };
}

const better = (a, b) => (RANK[a.grade] - RANK[b.grade]) || (a.hidden - b.hidden);
const worse = (a, b) => -better(a, b);

/**
 * Ranged and reach (§ 10.35): for each point the attacker may aim from, the lines to the target's whole
 * space. `outerCorners`: both sides use only the four outer corners of their space (rules as
 * written); otherwise every grid corner. The same for creatures of one square.
 */
function* rangedLines(attacker, target, scene, outerCorners) {
  const from = outerCorners ? outerCornersOf(attacker).map(({ c }) => c) : aimPoints(attacker);
  const to = outerCorners ? outerCornersOf(target) : gridCornersOf(target);
  for (const point of from) {
    const lines = to.map(({ c, square, weight }) =>
      ({ ...judgeLine(point, attacker.eye, c, square, target, scene, target.bounds), weight }));
    yield { point, lines };
  }
}

/**
 * The attacker's result against the target. Ranged and reach (C3): the attacker picks its best corner,
 * and the lines to the target's whole space are averaged (`world.outerCorners`: which corners).
 * Adjacent melee (C2): every corner of the attacker's square counts, so its worst corner decides;
 * each side picks a square (C6); creatures don't count.
 * @param {object} attacker  body
 * @param {object} target    body
 * @param {object} world
 * @param {{mode: "melee"|"ranged"|"reach"}} options
 */
export function assessCover(attacker, target, world, { mode = "ranged" } = {}) {
  const walls = coverWalls(world.walls ?? []);
  const lineOfEffect = hasLineOfEffect(attacker, target, world);
  const melee = mode === "melee";
  const body = Number.isFinite(world.softCover?.body) ? world.softCover.body : SOFT_BODY;
  const scene = { walls, creatures: melee ? [] : softCoverers(attacker, target, world), body };
  const judge = (p, square) => cornersOf(square).map((c) => judgeLine(p, attacker.eye, c, square, target, scene));
  let best = null;

  if (melee) {
    for (const own of attacker.squares) {
      for (const square of target.squares) {
        let worst = null;
        for (const p of cornersOf(own)) {
          const lines = judge(p, square);
          const result = { ...gradeLines(lines, world), point: p, square, lines };
          if (!worst || worse(result, worst) < 0) worst = result;
        }
        if (!best || better(worst, best) < 0) best = worst;
      }
    }
  } else {
    for (const { point, lines } of rangedLines(attacker, target, scene, world.outerCorners)) {
      const result = { ...gradeLines(lines, world), point, square: target.bounds, lines };
      if (!best || better(result, best) < 0) best = result;
    }
  }

  if (!best) best = { grade: "none", hard: "none", hidden: 0, soft: false, point: null, square: null, lines: [] };
  const grade = lineOfEffect ? best.grade : "total";
  return { ...best, grade, hard: lineOfEffect ? best.hard : "total", ac: AC[grade], exposure: 1 - best.hidden, lineOfEffect, mode };
}

/**
 * Concealment from walls (§ 10.11, K1): the ranged cover lines, judged the same way, against walls that
 * block sight but not attacks. The attacker picks its corner. Returns the least average hidden
 * fraction, 0 to 1.
 */
export function obscuredBy(attacker, target, walls, { outerCorners = false } = {}) {
  if (!walls.length) return 0;
  const scene = { walls: walls.map((w) => ({ ...w, loe: "block" })), creatures: [] };
  let best = 1;
  for (const { lines } of rangedLines(attacker, target, scene, outerCorners)) {
    best = Math.min(best, mean(lines, "hidden"));
    if (best === 0) return 0;
  }
  return best;
}

/** Are two bodies' footprints touching (adjacent or overlapping), within `reachFt` vertically? */
export function adjacent(a, b, world, reachFt = 5) {
  const slack = 1;
  const r1 = a.bounds;
  const r2 = b.bounds;
  const touching = r1.x <= r2.x + r2.width + slack && r2.x <= r1.x + r1.width + slack
    && r1.y <= r2.y + r2.height + slack && r2.y <= r1.y + r1.height + slack;
  if (!touching) return false;
  const gap = Math.max(0, Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top));
  return gap <= reachFt;
}
