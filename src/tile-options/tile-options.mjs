// ===========================================================================
// Tile Options – overhead tile behaviors absorbed from Better Roofs.
//
// Occlusion links (linked tiles fade together), a world switch for core's
// hover fade, solid tiles (walls that belong to a tile, in solid-walls.mjs),
// tokens drawn over low solid tiles (draw-order.mjs), and player occluders (a
// player's controlled tokens alone fade tiles while any are controlled, else
// their owned ones). The rest of Better Roofs (its fog reveal) becomes
// sight-over-walls' tile reveal. "Fade When Under" (a Vision
// tile that fades whole while a token is under it) is core's own on v14: the
// Fade and Vision occlusion modes together (migrate.mjs converts the flag).
//
// Design: DESIGN-sight-over-walls.md § 13.7. As built: DESIGN-tile-options.md.
// ===========================================================================

import { registerSolidWalls, isSolid, FLAG_SOLID, listSolidWalls, solidWallStats } from "./solid-walls.mjs";
import { registerDrawOrder, explainDrawOrder, registerDrawLift } from "./draw-order.mjs";
import { FLAG_REVEAL, REVEAL_MODES, revealModeOf } from "../sight-over-walls/reveals.mjs";

import { MODULE_ID, flagOf as storedFlag } from "../const.mjs";
const SETTING_HOVER_FADE = "tileHoverFade";
const BETTER_ROOFS_ID = "betterroofs";

const FLAG_LINK_ID = "occlusionLinkId";
const FLAG_LINK_SOURCE = "occlusionLinkSource";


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
/*  Occlusion links                             */
/* -------------------------------------------- */

/**
 * Whether a link source is occluded. Core leaves out a Vision-only tile while an occluding token has
 * vision (it is cut by sight, not faded), so for one of those the tokens are tested here.
 */
function sourceOccluded(mesh, occluded, tokens) {
  if (occluded.has(mesh)) return true;
  const M = CONST.OCCLUSION_MODES;
  if ((mesh.occlusionMode & M.FADE) || !(mesh.occlusionMode & M.VISION)) return false;
  return tokens.some((token) => mesh.testOcclusion(token));
}

// A linked tile fades when a source tile sharing its link id is occluded. Same rule as Better Roofs.
function identifyOccluded(wrapped, tokens, ...args) {
  const occluded = wrapped(tokens, ...args);
  try {
    const sources = new Set();
    for (const tile of canvas.tiles.placeables) {
      const id = flagOf(tile.document, FLAG_LINK_ID);
      if (id && flagOf(tile.document, FLAG_LINK_SOURCE) && tile.mesh && sourceOccluded(tile.mesh, occluded, tokens)) sources.add(id);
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

// § 7: a player's roofs open for their controlled tokens while any are controlled, else for their owned
// ones that are not hidden. Core's player default (Owned + Visible) would open them over every token in
// view. Holding the highlight key keeps core's answer, as does a GM.
function occludableTokens(wrapped, ...args) {
  const tokens = wrapped(...args);
  if (game.user.isGM) return tokens;
  if ((this.occlusionMode & CONST.TOKEN_OCCLUSION_MODES.HIGHLIGHTED) && this.highlightObjects) return tokens;
  if (this.controlled.length) return [...this.controlled];
  return this.ownedTokens.filter((t) => !t.document.hidden);
}

// Core refreshes occlusion on control changes only when its mode includes Controlled.
function onControlToken() {
  if (game.user.isGM) return;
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
}

// A flags-only update sets no tile refresh flags (`Tile#_onUpdate`), so this module's own flags
// trigger a refresh, and re-run occlusion (a link changed).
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

const FIELDS_CLASS = "pf1cs-tile-options";

function onRenderTileConfig(app, root) {
  if (standDown || root.querySelector(`.${FIELDS_CLASS}`)) return;
  const anchor = root.querySelector('[name="occlusion.modes"]')?.closest(".form-group");
  if (!anchor) return;

  const doc = app.document;
  const solid = isSolid(doc);
  const reveal = revealModeOf(doc);
  const option = (value, label) => `<option value="${value}" ${reveal === value ? "selected" : ""}>${label}</option>`;
  const linkId = flagOf(doc, FLAG_LINK_ID) ?? "";
  const linkSource = !!flagOf(doc, FLAG_LINK_SOURCE);
  const esc = foundry.utils.escapeHTML;

  const wrapper = document.createElement("div");
  wrapper.className = FIELDS_CLASS;
  wrapper.innerHTML = `
    <div class="form-group">
      <label>${game.i18n.localize("PF1CS.Tile.Solid.Label")}</label>
      <div class="form-fields">
        <input type="checkbox" name="flags.${MODULE_ID}.${FLAG_SOLID}" ${solid ? "checked" : ""}>
      </div>
      <p class="hint">${game.i18n.localize("PF1CS.Tile.Solid.Hint")}</p>
    </div>
    <div class="form-group">
      <label>${game.i18n.localize("PF1CS.Tile.Reveal.Label")}</label>
      <div class="form-fields">
        <select name="flags.${MODULE_ID}.${FLAG_REVEAL}">
          ${option(REVEAL_MODES.WHOLE, game.i18n.localize("PF1CS.Tile.Reveal.Whole"))}
          ${option(REVEAL_MODES.SEEN, game.i18n.localize("PF1CS.Tile.Reveal.Seen"))}
          ${option(REVEAL_MODES.OFF, game.i18n.localize("PF1CS.Tile.Reveal.Off"))}
        </select>
      </div>
      <p class="hint">${game.i18n.localize("PF1CS.Tile.Reveal.Hint")}</p>
    </div>
    <div class="form-group">
      <label>${game.i18n.localize("PF1CS.Tile.OcclusionLink.Label")}</label>
      <div class="form-fields">
        <input type="text" name="flags.${MODULE_ID}.${FLAG_LINK_ID}" value="${esc(linkId)}">
      </div>
      <p class="hint">${game.i18n.localize("PF1CS.Tile.OcclusionLink.Hint")}</p>
    </div>
    <div class="form-group">
      <label>${game.i18n.localize("PF1CS.Tile.LinkSource.Label")}</label>
      <div class="form-fields">
        <input type="checkbox" name="flags.${MODULE_ID}.${FLAG_LINK_SOURCE}" ${linkSource ? "checked" : ""}>
      </div>
    </div>`;
  anchor.after(wrapper);
  app.setPosition({ height: "auto" });
}

/* -------------------------------------------- */
/*  Diagnostics                                 */
/* -------------------------------------------- */

function explain() {
  return canvas.tiles.placeables
    .filter((t) => flagOf(t.document, FLAG_LINK_ID) || !isSolid(t.document))
    .map((t) => ({
      id: t.id,
      elevation: t.document.elevation,
      coreModes: [...t.document.occlusion.modes],
      solid: isSolid(t.document),
      reveal: revealModeOf(t.document),
      meshMode: t.mesh?.occlusionMode ?? null,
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
    name: "PF1CS.Settings.TileHoverFade.Name",
    hint: "PF1CS.Settings.TileHoverFade.Hint",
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
    ui.notifications.warn("PF1CS.Tile.BetterRoofs", { localize: true });
  }
});

/** Console and API surface (pf1-cover-and-sight `api.tileOptions`). */
export const tileOptionsApi = {
  /** Tiles with a link, or Solid unchecked: core modes, live mode bits, link, occluded. */
  explain,
  /** Every tile with walls: tile id, edge count, and the walls' bottom and top. */
  solidWalls: () => listSolidWalls(),
  /** Solid-wall rebuilds, perception updates they caused, the last batch, tiles and edges held. */
  solidWallStats: () => solidWallStats(),
  /** Tokens drawn above their feet over low Solid tiles: feet, height, draw elevation, lifting tile. */
  drawOrder: () => explainDrawOrder(),
  /** Draw tokens above their feet: (id, (token) => elevation|null). See draw-order.mjs. */
  registerDrawLift,
};
