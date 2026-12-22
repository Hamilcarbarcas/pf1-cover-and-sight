// Concealment (src/concealment/concealment.mjs): registration, variants (both flag scopes),
// pairwise providers, and the miss-chance note. Ported from astora-mod's conditions tests.
//
// Run from the module root:  node tests/concealment.test.mjs

import assert from "node:assert/strict";

const hooks = {};
const called = [];
globalThis.Hooks = {
  on: (name, fn) => (hooks[name] ??= []).push(fn),
  once: (name, fn) => (hooks[name] ??= []).push(fn),
  callAll: (name, ...args) => {
    called.push(name);
    for (const fn of hooks[name] ?? []) fn(...args);
  },
};
globalThis.foundry = { utils: {} };
globalThis.game = { modules: { get: () => null } };

const concealment = await import(new URL("../src/concealment/concealment.mjs", import.meta.url));

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

/* ---- registry --------------------------------------------------------------- */

class StubCondition {
  constructor(source) {
    this._source = source;
  }
  updateSource(changes) {
    Object.assign(this._source, changes);
  }
}
function stubRegistry() {
  const map = new Map([["invisible", new StubCondition({ statuses: ["x"] })]]);
  return {
    registered: {},
    get: (id) => map.get(id),
    register(namespace, id, value) {
      this.registered[id] = { namespace, ...value };
    },
    map,
  };
}

await test("registers concealed, lets a module change its entry, and unions invisible → concealed", () => {
  const registry = stubRegistry();
  const off = (entry) => Object.assign(entry, { texture: "art.svg", journal: "Page.X" });
  hooks[concealment.CONDITION_HOOK] = [off];
  hooks.pf1RegisterConditions.forEach((fn) => fn(registry));
  assert.equal(registry.registered.concealed.namespace, "pf1-cover-and-sight");
  assert.equal(registry.registered.concealed.texture, "art.svg");
  assert.equal(registry.registered.concealed.journal, "Page.X");
  assert.deepEqual(registry.map.get("invisible")._source.statuses, ["x", "concealed"]);
});

await test("by default, the entry carries this module's icon and rules page", () => {
  const registry = stubRegistry();
  hooks[concealment.CONDITION_HOOK] = [];
  hooks.pf1RegisterConditions.forEach((fn) => fn(registry));
  assert.equal(registry.registered.concealed.texture, "modules/pf1-cover-and-sight/icons/concealed.svg");
  assert.equal(registry.registered.concealed.journal,
    "Compendium.pf1-cover-and-sight.rules.JournalEntry.Pf1csRulesJrnl01.JournalEntryPage.Pf1csConcealed01");
});

await test("a module that clears the journal leaves the entry without one", () => {
  const registry = stubRegistry();
  hooks[concealment.CONDITION_HOOK] = [(entry) => { entry.journal = null; }];
  hooks.pf1RegisterConditions.forEach((fn) => fn(registry));
  assert.equal("journal" in registry.registered.concealed, false);
});

/* ---- variants --------------------------------------------------------------- */

const effect = (flags = {}, parent = null) => ({ statuses: new Set(["concealed"]), flags, parent });
const actor = (statuses, effects = [], items = []) => ({ statuses: new Set(statuses), appliedEffects: effects, items });

await test("concealmentOf: none, normal default, own flag, legacy flag, buff flag, invisible", () => {
  assert.equal(concealment.concealmentOf(actor([])), null);
  assert.equal(concealment.concealmentOf(actor(["concealed"], [effect()])), "normal");
  assert.equal(concealment.concealmentOf(actor(["concealed"], [effect({ "pf1-cover-and-sight": { concealedVariant: "total" } })])), "total");
  assert.equal(concealment.concealmentOf(actor(["concealed"], [effect({ "astora-mod": { concealedVariant: "total" } })])), "total");
  const buff = { documentName: "Item", hasItemBooleanFlag: (f) => f === "totalConcealment" };
  assert.equal(concealment.concealmentOf(actor(["concealed"], [effect({}, buff)])), "total");
  assert.equal(concealment.concealmentOf(actor(["concealed", "invisible"], [])), "total");
});

await test("concealmentAgainst: worst target wins; a blind attacker sees total everywhere", () => {
  const targets = [{ actor: actor([]) }, { actor: actor(["concealed"], [effect()]) }];
  assert.deepEqual(concealment.concealmentAgainst(actor([]), targets), { variant: "normal", blind: false });
  assert.deepEqual(concealment.concealmentAgainst(actor(["blind"]), [{ actor: actor([]) }]), { variant: "total", blind: true });
  assert.equal(concealment.concealmentAgainst(actor([]), [{ actor: actor([]) }]), null);
});

await test("concealmentAgainst: a pairwise provider is worse-of with the target's own", () => {
  const attackerToken = { document: {} };
  const target = { document: {}, actor: actor([]) };
  const off = concealment.registerConcealmentProvider("test", (from, to) => (from === attackerToken && to === target ? "total" : null));
  assert.deepEqual(concealment.concealmentAgainst(actor([]), [target], { attackerToken }), { variant: "total", blind: false });
  off();
  assert.equal(concealment.concealmentAgainst(actor([]), [target], { attackerToken }), null);
});

await test("a provider that says the attacker perceives the target waives invisibility, not other concealment", () => {
  const attackerToken = { document: {} };
  const invisibleEffect = { statuses: new Set(["invisible", "concealed"]), flags: {}, parent: null };
  const target = { document: {}, actor: actor(["concealed", "invisible"], [invisibleEffect]) };
  const off = concealment.registerConcealmentProvider("sees", () => ({ variant: null, seen: true }));
  assert.equal(concealment.concealmentAgainst(actor([]), [target], { attackerToken }), null);
  const blurred = { document: {}, actor: actor(["concealed", "invisible"], [invisibleEffect, effect()]) };
  assert.deepEqual(concealment.concealmentAgainst(actor([]), [blurred], { attackerToken }), { variant: "normal", blind: false });
  off();
  assert.deepEqual(concealment.concealmentAgainst(actor([]), [target], { attackerToken }), { variant: "total", blind: false });
});

/* ---- the note --------------------------------------------------------------- */

await test("missChanceNote: at or under the chance misses; Blind-Fight keeps the higher", () => {
  assert.match(concealment.missChanceNote("normal", [20]), /Concealment 20%: 20 – misses/);
  assert.match(concealment.missChanceNote("normal", [21]), /– hits/);
  assert.match(concealment.missChanceNote("total", [12, 64]), /Concealment 50%: 12, 64 \(Blind-Fight\) – hits/);
  assert.match(concealment.missChanceNote("total", [30], { blind: true }), /attacker is blind/);
});

console.log(`\n${passed} passed`);
