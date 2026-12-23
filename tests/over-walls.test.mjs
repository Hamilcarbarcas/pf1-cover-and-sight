// Asking whether a token is seen (src/sight-over-walls/over-walls.mjs) through the real `_testLOS`
// wrapper: over a low wall, and past walls that give cover (DESIGN.md § 10.25).
//
// Run from the module root:  node tests/over-walls.test.mjs

import assert from "node:assert/strict";

const S = 100;
const ID = "pf1-cover-and-sight";
const hooks = {};
globalThis.Hooks = {
  on: (name, fn) => (hooks[name] ??= []).push(fn),
  once: (name, fn) => (hooks[name] ??= []).push(fn),
  callAll: () => {},
};
const wrappers = {};
globalThis.libWrapper = { register: (_m, target, fn) => (wrappers[target] = fn) };
class Token {}
class DoorControl {}
class DetectionMode {
  static DETECTION_TYPES = { SIGHT: 0 };
}
class Field {}
class Rect {
  constructor(x, y, width, height) {
    Object.assign(this, { x, y, width, height });
  }
  pad() {
    return this;
  }
}
globalThis.PIXI = { Rectangle: Rect };
globalThis.foundry = {
  utils: {
    debounce: (fn) => fn,
    lineSegmentIntersection(a, b, c, d) {
      const den = (d.y - c.y) * (b.x - a.x) - (d.x - c.x) * (b.y - a.y);
      if (!den) return null;
      const t0 = ((d.x - c.x) * (a.y - c.y) - (d.y - c.y) * (a.x - c.x)) / den;
      const t1 = ((b.x - a.x) * (a.y - c.y) - (b.y - a.y) * (a.x - c.x)) / den;
      if (t0 < 0 || t0 > 1 || t1 < 0 || t1 > 1) return null;
      return { x: a.x + t0 * (b.x - a.x), y: a.y + t0 * (b.y - a.y), t0, t1 };
    },
  },
  data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => Field }) },
  canvas: { placeables: { Token }, containers: { DoorControl }, perception: { DetectionMode },
    geometry: { PointSourcePolygon: { WALL_DIRECTION_MODES: { NORMAL: 0, REVERSED: 1, BOTH: 2 } } } },
};
const senses = { NONE: 0, LIMITED: 10, NORMAL: 20 };
const directionModes = { NORMAL: 0, REVERSED: 1, BOTH: 2 };
globalThis.CONST = {
  EDGE_SENSE_TYPES: senses, WALL_SENSE_TYPES: senses,
  EDGE_DIRECTION_MODES: directionModes, WALL_DIRECTION_MODES: directionModes,
};
globalThis.CONFIG = { RegionBehavior: { dataModels: {}, typeIcons: {} } };
const settings = {};
globalThis.game = {
  user: { isGM: true },
  modules: { get: (id) => (id === "lib-wrapper" ? { active: true } : null) },
  settings: { register: (_m, k, c) => (settings[k] = c.default), registerMenu() {}, get: (_m, k) => settings[k] },
  system: { grid: { distance: 5 } },
  i18n: { localize: (k) => k },
};
const edges = [];
globalThis.canvas = {
  ready: false,
  scene: { id: "s", flags: {}, grid: { distance: 5 }, regions: [], tiles: [] },
  tiles: { placeables: [] },
  dimensions: { size: S, distancePixels: S / 5, distance: 5 },
  edges: { getEdges: () => edges },
};

await import(new URL("../src/sight-over-walls/sight-over-walls.mjs", import.meta.url));
const { seenOverWalls, seenPastCover, askedAbout } = await import(new URL("../src/sight-over-walls/over-walls.mjs", import.meta.url));
for (const name of ["init", "setup"]) hooks[name]?.forEach((fn) => fn());
const testLOS = wrappers["foundry.canvas.perception.DetectionMode.prototype._testLOS"];

function token(i, j) {
  const t = new Token();
  t.center = { x: (i + 0.5) * S, y: (j + 0.5) * S };
  t.document = {
    elevation: 0, width: 1, height: 1, texture: { scaleX: 1, scaleY: 1 }, parent: canvas.scene,
    flags: { "pf1-cover-and-sight": { tokenHeight: 5.5 } },
  };
  t.losHeight = 5.5;
  return t;
}
/** An upright wall across the view at column `x`. */
function wall(x, { top, move = 20, sight = 20, loe } = {}) {
  const flags = { [ID]: { wallTop: top, wallBottom: 0, ...(loe ? { lineOfEffect: loe } : {}) } };
  edges.push({
    type: "wall", a: { x: x * S, y: -900 }, b: { x: x * S, y: 900 }, move, sight, direction: 0, priority: 0,
    object: { flags, document: { flags } }, orientPoint: () => 1, isLimited: () => sight === 10, applyThreshold: () => false,
  });
}
const A = token(0, 0);
const T = token(6, 0);
const types = { wall: { mode: 1, priority: -Infinity } };
class Source {
  static sourceType = "sight";
  object = A;
  origin = { ...A.center, elevation: 5.5 };
  blinded = {};
  los = { config: { edgeTypes: types }, _edgeTypes: types };
}
const source = new Source();
const mode = { walls: true, type: 0, _testAngle: () => true };
/** Core has already said no: the target's ground is out of sight. */
const seen = (point = T.center) => testLOS.call(mode, () => false, source, {}, T, { point: { x: point.x, y: point.y, elevation: 0 } });

let passed = 0;
async function test(name, fn) {
  edges.length = 0;
  settings.sightOverWalls = true;
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

await test("a 3 ft wall: core's no stands unless asked; seen over it either way of asking", () => {
  wall(5.5, { top: 3 });
  assert.equal(seen(), false);
  assert.equal(seenOverWalls([T], () => seen()), true);
  assert.equal(seenPastCover([T], () => seen()), true);
  assert.equal(seen(), false, "only while asked");
});

await test("a full-height wall hides it from sight, but is cover, not concealment", () => {
  wall(3, { top: 20 });
  assert.equal(seenOverWalls([T], () => seen()), false);
  assert.equal(seenPastCover([T], () => seen()), true);
});

await test("a wall set to Cover only is cover too; a curtain conceals, alone or behind a wall", () => {
  wall(3, { top: 20, move: 0, loe: "cover" });
  assert.equal(seenPastCover([T], () => seen()), true);
  wall(4, { top: 20, move: 0 });
  assert.equal(seenPastCover([T], () => seen()), false);
});

await test("other tokens, and points around the center, aren't answered for", () => {
  wall(5.5, { top: 3 });
  assert.equal(seenOverWalls([A], () => seen()), false);
  assert.equal(seenOverWalls([T], () => seen({ x: T.center.x + 25, y: T.center.y })), false);
});

await test("a path: its own centers, not where the token stands", () => {
  wall(5.5, { top: 3 });
  const p = { x: 750, y: 50 };
  assert.equal(seenOverWalls([T], () => seen(p), { points: [p] }), true);
  assert.equal(seenOverWalls([T], () => seen(), { points: [p] }), false);
});

await test("a question that throws is still over", () => {
  assert.throws(() => seenPastCover([T], () => {
    throw new Error("broken");
  }));
  assert.equal(askedAbout(T, T.center), null);
});

console.log(`\n${passed} passed`);
