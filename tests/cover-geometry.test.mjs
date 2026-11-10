// Cover geometry (src/cover/geometry.mjs) on synthetic walls and bodies.
//
// Run from the module root:  node tests/cover-geometry.test.mjs
//
// Grid: 100 px squares, 5 ft each (20 px per ft). Cell (i, j) is column i, row j.

import assert from "node:assert/strict";

const geo = await import(new URL("../src/cover/geometry.mjs", import.meta.url));

const S = 100;
const world = (walls = [], creatures = [], extra = {}) => ({
  walls, creatures, pxPerFt: S / 5, partialCover: true, columns: 4, softCover: { downed: true, downedSizes: 1 }, ...extra,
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

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

/* ---- the basics ------------------------------------------------------------- */

await test("open ground: no cover, line of effect", () => {
  const r = geo.assessCover(body("A", 0, 0), body("T", 6, 0), world());
  assert.equal(r.grade, "none");
  assert.equal(r.lineOfEffect, true);
  assert.equal(r.exposure, 1);
});

await test("a full wall across the whole line: total cover", () => {
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([wall("w", 3, -5, 3, 10)]));
  assert.equal(r.grade, "total");
  assert.equal(r.lineOfEffect, false);
  assert.equal(r.ac, null);
});

await test("a window (blocks line of effect, not sight) is total cover too", () => {
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([wall("glass", 3, -5, 3, 10)]));
  assert.equal(r.grade, "total");
});

await test("bars marked Cover only: cover, never total", () => {
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([wall("bars", 3, -5, 3, 10, { loe: "cover" })]));
  assert.equal(r.grade, "cover");
  assert.equal(r.lineOfEffect, true);
});

await test("a wall marked None is ignored", () => {
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([wall("x", 3, -5, 3, 10, { loe: "none" })]));
  assert.equal(r.grade, "none");
});

await test("target peeking past a wall corner: partial cover", () => {
  // Wall ends at row 2.25: covers a quarter of the target's square from the attacker.
  const w = wall("w", 5, -5, 5, 2.25);
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([w]));
  assert.equal(r.grade, "partial");
  // A corner line is blocked; the sampled body may still all show (a sliver at the corner).
  assert.ok(r.exposure > 0.5, `exposure ${r.exposure}`);
});

await test("partial cover off: the same corner is full cover", () => {
  const w = wall("w", 5, -5, 5, 2.25);
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([w], [], { partialCover: false }));
  assert.equal(r.grade, "cover");
});

await test("the attacker picks the corner that sees past the wall", () => {
  // A short wall in front of the attacker's lower half only; the top corners clear it.
  const w = wall("w", 1.2, 2.5, 1.2, 3.2);
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([w]));
  assert.equal(r.grade, "none");
});

/* ---- heights ---------------------------------------------------------------- */

await test("low wall, half the target's height, within 30 ft: cover (exposure 1/2 is not partial)", () => {
  const low = wall("low", 5, -5, 5, 10, { bottom: 0, top: 2.85 });
  const r = geo.assessCover(body("A", 0, 2, { height: 2.85 * 2 }), body("T", 6, 2, { height: 5.7 }), world([low]));
  assert.equal(r.grade, "cover");
});

await test("low wall more than 30 ft from the target: no cover", () => {
  const low = wall("low", 1.5, -5, 1.5, 10, { bottom: 0, top: 2.85 });
  const r = geo.assessCover(body("A", 0, 2), body("T", 9, 2), world([low]));
  assert.equal(r.grade, "none");
});

await test("low wall, attacker closer to it than the target: ignored", () => {
  const low = wall("low", 2, -5, 2, 10, { bottom: 0, top: 2.85 });
  const r = geo.assessCover(body("A", 0, 2), body("T", 5, 2), world([low]));
  assert.equal(r.grade, "none");
});

await test("a tall wall the attacker stands high above: little hidden", () => {
  const w = wall("w", 5, -5, 5, 10, { bottom: 0, top: 8 });
  const r = geo.assessCover(body("A", 0, 2, { elevation: 40 }), body("T", 6, 2), world([w]));
  assert.notEqual(r.grade, "total");
  assert.ok(r.exposure > 0.5, `exposure ${r.exposure}`);
});

await test("a flyer well above a 10 ft wall: no cover", () => {
  const w = wall("w", 3, -5, 3, 10, { bottom: 0, top: 10 });
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2, { elevation: 30 }), world([w]));
  assert.equal(r.grade, "none");
});

/* ---- soft cover ------------------------------------------------------------- */

await test("a creature between: soft cover, ranged only", () => {
  const between = body("B", 3, 2);
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([], [between]));
  assert.equal(r.grade, "cover");
  assert.equal(r.soft, true);
  const m = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([], [between]), { mode: "melee" });
  assert.equal(m.grade, "none");
});

await test("soft cover exclusions: Tiny, two sizes smaller, prone unless big enough", () => {
  const A = body("A", 0, 2);
  const T = body("T", 6, 2);
  assert.equal(geo.assessCover(A, T, world([], [body("B", 3, 2, { size: 2 })])).grade, "none");
  assert.equal(geo.assessCover(A, T, world([], [body("B", 3, 2, { size: 3 })])).grade, "cover"); // one smaller counts
  const bigT = body("T", 6, 2, { size: 6, n: 1 });
  assert.equal(geo.assessCover(A, bigT, world([], [body("B", 3, 2, { size: 4 })])).grade, "none");
  assert.equal(geo.assessCover(A, T, world([], [body("B", 3, 2, { downed: true })])).grade, "none");
  assert.equal(geo.assessCover(A, T, world([], [body("B", 3, 2, { size: 5, downed: true })])).grade, "cover");
  assert.equal(geo.assessCover(A, T, world([], [body("B", 3, 2, { downed: true })], { softCover: { downed: false } })).grade, "cover");
});

await test("a creature beside the line, not in it: no soft cover", () => {
  const r = geo.assessCover(body("A", 0, 2), body("T", 6, 2), world([], [body("B", 3, 4)]));
  assert.equal(r.grade, "none");
});

/* ---- big creatures and melee ------------------------------------------------ */

await test("a Large target half behind a wall: the attacker picks the open square", () => {
  // Wall covers rows above 3 between them; the target's lower squares (row 3) are open.
  const w = wall("w", 4, -5, 4, 3);
  const r = geo.assessCover(body("A", 0, 3), body("T", 6, 2, { n: 2, size: 5 }), world([w]));
  assert.ok(["none", "partial"].includes(r.grade), r.grade);
});

await test("melee across a wall corner between adjacent squares: cover (C2)", () => {
  // Diagonal neighbors with a wall stub on their shared corner's side.
  const w = wall("w", 1, 0.5, 1, 1);
  const A = body("A", 0, 0);
  const T = body("T", 1, 1);
  assert.equal(geo.adjacent(A, T, world()), true);
  assert.notEqual(geo.assessCover(A, T, world([w]), { mode: "melee" }).grade, "none");
});

await test("melee, no wall: no cover; and adjacency needs touching footprints", () => {
  assert.equal(geo.assessCover(body("A", 0, 0), body("T", 1, 0), world(), { mode: "melee" }).grade, "none");
  assert.equal(geo.adjacent(body("A", 0, 0), body("T", 2, 0), world()), false);
  assert.equal(geo.adjacent(body("A", 0, 0), body("T", 1, 0, { elevation: 20 }), world()), false);
});

console.log(`\n${passed} passed`);
