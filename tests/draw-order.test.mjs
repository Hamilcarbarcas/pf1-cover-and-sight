// Tokens drawn over low solid tiles (src/tile-options/draw-order.mjs, DESIGN-tile-options.md § 8).
//
// Run from the module root:  node tests/draw-order.test.mjs

import assert from "node:assert/strict";

globalThis.Hooks = { on: () => {}, once: () => {}, callAll: () => {} };
globalThis.game = { modules: { get: () => null }, settings: { register: () => {}, get: () => undefined } };

globalThis.requestAnimationFrame = () => 0;

const { drawElevation, liftedElevation, registerDrawLift } = await import(new URL("../src/tile-options/draw-order.mjs", import.meta.url));

const S = 100;
const square = (x, y, w = 1, h = 1) => ({ x: x * S, y: y * S, width: w * S, height: h * S });
// A 6 ft Medium token at the origin square, feet at 0.
const token = (over = {}) => ({ bottom: 0, height: 6, rect: square(0, 0), ...over });
const tile = (elevation, bounds = square(0, 0)) => ({ elevation, bounds });

let n = 0;
const test = (name, fn) => {
  fn();
  n++;
  console.log(`ok ${n} – ${name}`);
};

test("a 4 ft crate under a 6 ft token draws below it at 75%", () => {
  assert.equal(drawElevation(token(), [tile(4)], 0.75), 4);
});

test("a tile above the share keeps core's order", () => {
  assert.equal(drawElevation(token(), [tile(5)], 0.75), 0);
});

test("a top exactly at the share counts", () => {
  assert.equal(drawElevation(token(), [tile(4.5)], 0.75), 4.5);
});

test("the highest qualifying overlapping tile wins", () => {
  assert.equal(drawElevation(token(), [tile(2), tile(4), tile(5.5)], 0.75), 4);
});

test("a tile that does not overlap the token is ignored", () => {
  assert.equal(drawElevation(token(), [tile(4, square(1, 0))], 0.75), 0);
});

test("a tile partly under the token's art counts", () => {
  assert.equal(drawElevation(token({ rect: square(0.5, 0) }), [tile(4, square(1, 0))], 0.75), 4);
});

test("tiles at or below the feet change nothing", () => {
  assert.equal(drawElevation(token({ bottom: 10 }), [tile(10), tile(8)], 0.75), 10);
});

test("measured from the feet, not the ground", () => {
  assert.equal(drawElevation(token({ bottom: 10 }), [tile(14)], 0.75), 14);
  assert.equal(drawElevation(token({ bottom: 10 }), [tile(4)], 0.75), 10);
});

test("0% turns it off", () => {
  assert.equal(drawElevation(token(), [tile(1)], 0), 0);
});

test("100% reaches the token's full height, not past it", () => {
  assert.equal(drawElevation(token(), [tile(6)], 1), 6);
  assert.equal(drawElevation(token(), [tile(6.5)], 1), 0);
});

test("a token without height draws at its feet", () => {
  assert.equal(drawElevation(token({ height: 0 }), [tile(1)], 0.75), 0);
});

test("another module's lift raises a token, never lowers it, and a broken one is skipped", () => {
  assert.equal(liftedElevation({ id: "t" }, -20), -20);
  registerDrawLift("a", (t) => (t.id === "t" ? 0 : null));
  assert.equal(liftedElevation({ id: "t" }, -20), 0);
  assert.equal(liftedElevation({ id: "t" }, 5), 5);
  assert.equal(liftedElevation({ id: "u" }, -20), -20);
  const { error } = console;
  console.error = () => {};
  registerDrawLift("b", () => { throw new Error("no"); });
  assert.equal(liftedElevation({ id: "t" }, -20), 0);
  console.error = error;
});

console.log(`${n} passed`);
