// Automatic token heights (src/heights/token-height-automation.mjs): lying down, against stub actors.
//
// Run from the module root:  node tests/token-height-automation.test.mjs

import assert from "node:assert/strict";

const hooks = {};
globalThis.Hooks = { on: (n, fn) => (hooks[n] ??= []).push(fn), once: (n, fn) => (hooks[n] ??= []).push(fn), callAll: () => {} };
globalThis.CONFIG = { specialStatusEffects: { DEFEATED: "dead" } };
globalThis.foundry = { utils: { debounce: (fn) => fn, hasProperty: (o, p) => p.split(".").reduce((x, k) => x?.[k], o) !== undefined } };
const stored = {};
globalThis.game = {
  user: { isGM: true }, scenes: [],
  modules: { get: (id) => (id === "lib-wrapper" ? { active: true } : null) },
  settings: { register: (_m, k, c) => (stored[k] = c.default), get: (_m, k) => stored[k] },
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

console.log(`\n${passed} passed`);
