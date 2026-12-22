// Stepping onto low solid tiles (src/floor-height/floor-height.mjs § 10), through the real _preUpdate wrapper.
//
// Run from the module root:  node tests/step-tiles.test.mjs

import assert from "node:assert/strict";

const S = 100;
const hooks = {};
globalThis.Hooks = {
  on: (name, fn) => (hooks[name] ??= []).push(fn), once: (name, fn) => (hooks[name] ??= []).push(fn), callAll: () => {},
};
let preUpdate;
globalThis.libWrapper = { register: (_m, _t, fn) => (preUpdate = fn) };
const settings = {};
globalThis.game = {
  modules: { get: (id) => (id === "lib-wrapper" ? { active: true } : null) },
  settings: { register: (_m, k, c) => (settings[k] = c), get: (_m, k) => settings[k].default },
};
globalThis.CONFIG = { RegionBehavior: { dataModels: {}, typeIcons: {} }, Token: { movement: { actions: { blink: { teleport: true } } } } };
globalThis.foundry = {
  data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: { BooleanField: class {} } },
  documents: { TokenDocument: { _isMovementUpdate: (c) => ("x" in c) || ("y" in c) } },
  utils: {
    lineSegmentIntersection(a, b, c, d) {
      const den = ((d.y - c.y) * (b.x - a.x)) - ((d.x - c.x) * (b.y - a.y));
      if (!den) return null;
      const t0 = (((d.x - c.x) * (a.y - c.y)) - ((d.y - c.y) * (a.x - c.x))) / den;
      const t1 = (((b.x - a.x) * (a.y - c.y)) - ((b.y - a.y) * (a.x - c.x))) / den;
      return (t0 >= 0 && t0 <= 1 && t1 >= 0 && t1 <= 1) ? { t0, t1 } : null;
    },
  },
};
const scene = { id: "s", regions: [], grid: { distance: 5 } };
globalThis.canvas = { scene };

const floor = await import(new URL("../src/floor-height/floor-height.mjs", import.meta.url));
for (const name of ["init", "setup"]) hooks[name].forEach((fn) => fn());

let tiles = [];
floor.registerStepTiles(() => tiles);
const rect = (i0, i1) => {
  const [x, right, y, bottom] = [i0 * S, i1 * S, 0, S];
  return { bounds: { x, y, right, bottom, contains: (px, py) => px >= x && px < right && py >= y && py < bottom },
    polygons: [{ points: [x, y, right, y, right, bottom, x, bottom] }] };
};
/** A solid tile over squares [i0, i1) of the row. */
const tile = (i0, i1, elevation) => {
  const r = rect(i0, i1);
  tiles.push({ elevation, ...r, contains: (p) => r.bounds.contains(p.x, p.y) });
};
const region = (i0, i1, top) => {
  const r = rect(i0, i1);
  scene.regions.push({ ...r, name: "r", uuid: "r", elevation: { bottom: 0, top },
    polygonTree: { testPoint: (p) => r.bounds.contains(p.x, p.y) },
    behaviors: [{ type: "pf1-cover-and-sight.floorHeight", disabled: false, system: {} }] });
  hooks.updateRegion.forEach((fn) => fn());
};

/** Move a token along the row; returns its [square, elevation] stops, or "unchanged". */
function move(from, to, { elevation = 0, vault = 2, waypoint = {}, waypoints, level, plain } = {}) {
  const doc = {
    id: "t", name: "t", parent: scene, rendered: false, movementAction: "walk",
    _source: { x: from * S, y: 0, elevation, width: 1, height: 1, depth: 1, shape: 4, level },
    flags: { "pf1-cover-and-sight": { vaultHeight: vault }, "wall-height": { tokenHeight: 5.7 } },
    getCenterPoint: (d) => ({ x: d.x + (S / 2), y: d.y + (S / 2) }),
  };
  doc.elevation = elevation;
  // `plain`: an update with no waypoints (a macro), whose changes core would infer a waypoint from.
  if (plain) {
    const options = {};
    preUpdate.call(doc, () => {}, { x: to * S, ...plain }, options, "u");
    move.last = options.movement?.t?.waypoints;
    return move.last ? move.last.map((w) => [w.x / S, w.elevation]) : "unchanged";
  }
  const options = { movement: { t: { waypoints: waypoints ?? [{ x: to * S, y: 0, ...waypoint }] } } };
  const before = options.movement.t.waypoints;
  preUpdate.call(doc, () => {}, {}, options, "u");
  const after = options.movement.t.waypoints;
  move.last = after;
  return after === before ? "unchanged" : after.map((w) => [w.x / S, w.elevation]);
}

let passed = 0;
const { error } = console;
function test(name, fn) {
  tiles = [];
  scene.regions.length = 0;
  hooks.updateRegion.forEach((f) => f());
  console.error = (...args) => { throw args.at(-1); };
  fn();
  console.error = error;
  passed++;
  console.log(`ok  ${name}`);
}

test("a 6 ft creature (Vault Height exactly 2) steps onto a 2 ft crate, over it, and off", () => {
  tile(2, 3, 2);
  assert.deepEqual(move(0, 2), [[1.5, 0], [1.5, 2], [2, 2]]);
  assert.deepEqual(move(0, 4), [[1.5, 0], [1.5, 2], [2.5, 2], [2.5, 0], [4, 0]]);
  assert.deepEqual(move(2, 3, { elevation: 2 }), [[2.5, 2], [2.5, 0], [3, 0]]);
});
test("running an edited path through again changes nothing", () => {
  tile(2, 3, 2);
  move(0, 4);
  assert.equal(move(0, 4, { waypoints: move.last }), "unchanged");
});
test("a tile above the Vault Height is left alone", () => {
  tile(2, 3, 3);
  assert.equal(move(0, 4), "unchanged");
});
test("walking off a tile too tall to step down from keeps the height; a low one beyond it is not fallen onto", () => {
  tile(2, 3, 20);
  assert.equal(move(2, 4, { elevation: 20 }), "unchanged");
  tile(3, 4, 2);
  assert.equal(move(2, 5, { elevation: 20 }), "unchanged");
});
test("stairs of tiles: each step judged from the one before", () => {
  tile(1, 2, 2);
  tile(2, 3, 4);
  tile(3, 4, 6);
  assert.equal(move(0, 3).at(-1)[1], 6);
  assert.equal(move(3, 0, { elevation: 6 }).at(-1)[1], 0);
});
test("a token already under a low crate steps onto it when it moves there, and off when it leaves", () => {
  tile(0, 2, 2);
  assert.deepEqual(move(0, 1), [[0, 2], [1, 2]]);
  assert.deepEqual(move(0, 3).at(-1), [3, 0]);
});
test("a flyer keeps its height; so does a move that sets its own", () => {
  tile(2, 3, 2);
  assert.equal(move(0, 2, { elevation: 30 }), "unchanged");
  assert.equal(move(0, 2, { waypoint: { elevation: 10 } }), "unchanged");
});
test("a carried rider (displace) is not raised by tiles", () => {
  tile(2, 3, 2);
  assert.equal(move(0, 2, { waypoint: { action: "displace" } }), "unchanged");
});
test("keyboard snapping on a 2 ft crate does not knock the token off its height", () => {
  tile(0, 3, 2);
  assert.deepEqual(move(0, 1, { elevation: 2, waypoint: { elevation: 0, snapped: true } }), [[1, 2]]);
});
test("a crate on a floor region: up from the region's floor, back down to it; regions still drop any distance", () => {
  region(1, 4, 10);
  tile(2, 3, 12);
  assert.deepEqual(move(0, 3).map((s) => s[1]), [0, 10, 10, 12, 12, 10, 10]);
  assert.equal(move(3, 5, { elevation: 10 }).at(-1)[1], 0);
});
test("the setting off: tiles are ignored, regions still work", () => {
  tile(2, 3, 2);
  settings.stepOntoTiles.onChange(false);
  assert.equal(move(0, 2), "unchanged");
  region(2, 3, 5);
  assert.equal(move(0, 2).at(-1)[1], 5);
  settings.stepOntoTiles.onChange(true);
});

/* Levels (v14): floors are per level, and a level's base is the ground outside them. */
const LEVELS = { g: { id: "g", elevation: { base: 0 } }, u: { id: "u", elevation: { base: 10 } } };
const onLevels = (fn) => () => {
  scene.levels = { get: (id) => LEVELS[id] };
  try {
    fn();
  } finally {
    delete scene.levels;
  }
};
const regionOn = (i0, i1, top, levels, bottom = 0) => {
  region(i0, i1, top);
  const r = scene.regions.at(-1);
  r.elevation.bottom = bottom;
  r.includedInLevel = (level) => levels.includes(level.id ?? level);
  hooks.updateRegion.forEach((fn) => fn());
};

test("levels: a floor on another level is no floor here", onLevels(() => {
  regionOn(2, 3, 5, ["u"]);
  assert.equal(move(0, 2, { level: "g" }), "unchanged");
  regionOn(2, 3, 5, ["g"]);
  assert.equal(move(0, 2, { level: "g" }).at(-1)[1], 5);
}));
test("levels: off a floor on an upper level, the ground is that level's base", onLevels(() => {
  regionOn(0, 2, 14, ["u"], 10);
  assert.equal(move(1, 4, { level: "u", elevation: 14 }).at(-1)[1], 10);
}));
test("levels: a step onto another level is left as the user made it", onLevels(() => {
  regionOn(2, 3, 5, ["g"]);
  assert.equal(move(0, 2, { level: "g", waypoint: { level: "u" } }), "unchanged");
}));
test("a plain update (no waypoints) follows floors and keeps its depth and level", onLevels(() => {
  regionOn(2, 3, 5, ["g"]);
  assert.equal(move(0, 2, { level: "g", plain: {} }).at(-1)[1], 5);
  const last = move.last.at(-1);
  assert.equal(last.depth, 1);
  assert.equal(last.level, "g");
  move(0, 2, { level: "g", plain: { depth: 2 } });
  assert.equal(move.last.at(-1).depth, 2);
}));

console.log(`\n${passed} passed`);
