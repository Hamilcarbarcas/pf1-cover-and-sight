// The attack dialog's logic (src/attack/attack-dialog.mjs): defaults, ignore rules, the cover
// penalty once targets are final, target pickers, and the total cover confirm, against a stub
// canvas and PF1.
//
// Run from the module root:  node tests/attack-dialog.test.mjs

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
let dialogAnswer = "go";
globalThis.foundry = {
  utils: { setProperty: () => {} },
  data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: { BooleanField } },
  applications: { api: { DialogV2: { wait: async () => dialogAnswer } } },
};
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
const wrappers = {};
globalThis.libWrapper = { register: (_m, target, fn) => (wrappers[target] = fn) };
globalThis.game = {
  modules: { get: (id) => (id === "lib-wrapper" ? { active: true } : null) },
  settings: { register: (_m, k, c) => (settings[k] = c.default), get: (_m, k) => settings[k] },
  i18n: { has: () => false },
  user: { targets: new Set() },
};
const edges = [];
const tokens = [];
globalThis.canvas = {
  ready: true,
  grid: { isSquare: true, size: S },
  dimensions: { distancePixels: S / 5, distance: 5, size: S },
  edges: { getEdges: () => new Set(edges) },
  tokens: { placeables: tokens },
  scene: { id: "scene", regions: [] },
};

const dialog = await import(new URL("../src/attack/attack-dialog.mjs", import.meta.url));
for (const name of ["init", "setup"]) hooks[name]?.forEach((fn) => fn());

function token(id, i, j, items = []) {
  const t = {
    id, name: id,
    // Token Height as token height automation sets it for a 6 ft Medium creature (6 × 0.95).
    document: { elevation: 0, width: 1, height: 1, sight: { enabled: false }, flags: { "pf1-cover-and-sight": { tokenHeight: 5.7 } } },
    bounds: new Rect(i * S, j * S, S, S),
    actor: { system: { traits: { size: { value: 4 } } }, statuses: new Set(), items, itemFlags: { boolean: {} } },
  };
  tokens.push(t);
  return t;
}
const wall = (x) => edges.push({
  id: `w${edges.length}`, type: "wall", a: { x: x * S, y: -500 }, b: { x: x * S, y: 1500 }, move: 20, sight: 20,
  // On v14 an edge's object is the WallDocument itself.
  direction: 0, object: { flags: { "pf1-cover-and-sight": { lineOfEffect: "cover" } } }, orientPoint: () => 0,
});
// PF1 v12: `shared.targets` is a Set.
function use(attacker, targets, actionType = "rwak", item = { name: "Longbow", hasItemBooleanFlag: () => false }) {
  return { token: attacker, actor: attacker.actor, item, action: { actionType, hasAttack: true }, shared: { targets: new Set(targets), attackBonus: [] } };
}

let passed = 0;
async function test(name, fn) {
  edges.length = 0;
  tokens.length = 0;
  dialogAnswer = "go";
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

await test("no target: total concealment, no cover", () => {
  const a = token("A", 0, 2);
  const d = dialog.defaultsFor(use(a, []));
  assert.equal(d.noTarget, true);
  assert.equal(d.concealment, "total");
  assert.equal(d.cover, "none");
});

// PF1 calls generateChatAttacks once targets are final, before any roll; the penalty is applied first.
const getTargets = (u) => wrappers["pf1.components.ActionUse.prototype.generateChatAttacks"].call(u, async () => {
  u.rolledWith = [...u.shared.attackBonus];
});

await test("bars between: cover; once targets are final the penalty lands on the attack bonus as [Cover]", async () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  wall(3);
  const u = use(a, [t]);
  assert.equal(dialog.defaultsFor(u).cover, "cover");
  await getTargets(u);
  assert.deepEqual(u.shared.attackBonus, ["-4[Cover]"]);
  assert.deepEqual(u.rolledWith, ["-4[Cover]"]);
  assert.equal(u.shared[dialog.SHARED_KEY].cover, "cover");
  await getTargets(u); // called again: replaced, not added
  assert.deepEqual(u.shared.attackBonus, ["-4[Cover]"]);
});

await test("a select the player changed stands; an untouched one is worked out again", async () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  wall(3);
  const u = use(a, [t]);
  u.shared._pf1csDialog = { cover: "partial", concealment: null };
  await getTargets(u);
  assert.deepEqual(u.shared.attackBonus, ["-2[Partial cover]"]);
  assert.equal(u.shared[dialog.SHARED_KEY].chosen, true);
  assert.equal(u.shared[dialog.SHARED_KEY].concealment, "none");
});

await test("a target picker names the creature the roll is against (a splash's direct hit)", async () => {
  const a = token("A", 0, 2);
  const behind = token("T", 6, 2);
  const open = token("O", 0, 6);
  wall(3);
  const off = dialog.registerAttackTargets("test", (u) => (u.splash ? u.splash : null));
  const u = use(a, [behind, open]);
  u.splash = [open];
  await getTargets(u);
  assert.deepEqual(u.shared.attackBonus, []);
  const miss = use(a, [behind]);
  miss.splash = [];
  await getTargets(miss);
  assert.equal(miss.shared[dialog.SHARED_KEY].concealment, "none");
  off();
});

await test("Improved Precise Shot ignores cover at range, not in melee", () => {
  const precise = { name: "Improved Precise Shot", type: "feat", isActive: true, hasItemBooleanFlag: () => false };
  const a = token("A", 0, 2, [precise]);
  const t = token("T", 6, 2);
  wall(3);
  assert.equal(dialog.defaultsFor(use(a, [t], "rwak")).cover, "none");
  assert.equal(dialog.defaultsFor(use(a, [t], "mwak")).cover, "cover");
});

await test("combat maneuvers carry no cover penalty", async () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  wall(3);
  const u = use(a, [t], "rcman");
  await getTargets(u);
  assert.deepEqual(u.shared.attackBonus, []);
});

await test("a target with nothing in shared.targets falls back to the user's (a tablet: PF1 skips getTargets)", async () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  wall(3);
  game.user.targets = new Set([t]);
  try {
    const u = use(a, []);
    await getTargets(u);
    assert.deepEqual(u.shared.attackBonus, ["-4[Cover]"]);
    assert.equal(u.shared[dialog.SHARED_KEY].concealment, "none");
  } finally {
    game.user.targets = new Set();
  }
});

await test("total cover in the dialog: the confirm decides; a canceled dialog stays canceled", async () => {
  const prompt = wrappers["pf1.components.ActionUse.prototype.promptUse"];
  const withCover = (cover, defaults = "none") => ({ item: { name: "Bow" }, action: { actionType: "rwak" },
    shared: { _pf1csDialog: { cover, defaults: { cover: defaults } } } });
  assert.equal(await prompt.call(withCover("total"), async () => true), true);
  dialogAnswer = "cancel";
  assert.equal(await prompt.call(withCover("total"), async () => true), false);
  // Untouched select: the computed total counts.
  assert.equal(await prompt.call(withCover(null, "total"), async () => true), false);
  assert.equal(await prompt.call(withCover("cover"), async () => true), true);
  // Canceled in the dialog: never asked.
  dialogAnswer = "go";
  assert.equal(await prompt.call(withCover("total"), async () => false), false);
  // A maneuver has no cover select.
  const maneuver = { ...withCover("total"), action: { actionType: "rcman" } };
  dialogAnswer = "cancel";
  assert.equal(await prompt.call(maneuver, async () => true), true);
});

console.log(`\n${passed} passed`);
