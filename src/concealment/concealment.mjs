// Concealment: the Concealed condition (normal or total), pairwise providers, and the miss chance
// on attack cards (DESIGN.md § 10.2). Blind-Fight is a boolean flag first, then the feat name (§ 9.2 Q15).

import { MODULE_ID } from "../const.mjs";

const CONDITION_ID = "concealed";
const VARIANT_FLAG = "concealedVariant";
const BUFF_FLAG = "totalConcealment";
const BLIND_FIGHT_FLAG = "blindFight";
export const MISS_CHANCE = Object.freeze({ normal: 20, total: 50 });

/** Fired with the condition entry before it is registered, so a module can change its art or rules page. */
export const CONDITION_HOOK = `${MODULE_ID}.concealedCondition`;

const normalize = (value) => (value === "normal" || value === "total" ? value : null);

/* -------------------------------------------- */
/*  The condition                               */
/* -------------------------------------------- */

const TEXTURE = `modules/${MODULE_ID}/icons/concealed.svg`;
const JOURNAL = `Compendium.${MODULE_ID}.rules.JournalEntry.Pf1csRulesJrnl01.JournalEntryPage.Pf1csConcealed01`;

function conditionEntry() {
  return {
    name: "PF1CS.Concealed.Name",
    texture: TEXTURE,
    journal: JOURNAL,
    mechanics: { changes: [], flags: [] },
    showInAction: true,
    showInDefense: true,
    hud: { exclude: ["haunt", "trap", "vehicle"] },
    statuses: [],
  };
}

// Fired synchronously while PF1 builds the registry inside its init.
Hooks.on("pf1.register.Conditions", (registry) => {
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
  t.conditions[CONDITION_ID] = loc("PF1CS.Concealed.Description", null, "<p>Attacks against this creature have a miss chance: 20% (normal) or 50% (total).</p>");
});

/* -------------------------------------------- */
/*  Variant                                     */
/* -------------------------------------------- */

function effectVariant(effect) {
  const own = normalize(effect.flags?.[MODULE_ID]?.[VARIANT_FLAG]);
  if (own) return own;
  // A buff's condition effect lives on the buff item.
  const item = effect.parent;
  if (item?.documentName === "Item" && item.hasItemBooleanFlag?.(BUFF_FLAG)) return "total";
  return "normal";
}

/**
 * The concealment a creature has: null, "normal" or "total".
 * @param {Actor} actor
 * @param {{ignoreInvisible?: boolean}} [options]  Leave out invisibility, for an attacker known to
 *   perceive the creature anyway (see invisibility, blindsight; § 10.11).
 */
export function concealmentOf(actor, { ignoreInvisible = false } = {}) {
  if (!actor?.statuses?.has(CONDITION_ID)) return null;
  if (!ignoreInvisible && actor.statuses.has("invisible")) return "total";
  let found = null;
  for (const effect of actor.appliedEffects ?? []) {
    if (!effect.statuses?.has(CONDITION_ID)) continue;
    if (ignoreInvisible && effect.statuses.has("invisible")) continue;
    if (effectVariant(effect) === "total") return "total";
    found = "normal";
  }
  return found ?? (ignoreInvisible ? null : "normal");
}

async function promptVariant(actor) {
  const choice = await foundry.applications.api.DialogV2.wait({
    window: { title: game.i18n.format("PF1CS.Concealed.Prompt.Title", { name: actor.name }), icon: "fa-solid fa-eye-low-vision" },
    content: game.i18n.localize("PF1CS.Concealed.Prompt.Content"),
    buttons: [
      { action: "normal", label: "PF1CS.Concealed.Prompt.Normal", default: true },
      { action: "total", label: "PF1CS.Concealed.Prompt.Total" },
      { action: "cancel", label: "PF1CS.Dialog.Cancel" },
    ],
    rejectClose: false,
  });
  return normalize(choice);
}

function withVariant(data, variant) {
  const next = foundry.utils.deepClone(data);
  foundry.utils.setProperty(next, `flags.${MODULE_ID}.${VARIANT_FLAG}`, variant);
  next.name = variant === "total"
    ? loc("PF1CS.Concealed.NameTotal", null, "Concealed (Total)")
    : loc("PF1CS.Concealed.Name", null, "Concealed");
  return next;
}

// Turning on `concealed` without a variant asks for one; Cancel changes nothing.
async function setConditionWrapper(wrapped, conditionId, enabled, context) {
  if (conditionId !== CONDITION_ID || enabled === false || this.statuses?.has(CONDITION_ID)) {
    return wrapped(conditionId, enabled, context);
  }
  const data = foundry.utils.getType(enabled) === "Object" ? enabled : {};
  let variant = normalize(foundry.utils.getProperty(data, `flags.${MODULE_ID}.${VARIANT_FLAG}`));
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

// Concealment that depends on who is looking, such as fog between the two. A provider returns
// "normal", "total" or null for one attacker token and one target token, or `{ variant, seen }`,
// where `seen: true` says the attacker perceives the target (invisibility then doesn't apply).
const providers = new Map();

/**
 * Register a pairwise provider: `(attackerToken, targetToken) => "normal" | "total" | null`, or
 * `{ variant, seen }`. Returns a function that unregisters it.
 */
export function registerConcealmentProvider(id, provider) {
  providers.set(id, provider);
  return () => providers.delete(id);
}

const RANK = { normal: 1, total: 2 };
const worse = (a, b) => ((RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a);
const tokenOf = (t) => t?.object ?? t ?? null;

function pairwise(attackerToken, targetToken, mode) {
  let found = null;
  let seen = false;
  for (const [id, provider] of providers) {
    try {
      const result = provider(attackerToken, targetToken, { mode });
      const answer = result && typeof result === "object" ? result : { variant: result };
      if (answer.seen) seen = true;
      found = worse(found, normalize(answer.variant));
    } catch (err) {
      console.error(`${MODULE_ID} | concealment: provider "${id}" failed`, err);
    }
  }
  return { variant: found, seen };
}

/**
 * The worst concealment among the targets, as this attacker sees them. Pairwise providers need the
 * attacker's token: pass it, or the actor's first token on the viewed scene is used. `mode` is as for
 * `assess`: "ranged" keeps the ranged rules against an adjacent target.
 */
export function concealmentAgainst(attacker, targets, { attackerToken, mode = "auto" } = {}) {
  const blind = !!attacker?.statuses?.has("blind");
  const fromToken = providers.size
    ? tokenOf(attackerToken) ?? tokenOf(attacker?.token) ?? attacker?.getActiveTokens?.()[0] ?? null
    : null;
  let worst = null;
  for (const target of targets ?? []) {
    const toToken = tokenOf(target);
    const pair = !blind && fromToken && toToken?.document ? pairwise(fromToken, toToken, mode) : { variant: null, seen: false };
    const own = blind ? "total" : concealmentOf(target?.actor, { ignoreInvisible: pair.seen });
    const variant = worse(own, pair.variant);
    if (variant === "total") return { variant, blind };
    if (variant) worst = variant;
  }
  return worst ? { variant: worst, blind } : null;
}

/* -------------------------------------------- */
/*  Miss chance (the card button: attack/miss-chance.mjs) */
/* -------------------------------------------- */

export const hasBlindFight = (actor) =>
  // PF1 v12 lists contained items in actor.items; an item in a bag grants nothing.
  actor?.items?.some((i) => !i.inContainer && (i.hasItemBooleanFlag?.(BLIND_FIGHT_FLAG)
    || (i.type === "feat" && /^blind[- ]fight$/i.test(i.name?.trim() ?? "")))) ?? false;

/** game.i18n when present (tests run without it), else the English fallback. */
export function loc(key, data, fallback) {
  const i18n = globalThis.game?.i18n;
  if (!i18n?.has?.(key)) return fallback;
  return data ? i18n.format(key, data) : i18n.localize(key);
}

export const whyOf = (variant, chance, { blind = false, blindFight = false } = {}) =>
  `${blind ? "attacker is blind" : `${variant} concealment`}; ${chance} or lower misses${blindFight ? "; Blind-Fight rolls twice" : ""}`;

/**
 * The result for one attack. `rolls` are the d% results; Blind-Fight keeps the higher.
 * A result at or under the miss chance misses.
 */
export function missChanceNote(variant, rolls, { blind = false } = {}) {
  const chance = MISS_CHANCE[variant];
  const result = Math.max(...rolls);
  const missed = result <= chance;
  const verdict = missed ? loc("PF1CS.MissChance.Miss", null, "misses") : loc("PF1CS.MissChance.Hit", null, "hits");
  const shown = rolls.length > 1 ? `${rolls.join(", ")} (Blind-Fight)` : `${result}`;
  const text = loc("PF1CS.MissChance.Result", { chance, roll: shown, verdict }, `Concealment ${chance}%: ${shown} – ${verdict}`);
  return `<span data-tooltip="${whyOf(variant, chance, { blind })}">${text}</span>`;
}

Hooks.once("ready", () => {
  if (!game.modules.get("lib-wrapper")?.active) {
    console.error(`${MODULE_ID} | concealment: lib-wrapper is required for the Concealed prompt.`);
    return;
  }
  libWrapper.register(MODULE_ID, "pf1.documents.ActorPF.prototype.setCondition", setConditionWrapper, "WRAPPER");
});

/** Console and API surface (`api.concealment`). */
export const concealmentApi = {
  concealmentOf, concealmentAgainst, registerConcealmentProvider, missChanceNote, CONDITION_HOOK,
};
