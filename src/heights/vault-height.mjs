// Vault Height (`flags.pf1-cover-and-sight.vaultHeight`): how high a token steps over walls, apart
// from Token Height, which it overrides for movement only. Without it, a share of Token Height stands in
// (the Default Vault Height setting).
//
// The height engine (height-engine.mjs) applies it to movement sweeps. This file adds the Token Height
// and Vault Height fields to token config, and the writers for `api.heights`: each takes a Token,
// TokenDocument, PrototypeToken or Actor (its prototype token); 0 or null clears the value.

import { MODULE_ID, flagOf } from "../const.mjs";
import { eyeHeight, vaultHeightOf } from "./heights.mjs";
const FLAG_KEY      = "vaultHeight";

// ── Token config UI injection ───────────────────────────────────────────────

function injectVaultHeightField(app, root) {
  if (root.querySelector(`input[name="flags.${MODULE_ID}.${FLAG_KEY}"]`)) return;
  injectTokenHeightField(app, root);

  // After Token Height, so the two sit together.
  const anchor =
    root.querySelector(`input[name="flags.${MODULE_ID}.tokenHeight"]`)?.closest(".form-group")
    ?? root.querySelector('[name="lockRotation"]')?.closest(".form-group");

  if (!anchor) {
    console.error(`${MODULE_ID} | vault-height: could not find anchor element in token config.`);
    return;
  }

  const vaultHeight = flagOf(app.token, FLAG_KEY) ?? 0;
  const current     = Math.round(vaultHeightOf(app.token) * 100) / 100;
  const distance    = canvas.scene?.grid?.units ?? game.system?.grid?.units ?? "units";

  anchor.insertAdjacentHTML(
    "afterend",
    `<div class="form-group slim">
      <label>${game.i18n.localize("PF1CS.Heights.VaultHeight.Label")} <span class="units">(${distance})</span></label>
      <div class="form-fields">
        <input type="number" step="any" name="flags.${MODULE_ID}.${FLAG_KEY}" placeholder="units" value="${vaultHeight}">
      </div>
      <p class="hint">${game.i18n.format("PF1CS.Heights.VaultHeight.Hint", { current })}</p>
    </div>`
  );
  app.setPosition({ height: "auto" });
}

/** Token Height, above Vault Height. */
function injectTokenHeightField(app, root) {
  if (root.querySelector(`input[name="flags.${MODULE_ID}.tokenHeight"]`)) return;
  const anchor = root.querySelector('[name="lockRotation"]')?.closest(".form-group");
  if (!anchor) return;
  const doc = app.token;
  const own = Number(flagOf(doc, "tokenHeight")) || 0;
  const units = canvas.scene?.grid?.units ?? game.system?.grid?.units ?? "units";
  const current = Math.round(eyeHeight(doc) * 100) / 100;
  anchor.insertAdjacentHTML(
    "afterend",
    `<div class="form-group slim">
      <label>${game.i18n.localize("PF1CS.Heights.TokenHeight.Label")} <span class="units">(${units})</span></label>
      <div class="form-fields">
        <input type="number" step="any" name="flags.${MODULE_ID}.tokenHeight" placeholder="units" value="${own}">
      </div>
      <p class="hint">${game.i18n.format("PF1CS.Heights.TokenHeight.Hint", { current })}</p>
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
  return doc.setFlag(MODULE_ID, "tokenHeight", value ?? 0);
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
  if (visionHeight !== undefined) updates[`flags.${MODULE_ID}.tokenHeight`] = visionHeight;
  if (vaultHeight  !== undefined) updates[`flags.${MODULE_ID}.${FLAG_KEY}`]       = vaultHeight;
  if (!Object.keys(updates).length) return;
  return doc.update(updates);
}

