// Token Height Automation: sets Token Height (vision, `flags.wall-height.tokenHeight`) and Vault Height
// (movement) on actor prototype tokens and their linked scene tokens, from a height H:
//   1. actor.system.details.height, parsed from x'y", scaled ×2 per size step above size.base
//      (÷2 per step below);
//   2. else mediumHeight × 2^(sizeIdx − 4), halved for long creatures.
// Prone divides H by 3 first. Token Height = H × 0.95, Vault Height = H ÷ 3.
//
// The inputs of the last calculation (height string, size.value, stature, prone) are stored on the
// actor, and every trigger skips when they are unchanged, so it can fire from several hooks at once.

import { MODULE_ID } from "../const.mjs";
import { WALL_HEIGHT_ID } from "./heights.mjs";

// Indices 0–8 matching PF1 size.value; SIZE_ORDER[size.value] gives the string key.
const SIZE_ORDER = ["fine", "dim", "tiny", "sm", "med", "lg", "huge", "grg", "col"];
const MEDIUM_IDX = 4;

// ── Height parsing ───────────────────────────────────────────────────────────

// Accepts: "5'10"", "5' 10"", "5'10", "5'", "10\""
// Returns height in feet, or null if unparseable.
function parseHeightFeet(str) {
  if (!str || typeof str !== "string") return null;
  const s = str.trim();

  let m = s.match(/^(\d+(?:\.\d+)?)\s*'\s*(\d+(?:\.\d+)?)\s*"?\s*$/);
  if (m) return parseFloat(m[1]) + parseFloat(m[2]) / 12;

  m = s.match(/^(\d+(?:\.\d+)?)\s*'\s*$/);
  if (m) return parseFloat(m[1]);

  m = s.match(/^(\d+(?:\.\d+)?)\s*"\s*$/);
  if (m) return parseFloat(m[1]) / 12;

  return null;
}

// ── Actor height resolution ──────────────────────────────────────────────────

export function computeActorHeight(actor) {
  const currentSizeIdx = actor.system?.traits?.size?.value;
  const baseSizeStr    = actor.system?.traits?.size?.base;
  const stature        = actor.system?.traits?.stature ?? "tall";
  const medHeight      = game.settings.get(MODULE_ID, "defaultMediumHeight");

  // 1. Listed height string – scale by size modification if active
  const parsed = parseHeightFeet(actor.system?.details?.height);
  if (parsed !== null && parsed > 0) {
    const baseSizeIdx = SIZE_ORDER.indexOf(baseSizeStr);
    if (baseSizeIdx >= 0 && typeof currentSizeIdx === "number" && currentSizeIdx !== baseSizeIdx) {
      return parsed * Math.pow(2, currentSizeIdx - baseSizeIdx);
    }
    return parsed;
  }

  // 2. Compute from size default: medHeight * 2^(sizeIdx - 4)
  if (typeof currentSizeIdx !== "number") return null;
  const tallHeight = medHeight * Math.pow(2, currentSizeIdx - MEDIUM_IDX);
  const height     = stature === "long" ? tallHeight / 2 : tallHeight;
  return height > 0 ? height : null;
}

// ── Idempotency helpers ──────────────────────────────────────────────────────

function getCurrentInputs(actor) {
  return {
    height:  actor.system?.details?.height  ?? null,
    size:    actor.system?.traits?.size?.value ?? null,
    stature: actor.system?.traits?.stature  ?? "tall",
    prone:   actor.system?.conditions?.prone ?? false,
  };
}

function inputsChanged(actor) {
  const cur = getCurrentInputs(actor);
  const f   = actor.flags?.[MODULE_ID];
  return cur.height  !== (f?.heightCalcHeight  ?? null)
      || cur.size    !== (f?.heightCalcSize    ?? null)
      || cur.stature !== (f?.heightCalcStature ?? null)
      || cur.prone   !== (f?.heightCalcProne   ?? false);
}

// ── Apply heights ────────────────────────────────────────────────────────────

// A token actor whose token has been deleted (a dismissed summon) has nothing left to update.
function tokenGone(actor) {
  if (!actor?.isToken) return false;
  const token = actor.token;
  return !token?.parent?.tokens.get(token.id);
}

export async function applyHeightsToActor(actor, options = {}) {
  if (tokenGone(actor)) return;
  try {
    await applyHeights(actor, options);
  } catch (err) {
    // The token can be deleted while these updates are in flight; that failure is expected.
    if (tokenGone(actor)) return;
    throw err;
  }
}

async function applyHeights(actor, { force = false } = {}) {
  if (!force && !inputsChanged(actor)) return;

  const current = getCurrentInputs(actor);
  const height  = computeActorHeight(actor);

  // Store the inputs used so subsequent calls with the same values are no-ops.
  // Done unconditionally so a failed height lookup doesn't cause repeated retries.
  await actor.update({
    [`flags.${MODULE_ID}.heightCalcHeight`]:  current.height,
    [`flags.${MODULE_ID}.heightCalcSize`]:    current.size,
    [`flags.${MODULE_ID}.heightCalcStature`]: current.stature,
    [`flags.${MODULE_ID}.heightCalcProne`]:   current.prone,
  });

  if (!height) return;

  const effectiveHeight = current.prone ? height / 3 : height;
  const visionHeight = Math.round(effectiveHeight * 0.95 * 100) / 100;
  const vaultHeight  = Math.round(effectiveHeight / 3 * 100) / 100;
  const heightFlags = {
    [`flags.${WALL_HEIGHT_ID}.tokenHeight`]: visionHeight,
    [`flags.${MODULE_ID}.vaultHeight`]:      vaultHeight,
  };

  // An unlinked token's actor owns only its own token: no prototype, and never its siblings,
  // which share the base actor's id.
  if (actor.isToken) {
    if (tokenGone(actor)) return;
    await actor.token.update(heightFlags);
    return;
  }

  await actor.prototypeToken.update(heightFlags);

  for (const scene of game.scenes) {
    const tokens = scene.tokens.filter(t => t.actorId === actor.id);
    if (!tokens.length) continue;
    await scene.updateEmbeddedDocuments("Token", tokens.map(t => ({ _id: t.id, ...heightFlags })));
  }
}

export async function applyHeightsToAllActors() {
  if (!game.user.isGM) return;
  let count = 0;
  for (const actor of game.actors) {
    await applyHeightsToActor(actor, { force: true });
    if (computeActorHeight(actor)) count++;
  }
  ui.notifications.info(`Applied token heights to ${count} actors.`);
}

// ── Settings ─────────────────────────────────────────────────────────────────

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "tokenHeightAutomation", {
    name: "PF1CS.Settings.TokenHeightAutomation.Name",
    hint: "PF1CS.Settings.TokenHeightAutomation.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, "defaultMediumHeight", {
    name: "PF1CS.Settings.DefaultMediumHeight.Name",
    hint: "PF1CS.Settings.DefaultMediumHeight.Hint",
    scope: "world",
    config: true,
    type: Number,
    default: 6,
  });
});

// ── Reactive hooks ────────────────────────────────────────────────────────────

function isEnabled() {
  return game.user.isGM && game.settings.get(MODULE_ID, "tokenHeightAutomation");
}

// Direct actor edits: height string, base size, or stature changed.
Hooks.on("updateActor", (actor, changes) => {
  if (!isEnabled()) return;
  const relevant =
    foundry.utils.hasProperty(changes, "system.details.height") ||
    foundry.utils.hasProperty(changes, "system.traits.size")    ||
    foundry.utils.hasProperty(changes, "system.traits.stature");
  if (!relevant) return;
  void applyHeightsToActor(actor);
});

// Prone condition: stored as an ActiveEffect with statuses.has("prone").
// PF1 blocks system.conditions from ever appearing in updateActor changes,
// so the underlying AE being created or deleted is watched instead.
function onProneEffectChange(effect) {
  if (!isEnabled()) return;
  if (!effect.statuses?.has("prone")) return;
  const actor = effect.parent;
  if (!(actor instanceof Actor)) return;
  void applyHeightsToActor(actor);
}
Hooks.on("createActiveEffect", onProneEffectChange);
Hooks.on("deleteActiveEffect", onProneEffectChange);

// Item-driven size changes (buffs, feats, gear with a size Change): PF1 derives size.value in
// prepareData() without persisting it, so updateActor never fires with size data for them.
// Item hooks fire after the actor re-prepares, so size.value is current when read here.
// The inputsChanged check makes this idempotent – no harm if it fires spuriously.
function onSizeItem(item) {
  if (!isEnabled()) return;
  const actor = item.actor;
  if (!actor) return;
  void applyHeightsToActor(actor);
}

Hooks.on("createItem", (item) => {
  if (item.adjustsSize) onSizeItem(item);
});
Hooks.on("deleteItem", (item) => {
  if (item.adjustsSize) onSizeItem(item);
});
Hooks.on("updateItem", (item, changes) => {
  // A Changes edit can add or remove a size Change, so it counts whatever the item holds now.
  const toggled = ["system.active", "system.disabled", "system.equipped", "system.carried"]
    .some((path) => foundry.utils.hasProperty(changes, path));
  if (foundry.utils.hasProperty(changes, "system.changes") || (toggled && item.adjustsSize)) onSizeItem(item);
});

