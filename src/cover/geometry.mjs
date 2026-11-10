// Cover geometry (DESIGN.md § 3.3, § 3.4). Pure: no Foundry globals, so it runs under node.
//
// Units: x/y in canvas pixels, heights in scene units (feet), `pxPerFt` converts between them.
//
// A wall:     { id, a: {x, y}, b: {x, y}, bottom, top, loe: "block" | "cover" | "none" }
// A body:     { id, squares: Rect[], bounds: Rect, bottom, top, eye, size, downed }
// A Rect:     { x, y, width, height }
// The world:  { walls, creatures, pxPerFt, partialCover, columns, softCover: { downed, downedSizes } }

export const GRADES = Object.freeze(["none", "partial", "cover", "improved", "total"]);
export const AC = Object.freeze({ none: 0, partial: 2, cover: 4, improved: 8, total: null });
const RANK = Object.fromEntries(GRADES.map((g, i) => [g, i]));

const EPS = 1e-6;
/** Fraction of the body a wall must hide on one line for that line to count as blocked (§ 3.4.1). */
export const MIN_BLOCK = 0.1;
/** C4: low obstacles give cover only within this distance of the target. */
const LOW_RANGE_FT = 30;
/** Corners are pulled this far into their square, so walls flush with a token's edge are crossed. */
const INSET = 0.005;
/** Soft cover: a creature's footprint is shrunk by this much, so lines grazing a border don't count. */
const GRAZE = 0.02;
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

/* -------------------------------------------- */
/*  One line                                    */
/* -------------------------------------------- */

/**
 * The heights on the target's vertical line at `q` that walls hide from an eye at `p` (height `eye`).
 * Each crossing at t hides the target heights z whose sightline passes the wall within its range:
 * eye·(1−t) + z·t ∈ [bottom, top].
 * @returns {{intervals: number[][], walls: object[]}}
 */
function hiddenOnLine(p, eye, q, target, walls, world, { lowRule = true } = {}) {
  const intervals = [];
  const hit = [];
  const length = Math.hypot(q.x - p.x, q.y - p.y);
  const half = target.bottom + (target.top - target.bottom) / 2;
  for (const wall of walls) {
    const t = crossT(p, q, wall.a, wall.b);
    if (t === null) continue;
    if (wall.top <= half) {
      // C4: a low wall covers only within 30 ft of the target, and not when the attacker is closer to it.
      if (lowRule) {
        const toTarget = ((1 - t) * length) / world.pxPerFt;
        const toAttacker = (t * length) / world.pxPerFt;
        if (toTarget > LOW_RANGE_FT || toAttacker < toTarget) continue;
      }
      // § 3.4.1: one that counts hides the body up to its top, seen level, whatever the attacker's eye.
      intervals.push([wall.bottom, wall.top]);
      hit.push(wall);
      continue;
    }
    const lo = (wall.bottom - eye * (1 - t)) / t;
    const hi = (wall.top - eye * (1 - t)) / t;
    intervals.push([lo, hi]);
    hit.push(wall);
  }
  return { intervals, walls: hit };
}

const bodyHeight = (body) => Math.max(body.top - body.bottom, 0.01);

/** Fraction of the target's height visible on the line p→q. */
function exposedOnLine(p, eye, q, target, walls, world, options) {
  const { intervals } = hiddenOnLine(p, eye, q, target, walls, world, options);
  return 1 - unionLength(intervals, target.bottom, target.bottom + bodyHeight(target)) / bodyHeight(target);
}

/** C1/C2: does a wall block this RAW line? */
function lineBlocked(p, eye, q, target, walls, world, options) {
  const { intervals, walls: hit } = hiddenOnLine(p, eye, q, target, walls, world, options);
  const hidden = unionLength(intervals, target.bottom, target.bottom + bodyHeight(target));
  return { blocked: hidden >= MIN_BLOCK * bodyHeight(target), walls: hit };
}

/** C5: does a creature stand in this RAW line? Heights run from the eye to the target's middle. */
function softOnLine(p, eye, q, target, creatures) {
  const mid = target.bottom + bodyHeight(target) / 2;
  for (const c of creatures) {
    const r = c.bounds;
    const gx = r.width * GRAZE;
    const gy = r.height * GRAZE;
    const span = clipSegment(p, q, r.x + gx, r.y + gy, r.x + r.width - gx, r.y + r.height - gy);
    if (!span) continue;
    const z0 = eye + span[0] * (mid - eye);
    const z1 = eye + span[1] * (mid - eye);
    if (Math.max(z0, z1) >= c.bottom && Math.min(z0, z1) <= c.top) return c;
  }
  return null;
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
/*  Line of effect                              */
/* -------------------------------------------- */

/** C8: is any part of the target reachable from any part of the attacker, past walls that block line of effect? */
export function hasLineOfEffect(attacker, target, world) {
  const walls = effectWalls(world.walls);
  if (!walls.length) return true;
  const from = [...aimPoints(attacker), ...attacker.squares.map(centerOf)];
  const to = columnsOf(target, world.columns ?? 4);
  for (const p of from) {
    for (const q of to) {
      if (exposedOnLine(p, attacker.eye, q, target, walls, world, { lowRule: false }) > EPS) return true;
    }
  }
  return false;
}

/* -------------------------------------------- */
/*  The grade                                   */
/* -------------------------------------------- */

/** Mean visible fraction of the target from one eye point (§ 3.4). */
function exposureFrom(p, eye, target, walls, world, options) {
  const columns = columnsOf(target, world.columns ?? 4);
  let sum = 0;
  for (const q of columns) sum += exposedOnLine(p, eye, q, target, walls, world, options);
  return columns.length ? sum / columns.length : 1;
}

function hardGrade(blocked, exposure, world) {
  if (!blocked) return "none";
  return (world.partialCover !== false) && exposure > 0.5 ? "partial" : "cover";
}

const better = (a, b) => (RANK[a.grade] - RANK[b.grade]) || (b.exposure - a.exposure);

/**
 * The attacker's best result against the target (§ 3.3): ranged and reach pick the best corner and
 * target square; adjacent melee lets any wall on any corner-to-corner line count (C2), each side
 * picking a square (C6).
 * @param {object} attacker  body
 * @param {object} target    body
 * @param {object} world
 * @param {{mode: "melee"|"ranged"|"reach"}} options
 */
export function assessCover(attacker, target, world, { mode = "ranged" } = {}) {
  const walls = coverWalls(world.walls ?? []);
  const lineOfEffect = hasLineOfEffect(attacker, target, world);
  let best = null;

  if (mode === "melee") {
    const options = { lowRule: false };
    for (const own of attacker.squares) {
      const corners = cornersOf(own);
      const exposure = Math.max(...corners.map((p) => exposureFrom(p, attacker.eye, target, walls, world, options)));
      for (const square of target.squares) {
        const lines = [];
        for (const p of corners) {
          for (const q of cornersOf(square)) {
            const { blocked, walls: hit } = lineBlocked(p, attacker.eye, q, target, walls, world, options);
            lines.push({ from: p, to: q, blocked, soft: null, walls: hit.map((w) => w.id) });
          }
        }
        const grade = hardGrade(lines.some((l) => l.blocked), exposure, world);
        const result = { grade, exposure, soft: false, point: centerOf(own), square, lines };
        if (!best || better(result, best) < 0) best = result;
      }
    }
  } else {
    const creatures = softCoverers(attacker, target, world);
    for (const p of aimPoints(attacker)) {
      const exposure = exposureFrom(p, attacker.eye, target, walls, world);
      for (const square of target.squares) {
        const lines = cornersOf(square).map((q) => {
          const { blocked, walls: hit } = lineBlocked(p, attacker.eye, q, target, walls, world);
          const soft = softOnLine(p, attacker.eye, q, target, creatures);
          return { from: p, to: q, blocked, soft: soft?.id ?? null, walls: hit.map((w) => w.id) };
        });
        const hard = hardGrade(lines.some((l) => l.blocked), exposure, world);
        const soft = lines.some((l) => l.soft);
        const grade = soft && RANK.cover > RANK[hard] ? "cover" : hard;
        const result = { grade, exposure, soft: soft && grade === "cover" && hard !== "cover", point: p, square, lines };
        if (!best || better(result, best) < 0) best = result;
      }
    }
  }

  if (!best) best = { grade: "none", exposure: 1, soft: false, point: null, square: null, lines: [] };
  const grade = lineOfEffect ? best.grade : "total";
  return { ...best, grade, ac: AC[grade], lineOfEffect, mode };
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
