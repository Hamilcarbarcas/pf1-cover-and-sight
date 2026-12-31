// Seeing into a hole from above (src/sight-over-walls/holes.mjs, sightline.mjs): the ground its near edge
// hides, against lines traced one by one, and creatures down in it. Needs core's Clipper.
//
// Run from the module root:  node tests/holes.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const S = 100;
const FT = S / 5;
const ID = "pf1-cover-and-sight";
const FVTT = process.env.FVTT_REFERENCE ?? "C:/Code/FoundryVTT/reference";
globalThis.self = globalThis;
vm.runInThisContext(fs.readFileSync(`${FVTT}/Foundry Virtual Tabletop v14/App/resources/app/public/scripts/clipper/clipper.js`, "utf8"));

class Rectangle {
  constructor(x, y, width, height) {
    Object.assign(this, { x, y, width, height });
  }
  pad() {
    return this;
  }
  contains(x, y) {
    return (x >= this.x) && (x < this.x + this.width) && (y >= this.y) && (y < this.y + this.height);
  }
  intersects(o) {
    return (this.x < o.x + o.width) && (o.x < this.x + this.width) && (this.y < o.y + o.height) && (o.y < this.y + this.height);
  }
}
class Polygon {
  constructor(points) {
    this.points = points;
  }
  static fromClipperPoints(path, { scalingFactor }) {
    return new Polygon(path.flatMap(({ X, Y }) => [X / scalingFactor, Y / scalingFactor]));
  }
  toClipperPoints({ scalingFactor }) {
    const out = [];
    for (let i = 0; i < this.points.length; i += 2) {
      out.push({ X: Math.round(this.points[i] * scalingFactor), Y: Math.round(this.points[i + 1] * scalingFactor) });
    }
    return out;
  }
  contains(x, y) {
    const p = this.points;
    let inside = false;
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      if (((p[i + 1] > y) !== (p[j + 1] > y)) && (x < ((y - p[i + 1]) * (p[j] - p[i]) / (p[j + 1] - p[i + 1])) + p[i])) inside = !inside;
    }
    return inside;
  }
  signedArea() {
    const p = this.points;
    let sum = 0;
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length;
      sum += (p[i] * p[j + 1]) - (p[j] * p[i + 1]);
    }
    return sum / 2;
  }
  reverseOrientation() {
    const p = [];
    for (let i = this.points.length - 2; i >= 0; i -= 2) p.push(this.points[i], this.points[i + 1]);
    this.points = p;
  }
  getBounds() {
    const xs = this.points.filter((_, i) => !(i % 2));
    const ys = this.points.filter((_, i) => i % 2);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return new Rectangle(x, y, Math.max(...xs) - x, Math.max(...ys) - y);
  }
}
globalThis.PIXI = { Rectangle, Polygon };
globalThis.Hooks = { on() {}, once() {}, callAll() {} };
const senses = { NONE: 0, LIMITED: 10, NORMAL: 20 };
globalThis.CONST = {
  CLIPPER_SCALING_FACTOR: 100, EDGE_SENSE_TYPES: senses, WALL_SENSE_TYPES: senses,
  EDGE_DIRECTION_MODES: { NORMAL: 0, REVERSED: 1, BOTH: 2 }, WALL_DIRECTION_MODES: { NORMAL: 0, REVERSED: 1, BOTH: 2 },
};
globalThis.CONFIG = { RegionBehavior: { dataModels: {}, typeIcons: {} } };
globalThis.game = {
  user: { isGM: true }, modules: { get: () => ({ active: true }) }, system: { grid: { distance: 5 } },
  settings: { register() {}, registerMenu() {}, get: (_m, k) => ({ umbraSeeHeight: 0, umbraFullDepth: 6, wallUmbras: true, sightOverWalls: true })[k] },
  i18n: { localize: (k) => k },
};
class Field {}
globalThis.foundry = {
  utils: {
    debounce: (fn) => fn,
    lineSegmentIntersection(a, b, c, d) {
      const den = ((d.y - c.y) * (b.x - a.x)) - ((d.x - c.x) * (b.y - a.y));
      if (!den) return null;
      const t0 = (((d.x - c.x) * (a.y - c.y)) - ((d.y - c.y) * (a.x - c.x))) / den;
      const t1 = (((b.x - a.x) * (a.y - c.y)) - ((b.y - a.y) * (a.x - c.x))) / den;
      if (t0 < 0 || t0 > 1 || t1 < 0 || t1 > 1) return null;
      return { x: a.x + (t0 * (b.x - a.x)), y: a.y + (t0 * (b.y - a.y)), t0, t1 };
    },
  },
  data: { regionBehaviors: { RegionBehaviorType: class {} }, fields: new Proxy({}, { get: () => Field }) },
  canvas: { geometry: { PointSourcePolygon: { WALL_DIRECTION_MODES: {} } } },
};
const edges = [];
globalThis.canvas = {
  ready: true, tiles: { placeables: [] }, tokens: { placeables: [] },
  scene: { id: "s", flags: {}, grid: { distance: 5 }, regions: [], tiles: [] },
  dimensions: { size: S, distancePixels: FT, distance: 5, maxR: 5000, sceneRect: new Rectangle(0, 0, 3000, 3000), rect: new Rectangle(0, 0, 3000, 3000) },
  edges: { getEdges: () => edges, values: () => edges, get size() { return edges.length; } },
};

const src = (file) => import(new URL(`../src/sight-over-walls/${file}`, import.meta.url));
const { registerOpenings } = await src("surfaces.mjs");
const { hiddenInHoles, overHole } = await src("holes.mjs");
const { umbraSetFor, inCarve } = await src("umbras.mjs");
const { traceToToken, sightlineClears } = await src("sightline.mjs");

let pit = null;
/** A pit over whole squares, with its rim walls: one-way as astora-mod's are, stopping only what looks out. */
function dig(x0, y0, x1, y1, depth) {
  const c = [x0, y0, x1, y0, x1, y1, x0, y1].map((v) => v * S);
  const polygon = new Polygon(c);
  pit = { bottom: -depth, top: 0, polygons: [polygon], contains: (x, y) => polygon.contains(x, y) };
  edges.length = 0;
  for (let i = 0; i < 8; i += 2) {
    const a = { x: c[i], y: c[i + 1] };
    const b = { x: c[(i + 2) % 8], y: c[(i + 3) % 8] };
    const flags = { [ID]: { wallTop: 0, wallBottom: -depth, rim: true } };
    const side = (p) => Math.sign(((b.x - a.x) * (p.y - a.y)) - ((b.y - a.y) * (p.x - a.x)));
    const bounds = new Rectangle(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    edges.push({ type: "wall", a, b, bounds, sight: 20, move: 20, direction: -1, priority: 0, object: { flags, document: { flags } },
      orientPoint: side, isLimited: () => false, applyThreshold: () => false });
  }
  registerOpenings("test", () => [pit]);
}
function creature(i, j, elevation = 0) {
  const flags = { [ID]: { tokenHeight: 5.5 } };
  return { w: S, h: S, center: { x: (i + 0.5) * S, y: (j + 0.5) * S },
    document: { elevation, width: 1, height: 1, texture: { scaleX: 1, scaleY: 1 }, parent: canvas.scene, flags } };
}
const types = { wall: { mode: 1, priority: -Infinity } };
function sourceOf(object) {
  const los = { config: {}, _edgeTypes: types, getBounds: () => new Rectangle(0, 0, 3000, 3000) };
  return { object, origin: { ...object.center, elevation: object.document.elevation + 5.5 }, los };
}
const sees = (observer, target) => sightlineClears(traceToToken(sourceOf(observer), target, target.center,
  observer.document.elevation + 5.5, target.document.elevation + 5.5));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`ok  ${name}`);
}

test("the hidden floor matches lines traced to it, from the observer's center and corners", () => {
  let hiddenCount = 0;
  let shownCount = 0;
  for (const depth of [5, 10, 30]) {
    dig(10, 10, 14, 13, depth);
    for (const [i, j] of [[8, 11], [3, 4], [9, 9], [12, 11], [9, 11], [16, 20]]) {
      const observer = creature(i, j);
      const { x: cx, y: cy } = observer.center;
      const hidden = hiddenInHoles({ eye: 5.5, origin: observer.center, token: observer }).flatMap((h) => h.polygons);
      for (let x = 1003; x < 1400; x += 23) {
        for (let y = 1003; y < 1300; y += 23) {
          const shows = [[0, 0], [-50, -50], [50, -50], [50, 50], [-50, 50]].some(([dx, dy]) => {
            const t = 5.5 / (5.5 + depth);
            return pit.contains(cx + dx + ((x - cx - dx) * t), cy + dy + ((y - cy - dy) * t));
          });
          const carved = hidden.reduce((inside, p) => (p.contains(x, y) ? !inside : inside), false);
          assert.equal(carved, !shows, `${depth} ft, from ${i},${j}, at ${x},${y}`);
          if (carved) hiddenCount++;
          else shownCount++;
        }
      }
    }
  }
  assert.ok((hiddenCount > 100) && (shownCount > 100), `${hiddenCount} hidden, ${shownCount} shown`);
});

test("a creature beside the edge sees all of the pit; one a few squares off, none of a deep one", () => {
  dig(10, 10, 12, 12, 30);
  const hiddenFrom = (i, j) => hiddenInHoles({ eye: 5.5, origin: creature(i, j).center, token: creature(i, j) });
  assert.equal(hiddenFrom(9, 10).length, 0);
  assert.equal(hiddenFrom(9, 9).length, 0, "at the corner");
  const [far] = hiddenFrom(4, 10);
  assert.ok(Math.abs(far.polygons[0].signedArea() - 40000) < 1);
});

test("creatures down in it: seen from beside the edge, not from farther; a wall behind the edge still blocks", () => {
  dig(10, 10, 12, 12, 30);
  const [near, far] = [creature(10, 10, -30), creature(11, 11, -30)];
  assert.equal(sees(creature(9, 10), near), true);
  assert.equal(sees(creature(9, 10), far), true);
  assert.equal(sees(creature(8, 10), near), false);
  assert.equal(sees(creature(3, 10), far), false);
  assert.equal(sees(near, creature(9, 10)), true, "and back up");
  assert.equal(sees(near, creature(8, 10)), false);
});

test("the same from every side, for every square of the pit, down and back up", () => {
  dig(10, 10, 12, 12, 30);
  for (let i = 4; i < 18; i++) {
    for (let j = 4; j < 18; j++) {
      const off = Math.max(10 - i, i - 11, 10 - j, j - 11);
      if (off < 1) continue;
      for (const [x, y] of [[10, 10], [11, 10], [10, 11], [11, 11]]) {
        const label = `${i},${j} and ${x},${y}`;
        assert.equal(sees(creature(i, j), creature(x, y, -30)), off === 1, `down: ${label}`);
        assert.equal(sees(creature(x, y, -30), creature(i, j)), off === 1, `up: ${label}`);
      }
    }
  }
});

test("through the observer's umbras: carved, but not for a creature over the pit", () => {
  dig(10, 10, 12, 12, 30);
  const set = umbraSetFor(sourceOf(creature(3, 10)));
  const p = { x: 1150, y: 1050 };
  assert.equal(inCarve(set, p), true);
  assert.equal(inCarve(set, { x: 1250, y: 1050 }), false, "ground past it");
  assert.equal(overHole(set, p, -30), false);
  assert.equal(overHole(set, p, 0), true);
  assert.equal(set.shaded.length, 1);
  assert.equal(inCarve(umbraSetFor(sourceOf(creature(9, 10))), p), false, "from beside it");
  assert.equal(inCarve(umbraSetFor(sourceOf(creature(10, 10, -30))), p), false, "from inside");
});

console.log(`\n${passed} passed`);
