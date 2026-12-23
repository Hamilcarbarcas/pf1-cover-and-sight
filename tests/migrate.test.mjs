// The import of Wall Height's data (src/migrate.mjs) against stubs: what converts, what is skipped, the
// once-only world pass, and conversion on creation.
//
// Run from the module root:  node tests/migrate.test.mjs

import assert from "node:assert/strict";

const ID = "pf1-cover-and-sight";
const hooks = {};
globalThis.Hooks = { on: (n, fn) => (hooks[n] ??= []).push(fn), once: (n, fn) => (hooks[n] ??= []).push(fn) };
globalThis._del = Symbol("delete");
globalThis.CONST = { OCCLUSION_MODES: { FADE: 1, VISION: 4 } };
const notes = [];
globalThis.ui = { notifications: { info: (m) => notes.push(m), error: (m) => notes.push(m) } };

const merge = (target, source) => {
  for (const [k, v] of Object.entries(source)) {
    if (v && Object.getPrototypeOf(v) === Object.prototype) merge(target[k] ??= {}, v);
    else target[k] = v;
  }
};
const doc = (id, flags = {}, extra = {}) => ({ id, name: id, flags, updateSource(u) { merge(this, u); }, ...extra });
const makeScene = (id, parts = {}) => {
  const scene = doc(id, {}, { walls: [], tokens: [], lights: [], sounds: [], tiles: [], writes: 0,
    async update(u) { merge(this, u); },
    async updateEmbeddedDocuments(name, updates) {
      if (this.broken) throw new Error("broken");
      this.writes += updates.length;
      const key = { Wall: "walls", Token: "tokens", AmbientLight: "lights", AmbientSound: "sounds", Tile: "tiles" }[name];
      for (const { _id, ...u } of updates) merge(this[key].find((d) => d.id === _id), u);
    }, ...parts });
  return scene;
};
const old = (flags) => ({ "wall-height": flags });

const worldStorage = {};
const stored = {};
const self = { isGM: true, isSelf: true };
globalThis.game = {
  user: self, users: { activeGM: self }, scenes: [], actors: [],
  i18n: { localize: (k) => k, format: (k, d) => `${k} ${d.names}` },
  settings: {
    register: (_m, key, cfg) => (stored[key] ??= cfg.default),
    get: (_m, key) => stored[key], set: async (_m, key, v) => (stored[key] = v),
    storage: { get: () => ({ getSetting: (key) => worldStorage[key] ?? null }) },
  },
};
globalThis.Actor = { implementation: { updateDocuments: async (updates) => {
  for (const { _id, ...u } of updates) merge(game.actors.find((a) => a.id === _id), u);
} } };

const { migrate } = await import(new URL("../src/migrate.mjs", import.meta.url));
hooks.init.forEach((fn) => fn());
const load = async () => { hooks.ready.forEach((fn) => fn()); await new Promise((r) => setTimeout(r, 5)); };

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log(`ok  ${name}`); }

const scene = makeScene("s", {
  flags: old({ advancedVision: false }),
  walls: [doc("w", old({ top: 5, bottom: 0 })), doc("blank", old({ top: null, bottom: null })),
    doc("ours", { ...old({ top: 5, bottom: 1 }), [ID]: { wallTop: null } }), doc("none")],
  tokens: [doc("t", old({ tokenHeight: 5.7 })), doc("zero", old({ tokenHeight: 0 }))],
  lights: [doc("l", { levels: { rangeTop: 12 } }), doc("lnull", { levels: { rangeTop: null } })],
  tiles: [doc("tile", { [ID]: { fadeWhenUnder: true } }, { occlusion: { modes: new Set([4]) } })],
});
const actor = { id: "a", prototypeToken: doc("p", old({ tokenHeight: 4 })) };

await test("a dry run reports and writes nothing", async () => {
  game.scenes = [scene];
  game.actors = [actor];
  const r = await migrate();
  assert.deepEqual([r.scenes, r.walls, r.tokens, r.lights, r.sounds, r.tiles, r.actors], [1, 2, 1, 1, 0, 1, 1]);
  assert.equal(scene.writes, 0);
  assert.equal(scene.walls[0].flags[ID], undefined);
});

await test("a failed scene is reported and the import is tried again on the next load", async () => {
  scene.broken = true;
  await load();
  assert.equal(stored.wallHeightImported, false);
  assert.match(notes.pop(), /Failed s/);
  scene.broken = false;
});

await test("first load: heights move, 0 is a height, blanks are skipped, this module's values win", async () => {
  Object.assign(worldStorage, {
    "wall-height.autoLOSHeight": { value: "false" }, "wall-height.defaultLosHeight": { value: "4" },
    "pf1-cover-and-sight.wallHeightLabels": { value: "true" }, "wall-height.enableWallText": { value: "false" } });
  await load();
  assert.deepEqual(scene.flags[ID], { heights: false });
  assert.deepEqual(scene.walls[0].flags[ID], { wallTop: 5, wallBottom: 0 });
  assert.equal(scene.walls[1].flags[ID], undefined);
  assert.deepEqual(scene.walls[2].flags[ID], { wallTop: null, wallBottom: 1 });
  assert.deepEqual(scene.tokens[0].flags[ID], { tokenHeight: 5.7 });
  assert.equal(scene.tokens[1].flags[ID], undefined);
  assert.deepEqual(scene.lights[0].flags[ID], { rangeTop: 12 });
  assert.equal(scene.lights[1].flags[ID], undefined);
  assert.deepEqual(scene.tiles[0]["occlusion.modes"], [4, 1]);
  assert.deepEqual(actor.prototypeToken.flags[ID], { tokenHeight: 4 });
  assert.equal(stored.wallHeightImported, true);
  assert.equal(notes.pop(), "PF1CS.Import.Done");
  assert.deepEqual([stored.autoTokenHeight, stored.defaultTokenHeight, stored.wallHeightLabels], [false, 4, undefined]);
});

await test("later loads, and GMs other than the active one, do nothing", async () => {
  const writes = scene.writes;
  await load();
  stored.wallHeightImported = false;
  game.users.activeGM = { isSelf: false };
  await load();
  assert.equal(scene.writes, writes);
  assert.equal(stored.wallHeightImported, false);
});

await test("documents created with old flags convert on creation", () => {
  const w = doc("w", old({ top: 3, bottom: null }));
  hooks.preCreateWall.forEach((fn) => fn(w));
  assert.deepEqual(w.flags[ID], { wallTop: 3 });
  const s = makeScene("s2", { walls: [doc("w", old({ top: 3 }))], sounds: [doc("n", { levels: { rangeTop: 9 } })] });
  hooks.preCreateScene.forEach((fn) => fn(s));
  assert.deepEqual(s.walls[0].flags[ID], { wallTop: 3 });
  assert.deepEqual(s.sounds[0].flags[ID], { rangeTop: 9 });
  const a = { prototypeToken: doc("p", old({ tokenHeight: 6 })), updateSource(u) { merge(this, u); } };
  hooks.preCreateActor.forEach((fn) => fn(a));
  assert.deepEqual(a.prototypeToken.flags[ID], { tokenHeight: 6 });
});

console.log(`\n${passed} passed`);
