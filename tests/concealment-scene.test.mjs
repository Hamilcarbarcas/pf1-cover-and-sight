// Concealment from the scene (src/concealment/sources.mjs) against a stub canvas, a stub
// pf1-lighting `perceive`, and a stub pf1-selective-vision `verdict`.
//
// Run from the module root:  node tests/concealment-scene.test.mjs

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
class Rect {
  constructor(x, y, w, h) {
    Object.assign(this, { x, y, width: w, height: h });
  }
  pad(n) {
    return new Rect(this.x - n, this.y - n, this.width + 2 * n, this.height + 2 * n);
  }
}
globalThis.PIXI = { Rectangle: Rect };

const settings = {};
let perceiveResult = null;
let pastCoverResult = null; // the answer with cover walls out of the way, if it differs
const perceive = (_from, targets) => targets.map((observed) => (
  { observed, ...((askedAbout(observed, observed.center) === "pastCover" && pastCoverResult) || perceiveResult) }));
let verdictKind = null;
const modules = {
  "pf1-lighting": { active: true, api: { TIER: { DIM: 2 }, perceive } },
  "pf1-selective-vision": { active: true, api: { verdict: () => (verdictKind ? { kind: verdictKind } : null) } },
};
globalThis.game = {
  modules: { get: (id) => modules[id] ?? null },
  settings: { register: (_m, k, c) => (settings[k] = c.default), get: (_m, k) => settings[k] },
  i18n: { localize: (k) => k },
};

const edges = [];
globalThis.canvas = {
  grid: { isSquare: true, size: S },
  dimensions: { distancePixels: S / 5, distance: 5 },
  edges: { getEdges: () => new Set(edges) },
  tokens: { placeables: [] },
  scene: { id: "scene", regions: [] },
};

const { sceneConcealment, primePerception, clearPerception } = await import(new URL("../src/concealment/sources.mjs", import.meta.url));
const { askedAbout } = await import(new URL("../src/sight-over-walls/over-walls.mjs", import.meta.url));
hooks.init?.forEach((fn) => fn());

const token = (id, i, j, { sight = true } = {}) => ({
  id, name: id,
  document: { elevation: 0, width: 1, height: 1, sight: { enabled: sight } },
  bounds: new Rect(i * S, j * S, S, S),
  center: { x: (i + 0.5) * S, y: (j + 0.5) * S },
  actor: { system: { traits: { size: { value: 4 } } }, statuses: new Set() },
});
const curtain = (x, { sight = 20, move = 0, flags = {} } = {}) => edges.push({
  id: `c${edges.length}`, type: "wall", a: { x: x * S, y: -500 }, b: { x: x * S, y: 1500 }, move, sight, direction: 0,
  object: { document: { flags } }, orientPoint: () => 0, applyThreshold: () => false,
});
const seen = (reasons, tier = 3) => ({ visible: true, reasons, tier });

let passed = 0;
async function test(name, fn) {
  edges.length = 0;
  perceiveResult = null;
  pastCoverResult = null;
  verdictKind = null;
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const A = token("A", 0, 2);
const T = token("T", 6, 2);

await test("seen in normal light, nothing in the way: no concealment, invisibility waived", () => {
  perceiveResult = seen(["lightPerception"]);
  assert.deepEqual(sceneConcealment(A, T), { variant: null, seen: true });
});

await test("not perceived at all: total", () => {
  perceiveResult = { visible: false, reasons: [], tier: 1 };
  assert.deepEqual(sceneConcealment(A, T), { variant: "total", seen: false });
});

await test("out of sight only behind a wall that gives cover: judged by its light, not total; alone or in a batch", () => {
  perceiveResult = { visible: false, reasons: [], tier: null };
  pastCoverResult = seen(["lightPerception"], 3);
  assert.deepEqual(sceneConcealment(A, T), { variant: null, seen: true });
  pastCoverResult = seen(["lightPerception"], 2);
  assert.equal(sceneConcealment(A, T).variant, "normal");
  primePerception(A, [T]);
  pastCoverResult = null;
  assert.equal(sceneConcealment(A, T).variant, "normal", "from the batch");
  clearPerception();
  assert.equal(askedAbout(T, T.center), null, "only while asking");
});

await test("a selective-vision deny: total, whatever the light", () => {
  perceiveResult = seen(["lightPerception"], 4);
  verdictKind = "deny";
  assert.equal(sceneConcealment(A, T).variant, "total");
  verdictKind = "grant";
  assert.equal(sceneConcealment(A, T).variant, null);
});

await test("dim light, seen by light only: normal; seen by darkvision: none", () => {
  perceiveResult = seen(["lightPerception"], 2);
  assert.equal(sceneConcealment(A, T).variant, "normal");
  perceiveResult = seen(["basicSight", "lightPerception"], 2);
  assert.equal(sceneConcealment(A, T).variant, null);
});

await test("blindsight: nothing conceals, even behind a curtain", () => {
  curtain(3);
  perceiveResult = seen(["blindSight"], 1);
  assert.deepEqual(sceneConcealment(A, T), { variant: null, seen: true });
});

await test("tremorsense alone only pinpoints: total, invisibility stands", () => {
  perceiveResult = seen(["feelTremor"], 4);
  assert.deepEqual(sceneConcealment(A, T), { variant: "total", seen: false });
});

await test("tremorsense beside another sense changes nothing", () => {
  perceiveResult = seen(["lightPerception", "feelTremor"], 2);
  assert.deepEqual(sceneConcealment(A, T), { variant: "normal", seen: true });
  perceiveResult = seen(["lightPerception", "feelTremor"], 4);
  assert.deepEqual(sceneConcealment(A, T), { variant: null, seen: true });
  perceiveResult = seen(["blindSight", "feelTremor"], 1);
  assert.deepEqual(sceneConcealment(A, T), { variant: null, seen: true });
});

await test("the light level is asked for when only tremorsense ignores light", () => {
  let options = null;
  const api = modules["pf1-lighting"].api;
  api.perceive = (from, targets, o) => { options = o; return perceive(from, targets); };
  perceiveResult = seen(["lightPerception"]);
  sceneConcealment(A, T);
  api.perceive = perceive;
  assert.equal(options.needTier(["lightPerception", "feelTremor"]), true);
  assert.equal(options.needTier(["blindSight"]), false);
});

await test("a curtain (blocks sight, not movement) between: normal", () => {
  curtain(3);
  perceiveResult = seen(["lightPerception"]);
  assert.equal(sceneConcealment(A, T).variant, "normal");
});

await test("a wall that blocks movement doesn't conceal (it's cover)", () => {
  curtain(3, { move: 20 });
  perceiveResult = seen(["lightPerception"]);
  assert.equal(sceneConcealment(A, T).variant, null);
});

await test("a wall that gives cover only (bars, set by hand) doesn't conceal either", () => {
  curtain(3, { flags: { "pf1-cover-and-sight": { lineOfEffect: "cover" } } });
  perceiveResult = seen(["lightPerception"]);
  assert.equal(sceneConcealment(A, T).variant, null);
});

await test("adjacent: walls never conceal in melee (K2)", () => {
  curtain(1);
  perceiveResult = seen(["lightPerception"]);
  assert.equal(sceneConcealment(A, token("N", 1, 2)).variant, null);
  assert.equal(sceneConcealment(A, token("N", 1, 2), { mode: "melee" }).variant, null);
});

await test("adjacent: a ranged attack through a curtain is concealed (K1)", () => {
  curtain(1);
  perceiveResult = seen(["lightPerception"]);
  assert.equal(sceneConcealment(A, token("N", 1, 2), { mode: "ranged" }).variant, "normal");
});

await test("a melee attack past adjacent uses the ranged rules", () => {
  curtain(3);
  perceiveResult = seen(["lightPerception"]);
  assert.equal(sceneConcealment(A, T, { mode: "melee" }).variant, "normal");
});

await test("a sightless attacker token (no vision): walls still count, perception isn't asked", () => {
  curtain(3);
  perceiveResult = { visible: false, reasons: [], tier: 1 };
  const blindNpc = token("B", 0, 2, { sight: false });
  assert.deepEqual(sceneConcealment(blindNpc, T), { variant: "normal", seen: false });
});

console.log(`\n${passed} passed`);
