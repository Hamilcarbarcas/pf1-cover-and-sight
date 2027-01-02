// Cover geometry (src/cover/geometry.mjs, DESIGN.md § 10.10) on synthetic walls and bodies.
//
// Run from the module root:  node tests/cover-geometry.test.mjs
//
// Grid: 100 px squares, 5 ft each (20 px per ft). Cell (i, j) is column i, row j. Bodies' tops are
// 95% of the creature (Medium 6 ft → 5.7), as automatic token heights set them.

import assert from "node:assert/strict";

const geo = await import(new URL("../src/cover/geometry.mjs", import.meta.url));

const S = 100;
const world = (walls = [], creatures = [], extra = {}) => ({
  walls, creatures, pxPerFt: S / 5, partialCover: true, improvedCover: true, columns: 4,
  softCover: { downed: true, downedSizes: 1 }, ...extra,
});

/** A body on cells starting at (i, j), `n` squares a side, standing at `elevation`, `height` ft tall. */
function body(id, i, j, { n = 1, elevation = 0, height = 5.7, size = 4, downed = false } = {}) {
  const squares = [];
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) squares.push({ x: (i + a) * S, y: (j + b) * S, width: S, height: S });
  return {
    id, squares, bounds: { x: i * S, y: j * S, width: n * S, height: n * S },
    bottom: elevation, top: elevation + height, eye: elevation + height, size, downed,
  };
}

/** A wall from (x0, y0) to (x1, y1) in cells. */
const wall = (id, x0, y0, x1, y1, { bottom = -Infinity, top = Infinity, loe = "block" } = {}) =>
  ({ id, a: { x: x0 * S, y: y0 * S }, b: { x: x1 * S, y: y1 * S }, bottom, top, loe });

const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol;

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

/* ---- the basics ------------------------------------------------------------- */

await test("open ground: no cover, line of effect, nothing hidden", () => {
  const r = geo.assessCover(body("A", 0, 0), body("T", 6, 0), world());
  assert.equal(r.grade, "none");
  assert.equal(r.lineOfEffect, true);
  assert.equal(r.hidden, 0);
});

await test("a solid wall across the whole line: total cover", () => {
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([wall("w", 3, -5, 3, 10)]));
  assert.equal(r.grade, "total");
  assert.equal(r.lineOfEffect, false);
  assert.equal(r.ac, null);
});

await test("bars marked Cover only: cover, never more", () => {
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([wall("bars", 3, -5, 3, 10, { loe: "cover" })]));
  assert.equal(r.grade, "cover");
  assert.equal(r.lineOfEffect, true);
});

await test("a wall marked None is ignored (the adapter drops it; geometry ignores it too)", () => {
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([wall("x", 3, -5, 3, 10, { loe: "none" })]));
  assert.equal(r.grade, "none");
});

/* ---- around corners --------------------------------------------------------- */

await test("a wall corner blocking one line of four: partial (25%)", () => {
  // Ends just below the target square's top edge: only the line to the top-left corner is blocked.
  const w = wall("w", 5.9, -5, 5.9, 2.03);
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([w]));
  assert.equal(r.grade, "partial");
  assert.ok(near(r.hidden, 0.25), `hidden ${r.hidden}`);
});

await test("partial cover off: the same corner is cover", () => {
  const w = wall("w", 5.9, -5, 5.9, 2.03);
  assert.equal(geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([w], [], { partialCover: false })).grade, "cover");
});

await test("the attacker picks the corner that sees past the wall", () => {
  const w = wall("w", 1.2, 2.5, 1.2, 3.2);
  assert.equal(geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([w])).grade, "none");
});

/* ---- heights (§ 10.10) ------------------------------------------------------ */

await test("a 3 ft wall flush with a 4'3\" target, Medium attacker one square back: cover at ~74% (reported)", () => {
  const w = wall("w", 2, -5, 2, 10, { bottom: 0, top: 3 });
  const r = geo.assessCover(body("A", 0, 2), body("T", 2, 2, { height: 4.04 }), world([w]));
  assert.equal(r.grade, "cover");
  assert.ok(near(r.hidden, 3 / 4.04), `hidden ${r.hidden}`);
});

await test("the same wall two squares in front of the target: the sightline drops, less hidden", () => {
  const w = wall("w", 2, -5, 2, 10, { bottom: 0, top: 3 });
  const r = geo.assessCover(body("A", 0, 2), body("T", 4, 2, { height: 4.04 }), world([w]));
  assert.ok(r.hidden < 3 / 4.04, `hidden ${r.hidden}`);
});

await test("a low wall right in front of the attacker hides little (replaces C4's 'attacker closer')", () => {
  const w = wall("w", 1.1, -5, 1.1, 10, { bottom: 0, top: 2.85 });
  assert.equal(geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([w])).grade, "none");
});

await test("a low wall at the target's feet: half hidden, cover", () => {
  const w = wall("w", 6, -5, 6, 10, { bottom: 0, top: 2.85 });
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([w]));
  assert.ok(near(r.hidden, 0.5), `hidden ${r.hidden}`);
  assert.equal(r.grade, "cover");
});

await test("a flyer well above a 10 ft wall: no cover", () => {
  const w = wall("w", 3, -5, 3, 10, { bottom: 0, top: 10 });
  assert.equal(geo.assessCover(body("A", 0, 2), body("T", 6, 2, { elevation: 30 }), world([w])).grade, "none");
});

await test("an attacker high above a wall near the target sees most of it", () => {
  const w = wall("w", 5, -5, 5, 10, { bottom: 0, top: 8 });
  const r = geo.assessCover(body("A", 0, 2, { elevation: 40 }), body("T", 6, 2), world([w]));
  assert.ok(r.hidden < 0.5, `hidden ${r.hidden}`);
});

await test("a window: sill 0–3 ft and lintel 4–10 ft hide the rest, cover with line of effect", () => {
  const sill = wall("sill", 6, -5, 6, 10, { bottom: 0, top: 3 });
  const lintel = wall("lintel", 6, -5, 6, 10, { bottom: 4, top: 10 });
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([sill, lintel]));
  assert.equal(r.lineOfEffect, true);
  assert.ok(near(r.hidden, 4.7 / 5.7), `hidden ${r.hidden}`);
  assert.equal(r.grade, "cover");
});

/* ---- improved --------------------------------------------------------------- */

await test("a wall nearly the target's height, flush with it: improved", () => {
  const w = wall("w", 6, -5, 6, 10, { bottom: 0, top: 5.4 });
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([w]));
  assert.ok(r.hidden >= 0.9, `hidden ${r.hidden}`);
  assert.equal(r.grade, "improved");
  assert.equal(r.ac, 8);
  assert.equal(geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([w], [], { improvedCover: false })).grade, "cover");
});

await test("an arrow slit: every corner line hits wall, a gap leaves line of effect, improved", () => {
  const upper = wall("upper", 3, -5, 3, 2.05);
  const lower = wall("lower", 3, 2.1, 3, 10);
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([upper, lower]));
  assert.equal(r.lineOfEffect, true);
  assert.equal(r.grade, "improved");
});

await test("a slit narrower than the sample spacing is still found (aimed past wall ends)", () => {
  const upper = wall("upper", 3, -5, 3, 2.401);
  const lower = wall("lower", 3, 2.42, 3, 10); // a 2 px gap (about an inch); samples are 25 px apart
  assert.equal(geo.hasLineOfEffect(body("A", 0, 2), body("T", 6, 2), world([upper, lower])), true);
});

/* ---- creatures as boxes ----------------------------------------------------- */

await test("a Medium creature between two Medium ones: soft cover, ranged only", () => {
  const between = body("B", 3, 2);
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([], [between]));
  assert.equal(r.grade, "cover");
  assert.equal(r.soft, true);
  assert.equal(geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([], [between]), { mode: "melee" }).grade, "none");
});

await test("hard: what the walls give without the creatures", () => {
  const A = body("A", 0, 2);
  const T = body("T", 6, 2);
  const C = body("C", 3, 2);
  assert.equal(geo.assessCover(A, T, world([], [C])).hard, "none");
  const low = wall("w", 5.9, -5, 5.9, 15, { bottom: 0, top: 2 });
  const alone = geo.assessCover(A, T, world([low]));
  assert.equal(alone.grade, "partial");
  assert.equal(alone.hard, "partial");
  const both = geo.assessCover(A, T, world([low], [C]));
  assert.equal(both.soft, true);
  assert.equal(both.hard, "partial");
});

await test("soft cover never rises past cover", () => {
  const crowd = [body("B", 2, 2), body("C", 3, 2), body("D", 4, 2)];
  assert.equal(geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([], crowd)).grade, "cover");
});

await test("a Small creature between two giants hides little", () => {
  const halfling = body("H", 3, 2, { size: 3, height: 2.85 });
  const giantA = body("A", 0, 2, { size: 6, height: 15 });
  const giantT = body("T", 6, 2, { size: 6, height: 15 });
  // Two sizes smaller than the target: excluded anyway; check the box rule with a Large one instead.
  assert.equal(geo.assessCover(giantA, giantT, world([], [halfling])).grade, "none");
  const ogre = body("O", 3, 2, { size: 5, height: 9 });
  const r = geo.assessCover(giantA, giantT, world([], [ogre]));
  assert.ok(r.hidden < 0.5, `hidden ${r.hidden}`);
});

await test("soft cover exclusions: Tiny, two sizes smaller, prone unless big enough", () => {
  const A = body("A", 0, 2);
  const T = body("T", 6, 2);
  assert.equal(geo.assessCover(A, T, world([], [body("B", 3, 2, { size: 2 })])).grade, "none");
  assert.equal(geo.assessCover(A, T, world([], [body("B", 3, 2, { size: 3, height: 2.85 })])).grade !== "total", true);
  assert.equal(geo.assessCover(A, T, world([], [body("B", 3, 2, { downed: true })])).grade, "none");
  assert.equal(geo.assessCover(A, T, world([], [body("B", 3, 2, { size: 5, height: 11.4, downed: true })])).grade, "cover");
  assert.equal(geo.assessCover(A, T, world([], [body("B", 3, 2, { downed: true })], { softCover: { downed: false } })).grade, "cover");
});

await test("a creature beside the line, not in it: no soft cover", () => {
  assert.equal(geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([], [body("B", 3, 4)])).grade, "none");
});

await test("a line skimming a neighbor's space beside the target: no soft cover (round body)", () => {
  // As at the table: an archer 20 ft up, far off; the line to the target's shared corner runs along
  // the edge of the square of a creature beside it. A box filling the space gave 93% on that line.
  const A = body("A", 14, 2, { elevation: 20 });
  const T = body("T", 0, 4);
  for (const neighbor of [body("B", 1, 3), body("B", 0, 3)]) {
    assert.equal(geo.assessCover(A, T, world([], [neighbor])).grade, "none");
    // The setting at 100%: a circle filling the space catches the skim.
    const full = geo.assessCover(A, T, world([], [neighbor], { softCover: { downed: true, downedSizes: 1, body: 1 } }));
    assert.equal(full.grade, "partial");
  }
});

/* ---- big creatures and melee ------------------------------------------------ */

await test("a Large target half behind a wall: counted whole at range and with reach, the open square for adjacent melee", () => {
  const w = wall("w", 5.9, -5, 5.9, 3);
  const A = body("A", 0, 3);
  const T = body("T", 6, 2, { n: 2, size: 5, height: 11.4 });
  const ranged = geo.assessCover(A, T, world([w]), { mode: "ranged" });
  assert.ok(ranged.hidden >= 0.25 && ranged.hidden <= 0.5, `hidden ${ranged.hidden}`);
  assert.equal(ranged.grade, "partial");
  assert.equal(geo.assessCover(A, T, world([w]), { mode: "reach" }).hidden, ranged.hidden);
  const beside = body("N", 5, 3);
  assert.equal(geo.assessCover(beside, T, world([w]), { mode: "melee" }).grade, "none");
});

await test("a Large target with one square of four behind a wall: partial at range", () => {
  // An L around the top-left square, inside the target's space.
  const T = body("T", 6, 2, { n: 2, size: 5, height: 11.4 });
  const r = geo.assessCover(body("A", 0, 4), T, world([wall("v", 6, 1, 6, 3), wall("h", 6, 3, 7, 3)]));
  assert.equal(r.grade, "partial", `hidden ${r.hidden}`);
});

await test("a Large target astride a wall: its far half is hidden at range", () => {
  const T = body("T", 6, 2, { n: 2, size: 5, height: 11.4 });
  const r = geo.assessCover(body("A", 0, 2), T, world([wall("w", 7, -5, 7, 10)]));
  assert.ok(near(r.hidden, 0.5, 0.13), `hidden ${r.hidden}`);
});

await test("a low wall in front of a Large target hides its share of the height, not less for the far squares", () => {
  const T = body("T", 6, 2, { n: 2, size: 5, height: 11.4 });
  const r = geo.assessCover(body("A", 0, 2), T, world([wall("w", 6, -5, 6, 10, { bottom: 0, top: 5.7 })]));
  assert.ok(near(r.hidden, 0.5), `hidden ${r.hidden}`);
});

await test("a Medium creature in front of part of a Large target: less than cover at range", () => {
  const T = body("T", 6, 2, { n: 2, size: 5, height: 11.4 });
  const r = geo.assessCover(body("A", 0, 2), T, world([], [body("B", 5, 2)]));
  assert.ok(["none", "partial"].includes(r.grade), `${r.grade} ${r.hidden}`);
});

await test("melee across a wall stub between diagonal neighbors: cover of some kind (C2)", () => {
  const w = wall("w", 1, 0.5, 1, 1);
  const A = body("A", 0, 0);
  const T = body("T", 1, 1);
  assert.equal(geo.adjacent(A, T, world()), true);
  assert.notEqual(geo.assessCover(A, T, world([w]), { mode: "melee" }).grade, "none");
});

await test("melee, no wall: no cover; adjacency needs touching footprints", () => {
  assert.equal(geo.assessCover(body("A", 0, 0), body("T", 1, 0), world(), { mode: "melee" }).grade, "none");
  assert.equal(geo.adjacent(body("A", 0, 0), body("T", 2, 0), world()), false);
  assert.equal(geo.adjacent(body("A", 0, 0), body("T", 1, 0, { elevation: 20 }), world()), false);
});

await test("the hull of two bodies: a wall in the box's empty corner misses it, one between them meets it", () => {
  const a = body("A", 0, 0);
  const t = body("T", 8, 8);
  const hull = geo.hullBetween(a, t);
  const corner = wall("corner", 6, 0, 8, 2); // inside the box around both, nowhere near the diagonal
  const between = wall("between", 3, 5, 5, 3);
  assert.equal(geo.segmentMeetsHull(hull, corner.a, corner.b), false);
  assert.equal(geo.segmentMeetsHull(hull, between.a, between.b), true);
  assert.equal(geo.insideHull(hull, { x: 450, y: 450 }), true);
  assert.equal(geo.insideHull(hull, { x: 800, y: 50 }), false);
});

await test("a closed room of many walls is still total cover, and a gap in it still found", () => {
  const a = body("A", 0, 2);
  const t = body("T", 10, 2);
  // A ring of short wall pieces around the target, plus clutter elsewhere on the map.
  const ring = [];
  for (let k = 0; k < 4; k++) {
    ring.push(wall(`n${k}`, 9 + k * 0.75, 1, 9 + (k + 1) * 0.75, 1), wall(`s${k}`, 9 + k * 0.75, 4, 9 + (k + 1) * 0.75, 4));
    ring.push(wall(`w${k}`, 9, 1 + k * 0.75, 9, 1 + (k + 1) * 0.75), wall(`e${k}`, 12, 1 + k * 0.75, 12, 1 + (k + 1) * 0.75));
  }
  const clutter = [];
  for (let k = 0; k < 200; k++) clutter.push(wall(`c${k}`, 20 + (k % 20), 10 + Math.floor(k / 20), 20.5 + (k % 20), 10 + Math.floor(k / 20)));
  const t0 = performance.now();
  assert.equal(geo.assessCover(a, t, world([...ring, ...clutter])).grade, "total");
  const closedMs = performance.now() - t0;
  // Open a door-sized gap in the west wall: line of effect again.
  const open = ring.filter((w) => w.id !== "w1");
  assert.notEqual(geo.assessCover(a, t, world([...open, ...clutter])).grade, "total");
  assert.ok(closedMs < 200, `closed room took ${closedMs.toFixed(1)} ms`);
});

/* ---- which corners count (§ 10.35) ------------------------------------------ */

const large = (i, j) => body("T", i, j, { n: 2, size: 5, height: 11.4 });
const outer = { outerCorners: true };

await test("every square: a shared corner counts once", () => {
  // Hides the near side's bottom corner only: one of the nine grid corners.
  const r = geo.assessCover(body("A", 0, 2), large(6, 2), world([wall("w", 5.9, 3.9, 5.9, 20)]));
  assert.ok(near(r.hidden, 1 / 9, 0.001), `hidden ${r.hidden}`);
  assert.ok(near(r.lines.reduce((sum, l) => sum + l.weight, 0), 9, 1e-9));
});

await test("outer corners: one of four hidden is partial", () => {
  const r = geo.assessCover(body("A", 0, 2), large(6, 2), world([wall("w", 5.9, 3.9, 5.9, 20)], [], outer));
  assert.equal(r.lines.length, 4);
  assert.ok(near(r.hidden, 0.25, 0.001), `hidden ${r.hidden}`);
  assert.equal(r.grade, "partial");
});

await test("outer corners: a pillar before the middle hides none; every square counts it", () => {
  const w = wall("w", 5.9, 2.8, 5.9, 3.2);
  assert.equal(geo.assessCover(body("A", 0, 2), large(6, 2), world([w], [], outer)).hidden, 0);
  assert.ok(geo.assessCover(body("A", 0, 2), large(6, 2), world([w])).hidden > 0);
});

await test("outer corners: a wall inside the space still hides the far corners", () => {
  const r = geo.assessCover(body("A", 0, 2), large(6, 2), world([wall("w", 7, -5, 7, 10)], [], outer));
  assert.ok(near(r.hidden, 0.5, 0.001), `hidden ${r.hidden}`);
});

await test("outer corners: a Large attacker aims from its four outer corners only", () => {
  const A = large(0, 2);
  const points = new Set();
  for (let y = -2; y < 8; y += 0.25) {
    const r = geo.assessCover(A, body("M", 6, 2), world([wall("w", 4, y, 4, y + 1)], [], outer));
    points.add(`${Math.round(r.point.x / S)},${Math.round(r.point.y / S)}`);
  }
  for (const p of points) assert.ok(["0,2", "2,2", "2,4", "0,4"].includes(p), p);
});

await test("one-square creatures: the same either way", () => {
  for (let y = -2; y < 6; y += 0.25) {
    const w = wall("w", 4, y, 4, y + 1);
    const [a, b] = [{}, outer].map((o) => geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([w], [], o)));
    assert.equal(a.grade, b.grade);
    assert.ok(near(a.hidden, b.hidden, 1e-9));
  }
});

await test("outer corners: adjacent melee is unchanged", () => {
  const w = wall("w", 5.9, -5, 5.9, 3);
  const [a, b] = [{}, outer].map((o) => geo.assessCover(body("N", 5, 3), large(6, 2), world([w], [], o), { mode: "melee" }));
  assert.deepEqual(a, b);
});

await test("concealing walls follow the same corners", () => {
  const w = wall("w", 5.9, 3.9, 5.9, 20);
  assert.ok(near(geo.obscuredBy(body("A", 0, 2), large(6, 2), [w]), 1 / 9, 0.001));
  assert.ok(near(geo.obscuredBy(body("A", 0, 2), large(6, 2), [w], outer), 0.25, 0.001));
});

console.log(`\n${passed} passed`);
