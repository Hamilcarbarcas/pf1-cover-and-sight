// Concealment: the Concealed condition (normal or total), pairwise providers, and the miss chance
// on attack cards. Moved from astora-mod's conditions (DESIGN.md § 10.2); behavior unchanged except
// the Blind-Fight lookup (boolean flag first, § 9.2 Q15).

import { MODULE_ID, LEGACY_ID } from "../const.mjs";

const CONDITION_ID = "concealed";
const VARIANT_FLAG = "concealedVariant";
const BUFF_FLAG = "totalConcealment";
const BLIND_FIGHT_FLAG = "blindFight";
const MISS_CHANCE = { normal: 20, total: 50 };

/** Fired with the condition entry before it is registered, so a module can change its art or rules page. */
export const CONDITION_HOOK = `${MODULE_ID}.concealedCondition`;

const normalize = (value) => (value === "normal" || value === "total" ? value : null);

/* -------------------------------------------- */
/*  The condition                               */
/* -------------------------------------------- */

const DESCRIPTION = "<p>Attacks against this creature have a miss chance: 20% (normal) or 50% (total).</p>";

function conditionEntry() {
  return {
    name: "Concealed",
    texture: "icons/svg/eye.svg",
    journal: null,
    mechanics: { changes: [], flags: [] },
    showInAction: true,
    showInDefense: true,
    hud: { exclude: ["haunt", "trap", "vehicle"] },
    statuses: [],
  };
}

// Fired synchronously while PF1 builds the registry inside its init.
Hooks.on("pf1RegisterConditions", (registry) => {
  try {
    const entry = conditionEntry();
    Hooks.callAll(CONDITION_HOOK, entry);
    if (!entry.journal) delete entry.journal;
    registry.register(MODULE_ID, CONDITION_ID, entry);
  } catch (err) {
    console.error(`${MODULE_ID} | concealment: could not register "${CONDITION_ID}"`, err);
  }
  // Invisible implies concealed. Unioned: other modules may add statuses too.
  const invisible = registry.get("invisible");
  if (invisible) {
    const statuses = new Set([...(invisible._source.statuses ?? []), CONDITION_ID]);
    invisible.updateSource({ statuses: [...statuses] });
  }
});

// Little Helper's condition tooltips read descriptions from here.
Hooks.on("little-helper.i18n", (t) => {
  t.conditions ??= {};
  t.conditions[CONDITION_ID] = DESCRIPTION;
});

/* -------------------------------------------- */
/*  Variant                                     */
/* -------------------------------------------- */

function effectVariant(effect) {
  const own = normalize(effect.flags?.[MODULE_ID]?.[VARIANT_FLAG] ?? effect.flags?.[LEGACY_ID]?.[VARIANT_FLAG]);
  if (own) return own;
  // A buff's condition effect lives on the buff item.
  const item = effect.parent;
  if (item?.documentName === "Item" && item.hasItemBooleanFlag?.(BUFF_FLAG)) return "total";
  return "normal";
}

/**
 * The concealment a creature has: null, "normal" or "total".
 * @param {Actor} actor
 */
export function concealmentOf(actor) {
  if (!actor?.statuses?.has(CONDITION_ID)) return null;
  if (actor.statuses.has("invisible")) return "total";
  let found = null;
  for (const effect of actor.appliedEffects ?? []) {
    if (!effect.statuses?.has(CONDITION_ID)) continue;
    if (effectVariant(effect) === "total") return "total";
    found = "normal";
  }
  return found ?? "normal";
}

async function promptVariant(actor) {
  const choice = await foundry.applications.api.DialogV2.wait({
    window: { title: `Concealed – ${actor.name}`, icon: "fa-solid fa-eye-low-vision" },
    content: "<p>Normal concealment is a 20% miss chance; total is 50%.</p>",
    buttons: [
      { action: "normal", label: "Normal (20%)", default: true },
      { action: "total", label: "Total (50%)" },
      { action: "cancel", label: "Cancel" },
    ],
    rejectClose: false,
  });
  return normalize(choice);
}

function withVariant(data, variant) {
  const next = foundry.utils.deepClone(data);
  foundry.utils.setProperty(next, `flags.${MODULE_ID}.${VARIANT_FLAG}`, variant);
  next.name = variant === "total" ? "Concealed (Total)" : "Concealed";
  return next;
}

// Turning on `concealed` without a variant asks for one; Cancel changes nothing.
async function setConditionWrapper(wrapped, conditionId, enabled, context) {
  if (conditionId !== CONDITION_ID || enabled === false || this.statuses?.has(CONDITION_ID)) {
    return wrapped(conditionId, enabled, context);
  }
  const data = foundry.utils.getType(enabled) === "Object" ? enabled : {};
  let variant = normalize(foundry.utils.getProperty(data, `flags.${MODULE_ID}.${VARIANT_FLAG}`)
    ?? foundry.utils.getProperty(data, `flags.${LEGACY_ID}.${VARIANT_FLAG}`));
  if (!variant) {
    try {
      variant = await promptVariant(this);
    } catch (err) {
      console.error(`${MODULE_ID} | concealment: the variant prompt failed; using normal`, err);
      variant = "normal";
    }
    if (!variant) return {};
  }
  return wrapped(conditionId, withVariant(data, variant), context);
}

/* -------------------------------------------- */
/*  Pairwise providers                          */
/* -------------------------------------------- */

// Concealment that depends on who is looking, such as fog between the two.
// A provider returns "normal", "total" or null for one attacker token and one target token.
const providers = new Map();

/** Register a pairwise provider: `(attackerToken, targetToken) => "normal" | "total" | null`. */
export function registerConcealmentProvider(id, provider) {
  providers.set(id, provider);
  return () => providers.delete(id);
}

const RANK = { normal: 1, total: 2 };
const worse = (a, b) => ((RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a);
const tokenOf = (t) => t?.object ?? t ?? null;

function pairwise(attackerToken, targetToken) {
  let found = null;
  for (const [id, provider] of providers) {
    try {
      found = worse(found, normalize(provider(attackerToken, targetToken)));
    } catch (err) {
      console.error(`${MODULE_ID} | concealment: provider "${id}" failed`, err);
    }
  }
  return found;
}

/**
 * The worst concealment among the targets, as this attacker sees them. Pairwise providers need the
 * attacker's token: pass it, or the actor's first token on the viewed scene is used.
 */
export function concealmentAgainst(attacker, targets, { attackerToken } = {}) {
  const blind = !!attacker?.statuses?.has("blind");
  const fromToken = providers.size
    ? tokenOf(attackerToken) ?? tokenOf(attacker?.token) ?? attacker?.getActiveTokens?.()[0] ?? null
    : null;
  let worst = null;
  for (const target of targets ?? []) {
    let variant = blind ? "total" : concealmentOf(target?.actor);
    const toToken = tokenOf(target);
    if (!blind && fromToken && toToken?.document) variant = worse(variant, pairwise(fromToken, toToken));
    if (variant === "total") return { variant, blind };
    if (variant) worst = variant;
  }
  return worst ? { variant: worst, blind } : null;
}

/* -------------------------------------------- */
/*  Miss chance on attack cards                 */
/* -------------------------------------------- */

const hasBlindFight = (actor) =>
  actor?.items?.some((i) => i.hasItemBooleanFlag?.(BLIND_FIGHT_FLAG)
    || (i.type === "feat" && /^blind[- ]fight$/i.test(i.name?.trim() ?? ""))) ?? false;

/**
 * The note for one attack. `rolls` are the d% results; Blind-Fight keeps the higher.
 * A result at or under the miss chance misses.
 */
export function missChanceNote(variant, rolls, { blind = false } = {}) {
  const chance = MISS_CHANCE[variant];
  const result = Math.max(...rolls);
  const verdict = result <= chance ? "misses" : "hits";
  const shown = rolls.length > 1 ? `${rolls.join(", ")} (Blind-Fight)` : `${result}`;
  const why = blind ? "attacker is blind" : `${variant} concealment`;
  return `<span data-tooltip="${why}; ${chance} or lower misses">Concealment ${chance}%: ${shown} – ${verdict}</span>`;
}

async function addConcealmentNotes(actionUse) {
  if (!actionUse.action?.hasAttack) return;
  const attacker = actionUse.token?.actor ?? actionUse.actor;
  const found = concealmentAgainst(attacker, actionUse.shared?.targets, { attackerToken: actionUse.token });
  if (!found) return;
  const blindFight = hasBlindFight(attacker);

  for (const chatAttack of actionUse.shared.chatAttacks ?? []) {
    if (chatAttack.type === "manyshot" || !chatAttack.attack) continue;
    const rolls = [];
    for (let i = 0; i < (blindFight ? 2 : 1); i++) rolls.push((await new Roll("1d100").evaluate()).total);
    chatAttack.effectNotes.push({ text: missChanceNote(found.variant, rolls, found) });
    // Read by other modules (astora's Mirror Image): an attack lost to concealment.
    chatAttack.missChance = {
      variant: found.variant, chance: MISS_CHANCE[found.variant], rolls,
      missed: Math.max(...rolls) <= MISS_CHANCE[found.variant],
    };
    await chatAttack.setEffectNotesHTML();
  }
}

// After PF1 builds each attack's effect notes and before it renders them to the card.
async function addEffectNotesWrapper(wrapped, ...args) {
  const result = await wrapped(...args);
  try {
    await addConcealmentNotes(this);
  } catch (err) {
    console.error(`${MODULE_ID} | concealment: could not add the miss chance`, err);
  }
  return result;
}

Hooks.once("ready", () => {
  if (!game.modules.get("lib-wrapper")?.active) {
    console.error(`${MODULE_ID} | concealment: lib-wrapper is required. Feature disabled.`);
    return;
  }
  libWrapper.register(MODULE_ID, "pf1.documents.actor.ActorPF.prototype.setCondition", setConditionWrapper, "WRAPPER");
  libWrapper.register(MODULE_ID, "pf1.actionUse.ActionUse.prototype.addEffectNotes", addEffectNotesWrapper, "WRAPPER");
});

/** Console and API surface (`api.concealment`). */
export const concealmentApi = {
  concealmentOf, concealmentAgainst, registerConcealmentProvider, missChanceNote, CONDITION_HOOK,
};
