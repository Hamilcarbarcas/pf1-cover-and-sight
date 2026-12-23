// Cover through the scene adapter (src/cover/cover.mjs, scene.mjs) against a stub canvas.
//
// Run from the module root:  node tests/cover-scene.test.mjs

import assert from "node:assert/strict";

const S = 100;
const hooks = {};
globalThis.Hooks = {
  on: (name, fn) => (hooks[name] ??= []).push(fn),
  once: (name, fn) => (hooks[name] ??= []).push(fn),
  callAll: () => {},
};
class BooleanField {
  constructor(options) {
    this.options = options;
  }
}
globalThis.foundry = { utils: {}, data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: { BooleanField } } };
globalThis.CONST = { EDGE_SENSE_TYPES: { NONE: 0, LIMITED: 10, NORMAL: 20 }, EDGE_DIRECTIONS: { BOTH: 0, LEFT: 1, RIGHT: 2 } };
globalThis.CONFIG = { specialStatusEffects: { DEFEATED: "dead" }, RegionBehavior: { dataModels: {}, typeIcons: {} } };
const settings = {};
globalThis.game = {
  modules: { get: () => null },
  settings: { register: (_m, k, c) => (settings[k] = c.default), get: (_m, k) => settings[k] },
  i18n: { localize: (k) => k },
};
class Rect {
  constructor(x, y, w, h) {
    Object.assign(this, { x, y, width: w, height: h });
  }
  pad(n) {
    return new Rect(this.x - n, this.y - n, this.width + 2 * n, this.height + 2 * n);
  }
}
globalThis.PIXI = { Rectangle: Rect };

const edges = [];
const tokens = [];
globalThis.canvas = {
  grid: { isSquare: true, size: S },
  dimensions: { distancePixels: S / 5, distance: 5 },
  edges: { getEdges: () => new Set(edges) },
  tokens: { placeables: tokens, get: (id) => tokens.find((t) => t.id === id) },
  scene: { id: "scene", regions: [] },
};

const cover = await import(new URL("../src/cover/cover.mjs", import.meta.url));
hooks.init.forEach((fn) => fn());

function token(id, i, j, { size = 4, statuses = [], elevation = 0, level = "ground" } = {}) {
  const t = {
    id, name: id,
    // Token Height as token height automation sets it for a 6 ft Medium creature (6 × 0.95).
    document: { elevation, width: 1, height: 1, level, flags: { "pf1-cover-and-sight": { tokenHeight: 5.7 } } },
    bounds: new Rect(i * S, j * S, S, S),
    actor: { system: { traits: { size: { value: size } } }, statuses: new Set(statuses) },
  };
  t.document.uuid = `Scene.s.Token.${id}`;
  tokens.push(t);
  return t;
}
function edge(id, x0, y0, x1, y1, { move = 20, flags = {} } = {}) {
  const e = {
    id, type: "wall", a: { x: x0 * S, y: y0 * S }, b: { x: x1 * S, y: y1 * S }, move, direction: 0,
    // On v14 an edge's object is the WallDocument itself.
    object: { flags }, orientPoint: () => 0,
  };
  edges.push(e);
  return e;
}
const reset = () => {
  edges.length = 0;
  tokens.length = 0;
  canvas.scene.regions = [];
  for (const fn of hooks.updateRegion ?? []) fn();
};
/** A Floor Height region over cells [i0, i1) × [j0, j1), from 0 to `top`. */
function floor(id, i0, j0, i1, j1, top) {
  const [x0, y0, x1, y1] = [i0 * S, j0 * S, i1 * S, j1 * S];
  canvas.scene.regions.push({
    id, name: id, elevation: { bottom: 0, top },
    bounds: new Rect(x0, y0, x1 - x0, y1 - y0),
    polygons: [{ points: [x0, y0, x1, y0, x1, y1, x0, y1] }],
    behaviors: [{ type: "pf1-cover-and-sight.floorHeight", disabled: false, system: { castShadows: false } }],
  });
  for (const fn of hooks.updateRegion ?? []) fn();
}

let passed = 0;
async function test(name, fn) {
  reset();
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

await test("open ground, ranged rules at a distance, melee rules adjacent", () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  const far = cover.assess(a, t);
  assert.equal(far.mode, "ranged");
  assert.equal(far.cover.grade, "none");
  assert.equal(far.concealment.grade, "none");
  const near = cover.assess(a, token("N", 1, 2));
  assert.equal(near.mode, "melee");
  assert.equal(cover.assess(a, t, { mode: "melee" }).mode, "reach");
});

await test("a wall that blocks movement: total cover; a curtain (no movement block): none", () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  edge("w", 3, -5, 3, 10);
  assert.equal(cover.assess(a, t).cover.grade, "total");
  reset();
  const a2 = token("A", 0, 2);
  const t2 = token("T", 6, 2);
  edge("curtain", 3, -5, 3, 10, { move: 0 });
  assert.equal(cover.assess(a2, t2).cover.grade, "none");
});

await test("the Line of Effect override: Cover only, None", () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  edge("bars", 3, -5, 3, 10, { flags: { "pf1-cover-and-sight": { lineOfEffect: "cover" } } });
  assert.equal(cover.assess(a, t).cover.grade, "cover");
  edges[0].object.flags["pf1-cover-and-sight"].lineOfEffect = "none";
  assert.equal(cover.assess(a, t).cover.grade, "none");
});

await test("a token in between gives soft cover; a dead Medium one doesn't, by default", () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  const b = token("B", 3, 2);
  const r = cover.assess(a, t);
  assert.equal(r.cover.grade, "cover");
  assert.equal(r.cover.soft, true);
  assert.deepEqual(r.cover.softBy, ["Scene.s.Token.B"]);
  b.actor.statuses.add("dead");
  assert.equal(cover.assess(a, t).cover.grade, "none");
});

await test("levels: a creature on another level gives no soft cover; cover across levels is not assessed", () => {
  canvas.level = { id: "ground", elevation: { base: 0 } };
  try {
    const a = token("A", 0, 2);
    const t = token("T", 6, 2);
    token("B", 3, 2, { level: "upper" });
    assert.equal(cover.assess(a, t).cover.grade, "none");
    const up = token("U", 6, 4, { level: "upper" });
    assert.equal(cover.assess(a, up), null);
  } finally {
    delete canvas.level;
  }
});

await test("an excluded creature (a rider's mount) gives no soft cover to that pair only", () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  const c = token("C", 0, 2); // on A's square, not riding M
  token("M", 3, 2);
  const off = cover.registerExclusion("test.mount", (from, to) => [from.id === "A" ? "M" : null, null]);
  try {
    assert.deepEqual([...cover.excludedBetween(a, t)], ["M"]);
    assert.equal(cover.assess(a, t).cover.grade, "none");
    assert.equal(cover.assess(c, t).cover.soft, true, "another attacker still sees M in the way");
  } finally {
    off();
  }
  assert.equal(cover.assess(a, t).cover.grade, "cover");
});

await test("a failing exclusion is logged and ignored", () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  token("B", 3, 2);
  const error = console.error;
  console.error = () => {};
  const off = cover.registerExclusion("test.broken", () => {
    throw new Error("boom");
  });
  try {
    assert.equal(cover.assess(a, t).cover.grade, "cover");
  } finally {
    off();
    console.error = error;
  }
});

await test("a Floor Height region's border is a wall of its height, for cover", () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  floor("crate", 4, 0, 5, 6, 10); // a 10 ft crate wall between them, taller than the target
  assert.equal(cover.assess(a, t).cover.grade, "total");
  reset();
  const a2 = token("A", 0, 2);
  const t2 = token("T", 6, 2, { elevation: 10 });
  floor("stage", 5, 0, 8, 6, 10); // the target stands on the stage: its own edge hides nothing
  assert.equal(cover.assess(a2, t2).cover.grade, "none");
});

await test("same token twice: null", () => {
  const a = token("A", 0, 2);
  assert.equal(cover.assess(a, a), null);
});

console.log(`\n${passed} passed`);
