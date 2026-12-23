// Cover and concealment shown on tokens, relative to the viewing token (DESIGN.md § 4,
// § 10.14, § 10.15). Drawn in the token's top-right corner, apart from its effect icons (top left),
// on colored squares: blue for cover, teal for concealment. Never documents; this client only.

import { MODULE_ID } from "../const.mjs";
import { assess } from "../cover/cover.mjs";
import { clearPerception, primePerception } from "../concealment/sources.mjs";
import { concealmentAgainst } from "../concealment/concealment.mjs";

const SETTING = "relativeIcons";
/** Core's icon font. Its name carries Font Awesome's major version, so it is read from core's CSS. */
const iconFont = () => getComputedStyle(document.documentElement).getPropertyValue("--fa-family-classic")
  .replace(/["']/g, "").trim() || "Font Awesome 7 Pro";
const GLYPHS = Object.freeze({
  cover: { partial: 0xf3ed, cover: 0xf132, improved: 0xe24a, total: 0xe24b },
  softCover: { partial: 0xf007, cover: 0xf505 },
  concealment: { normal: 0xf2a8, total: 0xf070 },
});
const COLORS = Object.freeze({ cover: 0x2f6fd1, concealment: 0x14a39a });
/** Glyph size inside its square. */
const GLYPH_SCALE = 0.68;
const DEBOUNCE_MS = 120;
/** Work per frame before yielding, so selecting a token never waits on the whole scene (§ 10.16). */
const FRAME_BUDGET_MS = 4;
/** Tokens asked of pf1-lighting at once: few enough to fit a frame, enough to share a vision source. */
const PRIME_CHUNK = 8;

/** tokenId → [{ kind, grade, soft? }], for the current viewer. */
let current = new Map();
const glyphs = new Map();
/**
 * § 10.18: "viewerId|tokenId" → icons (or null), kept until something in the world changes. Choosing
 * another token, or targeting, only reads it; swapping back to a token already worked out is free.
 */
const pairs = new Map();
/**
 * Bumped with every clear. A pass that waited a frame past a clear holds results worked out before
 * the change; it stops instead of writing them into the fresh cache, where the next pass would keep
 * them (stale icons until the next world change).
 */
let generation = 0;
export const invalidate = () => {
  pairs.clear();
  generation++;
};

const enabled = () => {
  try {
    return game.settings.get(MODULE_ID, SETTING) !== false;
  } catch (_) {
    return true;
  }
};

/* -------------------------------------------- */
/*  Whose view                                  */
/* -------------------------------------------- */

/**
 * God's eye (§ 10.17, § 10.18): this client draws no token's vision. The scene's token vision off, or
 * no active vision source, which is how core itself tells (a GM with nothing selected, or kept in
 * god's eye with a token selected, as pf1-lighting's GM observer setting does).
 */
const godsEye = () => canvas.scene?.tokenVision === false
  || ![...(canvas.effects?.visionSources ?? [])].some((source) => source.active);

/**
 * The single token this client sees through: one controlled token with sight, or (nothing
 * controlled, a player) the only token vision source. Otherwise none. In god's eye (§ 10.17), the
 * one controlled token, sight or not.
 */
export function viewer() {
  if (!canvas?.ready) return null;
  if (godsEye()) return canvas.tokens.controlled.length === 1 ? canvas.tokens.controlled[0] : null;
  const controlled = canvas.tokens.controlled.filter((t) => t.document.sight?.enabled);
  if (controlled.length) return controlled.length === 1 ? controlled[0] : null;
  if (game.user.isGM || canvas.tokens.controlled.length) return null;
  const seeing = [...(canvas.effects?.visionSources ?? [])]
    .map((source) => source.object)
    .filter((object) => object instanceof foundry.canvas.placeables.Token);
  return seeing.length === 1 ? seeing[0] : null;
}

/* -------------------------------------------- */
/*  Working it out                              */
/* -------------------------------------------- */

/** Cover alone: the cheap half, and enough under total cover (§ 10.18). */
const coverOf = (from, token) => assess(from, token, { mode: "auto", concealment: false })?.cover ?? null;

/** Concealment of one token against the viewer: "normal", "total", or null. */
const concealmentOf = (from, token) => concealmentAgainst(from.actor, [token], { attackerToken: from })?.variant ?? null;

/**
 * Soft cover (§ 10.30): creatures raise the grade past what the walls give. `cover.soft` alone is also
 * true behind bars that give as much by themselves, and under total cover.
 */
const isSoft = (cover) => cover.soft && cover.hard !== cover.grade;

function iconsFrom(cover, concealment) {
  const out = [];
  if (cover && cover.grade !== "none") out.push({ kind: "cover", grade: cover.grade, ...(isSoft(cover) && { soft: true }) });
  if (concealment) out.push({ kind: "concealment", grade: concealment });
  return out.length ? out : null;
}

/** What an icon looks like and says: its key in GLYPHS and under PF1CS.Icons. */
const lookOf = ({ kind, grade, soft }) => `${soft ? "softCover" : kind}.${grade}`;

const keyOf = (icons) => (icons ?? []).map(lookOf).join(",");

let run = 0;
const nextFrame = () => new Promise((resolve) => (globalThis.requestAnimationFrame ?? setTimeout)(resolve));

/**
 * § 10.16: one pass, spread across frames. A newer pass (another move, another selection) stops
 * this one; only a finished pass replaces what's shown.
 */
async function recompute() {
  const id = ++run;
  const gen = generation;
  const next = new Map();
  const from = enabled() ? viewer() : null;
  if (from) {
    // Only tokens drawn for this viewer: a totally concealed one that isn't drawn needs no icon.
    // God's eye (§ 10.17): only the user's targets, which also follow an area being placed.
    const pool = godsEye() ? [...(game.user.targets ?? [])] : canvas.tokens.placeables;
    const tokens = pool.filter((t) => t !== from && !t.isPreview && t.visible && t.actor);
    const todo = [];
    for (const token of tokens) {
      const key = `${from.id}|${token.id}`;
      if (!pairs.has(key)) todo.push(token);
      else if (pairs.get(key)) next.set(token.id, pairs.get(key));
    }
    let start = performance.now();
    // Waits a frame only once this one's budget is spent; true when the pass is no longer wanted.
    // Every clear also schedules a new pass, so stopping on one loses nothing.
    const over = () => performance.now() - start > FRAME_BUDGET_MS;
    const pause = async () => {
      await nextFrame();
      start = performance.now();
      return id !== run || gen !== generation || !canvas?.ready;
    };
    try {
      // A few tokens at a time: cover for each, then perception (pf1-lighting) asked once for those
      // not under total cover, then their concealment. Total cover needs nothing more (§ 10.18).
      for (let i = 0; i < todo.length; i += PRIME_CHUNK) {
        const chunk = [];
        for (const token of todo.slice(i, i + PRIME_CHUNK)) {
          if (over() && await pause()) return;
          try {
            chunk.push({ token, cover: coverOf(from, token) });
          } catch (err) {
            console.error(`${MODULE_ID} | icons: could not assess cover of ${token.name}`, err);
          }
        }
        const open = chunk.filter((c) => c.cover?.grade !== "total");
        if (over() && await pause()) return;
        primePerception(from, open.map((c) => c.token));
        for (const c of chunk) {
          if (c.cover?.grade !== "total") {
            if (over() && await pause()) return;
            try {
              c.concealment = concealmentOf(from, c.token);
            } catch (err) {
              console.error(`${MODULE_ID} | icons: could not assess concealment of ${c.token.name}`, err);
            }
          }
          const icons = iconsFrom(c.cover, c.concealment);
          pairs.set(`${from.id}|${c.token.id}`, icons);
          if (icons) next.set(c.token.id, icons);
        }
      }
    } finally {
      // A newer pass has primed its own; only this pass's is ours to clear.
      if (id === run) clearPerception();
    }
  }
  if (id !== run) return;
  const changed = new Set([...current.keys(), ...next.keys()].filter((key) => keyOf(current.get(key)) !== keyOf(next.get(key))));
  current = next;
  if (changed.size) hideTip();
  for (const key of changed) canvas.tokens.get(key)?.renderFlags.set({ refreshEffects: true });
}

const schedule = foundry.utils.debounce(() => {
  if (!canvas?.ready) return;
  recompute().catch((err) => console.error(`${MODULE_ID} | icons: recompute failed`, err));
}, DEBOUNCE_MS);

/**
 * Work the icons out again once a token has stopped (DESIGN.md § 10.23). `updateToken` fires as a move
 * starts, and core writes each frame's in-between position into the document until the animation ends:
 * a pass during it would save cover and light from partway along the path.
 */
function refreshOnceStill(doc) {
  const moving = doc.object?.movementAnimationPromise;
  invalidate();
  hideTip();
  if (!moving) return schedule();
  const again = () => refreshOnceStill(doc);
  moving.then(again, again);
}

/* -------------------------------------------- */
/*  Drawing                                     */
/* -------------------------------------------- */

/** A shared texture per glyph, white, drawn once. */
function textureFor(icon) {
  const key = lookOf(icon);
  let text = glyphs.get(key);
  if (!text || text.destroyed) {
    text = new PIXI.Text(String.fromCodePoint(foundry.utils.getProperty(GLYPHS, key)), {
      fontFamily: iconFont(), fontWeight: "900", fontSize: 64, fill: 0xffffff,
    });
    text.updateText(false);
    glyphs.set(key, text);
  }
  return text.texture;
}

/** The token's own icon container, made again after a redraw destroyed it. */
function layerOf(token) {
  let layer = token._pf1csLayer;
  if (!layer || layer.destroyed) {
    layer = token.addChild(new PIXI.Container());
    layer.bg = layer.addChild(new PIXI.Graphics());
    layer.eventMode = "none";
    token._pf1csLayer = layer;
  }
  return layer;
}

/**
 * § 10.15: the top-right corner, a column of squares the size core gives effect icons, filling
 * downward and then into further columns leftward. Each square's corner, from the token's own.
 */
function squaresFor(token, count) {
  const size = 20 * canvas.dimensions.uiScale;
  const { width, height } = token.document.getSize();
  const rows = Math.max(1, Math.floor((height / size) + 1e-6));
  return Array.from({ length: count }, (_, i) => (
    { x: width - ((Math.floor(i / rows) + 1) * size), y: (i % rows) * size, size }));
}

function drawLayer(token) {
  const icons = current.get(token.id);
  const existing = token._pf1csLayer;
  if (!icons?.length) {
    if (existing && !existing.destroyed) existing.visible = false;
    return;
  }
  const layer = layerOf(token);
  for (const child of layer.removeChildren()) if (child !== layer.bg) child.destroy();
  layer.addChild(layer.bg);
  layer.visible = true;

  const s = canvas.dimensions.uiScale;
  const squares = squaresFor(token, icons.length);
  const bg = layer.bg.clear();
  icons.forEach((icon, i) => {
    const { x, y, size } = squares[i];
    // § 10.16: totals inverted (the color on black, a colored rim), so they stand apart at a glance.
    const total = icon.grade === "total";
    const color = COLORS[icon.kind];
    bg.beginFill(total ? 0x000000 : color, total ? 0.85 : 0.9).lineStyle(total ? 2 * s : s, total ? color : 0x000000)
      .drawRoundedRect(x + s, y + s, size - (2 * s), size - (2 * s), 2 * s).endFill();
    const sprite = layer.addChild(new PIXI.Sprite(textureFor(icon)));
    if (total) sprite.tint = color;
    const tex = sprite.texture;
    const k = (size * GLYPH_SCALE) / Math.max(tex.width, tex.height, 1);
    sprite.scale.set(k);
    sprite.position.set(x + ((size - tex.width * k) / 2), y + ((size - tex.height * k) / 2));
  });
  // Above the token's art and its effect icons.
  token.setChildIndex?.(layer, token.children.length - 1);
}

// Runs on every token's effect refresh: a fault here must never stop core's own work.
function refreshEffects(wrapped, ...args) {
  const result = wrapped(...args);
  try {
    drawLayer(this);
  } catch (err) {
    console.error(`${MODULE_ID} | icons: drawing icons failed`, err);
  }
  return result;
}

/* -------------------------------------------- */
/*  Tooltips (§ 10.24)                          */
/* -------------------------------------------- */

/** An invisible element laid over the icon under the pointer: core's tooltip needs one to sit beside. */
let anchor = null;
let tipKey = null;
let tipTimer = null;

/** The icon drawn at a canvas point, topmost token first: { key, icon, x, y, size }, or null. */
export function iconAt(point) {
  if (!current.size) return null;
  for (const token of [...canvas.tokens.objects.children].reverse()) {
    const icons = current.get(token.id);
    if (!icons || token.isPreview || !token.visible || !token._pf1csLayer?.visible) continue;
    const { x: left, y: top } = token.bounds;
    const squares = squaresFor(token, icons.length);
    const i = squares.findIndex(({ x, y, size }) => point.x >= left + x && point.x < left + x + size
      && point.y >= top + y && point.y < top + y + size);
    if (i < 0) continue;
    const { x, y, size } = squares[i];
    return { key: `${token.id}.${lookOf(icons[i])}`, icon: icons[i], x: left + x, y: top + y, size };
  }
  return null;
}

function hideTip() {
  clearTimeout(tipTimer);
  tipKey = null;
  if (anchor && game.tooltip.element === anchor) game.tooltip.deactivate();
}

function showTip({ icon, x, y, size }) {
  const a = canvas.clientCoordinatesFromCanvas({ x, y });
  const b = canvas.clientCoordinatesFromCanvas({ x: x + size, y: y + size });
  if (!anchor) {
    anchor = document.createElement("div");
    anchor.className = "pf1cs-icon-anchor";
    document.body.append(anchor);
  }
  Object.assign(anchor.style, { left: `${a.x}px`, top: `${a.y}px`, width: `${b.x - a.x}px`, height: `${b.y - a.y}px` });
  game.tooltip.activate(anchor, { text: game.i18n.localize(`PF1CS.Icons.${lookOf(icon)}`) });
}

/**
 * Listened for on the document and matched against the squares, rather than making the sprites
 * interactive, which would put them between the pointer and the token's own hover, click and drag.
 */
function onPointerMove(event) {
  const over = canvas?.ready && !event.buttons && event.target === canvas.app.view;
  const hit = over ? iconAt(canvas.canvasCoordinatesFromClient({ x: event.clientX, y: event.clientY })) : null;
  if ((hit?.key ?? null) === tipKey) return;
  const shown = !!anchor && game.tooltip.element === anchor;
  hideTip();
  if (!hit) return;
  tipKey = hit.key;
  // Core's own delay, skipped when sliding from one icon to the next.
  if (shown) showTip(hit);
  else tipTimer = setTimeout(() => showTip(hit), game.tooltip.constructor.TOOLTIP_ACTIVATION_MS);
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, SETTING, {
    name: "PF1CS.Settings.RelativeIcons.Name",
    hint: "PF1CS.Settings.RelativeIcons.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => schedule(),
  });
});

Hooks.once("setup", () => {
  if (!game.modules.get("lib-wrapper")?.active) {
    console.error(`${MODULE_ID} | icons: libWrapper not active; no cover or concealment icons on tokens.`);
    return;
  }
  libWrapper.register(MODULE_ID, "foundry.canvas.placeables.Token.prototype._refreshEffects", refreshEffects, "WRAPPER");

  // § 10.18: hooks that change the world drop the saved pairs; choosing and targeting only pick
  // which pairs to show. Core's `sightRefresh` and `lightingRefresh` are not watched: they fire on
  // every vision refresh (each frame of a token's animation, every preview being dragged), and each
  // one started a whole pass.
  const watch = (hook, test, { world = true } = {}) => Hooks.on(hook, (...args) => {
    if (test && !test(...args)) return;
    if (world) invalidate();
    schedule();
  });
  const MOVE_KEYS = ["x", "y", "elevation", "width", "height", "depth", "level", "hidden", "sight", "detectionModes", "light", "flags"];
  const SCENE_KEYS = ["tokenVision", "environment"];
  watch("updateScene", (_scene, changed) => SCENE_KEYS.some((k) => k in changed));
  watch("canvasReady");
  // A setting can change god's eye (pf1-lighting's GM observer) or how cover is worked out.
  watch("clientSettingChanged");
  watch("updateSetting");
  watch("controlToken", null, { world: false });
  // Targets matter only in god's eye (§ 10.17); seeing through a token, targeting changes nothing shown.
  watch("targetToken", (user) => user === game.user && godsEye(), { world: false });
  watch("createToken");
  watch("deleteToken");
  Hooks.on("updateToken", (doc, changed) => {
    if (MOVE_KEYS.some((k) => k in changed)) refreshOnceStill(doc);
  });
  for (const hook of ["createWall", "updateWall", "deleteWall", "createRegion", "updateRegion", "deleteRegion",
    "createAmbientLight", "updateAmbientLight", "deleteAmbientLight",
    "createActiveEffect", "updateActiveEffect", "deleteActiveEffect", "updateItem", "createItem", "deleteItem"]) {
    watch(hook);
  }
});

Hooks.once("ready", () => {
  document.addEventListener("pointermove", onPointerMove, { passive: true });
  document.addEventListener("pointerdown", hideTip, { capture: true, passive: true });
  // The glyph font must be loaded before the first texture is drawn from it.
  document.fonts?.load?.(`900 64px "${iconFont()}"`).catch(() => {}).finally(() => schedule());
});

// The icon slides out from under the pointer.
Hooks.on("canvasPan", hideTip);

Hooks.on("canvasTearDown", () => {
  hideTip();
  current = new Map();
  invalidate();
});

/** Console surface (`api.icons`). */
export const iconsApi = {
  viewer,
  /** The icons this client shows right now: tokenId → [{ kind, grade, soft? }]. */
  current: () => Object.fromEntries(current),
  /** Work everything out again. */
  refresh: () => {
    invalidate();
    schedule();
  },
  /**
   * One pass timed, for a lag report: how long perception and each token took, worst first.
   * Logged as a table; nothing shown changes.
   */
  profile() {
    const from = viewer();
    if (!from) return console.warn(`${MODULE_ID} | icons: no viewer (select one token)`);
    const pool = godsEye() ? [...(game.user.targets ?? [])] : canvas.tokens.placeables;
    const tokens = pool.filter((t) => t !== from && !t.isPreview && t.visible && t.actor);
    const time = (fn) => {
      const a = performance.now();
      const value = fn();
      return [value, performance.now() - a];
    };
    const rows = tokens.map((token) => {
      const [result, coverMs] = time(() => assess(from, token, { mode: "auto", concealment: false }));
      return { token, name: token.name, coverMs, cover: result?.cover.grade, walls: result?.walls, creatures: result?.creatures };
    });
    const open = rows.filter((r) => r.cover !== "total");
    const [, prime] = time(() => primePerception(from, open.map((r) => r.token)));
    for (const r of open) [r.concealment, r.concealmentMs] = time(() => concealmentOf(from, r.token));
    clearPerception();
    const sum = (key) => rows.reduce((total, r) => total + (r[key] ?? 0), 0);
    const table = rows
      .map(({ token, ...r }) => ({ ...r, coverMs: +r.coverMs.toFixed(2), concealmentMs: r.concealmentMs === undefined ? null : +r.concealmentMs.toFixed(2) }))
      .sort((x, y) => (y.coverMs + (y.concealmentMs ?? 0)) - (x.coverMs + (x.concealmentMs ?? 0)));
    const summary = {
      viewer: from.name, godsEye: godsEye(), tokens: rows.length, totalCover: rows.length - open.length,
      coverMs: +sum("coverMs").toFixed(1), perceptionMs: +prime.toFixed(1), concealmentMs: +sum("concealmentMs").toFixed(1),
    };
    console.log(`${MODULE_ID} | icons profile`, summary);
    console.table(table.slice(0, 25));
    return summary;
  },
};
