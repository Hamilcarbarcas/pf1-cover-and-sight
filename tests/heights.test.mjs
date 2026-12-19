// Heights (src/heights/heights.mjs) and the height engine's sweep filter (height-engine.mjs), against stubs.
//
// Run from the module root:  node tests/heights.test.mjs

import assert from "node:assert/strict";

const hooks = {};
globalThis.Hooks = {
  on: (name, fn) => (hooks[name] ??= []).push(fn),
  once: (name, fn) => (hooks[name] ??= []).push(fn),
  callAll: () => {},
};
const wrappers = {};
globalThis.libWrapper = { register: (_m, target, fn) => (wrappers[target] = fn) };

class Token { constructor(document) { this.document = document; } }
class AmbientLight { constructor(document) { this.document = document; } }
class AmbientSound {}
const TokenProto = Token.prototype;
globalThis.foundry = {
  canvas: { placeables: { Token, AmbientLight, AmbientSound } },
  utils: { debounce: (fn) => fn },
};

const active = new Set(["lib-wrapper"]);
const stored = {};
const registered = {};
globalThis.game = {
  modules: { get: (id) => (active.has(id) ? { active: true } : null) },
  settings: {
    register: (_m, key, cfg) => (registered[key] = cfg),
    get: (_m, key) => stored[key] ?? registered[key]?.default,
  },
  system: { grid: { distance: 5 } },
};
globalThis.canvas = { scene: { flags: {}, grid: { distance: 5 } }, ready: false };

const heights = await import(new URL("../src/heights/heights.mjs", import.meta.url));
await import(new URL("../src/heights/height-engine.mjs", import.meta.url));
hooks.init.forEach((fn) => fn());

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`ok  ${name}`);
}

const tokenDoc = (extra = {}) => ({ elevation: 0, width: 1, height: 1, texture: { scaleX: 1, scaleY: 1 }, flags: {}, parent: canvas.scene, ...extra });
const wall = (flags) => ({ document: { flags: { "wall-height": flags } } });
const sweepWith = (origin, config) => {
  const sweep = {};
  wrappers["foundry.canvas.geometry.ClockwiseSweepPolygon.prototype.initialize"].call(sweep, () => {}, origin, config);
  return (owner) => wrappers["foundry.canvas.geometry.ClockwiseSweepPolygon.prototype._testEdgeInclusion"]
    .call(sweep, () => true, { type: "wall", object: owner });
};

test("wall bounds: blank, null and non-numbers are unset; 0 is a height", () => {
  assert.deepEqual(heights.wallBounds(wall({ top: 3, bottom: 0 })), { bottom: 0, top: 3 });
  assert.deepEqual(heights.wallBounds(wall({ top: null, bottom: "" })), { bottom: -Infinity, top: Infinity });
  assert.deepEqual(heights.wallBounds(wall({ top: "4" })), { bottom: -Infinity, top: 4 });
  assert.deepEqual(heights.wallBounds({ document: { flags: {} } }), { bottom: -Infinity, top: Infinity });
  assert.deepEqual(heights.edgeBounds({ type: "darkness", object: wall({ top: 3 }) }), { bottom: -Infinity, top: Infinity });
});

test("eye height: own Token Height first, else automatic from size, else the default", () => {
  assert.equal(heights.eyeOf(tokenDoc({ elevation: 10, flags: { "wall-height": { tokenHeight: 5.7 } } })), 15.7);
  assert.equal(heights.eyeHeight(tokenDoc({ width: 2, height: 2 })), 0.89 * 5 * 2);
  stored.autoTokenHeight = false;
  stored.defaultTokenHeight = 4;
  heights.invalidateHeightSettings();
  assert.equal(heights.eyeHeight(tokenDoc()), 4);
  delete stored.autoTokenHeight;
  delete stored.defaultTokenHeight;
  heights.invalidateHeightSettings();
});

test("vault top: Vault Height when set, else the eye", () => {
  const doc = tokenDoc({ flags: { "wall-height": { tokenHeight: 6 }, "pf1-cover-and-sight": { vaultHeight: 2 } } });
  assert.equal(heights.vaultTopOf(doc), 2);
  assert.equal(heights.vaultTopOf(tokenDoc({ flags: { "wall-height": { tokenHeight: 6 } } })), 6);
});

test("engine defines Token#losHeight for other modules", () => {
  const t = new Token(tokenDoc({ elevation: 2, flags: { "wall-height": { tokenHeight: 5 } } }));
  assert.equal(Object.getOwnPropertyDescriptor(TokenProto, "losHeight") !== undefined, true);
  assert.equal(t.losHeight, 7);
});

test("sight: a wall below the eye is seen over; one reaching above it blocks; one wholly above does not", () => {
  const t = new Token(tokenDoc({ flags: { "wall-height": { tokenHeight: 5 } } }));
  const blocks = sweepWith({ x: 0, y: 0 }, { type: "sight", source: { object: t } });
  assert.equal(blocks(wall({ top: 3 })), false);
  assert.equal(blocks(wall({ top: 8 })), true);
  assert.equal(blocks(wall({ bottom: 6, top: 20 })), false);
  assert.equal(blocks(wall({})), true);
});

test("movement: feet to vault top; a low wall under the vault height is stepped over", () => {
  const doc = tokenDoc({ flags: { "wall-height": { tokenHeight: 5.7 }, "pf1-cover-and-sight": { vaultHeight: 2 } } });
  const blocks = sweepWith({ x: 0, y: 0 }, { type: "move", source: { object: new Token(doc) } });
  assert.equal(blocks(wall({ top: 1.5 })), false);
  // Exactly the Vault Height is the tallest it steps over.
  assert.equal(blocks(wall({ top: 2 })), false);
  assert.equal(blocks(wall({ top: 2.1 })), true);
  assert.equal(blocks(wall({ top: 3 })), true);
});

test("lights span their elevation to their range top", () => {
  const light = new AmbientLight({ elevation: 0, flags: { levels: { rangeTop: 10 } } });
  const blocks = sweepWith({ x: 0, y: 0 }, { type: "light", source: { object: light } });
  assert.equal(blocks(wall({ top: 5 })), false);
  assert.equal(blocks(wall({ top: 12 })), true);
});

test("no source object, or the scene switch off: every wall blocks, as in core", () => {
  assert.equal(sweepWith({ x: 0, y: 0 }, { type: "sight" })(wall({ top: 1 })), true);
  canvas.scene.flags["wall-height"] = { advancedVision: false };
  const t = new Token(tokenDoc({ flags: { "wall-height": { tokenHeight: 5 } } }));
  assert.equal(sweepWith({ x: 0, y: 0 }, { type: "sight", source: { object: t } })(wall({ top: 3 })), true);
  delete canvas.scene.flags["wall-height"];
});

test("explicit b and t on the origin win", () => {
  const blocks = sweepWith({ x: 0, y: 0, b: 0, t: 1 }, { type: "move" });
  assert.equal(blocks(wall({ top: 3 })), true);
  assert.equal(blocks(wall({ top: 0.5 })), false);
});

console.log(`\n${passed} passed`);
