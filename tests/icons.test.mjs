// Token icons (src/display/icons.mjs): whose view, what's shown, and the effect-row wrapper, against
// stub PIXI and canvas.
//
// Run from the module root:  node tests/icons.test.mjs

import assert from "node:assert/strict";

const S = 100;
// A pass waits a frame once its budget is spent; a still clock keeps every pass in one go on a busy machine.
performance.now = () => 0;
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
class Token {}
let debounced = null;
globalThis.foundry = {
  utils: {
    debounce: (fn) => (debounced = fn),
    getProperty: (object, path) => path.split(".").reduce((o, k) => o?.[k], object),
  },
  data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: { BooleanField } },
  canvas: { placeables: { Token } },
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
class Sprite {
  constructor(texture) {
    Object.assign(this, { texture, x: 0, y: 0, width: 0, height: 0, destroyed: false });
    this.scale = { set: (k) => (this.k = k) };
    this.position = { set: (x, y) => Object.assign(this, { x, y }) };
  }
  destroy() {
    this.destroyed = true;
  }
}
const fonts = new Set();
class Text extends Sprite {
  constructor(glyph, style) {
    super({ width: 64, height: 64 });
    fonts.add(style.fontFamily);
    this.glyph = glyph;
  }
  updateText() {}
}
globalThis.document = { documentElement: {} };
globalThis.getComputedStyle = () => ({ getPropertyValue: (name) => (name === "--fa-family-classic" ? '"Font Awesome 9 Pro"' : "") });
const painted = [];
class Graphics {
  clear() {
    return this;
  }
  beginFill(c) {
    this.color = c;
    return this;
  }
  lineStyle() {
    return this;
  }
  drawRoundedRect(x, y) {
    painted.push({ color: this.color, x, y });
    return this;
  }
  endFill() {
    return this;
  }
  destroy() {
    this.destroyed = true;
  }
}
class Container {
  constructor() {
    this.children = [];
  }
  addChild(c) {
    this.children.push(c);
    c.parent = this;
    return c;
  }
  removeChildren() {
    const out = this.children;
    this.children = [];
    return out;
  }
  destroy() {
    this.destroyed = true;
  }
}
globalThis.PIXI = { Rectangle: Rect, Sprite, Text, Container, Graphics };
const settings = {};
const wrappers = {};
globalThis.libWrapper = { register: (_m, target, fn) => (wrappers[target] = fn) };
globalThis.game = {
  modules: { get: (id) => (id === "lib-wrapper" ? { active: true } : null) },
  settings: { register: (_m, k, c) => (settings[k] = c.default), get: (_m, k) => settings[k] },
  i18n: { has: () => false, localize: (key) => key },
  user: { isGM: false, targets: new Set() },
};
const tokens = [];
const edges = [];
globalThis.canvas = {
  ready: true,
  grid: { isSquare: true, size: S },
  dimensions: { distancePixels: S / 5, distance: 5, size: S, uiScale: 1 },
  edges: { getEdges: () => new Set(edges) },
  tokens: { placeables: tokens, controlled: [], get: (id) => tokens.find((t) => t.id === id) },
  effects: {},
  scene: { id: "scene", regions: [] },
};
// As core: a controlled token with sight is an active vision source, unless a test says otherwise.
let sourcesOverride = null;
Object.defineProperty(canvas.effects, "visionSources", {
  get: () => sourcesOverride
    ?? canvas.tokens.controlled.filter((t) => t.document.sight.enabled).map((t) => ({ object: t, active: true })),
  set: (value) => (sourcesOverride = value),
});

const icons = await import(new URL("../src/display/icons.mjs", import.meta.url));
for (const name of ["init", "setup"]) hooks[name]?.forEach((fn) => fn());

function token(id, i, j, { sight = true } = {}) {
  const t = Object.assign(new Token(), {
    id, name: id, visible: true,
    document: { elevation: 0, width: 1, height: 1, sight: { enabled: sight } },
    bounds: new Rect(i * S, j * S, S, S),
    actor: { system: { traits: { size: { value: 4 } } }, statuses: new Set() },
    renderFlags: { set: (f) => (t.flagged = f) },
    children: [],
    addChild: (c) => (t.children.push(c), c),
    setChildIndex: () => {},
  });
  t.document.getSize = () => ({ width: S, height: S });
  tokens.push(t);
  return t;
}
const bars = (x) => edges.push({
  id: `w${edges.length}`, type: "wall", a: { x: x * S, y: -500 }, b: { x: x * S, y: 1500 }, move: 20, sight: 0, direction: 0,
  object: { document: { flags: { "pf1-cover-and-sight": { lineOfEffect: "cover" } } } }, orientPoint: () => 0,
});

let passed = 0;
async function test(name, fn) {
  tokens.length = 0;
  edges.length = 0;
  canvas.tokens.controlled = [];
  canvas.effects.visionSources = null;
  game.user.isGM = false;
  painted.length = 0;
  icons.invalidate();
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

await test("whose view: one controlled token with sight; a player's only vision source; GM with none: nobody", () => {
  const a = token("A", 0, 2);
  const b = token("B", 3, 2);
  canvas.tokens.controlled = [a];
  assert.equal(icons.viewer(), a);
  canvas.tokens.controlled = [a, b];
  assert.equal(icons.viewer(), null);
  canvas.tokens.controlled = [];
  canvas.effects.visionSources = [{ object: b, active: true }];
  assert.equal(icons.viewer(), b);
  game.user.isGM = true;
  assert.equal(icons.viewer(), null);
});

await test("a target behind bars gets a cover icon, drawn blue in the token's top-right corner", () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  bars(3);
  canvas.tokens.controlled = [a];
  debounced();
  assert.deepEqual(icons.iconsApi.current(), { T: [{ kind: "cover", grade: "cover" }] });
  assert.deepEqual(t.flagged, { refreshEffects: true });
  let coreRan = false;
  wrappers["foundry.canvas.placeables.Token.prototype._refreshEffects"].call(t, () => (coreRan = true));
  assert.equal(coreRan, true);
  assert.deepEqual(painted, [{ color: 0x2f6fd1, x: S - 20 + 1, y: 1 }]);
  const sprite = t._pf1csLayer.children.find((c) => c instanceof Sprite);
  assert.ok(sprite.k > 0 && sprite.x >= S - 20);
  assert.deepEqual([...fonts], ["Font Awesome 9 Pro"], "core's icon font, whatever its version");
});

await test("soft cover: its own icon when a creature gives the cover, not when bars already do", () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  token("B", 3, 2);
  canvas.tokens.controlled = [a];
  const shown = () => {
    icons.invalidate();
    debounced();
    wrappers["foundry.canvas.placeables.Token.prototype._refreshEffects"].call(t, () => {});
    return icons.iconsApi.current().T;
  };
  assert.deepEqual(shown(), [{ kind: "cover", grade: "cover", soft: true }]);
  const soft = t._pf1csLayer.children.find((c) => c instanceof Sprite).texture;
  bars(4);
  t.flagged = null;
  assert.deepEqual(shown(), [{ kind: "cover", grade: "cover" }]);
  assert.deepEqual(t.flagged, { refreshEffects: true }, "same grade, other icon: redrawn");
  assert.notEqual(t._pf1csLayer.children.find((c) => c instanceof Sprite).texture, soft);
});

await test("nothing in the way, or icons turned off: none", () => {
  const a = token("A", 0, 2);
  token("T", 6, 2);
  canvas.tokens.controlled = [a];
  debounced();
  assert.deepEqual(icons.iconsApi.current(), {});
  bars(3);
  icons.invalidate(); // a wall added: core's createWall would do this
  settings.relativeIcons = false;
  debounced();
  assert.deepEqual(icons.iconsApi.current(), {});
  settings.relativeIcons = true;
});

await test("a fault in our part never stops core's layout", () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  bars(3);
  canvas.tokens.controlled = [a];
  debounced();
  assert.equal(icons.iconsApi.current().T?.length, 1);
  t.addChild = () => {
    throw new Error("broken");
  };
  let ran = false;
  wrappers["foundry.canvas.placeables.Token.prototype._refreshEffects"].call(t, () => (ran = true));
  assert.equal(ran, true);
});

await test("token vision off: the selected token, sight or not; icons only on targets", () => {
  const a = token("A", 0, 2, { sight: false });
  const targeted = token("T", 6, 2);
  token("U", 6, 4);
  bars(3);
  canvas.tokens.controlled = [a];
  canvas.scene.tokenVision = false;
  assert.equal(icons.viewer(), a);
  game.user.targets = new Set([targeted]);
  debounced();
  assert.deepEqual(Object.keys(icons.iconsApi.current()), ["T"]);
  game.user.targets = new Set();
  debounced();
  assert.deepEqual(icons.iconsApi.current(), {});
  canvas.scene.tokenVision = true;
  // Vision on, but a sightless token gives no vision source: still god's eye, still that token.
  assert.equal(icons.viewer(), a);
});

await test("god's eye with token vision on (a GM kept out of the token's view): icons only on targets", () => {
  const a = token("A", 0, 2);
  const targeted = token("T", 6, 2);
  token("U", 6, 4);
  bars(3);
  canvas.tokens.controlled = [a];
  canvas.effects.visionSources = []; // no active source: core draws no token's vision
  game.user.isGM = true;
  assert.equal(icons.viewer(), a);
  game.user.targets = new Set([targeted]);
  debounced();
  assert.deepEqual(Object.keys(icons.iconsApi.current()), ["T"]);
  canvas.effects.visionSources = null; // seeing through A again: every token it sees
  debounced();
  assert.deepEqual(Object.keys(icons.iconsApi.current()).sort(), ["T", "U"]);
  game.user.targets = new Set();
});

await test("choosing another token reuses saved pairs; a world change works them out again", () => {
  const a = token("A", 0, 2);
  const b = token("B", 0, 4);
  token("T", 6, 2);
  bars(3);
  canvas.tokens.controlled = [a];
  debounced();
  assert.equal(icons.iconsApi.current().T?.[0].grade, "cover");
  edges.length = 0; // gone, but nothing told the icons: A's saved pairs still stand
  canvas.tokens.controlled = [b];
  debounced();
  canvas.tokens.controlled = [a];
  debounced();
  assert.equal(icons.iconsApi.current().T?.[0].grade, "cover");
  hooks.deleteWall.forEach((fn) => fn());
  debounced();
  assert.deepEqual(icons.iconsApi.current(), {});
});

await test("targeting starts a pass only in god's eye", () => {
  const a = token("A", 0, 2);
  token("T", 6, 2);
  bars(3);
  canvas.tokens.controlled = [a];
  debounced();
  assert.equal(icons.iconsApi.current().T?.length, 1);
  settings.relativeIcons = false; // a pass now would show nothing
  hooks.targetToken.forEach((fn) => fn(game.user));
  assert.equal(icons.iconsApi.current().T?.length, 1, "seeing through A: no pass");
  canvas.effects.visionSources = [];
  hooks.targetToken.forEach((fn) => fn(game.user));
  assert.deepEqual(icons.iconsApi.current(), {}, "god's eye: a pass");
  settings.relativeIcons = true;
});

await test("total cover is drawn inverted: black square, colored rim and glyph", () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  edges.push({
    id: "solid", type: "wall", a: { x: 300, y: -500 }, b: { x: 300, y: 1500 }, move: 20, sight: 0, direction: 0,
    object: { document: { flags: {} } }, orientPoint: () => 0,
  });
  canvas.tokens.controlled = [a];
  debounced();
  assert.deepEqual(icons.iconsApi.current(), { T: [{ kind: "cover", grade: "total" }] });
  wrappers["foundry.canvas.placeables.Token.prototype._refreshEffects"].call(t, () => {});
  assert.equal(painted[0].color, 0x000000);
  assert.equal(t._pf1csLayer.children.find((c) => c instanceof Sprite).tint, 0x2f6fd1);
});

await test("a moving token is worked out where it stops, not partway along", async () => {
  const a = token("A", 0, 2);
  const t = token("T", 1, 2);
  t.document.object = t;
  bars(3);
  canvas.tokens.controlled = [a];
  debounced();
  assert.deepEqual(icons.iconsApi.current(), {});

  const leg = () => {
    let done;
    t.movementAnimationPromise = new Promise((resolve) => (done = resolve));
    hooks.updateToken.forEach((fn) => fn(t.document, { x: 6 * S }));
    return done;
  };
  const endFirst = leg();
  t.bounds = new Rect(1.5 * S, 2 * S, S, S);
  debounced(); // something else starts a pass mid-move: partway along, still clear of the bars
  assert.deepEqual(icons.iconsApi.current(), {});

  const endSecond = leg(); // carried on before the first leg ended
  endFirst();
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(icons.iconsApi.current(), {}, "still moving");

  t.bounds = new Rect(6 * S, 2 * S, S, S);
  t.movementAnimationPromise = null;
  endSecond();
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(icons.iconsApi.current(), { T: [{ kind: "cover", grade: "cover" }] });
});

await test("hovering an icon shows its tooltip, and nothing else on the token does", async () => {
  const a = token("A", 0, 2);
  const t = token("T", 6, 2);
  bars(3);
  canvas.tokens.controlled = [a];
  debounced();
  wrappers["foundry.canvas.placeables.Token.prototype._refreshEffects"].call(t, () => {});

  const listeners = {};
  const root = globalThis.document;
  globalThis.document = {
    ...root,
    addEventListener: (name, fn) => (listeners[name] = fn),
    createElement: () => ({ style: {} }),
    body: { append() {} },
  };
  class Tooltip {
    static TOOLTIP_ACTIVATION_MS = 0;
    element = null;
    activate(element, { text }) {
      Object.assign(this, { element, text });
    }
    deactivate() {
      this.element = null;
    }
  }
  game.tooltip = new Tooltip();
  Object.assign(canvas, {
    app: { view: {} },
    canvasCoordinatesFromClient: ({ x, y }) => ({ x: x / 2, y: y / 2 }),
    clientCoordinatesFromCanvas: ({ x, y }) => ({ x: x * 2, y: y * 2 }),
  });
  canvas.tokens.objects = { children: tokens };
  hooks.ready.forEach((fn) => fn());
  // Client coordinates: the canvas at a zoom of 2.
  const move = async (x, y, extra = {}) => {
    listeners.pointermove({ clientX: x * 2, clientY: y * 2, buttons: 0, target: canvas.app.view, ...extra });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return game.tooltip.element && game.tooltip.text;
  };

  assert.equal(await move(690, 210), "PF1CS.Icons.cover.cover");
  assert.deepEqual(game.tooltip.element.style, { left: "1360px", top: "400px", width: "40px", height: "40px" });
  assert.equal(await move(650, 250), null, "the token's middle");
  assert.equal(await move(690, 210, { target: {} }), null, "under a window");
  assert.equal(await move(690, 210, { buttons: 1 }), null, "dragging");
  assert.ok(await move(690, 210));
  hooks.canvasPan.forEach((fn) => fn());
  assert.equal(game.tooltip.element, null, "panned");
  t.visible = false;
  assert.equal(await move(690, 211), null, "a token not drawn");
  globalThis.document = root;
});

console.log(`\n${passed} passed`);
