// Vault Height
//
// Adds a per-token "Vault Height" flag (flags.pf1-cover-and-sight.vaultHeight) that
// overrides Token Height for movement collision only, leaving vision/LOS elevation unchanged.
//
// Token Height alone decides both: a token with Token Height = 5 sees from elevation+5 AND can
// step over any wall whose top < elevation+5. Vault Height sets a separate movement threshold.
//
// Public API (game.modules.get("pf1-cover-and-sight").api.heights):
//   setVisionHeight(tokenOrDoc, value)          – sets the Token Height flag (flags.wall-height.tokenHeight)
//   setVaultHeight(tokenOrDoc, value)           – sets the vaultHeight flag
//   setTokenHeights(tokenOrDoc, { visionHeight, vaultHeight })  – sets both in one update
//
// Each function accepts: a canvas Token, a TokenDocument, a PrototypeToken, or an Actor.
// Passing an Actor targets the prototype token. Passing 0 or null clears the override.
//
// The height engine (height-engine.mjs) applies Vault Height to movement sweeps. This file adds the
// Token Height and Vault Height fields to token config and the writers above.

import { MODULE_ID, flagOf } from "../const.mjs";
import { WALL_HEIGHT_ID, eyeHeight } from "./heights.mjs";
const FLAG_KEY      = "vaultHeight";

// ── Token config UI injection ───────────────────────────────────────────────

function injectVaultHeightField(app, root) {
  if (root.querySelector(`input[name="flags.${MODULE_ID}.${FLAG_KEY}"]`)) return;
  injectTokenHeightField(app, root);

  // After Token Height, so the two sit together.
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
  app.setPosition({ height: "auto" });
}

/** Token Height, under wall-height's flag layout (heights.mjs). */
function injectTokenHeightField(app, root) {
  if (root.querySelector(`input[name="flags.${WALL_HEIGHT_ID}.tokenHeight"]`)) return;
  const anchor = root.querySelector('[name="lockRotation"]')?.closest(".form-group");
  if (!anchor) return;
  const doc = app.token;
  const own = Number(doc?.flags?.[WALL_HEIGHT_ID]?.tokenHeight) || 0;
  const units = canvas.scene?.grid?.units ?? game.system?.grid?.units ?? "units";
  const current = Math.round(eyeHeight(doc) * 100) / 100;
  anchor.insertAdjacentHTML(
    "afterend",
    `<div class="form-group slim">
      <label>Token Height <span class="units">(${units})</span></label>
      <div class="form-fields">
        <input type="number" step="any" name="flags.${WALL_HEIGHT_ID}.tokenHeight" placeholder="units" value="${own}">
      </div>
      <p class="hint">How far above its feet this token sees from. 0 = the default from this module's settings (now ${current}).</p>
    </div>`
  );
}

Hooks.on("renderTokenConfig", injectVaultHeightField);
Hooks.on("renderPrototypeTokenConfig", injectVaultHeightField);

// ── Public API ──────────────────────────────────────────────────────────────

function resolveTokenDoc(input) {
  if (input?.document instanceof foundry.documents.TokenDocument) return input.document;  // canvas Token
  if (input instanceof foundry.documents.Actor)  return input.prototypeToken;
  if (typeof input?.update === "function")       return input;           // TokenDocument or PrototypeToken
  return null;
}

export async function setVisionHeight(tokenOrDoc, value) {
  const doc = resolveTokenDoc(tokenOrDoc);
  if (!doc) throw new Error(`${MODULE_ID} | setVisionHeight: invalid token argument`);
  // Not setFlag: it refuses the scope of a module that is not active.
  return doc.update({ [`flags.${WALL_HEIGHT_ID}.tokenHeight`]: value ?? 0 });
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

