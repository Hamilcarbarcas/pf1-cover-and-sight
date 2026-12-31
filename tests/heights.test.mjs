// Heights (src/heights/heights.mjs) and the height engine (height-engine.mjs) on core v14's seams, against
// stubs: the sweep filter, the token eye, and door art.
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
class DoorMesh {
  constructor(object) { this.object = object; this.listeners = {}; this._closedPosition = { elevation: 0, sort: 0 }; }
  on(name, fn) { (this.listeners[name] ??= []).push(fn); }
  emit(name) { for (const fn of this.listeners[name] ?? []) fn(this); }
}
globalThis.foundry = {
  canvas: { placeables: { Token, AmbientLight, AmbientSound }, containers: { DoorMesh } },
  utils: { debounce: (fn) => fn },
};

const active = new Set(["lib-wrapper"]);
const stored = {};
const registered = {};
// The world's stored settings, as `game.settings.storage.get("world")` holds them.
const worldStorage = {};
globalThis.game = {
  user: { isGM: true },
  modules: { get: (id) => (active.has(id) ? { active: true } : null) },
  settings: {
    register: (_m, key, cfg) => (registered[key] = cfg),
    get: (_m, key) => stored[key] ?? registered[key]?.default,
    set: async (_m, key, value) => (stored[key] = value),
    storage: { get: () => ({ getSetting: (key) => worldStorage[key] ?? null }) },
  },
  system: { grid: { distance: 5 } },
};
const primaryListeners = {};
globalThis.canvas = {
  scene: { flags: {}, grid: { distance: 5 } }, ready: false,
  primary: { on: (name, fn) => (primaryListeners[name] ??= []).push(fn) },
};

const heights = await import(new URL("../src/heights/heights.mjs", import.meta.url));
await import(new URL("../src/heights/height-engine.mjs", import.meta.url));
hooks.init.forEach((fn) => fn());

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const tokenDoc = (extra = {}) => ({ elevation: 0, width: 1, height: 1, depth: 1, texture: { scaleX: 1, scaleY: 1 }, flags: {}, parent: canvas.scene, ...extra });
// On v14 an edge's object is the WallDocument itself.
const wall = ({ top, bottom }) => ({ flags: { "pf1-cover-and-sight": { wallTop: top, wallBottom: bottom } } });
/** A sweep as core initializes it: `origin` with its elevation, `config`, and the scene of its level. */
const sweepWith = (origin, config) => {
  const sweep = { origin, config, scene: canvas.scene };
  return (owner, type = "wall") => wrappers["foundry.canvas.geometry.ClockwiseSweepPolygon.prototype._testEdgeInclusion"]
    .call(sweep, () => true, { type, object: owner });
};
const token = "foundry.documents.TokenDocument.prototype";

await test("wall bounds: blank, null and non-numbers are unset; 0 is a height", () => {
  assert.deepEqual(heights.wallBounds(wall({ top: 3, bottom: 0 })), { bottom: 0, top: 3 });
  assert.deepEqual(heights.wallBounds(wall({ top: null, bottom: "" })), { bottom: -Infinity, top: Infinity });
  assert.deepEqual(heights.wallBounds(wall({ top: "4" })), { bottom: -Infinity, top: 4 });
  assert.deepEqual(heights.wallBounds({ flags: {} }), { bottom: -Infinity, top: Infinity });
  // A Wall placeable still reads through its document.
  assert.deepEqual(heights.wallBounds({ document: wall({ top: 2 }) }), { bottom: -Infinity, top: 2 });
  assert.deepEqual(heights.edgeBounds({ type: "darkness", object: wall({ top: 3 }) }), { bottom: -Infinity, top: Infinity });
  assert.deepEqual(heights.edgeBounds({ type: "wall", object: wall({ top: 3 }) }), { bottom: -Infinity, top: 3 });
});

await test("eye height: own Token Height first, else automatic from size, else the default", () => {
  assert.equal(heights.eyeOf(tokenDoc({ elevation: 10, flags: { "pf1-cover-and-sight": { tokenHeight: 5.7 } } })), 15.7);
  assert.equal(heights.eyeHeight(tokenDoc({ width: 2, height: 2 })), 0.89 * 5 * 2);
  stored.autoTokenHeight = false;
  stored.defaultTokenHeight = 4;
  heights.invalidateHeightSettings();
  assert.equal(heights.eyeHeight(tokenDoc()), 4);
  delete stored.autoTokenHeight;
  delete stored.defaultTokenHeight;
  heights.invalidateHeightSettings();
});

await test("vault top: Vault Height when set, else the default share of the eye height", () => {
  const doc = tokenDoc({ flags: { "pf1-cover-and-sight": { tokenHeight: 6, vaultHeight: 2 } } });
  assert.equal(heights.vaultTopOf(doc), 2);
  assert.equal(heights.vaultTopOf(tokenDoc({ flags: { "pf1-cover-and-sight": { tokenHeight: 6 } } })), 2.1);
  // 35% of a 6 ft creature's 5.7 still reaches a 2 ft crate, at exactly that height.
  const medium = tokenDoc({ flags: { "pf1-cover-and-sight": { tokenHeight: 5.7 } } });
  assert.equal(heights.vaultTopOf(medium), 2);
  assert.ok(heights.stepTopOf(medium) > 2);
  // 100%: the eye height, stepping only over lower tops.
  stored.defaultVaultPercent = 100;
  heights.invalidateHeightSettings();
  assert.equal(heights.vaultTopOf(medium), 5.7);
  assert.ok(heights.stepTopOf(medium) < 5.7);
  delete stored.defaultVaultPercent;
  heights.invalidateHeightSettings();
});

await test("the token eye: vision and light origins and visibility test points at feet + eye height", () => {
  const doc = tokenDoc({ elevation: 2, flags: { "pf1-cover-and-sight": { tokenHeight: 5 } } });
  // Core's default is mid-body: feet + depth × grid distance / 2.
  const core = () => ({ x: 50, y: 50, elevation: 4.5 });
  assert.deepEqual(wrappers[`${token}.getVisionOrigin`].call(doc, core), { x: 50, y: 50, elevation: 7 });
  assert.equal(wrappers[`${token}.getLightOrigin`].call(doc, core).elevation, 7);
  // A position override moves the eye with it.
  assert.equal(wrappers[`${token}.getVisionOrigin`].call(doc, core, { elevation: 10 }).elevation, 15);
  const points = wrappers[`${token}.getVisibilityTestPoints`].call(doc, () => [{ x: 0, y: 0, elevation: 4.5 }, { x: 1, y: 1, elevation: 4.5 }]);
  assert.deepEqual(points.map((p) => p.elevation), [7, 7]);
});

await test("sight: a wall below the eye is seen over; one reaching above it blocks; one wholly above does not", () => {
  const t = new Token(tokenDoc({ flags: { "pf1-cover-and-sight": { tokenHeight: 5 } } }));
  const blocks = sweepWith({ x: 0, y: 0, elevation: 5 }, { type: "sight", source: { object: t } });
  assert.equal(blocks(wall({ top: 3 })), false);
  assert.equal(blocks(wall({ top: 8 })), true);
  assert.equal(blocks(wall({ bottom: 6, top: 20 })), false);
  assert.equal(blocks(wall({})), true);
  // Only walls have heights.
  assert.equal(blocks(wall({ top: 3 }), "darkness"), true);
});

await test("movement: feet to vault top; a low wall under the vault height is stepped over", () => {
  const doc = tokenDoc({ flags: { "pf1-cover-and-sight": { tokenHeight: 5.7, vaultHeight: 2 } } });
  // Core's movement origin is mid-body: 2.5 above feet at 0 for depth 1 on a 5 ft grid.
  const blocks = sweepWith({ x: 0, y: 0, elevation: 2.5 }, { type: "move", source: { object: new Token(doc) } });
  assert.equal(blocks(wall({ top: 1.5 })), false);
  // Exactly the Vault Height is the tallest it steps over.
  assert.equal(blocks(wall({ top: 2 })), false);
  assert.equal(blocks(wall({ top: 2.1 })), true);
  assert.equal(blocks(wall({ top: 3 })), true);
});

await test("movement up a path: each step is judged from that step's feet", () => {
  const doc = tokenDoc({ flags: { "pf1-cover-and-sight": { tokenHeight: 5.7, vaultHeight: 2 } } });
  // Mid-body at 12.5: feet at 10, vault top at 12.
  const blocks = sweepWith({ x: 0, y: 0, elevation: 12.5 }, { type: "move", source: { object: new Token(doc) } });
  assert.equal(blocks(wall({ top: 11.5 })), false);
  assert.equal(blocks(wall({ bottom: 0, top: 8 })), false);
  assert.equal(blocks(wall({ top: 13 })), true);
});

await test("lights span their elevation to their range top", () => {
  const light = new AmbientLight({ elevation: 0, flags: { "pf1-cover-and-sight": { rangeTop: 10 } } });
  const blocks = sweepWith({ x: 0, y: 0, elevation: 0 }, { type: "light", source: { object: light } });
  assert.equal(blocks(wall({ top: 5 })), false);
  assert.equal(blocks(wall({ top: 12 })), true);
});

await test("a rim wall stops what is below its top, not a light level with it", () => {
  const rim = { flags: { "pf1-cover-and-sight": { wallTop: 0, wallBottom: -30, rim: true } } };
  const at = (elevation) => sweepWith({ x: 0, y: 0, elevation }, { type: "light", source: { object: new AmbientLight({ elevation, flags: {} }) } });
  assert.equal(at(0)(rim), false);
  assert.equal(at(-1)(rim), true);
  assert.equal(at(-30)(rim), true);
  assert.equal(at(0)(wall({ top: 0, bottom: -30 })), true);
});

await test("no source object, or the scene switch off: every wall blocks, as in core", () => {
  assert.equal(sweepWith({ x: 0, y: 0, elevation: 0 }, { type: "sight" })(wall({ top: 1 })), true);
  canvas.scene.flags["pf1-cover-and-sight"] = { heights: false };
  const t = new Token(tokenDoc({ flags: { "pf1-cover-and-sight": { tokenHeight: 5 } } }));
  assert.equal(sweepWith({ x: 0, y: 0, elevation: 5 }, { type: "sight", source: { object: t } })(wall({ top: 3 })), true);
  delete canvas.scene.flags["pf1-cover-and-sight"];
});

await test("explicit b and t on the origin win", () => {
  const blocks = sweepWith({ x: 0, y: 0, elevation: 0, b: 0, t: 1 }, { type: "move" });
  assert.equal(blocks(wall({ top: 3 })), true);
  assert.equal(blocks(wall({ top: 0.5 })), false);
});

await test("door art: a door with a bottom closes at that height, through DoorMesh's configure event", () => {
  hooks.canvasInit.forEach((fn) => fn());
  const raised = new DoorMesh({ document: { parent: canvas.scene, flags: { "pf1-cover-and-sight": { wallBottom: 10 } } } });
  const plain = new DoorMesh({ document: { parent: canvas.scene, flags: {} } });
  for (const mesh of [raised, plain]) {
    primaryListeners.childAdded.forEach((fn) => fn(mesh));
    mesh.emit("configure");
  }
  assert.equal(raised._closedPosition.elevation, 10.001);
  assert.equal(raised._closedPosition.sort, Infinity);
  assert.deepEqual(plain._closedPosition, { elevation: 0, sort: 0 });
  // A second canvas draw does not subscribe again.
  hooks.canvasInit.forEach((fn) => fn());
  assert.equal(primaryListeners.childAdded.length, 1);
});

console.log(`\n${passed} passed`);
