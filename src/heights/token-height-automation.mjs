// Token Height Automation: sets Token Height (vision, `flags.pf1-cover-and-sight.tokenHeight`) and Vault Height
// (movement) on actor prototype tokens and their linked scene tokens, from a height H:
//   1. actor.system.details.height, parsed from x'y", scaled ×2 per size step above size.base
//      (÷2 per step below);
//   2. else mediumHeight × 2^(sizeIdx − 4), halved for long creatures.
// Lying down (prone, dead, unconscious) divides H by 3 first. Token Height is a percentage of H, and Vault
// Height a percentage of Token Height, both settings.
//
// The inputs of the last calculation (height string, size.value, stature, lying down) are stored on the
// actor, and every trigger skips when they are unchanged, so it can fire from several hooks at once.

import { MODULE_ID } from "../const.mjs";
import { SETTING_DEFAULTS, lyingDown, vaultFrom, invalidateHeightSettings } from "./heights.mjs";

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

const percentages = () => ({
  eye: Number(game.settings.get(MODULE_ID, "eyeHeightPercent")) || SETTING_DEFAULTS.eyeHeightPercent,
  vault: Number(game.settings.get(MODULE_ID, "defaultVaultPercent")) || 0,
});

/** The Token Height a creature of this height is given. */
const eyeFrom = (height, percent) => Math.round(height * percent) / 100;

/** The actor's height as its tokens stand now: a third while lying down. Null when it can't be worked out. */
function standingHeight(actor) {
  const height = actor ? computeActorHeight(actor) : null;
  return (height && lyingDown(actor)) ? height / 3 : height;
}

// ── Idempotency helpers ──────────────────────────────────────────────────────

function getCurrentInputs(actor) {
  return {
    height:  actor.system?.details?.height  ?? null,
    size:    actor.system?.traits?.size?.value ?? null,
    stature: actor.system?.traits?.stature  ?? "tall",
    prone:   lyingDown(actor),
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

// One at a time per actor: going from unconscious to dead deletes one effect and creates the other, and
// a second run reading the inputs stored by a first still being written would skip as unchanged.
const running = new Map();

export function applyHeightsToActor(actor, options = {}) {
  const key = actor.uuid;
  const next = (running.get(key) ?? Promise.resolve()).catch(() => {}).then(() => applyInTurn(actor, options));
  running.set(key, next);
  const done = () => { if (running.get(key) === next) running.delete(key); };
  next.then(done, done);
  return next;
}

async function applyInTurn(actor, options) {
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
  const percent = percentages();
  const visionHeight = eyeFrom(effectiveHeight, percent.eye);
  const vaultHeight  = vaultFrom(visionHeight, percent.vault);
  const heightFlags = {
    [`flags.${MODULE_ID}.tokenHeight`]: visionHeight,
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

// ── Percentages changed ──────────────────────────────────────────────────────

const EYE_SLACK = 0.011;
// Wide enough for Vault Heights written as a third of the creature's height, before the settings.
const VAULT_SLACK = 0.06;
const near = (a, b, slack) => Math.abs(a - b) <= slack;

/**
 * The flags that take a token from the old percentages to the new, or null. Only a height the old ones
 * would have produced is replaced; one set by hand stays.
 * @param {TokenDocument|PrototypeToken} doc
 * @param {number[]} heights  The heights its Token Height may have come from.
 */
export function rescaled(doc, heights, before, after) {
  const flags = doc.flags?.[MODULE_ID] ?? {};
  const eye = Number(flags.tokenHeight) || 0;
  if (!eye) return null;
  const from = heights.find((h) => h && near(eye, eyeFrom(h, before.eye), EYE_SLACK));
  const newEye = from ? eyeFrom(from, after.eye) : eye;
  const vault = Number(flags.vaultHeight) || 0;
  const newVault = (vault && near(vault, vaultFrom(eye, before.vault), VAULT_SLACK)) ? vaultFrom(newEye, after.vault) : vault;
  const update = {};
  if (newEye !== eye) update[`flags.${MODULE_ID}.tokenHeight`] = newEye;
  if (newVault !== vault) update[`flags.${MODULE_ID}.vaultHeight`] = newVault;
  return Object.keys(update).length ? update : null;
}

async function rescaleAll(before, after) {
  const actors = [];
  for (const actor of game.actors) {
    const update = rescaled(actor.prototypeToken, [standingHeight(actor)], before, after);
    if (!update) continue;
    actors.push({ _id: actor.id, ...Object.fromEntries(Object.entries(update).map(([k, v]) => [`prototypeToken.${k}`, v])) });
  }
  // Read before any write: a token's height can come from its own actor or from the base actor.
  const scenes = [];
  for (const scene of game.scenes) {
    const tokens = [];
    for (const token of scene.tokens) {
      const heights = [standingHeight(token.actor), standingHeight(game.actors.get(token.actorId))];
      const update = rescaled(token, heights, before, after);
      if (update) tokens.push({ _id: token.id, ...update });
    }
    if (tokens.length) scenes.push([scene, tokens]);
  }
  if (actors.length) await Actor.updateDocuments(actors);
  for (const [scene, tokens] of scenes) await scene.updateEmbeddedDocuments("Token", tokens);
}

/** The percentages the stored heights were worked out from. */
let applied = null;
let rescaling = Promise.resolve();

// One change at a time, each from where the last one left the tokens.
function onPercentChange() {
  invalidateHeightSettings();
  rescaling = rescaling.then(async () => {
    const before = applied;
    const after = percentages();
    applied = after;
    if (!before || ((before.eye === after.eye) && (before.vault === after.vault))) return;
    if (!game.users.activeGM?.isSelf || !isEnabled()) return;
    await rescaleAll(before, after);
  }).catch((err) => console.error(`${MODULE_ID} | token heights: could not apply the new percentages`, err));
}

Hooks.once("ready", () => {
  applied = percentages();
});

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

  game.settings.register(MODULE_ID, "eyeHeightPercent", {
    name: "PF1CS.Settings.EyeHeightPercent.Name",
    hint: "PF1CS.Settings.EyeHeightPercent.Hint",
    scope: "world",
    config: true,
    type: Number,
    range: { min: 50, max: 100, step: 1 },
    default: SETTING_DEFAULTS.eyeHeightPercent,
    onChange: onPercentChange,
  });

  game.settings.register(MODULE_ID, "defaultVaultPercent", {
    name: "PF1CS.Settings.DefaultVaultPercent.Name",
    hint: "PF1CS.Settings.DefaultVaultPercent.Hint",
    scope: "world",
    config: true,
    type: Number,
    range: { min: 0, max: 100, step: 5 },
    default: SETTING_DEFAULTS.defaultVaultPercent,
    onChange: onPercentChange,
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

// Lying down (heights.mjs `lyingDown`) comes from Active Effects, on the actor or on one of its items (a
// buff that gives the condition), so their creation, change and deletion are watched. Petrified counts:
// it decides whether an unconscious creature still stands.
const LYING_STATUSES = ["prone", "dead", "unconscious", "petrified"];
const givesLying = (effect) => LYING_STATUSES.some((id) => effect.statuses?.has(id))
  || !!effect.statuses?.has(CONFIG.specialStatusEffects?.DEFEATED);

function onLyingEffect(effect, changes) {
  if (!isEnabled()) return;
  // An update can take the status away, so one that touches statuses counts whatever is left.
  if (!givesLying(effect) && !changes?.statuses) return;
  const actor = effect.parent instanceof Actor ? effect.parent : effect.parent?.actor;
  if (!(actor instanceof Actor)) return;
  void applyHeightsToActor(actor);
}
Hooks.on("createActiveEffect", (effect) => onLyingEffect(effect));
Hooks.on("updateActiveEffect", (effect, changes) => onLyingEffect(effect, changes));
Hooks.on("deleteActiveEffect", (effect) => onLyingEffect(effect));

// Item-driven size changes (buffs, feats, gear with a size Change): PF1 derives size.value in
// prepareData() without persisting it, so updateActor never fires with size data for them.
// Item hooks fire after the actor re-prepares, so size.value is current when read here.
// The inputsChanged check makes this idempotent – no harm if it fires spuriously.
const affectsHeight = (item) => item.adjustsSize || item.effects?.some((e) => givesLying(e));

function onSizeItem(item) {
  if (!isEnabled()) return;
  const actor = item.actor;
  if (!actor) return;
  void applyHeightsToActor(actor);
}

Hooks.on("createItem", (item) => {
  if (affectsHeight(item)) onSizeItem(item);
});
Hooks.on("deleteItem", (item) => {
  if (affectsHeight(item)) onSizeItem(item);
});
Hooks.on("updateItem", (item, changes) => {
  // A Changes edit can add or remove a size Change, so it counts whatever the item holds now.
  const toggled = ["system.active", "system.disabled", "system.equipped", "system.carried"]
    .some((path) => foundry.utils.hasProperty(changes, path));
  if (foundry.utils.hasProperty(changes, "system.changes") || (toggled && affectsHeight(item))) onSizeItem(item);
});

