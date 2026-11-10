// Cover and concealment shown on tokens, relative to the token you're seeing through (DESIGN.md § 4,
// § 10.14, § 10.15). Drawn in the token's top-right corner, apart from its effect icons (top left),
// on colored squares: blue for cover, teal for concealment. Never documents; this client only.

import { MODULE_ID } from "../const.mjs";
import { assess } from "../cover/cover.mjs";
import { clearPerception, primePerception } from "../concealment/sources.mjs";

const SETTING = "relativeIcons";
const FONT = "Font Awesome 6 Pro";
const GLYPHS = Object.freeze({
  cover: { partial: 0xf3ed, cover: 0xf132, improved: 0xe24a, total: 0xe24b },
  concealment: { normal: 0xf2a8, total: 0xf070 },
});
const COLORS = Object.freeze({ cover: 0x2f6fd1, concealment: 0x14a39a });
/** Glyph size inside its square. */
const GLYPH_SCALE = 0.68;
const DEBOUNCE_MS = 120;
/** Work per frame before yielding, so selecting a token never waits on the whole scene (§ 10.16). */
const FRAME_BUDGET_MS = 6;

/** tokenId → [{ kind, grade }], for the current viewer. */
let current = new Map();
const glyphs = new Map();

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

const visionOff = () => canvas.scene?.tokenVision === false;

/**
 * The single token this client sees through: one controlled token with sight, or (nothing
 * controlled, a player) the only token vision source. Otherwise none. With token vision off
 * (§ 10.17), the one controlled token, sight or not.
 */
export function viewer() {
  if (!canvas?.ready) return null;
  if (visionOff()) return canvas.tokens.controlled.length === 1 ? canvas.tokens.controlled[0] : null;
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

function iconsFor(from, token) {
  const result = assess(from, token, { mode: "auto" });
  if (!result) return null;
  const out = [];
  if (result.cover.grade !== "none") out.push({ kind: "cover", grade: result.cover.grade });
  if (result.concealment.grade !== "none") out.push({ kind: "concealment", grade: result.concealment.grade });
  return out.length ? out : null;
}

const keyOf = (icons) => (icons ?? []).map((i) => `${i.kind}.${i.grade}`).join(",");

let run = 0;
const nextFrame = () => new Promise((resolve) => (globalThis.requestAnimationFrame ?? setTimeout)(resolve));

/**
 * § 10.16: one pass, spread across frames. A newer pass (another move, another selection) stops
 * this one; only a finished pass replaces what's shown.
 */
async function recompute() {
  const id = ++run;
  const next = new Map();
  const from = enabled() ? viewer() : null;
  if (from) {
    // Only tokens drawn for this viewer: a totally concealed one that isn't drawn needs no icon.
    // Token vision off (§ 10.17): only your targets, which also follow an area being placed.
    const pool = visionOff() ? [...(game.user.targets ?? [])] : canvas.tokens.placeables;
    const tokens = pool.filter((t) => t !== from && !t.isPreview && t.visible && t.actor);
    primePerception(from, tokens);
    try {
      let start = performance.now();
      for (const token of tokens) {
        if (performance.now() - start > FRAME_BUDGET_MS) {
          await nextFrame();
          if (id !== run || !canvas?.ready) return;
          start = performance.now();
        }
        try {
          const icons = iconsFor(from, token);
          if (icons) next.set(token.id, icons);
        } catch (err) {
          console.error(`${MODULE_ID} | icons: could not assess ${token.name}`, err);
        }
      }
    } finally {
      clearPerception();
    }
  }
  if (id !== run) return;
  const changed = new Set([...current.keys(), ...next.keys()].filter((key) => keyOf(current.get(key)) !== keyOf(next.get(key))));
  current = next;
  for (const key of changed) canvas.tokens.get(key)?.renderFlags.set({ refreshEffects: true });
}

const schedule = foundry.utils.debounce(() => {
  if (!canvas?.ready) return;
  recompute().catch((err) => console.error(`${MODULE_ID} | icons: recompute failed`, err));
}, DEBOUNCE_MS);

/* -------------------------------------------- */
/*  Drawing                                     */
/* -------------------------------------------- */

/** A shared texture per glyph, white, drawn once. */
function textureFor(kind, grade) {
  const key = `${kind}.${grade}`;
  let text = glyphs.get(key);
  if (!text || text.destroyed) {
    text = new PIXI.Text(String.fromCodePoint(GLYPHS[kind][grade]), {
      fontFamily: FONT, fontWeight: "900", fontSize: 64, fill: 0xffffff,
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
 * downward and then into further columns leftward.
 */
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
  const size = 20 * s;
  const { width, height } = token.document.getSize();
  const rows = Math.max(1, Math.floor((height / size) + 1e-6));
  const bg = layer.bg.clear();
  icons.forEach((icon, i) => {
    const x = width - ((Math.floor(i / rows) + 1) * size);
    const y = (i % rows) * size;
    // § 10.16: totals inverted (the color on black, a colored rim), so they stand apart at a glance.
    const total = icon.grade === "total";
    const color = COLORS[icon.kind];
    bg.beginFill(total ? 0x000000 : color, total ? 0.85 : 0.9).lineStyle(total ? 2 * s : s, total ? color : 0x000000)
      .drawRoundedRect(x + s, y + s, size - (2 * s), size - (2 * s), 2 * s).endFill();
    const sprite = layer.addChild(new PIXI.Sprite(textureFor(icon.kind, icon.grade)));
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

  const watch = (hook, test) => Hooks.on(hook, (...args) => {
    if (!test || test(...args)) schedule();
  });
  const MOVE_KEYS = ["x", "y", "elevation", "width", "height", "hidden", "sight", "flags"];
  watch("updateScene", (_scene, changed) => "tokenVision" in changed);
  watch("canvasReady");
  watch("controlToken");
  watch("targetToken", (user) => user === game.user);
  watch("createToken");
  watch("deleteToken");
  watch("updateToken", (_doc, changed) => MOVE_KEYS.some((k) => k in changed));
  for (const hook of ["createWall", "updateWall", "deleteWall", "createRegion", "updateRegion", "deleteRegion",
    "createActiveEffect", "updateActiveEffect", "deleteActiveEffect", "updateItem", "lightingRefresh", "sightRefresh"]) {
    watch(hook);
  }
});

Hooks.once("ready", () => {
  // The glyph font must be loaded before the first texture is drawn from it.
  document.fonts?.load?.(`900 64px "${FONT}"`).catch(() => {}).finally(() => schedule());
});

Hooks.on("canvasTearDown", () => {
  current = new Map();
});

/** Console surface (`api.icons`). */
export const iconsApi = {
  viewer,
  /** The icons this client shows right now: tokenId → [{ kind, grade }]. */
  current: () => Object.fromEntries(current),
  refresh: () => schedule(),
};
