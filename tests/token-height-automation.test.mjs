// Automatic token heights (src/heights/token-height-automation.mjs): lying down, against stub actors.
//
// Run from the module root:  node tests/token-height-automation.test.mjs

import assert from "node:assert/strict";

const hooks = {};
globalThis.Hooks = { on: (n, fn) => (hooks[n] ??= []).push(fn), once: (n, fn) => (hooks[n] ??= []).push(fn), callAll: () => {} };
globalThis.CONFIG = { specialStatusEffects: { DEFEATED: "dead" } };
globalThis.foundry = { utils: { debounce: (fn) => fn, hasProperty: (o, p) => p.split(".").reduce((x, k) => x?.[k], o) !== undefined } };
const stored = {};
const changed = {};
globalThis.game = {
  user: { isGM: true }, scenes: [],
  modules: { get: (id) => (id === "lib-wrapper" ? { active: true } : null) },
  settings: { register: (_m, k, c) => { stored[k] = c.default; changed[k] = c.onChange; }, get: (_m, k) => stored[k] },
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 1));
globalThis.Actor = class {
  constructor(id) {
    this.uuid = `Actor.${id}`;
    this.effects = new Set();
    this.flags = {};
    this.system = { details: { height: "6'" }, traits: { size: { value: 4, base: "med" }, stature: "tall" } };
    this.prototypeToken = { update: async (data) => { await tick(); Object.assign(this.token, data); } };
    this.token = {};
  }
  isToken = false;
  get statuses() {
    return new Set([...this.effects].flatMap((e) => [...e.statuses]));
  }
  async update(data) {
    await tick();
    for (const [path, value] of Object.entries(data)) {
      const [, scope, key] = path.split(".");
      (this.flags[scope] ??= {})[key] = value;
    }
  }
};

const automation = await import(new URL("../src/heights/token-height-automation.mjs", import.meta.url));
hooks.init.forEach((fn) => fn());

const fire = (name, ...args) => hooks[name].forEach((fn) => fn(...args));
const add = (actor, statuses, parent = actor) => {
  const effect = { statuses: new Set(statuses), parent };
  actor.effects.add(effect);
  fire("createActiveEffect", effect);
  return effect;
};
const remove = (actor, effect) => {
  actor.effects.delete(effect);
  fire("deleteActiveEffect", effect);
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
const height = (actor) => Object.entries(actor.token).find(([k]) => k.endsWith(".tokenHeight"))?.[1];

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

await test("prone, dead, and unconscious are a third as tall, and back up when it ends", async () => {
  for (const id of ["prone", "dead", "unconscious"]) {
    const a = new Actor(id);
    await automation.applyHeightsToActor(a, { force: true });
    assert.equal(height(a), 5.7);
    const effect = add(a, [id]);
    await settle();
    assert.equal(height(a), 1.9, id);
    remove(a, effect);
    await settle();
    assert.equal(height(a), 5.7, `${id} removed`);
  }
});

await test("a petrified creature still stands, unless it was prone", async () => {
  const a = new Actor("statue");
  add(a, ["petrified", "helpless", "unconscious"]);
  await settle();
  assert.notEqual(height(a), 1.9);
  add(a, ["prone"]);
  await settle();
  assert.equal(height(a), 1.9);
});

await test("unconscious to dead, one effect right after the other: still lying down", async () => {
  const a = new Actor("dying");
  const ko = add(a, ["unconscious"]);
  await settle();
  remove(a, ko);
  add(a, ["dead"]);
  await settle();
  assert.equal(height(a), 1.9);
  const b = new Actor("swap");
  const down = add(b, ["unconscious"]);
  await settle();
  remove(b, down);
  await tick(); // the first run is reading or writing when the second effect lands
  add(b, ["dead"]);
  await settle();
  assert.equal(height(b), 1.9);
});

await test("a condition on one of the actor's items (a buff) counts", async () => {
  const a = new Actor("buffed");
  add(a, ["unconscious"], { actor: a });
  await settle();
  assert.equal(height(a), 1.9);
});

await test("changed percentages move worked-out heights and leave ones set by hand", () => {
  const doc = (tokenHeight, vaultHeight) => ({ flags: { "pf1-cover-and-sight": { tokenHeight, vaultHeight } } });
  const at = (update) => Object.fromEntries(Object.entries(update ?? {}).map(([k, v]) => [k.split(".").pop(), v]));
  const old = { eye: 95, vault: 35 };
  assert.deepEqual(at(automation.rescaled(doc(5.7, 2), [6], old, { eye: 95, vault: 50 })), { vaultHeight: 2.9 });
  assert.deepEqual(at(automation.rescaled(doc(5.7, 2), [6], old, { eye: 90, vault: 35 })), { tokenHeight: 5.4, vaultHeight: 1.9 });
  // A third of 5'10", as written before the settings.
  assert.deepEqual(at(automation.rescaled(doc(5.54, 1.94), [70 / 12], old, { eye: 95, vault: 100 })), { vaultHeight: 5.5 });
  assert.equal(automation.rescaled(doc(4, 3), [6], old, { eye: 90, vault: 50 }), null);
  assert.equal(automation.rescaled(doc(0, 0), [6], old, { eye: 90, vault: 50 }), null);
  // The height can be the base actor's rather than the token's own.
  assert.deepEqual(at(automation.rescaled(doc(5.7, 3), [12, 6], old, { eye: 100, vault: 35 })), { tokenHeight: 6 });
});

await test("changing a setting updates the world's prototypes and tokens, in order", async () => {
  const actor = new Actor("world");
  const flags = () => ({ "pf1-cover-and-sight": { tokenHeight: 5.7, vaultHeight: 2 } });
  Object.assign(actor, { id: "a", prototypeToken: { flags: flags() } });
  const token = { id: "t", actorId: "a", actor, flags: flags() };
  const apply = (target, update, prefix) => {
    for (const [k, v] of Object.entries(update)) if (k.startsWith(prefix)) target.flags["pf1-cover-and-sight"][k.split(".").pop()] = v;
  };
  Actor.updateDocuments = async (updates) => { await tick(); updates.forEach((u) => apply(actor.prototypeToken, u, "prototypeToken.")); };
  const scene = { tokens: [token], updateEmbeddedDocuments: async (_t, updates) => { await tick(); updates.forEach((u) => apply(token, u, "flags.")); } };
  game.actors = Object.assign([actor], { get: (id) => (id === "a" ? actor : undefined) });
  game.scenes = [scene];
  game.users = { activeGM: { isSelf: true } };
  hooks.ready.forEach((fn) => fn());
  stored.eyeHeightPercent = 90;
  changed.eyeHeightPercent();
  stored.defaultVaultPercent = 50;
  changed.defaultVaultPercent();
  await settle();
  for (const doc of [actor.prototypeToken, token]) assert.deepEqual(doc.flags["pf1-cover-and-sight"], { tokenHeight: 5.4, vaultHeight: 2.7 });
});

console.log(`\n${passed} passed`);
