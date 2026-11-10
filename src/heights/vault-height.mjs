// Vault Height – wall-height movement extension
//
// Adds a per-token "Vault Height" flag (flags.pf1-cover-and-sight.vaultHeight) that
// overrides wall-height's Token Height for movement collision only, leaving
// vision/LOS elevation unchanged.
//
// wall-height uses losHeight for both vision and movement: a token with
// Token Height = 5 sees from elevation+5 AND can step over any wall whose
// top < elevation+5. This patch lets you set a separate vault threshold.
//
// Public API (game.modules.get("pf1-cover-and-sight").api.heights):
//   setVisionHeight(tokenOrDoc, value)          – sets wall-height tokenHeight flag
//   setVaultHeight(tokenOrDoc, value)           – sets the vaultHeight flag
//   setTokenHeights(tokenOrDoc, { visionHeight, vaultHeight })  – sets both in one update
//
// Each function accepts: a canvas Token, a TokenDocument, a PrototypeToken, or an Actor.
// Passing an Actor targets the prototype token. Passing 0 or null clears the override.
//
// Also narrows wall-height's lighting viewpoint to tokens with vision (see below).
//
// Requires: lib-wrapper, wall-height.

import { MODULE_ID, flagOf } from "../const.mjs";

const WALL_HEIGHT_ID = "wall-height";
const FLAG_KEY      = "vaultHeight";

// ── Movement patch ──────────────────────────────────────────────────────────
Hooks.once("init", () => {
  if (!game.modules.get(WALL_HEIGHT_ID)?.active) {
    console.log(`${MODULE_ID} | wall-height not active; vault-height patch skipped.`);
    return;
  }

  if (typeof libWrapper?.register !== "function") {
    console.error(`${MODULE_ID} | libWrapper not available; vault-height patch not registered.`);
    return;
  }

  // Outermost WRAPPER so wall-height sets object.t inside wrapped(), then we overwrite
  // it for movement-type sweeps when a vaultHeight flag is present.
  libWrapper.register(
    MODULE_ID,
    "foundry.canvas.geometry.ClockwiseSweepPolygon.prototype.initialize",
    function (wrapped, origin, config = {}, ...args) {
      wrapped(origin, config, ...args);

      if (config.type !== "move") return;
      const object = config.source?.object ?? origin.object;
      if (!(object instanceof foundry.canvas.placeables.Token)) return;

      const vaultHeight = flagOf(object.document, FLAG_KEY);
      if (vaultHeight > 0) {
        object.t = object.document.elevation + vaultHeight;
      }
    },
    "WRAPPER"
  );

  console.log(`${MODULE_ID} | Vault height movement patch registered.`);
});

// ── Lighting viewpoint ──────────────────────────────────────────────────────
//
// wall-height traces ambient lights (those without their own advancedLighting flag) from the
// selected token's eye height, and falls back to any selected token when none has vision. A GM
// moving a sightless NPC then re-traces every light from its eyes on each select, deselect and
// elevation change, which shows as a whole-map lighting flash in god's-eye view. Only a token with
// vision sets the viewpoint here; otherwise the GM keeps the nothing-selected lighting.
//
// Lights a token carries are unaffected: its own light is traced from its own height, and a
// pf1-lighting light effect carries advancedLighting at the bearer's eye height.
Hooks.once("setup", () => {
  if (!game.modules.get(WALL_HEIGHT_ID)?.active) return;
  const wh = globalThis.WallHeight;
  if (typeof wh?.updateCurrentTokenElevation !== "function") {
    console.error(`${MODULE_ID} | WallHeight global not found; lighting viewpoint left as wall-height sets it.`);
    return;
  }

  // Replaces wall-height's method minus its `?? canvas.tokens.controlled[0]` fallback. A GM's viewpoint
  // follows the token actually being seen through.
  const sees = (t) => t.document.sight.enabled && (!game.user.isGM || t._isVisionSource());

  // With advanced lighting on for the whole world, every light sweeps at its own height and none reads
  // the viewer's, so a new viewpoint only needs vision and sounds. wall-height re-sweeps every light.
  const lightsReadViewer = () => {
    if (!game.settings.get(WALL_HEIGHT_ID, "globalAdvancedLighting")) return true;
    // Switching scenes goes through the setter too, and everything is new then.
    return wh._advancedVision !== !!(canvas.scene?.flags?.[WALL_HEIGHT_ID]?.advancedVision ?? true);
  };
  const viewpointOnly = () => {
    if (!canvas.ready) return;
    canvas.perception.update({
      initializeSounds: true,
      initializeVision: true,
      refreshSounds: true,
      refreshOcclusion: true,
      refreshVision: true,
    });
  };
  const setEye = (elevation) => {
    if (lightsReadViewer()) {
      wh.currentTokenElevation = elevation;
      return;
    }
    const full = wh.schedulePerceptionUpdate;
    wh.schedulePerceptionUpdate = viewpointOnly;
    try {
      wh.currentTokenElevation = elevation;
    } finally {
      wh.schedulePerceptionUpdate = full;
    }
  };

  const apply = () => {
    const controlled = canvas?.tokens?.controlled;
    if (!controlled) return;
    const token = controlled.find(sees);
    if (!token && game.user.isGM) {
      setEye(null);
      wh._token = null;
    } else if (token) {
      setEye(token.losHeight);
      wh._token = token;
    }
  };
  // A marquee selects token by token in one task; settle once, after the last.
  let queued = false;
  wh.updateCurrentTokenElevation = function () {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      apply();
    });
  };
});

// ── Token config UI injection ───────────────────────────────────────────────

function injectVaultHeightField(app, html) {
  if (!game.modules.get(WALL_HEIGHT_ID)?.active) return;

  const root = html instanceof jQuery ? html[0] : html;
  if (root.querySelector(`input[name="flags.${MODULE_ID}.${FLAG_KEY}"]`)) return;

  // Prefer anchoring after wall-height's Token Height field so the fields sit together.
  // Fall back to lockRotation (a native field) when our hook fires before wall-height's  – 
  // wall-height will then insert tokenHeight between lockRotation and our field via its own
  // afterend call, producing the correct visual order regardless of hook firing sequence.
  const anchor =
    root.querySelector(`input[name="flags.${WALL_HEIGHT_ID}.tokenHeight"]`)?.closest(".form-group")
    ?? root.querySelector('[name="lockRotation"]')?.closest(".form-group");

  if (!anchor) {
    console.error(`${MODULE_ID} | vault-height: could not find anchor element in token config.`);
    return;
  }

  const vaultHeight = flagOf(app.token, FLAG_KEY) ?? 0;
  const distance    = canvas.scene?.grid?.units ?? game.system?.grid?.units ?? "units";

  anchor.insertAdjacentHTML(
    "afterend",
    `<div class="form-group slim">
      <label>Vault Height <span class="units">(${distance})</span></label>
      <div class="form-fields">
        <input type="number" step="any" name="flags.${MODULE_ID}.${FLAG_KEY}" placeholder="units" value="${vaultHeight}">
      </div>
      <p class="hint">Max wall top this token can step over (units above its feet). Overrides Token Height for movement only. 0 or unset = use Token Height.</p>
    </div>`
  );
  app.setPosition?.({ height: "auto" });
}

Hooks.on("renderTokenConfig", injectVaultHeightField);
Hooks.on("renderPrototypeTokenConfig", injectVaultHeightField);

// ── Public API ──────────────────────────────────────────────────────────────

function resolveTokenDoc(input) {
  if (input?.document instanceof TokenDocument) return input.document;  // canvas Token
  if (typeof input?.setFlag === "function")      return input;           // TokenDocument or PrototypeToken
  if (input instanceof Actor)                    return input.prototypeToken;
  return null;
}

export async function setVisionHeight(tokenOrDoc, value) {
  const doc = resolveTokenDoc(tokenOrDoc);
  if (!doc) throw new Error(`${MODULE_ID} | setVisionHeight: invalid token argument`);
  return doc.setFlag(WALL_HEIGHT_ID, "tokenHeight", value ?? 0);
}

export async function setVaultHeight(tokenOrDoc, value) {
  const doc = resolveTokenDoc(tokenOrDoc);
  if (!doc) throw new Error(`${MODULE_ID} | setVaultHeight: invalid token argument`);
  return doc.setFlag(MODULE_ID, FLAG_KEY, value ?? 0);
}

export async function setTokenHeights(tokenOrDoc, { visionHeight, vaultHeight } = {}) {
  const doc = resolveTokenDoc(tokenOrDoc);
  if (!doc) throw new Error(`${MODULE_ID} | setTokenHeights: invalid token argument`);
  const updates = {};
  if (visionHeight !== undefined) updates[`flags.${WALL_HEIGHT_ID}.tokenHeight`] = visionHeight;
  if (vaultHeight  !== undefined) updates[`flags.${MODULE_ID}.${FLAG_KEY}`]       = vaultHeight;
  if (!Object.keys(updates).length) return;
  return doc.update(updates);
}

