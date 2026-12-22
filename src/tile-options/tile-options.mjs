// ===========================================================================
// Tile Options – overhead tile behaviors absorbed from Better Roofs.
//
// Occlusion links (linked tiles fade together), a world switch for core's
// hover fade, mixed occlusion (a Vision-mode tile that fades whole while a
// token is under it), solid tiles (walls that belong to a tile, in
// solid-walls.mjs), tokens drawn over low solid tiles (draw-order.mjs), and
// player occluders (a player's controlled tokens alone fade tiles while any
// are controlled). The rest of Better Roofs (its fog reveal) becomes
// sight-over-walls' tile reveal.
//
// Design: DESIGN-sight-over-walls.md § 13.7. As built: DESIGN-tile-options.md.
// ===========================================================================

import { registerSolidWalls, isSolid, FLAG_SOLID, listSolidWalls, solidWallStats } from "./solid-walls.mjs";
import { registerDrawOrder, explainDrawOrder } from "./draw-order.mjs";
import { FLAG_REVEAL, REVEAL_MODES, revealModeOf } from "../sight-over-walls/reveals.mjs";

import { MODULE_ID, flagOf as storedFlag } from "../const.mjs";
const SETTING_HOVER_FADE = "tileHoverFade";
const BETTER_ROOFS_ID = "betterroofs";

const FLAG_FADE_UNDER = "fadeWhenUnder";
const FLAG_LINK_ID = "occlusionLinkId";
const FLAG_LINK_SOURCE = "occlusionLinkSource";

// Marks a mesh carrying the mixed-occlusion override, and holds core's assigned mode.
const MIXED = Symbol(`${MODULE_ID}.mixedOcclusion`);

/* -------------------------------------------- */
/*  State                                       */
/* -------------------------------------------- */

// refreshTile runs on every tile refresh; game.settings.get is a linear scan.
let hoverFadeCache = null;

function hoverFadeEnabled() {
  if (hoverFadeCache === null) {
    try {
      hoverFadeCache = game.settings.get(MODULE_ID, SETTING_HOVER_FADE);
    } catch (_) {
      return true;
    }
  }
  return hoverFadeCache;
}

// Set at init when Better Roofs is active: both would wrap the same occlusion method.
let standDown = false;

const flagOf = storedFlag;

/* -------------------------------------------- */
/*  Mixed occlusion                             */
/* -------------------------------------------- */

/**
 * Core decides each tile's occlusion per frame in a private method that reads `occlusionMode`
 * (`primary-occludable-object.mjs:197-214`). This mesh's own `occlusionMode` reads Fade while the
 * mesh is `occluded` (an occluding token below it, under its art) and core's mode otherwise; core's
 * assignment in `Tile#_refreshMesh` lands underneath. Only Vision mode is mixed.
 */
function installMixed(mesh) {
  if (mesh[MIXED]) return;
  mesh[MIXED] = { base: mesh.occlusionMode };
  Object.defineProperty(mesh, "occlusionMode", {
    configurable: true,
    enumerable: true,
    get() {
      const { base } = this[MIXED];
      const M = CONST.OCCLUSION_MODES;
      return ((base === M.VISION) && this.occluded) ? M.FADE : base;
    },
    set(value) {
      this[MIXED].base = value;
    },
  });
}

function uninstallMixed(mesh) {
  const mixed = mesh[MIXED];
  if (!mixed) return;
  delete mesh.occlusionMode;
  delete mesh[MIXED];
  // Back to core's plain instance field.
  mesh.occlusionMode = mixed.base;
}

/* -------------------------------------------- */
/*  Occlusion links                             */
/* -------------------------------------------- */

// A linked tile fades when a source tile sharing its link id is occluded. Same rule as Better Roofs.
function identifyOccluded(wrapped, ...args) {
  const occluded = wrapped(...args);
  try {
    const sources = new Set();
    for (const tile of canvas.tiles.placeables) {
      const id = flagOf(tile.document, FLAG_LINK_ID);
      if (id && flagOf(tile.document, FLAG_LINK_SOURCE) && tile.mesh && occluded.has(tile.mesh)) sources.add(id);
    }
    if (sources.size) {
      for (const tile of canvas.tiles.placeables) {
        const id = flagOf(tile.document, FLAG_LINK_ID);
        if (id && sources.has(id) && tile.mesh?.isOccludable) occluded.add(tile.mesh);
      }
    }
  } catch (err) {
    // Fail open: core's answer stands.
    console.error(`${MODULE_ID} | tile-options: occlusion link failed.`, err);
  }
  return occluded;
}

/* -------------------------------------------- */
/*  Player occluders                            */
/* -------------------------------------------- */

// § 7: under core's player mode (Owned), only controlled tokens occlude while any are controlled.
function occludableTokens(wrapped, ...args) {
  const tokens = wrapped(...args);
  if (this.occlusionMode !== CONST.TOKEN_OCCLUSION_MODES.OWNED) return tokens;
  if (!this.controlled.length) return tokens;
  return tokens.filter((t) => t.controlled);
}

// Core refreshes occlusion on control changes only when its mode includes Controlled.
function onControlToken(token) {
  if (token.layer?.occlusionMode !== CONST.TOKEN_OCCLUSION_MODES.OWNED) return;
  canvas.perception.update({ refreshOcclusion: true });
}

/* -------------------------------------------- */
/*  Tile refresh                                */
/* -------------------------------------------- */

function onRefreshTile(tile) {
  const mesh = tile.mesh;
  if (!mesh) return;
  // Core sets hoverFade from isOccludable in _refreshMesh, before this hook.
  if (!hoverFadeEnabled()) mesh.hoverFade = false;
  if (flagOf(tile.document, FLAG_FADE_UNDER)) installMixed(mesh);
  else uninstallMixed(mesh);
}

// A flags-only update sets no tile refresh flags (`Tile#_onUpdate`), so this module's own flags
// trigger the refresh that installs or removes the override, and re-run occlusion.
function onUpdateTile(doc, changed) {
  if (!foundry.utils.hasProperty(changed, `flags.${MODULE_ID}`)) return;
  doc.object?.renderFlags.set({ refreshMesh: true });
  if (canvas?.ready) canvas.perception.update({ refreshOcclusion: true });
}

function refreshAllTiles() {
  if (!canvas?.ready) return;
  for (const tile of canvas.tiles.placeables) tile.renderFlags.set({ refreshMesh: true });
  canvas.perception.update({ refreshOcclusion: true });
}

/* -------------------------------------------- */
/*  Tile sheet                                  */
/* -------------------------------------------- */

const FIELDS_CLASS = "astora-tile-options";

function onRenderTileConfig(app, element) {
  if (standDown) return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  if (!root || root.querySelector(`.${FIELDS_CLASS}`)) return;
  const modeSelect = root.querySelector(`select[name="occlusion.mode"]`);
  const anchor = modeSelect?.closest(".form-group");
  if (!anchor) return;

  const doc = app.document;
  const solid = isSolid(doc);
  const reveal = revealModeOf(doc);
  const option = (value, label) => `<option value="${value}" ${reveal === value ? "selected" : ""}>${label}</option>`;
  const fadeUnder = !!flagOf(doc, FLAG_FADE_UNDER);
  const linkId = flagOf(doc, FLAG_LINK_ID) ?? "";
  const linkSource = !!flagOf(doc, FLAG_LINK_SOURCE);
  const esc = foundry.utils.escapeHTML;

  const wrapper = document.createElement("div");
  wrapper.className = FIELDS_CLASS;
  wrapper.innerHTML = `
    <div class="form-group">
      <label>Solid</label>
      <div class="form-fields">
        <input type="checkbox" name="flags.${MODULE_ID}.${FLAG_SOLID}" ${solid ? "checked" : ""}>
      </div>
      <p class="hint">Walls around its art, up to its elevation; they move with it. Tokens step onto it if it's within their Vault Height. Uncheck for roofs.</p>
    </div>
    <div class="form-group">
      <label>Reveal</label>
      <div class="form-fields">
        <select name="flags.${MODULE_ID}.${FLAG_REVEAL}">
          ${option(REVEAL_MODES.WHOLE, "Whole tile")}
          ${option(REVEAL_MODES.SEEN, "Seen part")}
          ${option(REVEAL_MODES.OFF, "Off")}
        </select>
      </div>
      <p class="hint">Shown over walls to tokens below it: all once any is seen, or only what clears the walls.</p>
    </div>
    <div class="form-group" data-astora-fade-under>
      <label>Fade When Under</label>
      <div class="form-fields">
        <input type="checkbox" name="flags.${MODULE_ID}.${FLAG_FADE_UNDER}" ${fadeUnder ? "checked" : ""}>
      </div>
      <p class="hint">Vision occlusion from outside; fades whole while a token is under it.</p>
    </div>
    <div class="form-group">
      <label>Occlusion Link</label>
      <div class="form-fields">
        <input type="text" name="flags.${MODULE_ID}.${FLAG_LINK_ID}" value="${esc(linkId)}">
      </div>
      <p class="hint">Tiles sharing a link fade when a source tile with it fades.</p>
    </div>
    <div class="form-group">
      <label>Link Source</label>
      <div class="form-fields">
        <input type="checkbox" name="flags.${MODULE_ID}.${FLAG_LINK_SOURCE}" ${linkSource ? "checked" : ""}>
      </div>
    </div>`;
  anchor.after(wrapper);

  // Fade When Under only means something in Vision mode.
  const fadeGroup = wrapper.querySelector("[data-astora-fade-under]");
  const syncFadeGroup = () => {
    fadeGroup.hidden = Number(modeSelect.value) !== CONST.OCCLUSION_MODES.VISION;
  };
  syncFadeGroup();
  modeSelect.addEventListener("change", syncFadeGroup);
  app.setPosition?.({ height: "auto" });
}

/* -------------------------------------------- */
/*  Diagnostics                                 */
/* -------------------------------------------- */

function explain() {
  return canvas.tiles.placeables
    .filter((t) => flagOf(t.document, FLAG_FADE_UNDER) || flagOf(t.document, FLAG_LINK_ID) || !isSolid(t.document))
    .map((t) => ({
      id: t.id,
      elevation: t.document.elevation,
      coreMode: t.document.occlusion.mode,
      solid: isSolid(t.document),
      reveal: revealModeOf(t.document),
      fadeWhenUnder: !!flagOf(t.document, FLAG_FADE_UNDER),
      meshMode: t.mesh?.occlusionMode ?? null,
      mixedInstalled: !!t.mesh?.[MIXED],
      linkId: flagOf(t.document, FLAG_LINK_ID) ?? null,
      linkSource: !!flagOf(t.document, FLAG_LINK_SOURCE),
      occluded: t.mesh?.occluded ?? null,
    }));
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, SETTING_HOVER_FADE, {
    name: "Tile hover fade",
    hint: "Overhead tiles fade while the pointer rests on them. Off keeps them solid.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: (value) => {
      hoverFadeCache = value;
      refreshAllTiles();
    },
  });

  // Independent of Better Roofs, which does not touch the occluder list.
  Hooks.on("controlToken", onControlToken);
  if (typeof libWrapper?.register === "function") {
    libWrapper.register(MODULE_ID, "foundry.canvas.layers.TokenLayer.prototype._getOccludableTokens",
      occludableTokens, "WRAPPER");
  } else {
    console.error(`${MODULE_ID} | tile-options: libWrapper not available; player occluders left to core.`);
  }

  if (game.modules.get(BETTER_ROOFS_ID)?.active) {
    standDown = true;
    console.error(`${MODULE_ID} | tile-options: Better Roofs is active; tile options stand down until it is disabled.`);
    return;
  }

  registerSolidWalls();
  registerDrawOrder();
  Hooks.on("refreshTile", onRefreshTile);
  Hooks.on("updateTile", onUpdateTile);
  Hooks.on("renderTileConfig", onRenderTileConfig);

  if (typeof libWrapper?.register !== "function") {
    console.error(`${MODULE_ID} | tile-options: libWrapper not available; occlusion links off.`);
    return;
  }
  libWrapper.register(MODULE_ID, "foundry.canvas.layers.CanvasOcclusionMask.prototype._identifyOccludedObjects",
    identifyOccluded, "WRAPPER");
});

Hooks.once("ready", () => {
  if (standDown && game.user.isGM) {
    ui.notifications.warn("Tile options (PF1 Cover and Sight) are off while Better Roofs is active. Disable Better Roofs to use them.");
  }
});

/** Console and API surface (pf1-cover-and-sight `api.tileOptions`). */
export const tileOptionsApi = {
  /** Tiles with mixed occlusion, a link, or Solid unchecked: core mode, live mode, link, occluded. */
  explain,
  /** Every tile with walls: tile id, edge count, and the walls' bottom and top. */
  solidWalls: () => listSolidWalls(),
  /** Solid-wall rebuilds, perception updates they caused, the last batch, tiles and edges held. */
  solidWallStats: () => solidWallStats(),
  /** Tokens drawn above their feet over low Solid tiles: feet, height, draw elevation, lifting tile. */
  drawOrder: () => explainDrawOrder(),
};
