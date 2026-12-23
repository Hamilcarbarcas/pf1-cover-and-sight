// Token Height Automation
//
// Automatically sets wall-height's tokenHeight (vision) and this module's vaultHeight
// (movement) flags on actor prototype tokens and their linked scene tokens.
//
// Height resolution (in priority order):
//   1. actor.system.details.height – parsed from x'y" format, then scaled by any
//      active size modification relative to size.base.
//   2. Default from size – mediumHeight * 2^(sizeIdx - 4), halved for long creatures.
//
// Scaling example: medium base, currently large (buff), listed height 5' → 10'
//   (size went up 1 step → ×2).
//
// Derived values (from resolved height H):
//   visionHeight = H × 0.95   (wall-height tokenHeight flag)
//   vaultHeight  = H ÷ 3      (vaultHeight flag)
//   When the actor is lying down (prone, dead, unconscious), H is divided by 3 first.
//
// Idempotency: the four inputs used for the last calculation (height string, size.value,
// stature, lying down) are stored as flags on the actor. Every trigger compares current actor
// values against those stored inputs and skips if nothing changed. This makes it safe to
// fire from multiple hooks without timing concerns or redundant DB writes.
//
// Public API additions to game.modules.get("pf1-cover-and-sight").api.heights:
//   computeActorHeight(actor)           → height in feet (or null)
//   applyHeightsToActor(actor, {force}) → updates if inputs changed (force bypasses check)
//   applyHeightsToAllActors()           → force-applies to every actor in game.actors

import { MODULE_ID, LEGACY_ID } from "../const.mjs";
import { WALL_HEIGHT_ID, heightsReady, lyingDown } from "./heights.mjs";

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
    prone:   lyingDown(actor),
  };
}

function inputsChanged(actor) {
  const cur = getCurrentInputs(actor);
  // Inputs stored before the move count too, so the move alone triggers no rewrite (DESIGN.md § 10.1).
  const f   = actor.flags?.[MODULE_ID] ?? actor.flags?.[LEGACY_ID];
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
  if (!heightsReady()) return;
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
    name: "Automatic Token Heights",
    hint: "Automatically set each token's Token Height (where it sees from) and Vault Height from actor data (height string, size, stature).",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, "defaultMediumHeight", {
    name: "Default Medium Creature Height (ft)",
    hint: "Height in feet for a medium-sized tall creature with no listed height. Other sizes scale by ×2 per step up, ÷2 per step down. Long creatures use half the tall height.",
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
// Item hooks fire after the actor re-prepares, so size.value is current by the time we read it.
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

