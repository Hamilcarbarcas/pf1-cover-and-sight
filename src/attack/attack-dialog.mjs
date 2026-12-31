// Cover and concealment in the attack dialog (DESIGN.md § 5, § 10.13): two selects seeded from
// `assess`, the cover penalty on the attack roll, a confirm before attacking through total cover,
// and a tag on the card. Warns and lets the GM override; never blocks.

import { MODULE_ID } from "../const.mjs";
import { assess, sameLevel } from "../cover/cover.mjs";
import { AC } from "../cover/geometry.mjs";
import { loc } from "../concealment/concealment.mjs";

export const SHARED_KEY = "pf1CoverAndSight";
export const FORM_COVER = "pf1csCover";
export const FORM_CONCEALMENT = "pf1csConcealment";
const STATE = "_pf1CoverAndSight";
/** On `shared`: the dialog's state, so the final choice knows which selects the player changed. */
const DIALOG_KEY = "_pf1csDialog";
const GROUP_CLASS = "pf1cs-dialog-group";

const MELEE = new Set(["mwak", "msak", "mcman"]);
const RANGED = new Set(["rwak", "twak", "rsak", "rcman"]);
const MANEUVERS = new Set(["mcman", "rcman"]);
const CONCEALMENTS = Object.freeze(["none", "normal", "total"]);
const COVER_CHOICES = Object.freeze(["none", "partial", "cover", "improved", "total"]);

const rank = (list, value) => list.indexOf(value);
const worst = (list, a, b) => (rank(list, b) > rank(list, a) ? b : a);
const tokenOf = (t) => t?.object ?? t ?? null;

/* -------------------------------------------- */
/*  Ignore rules (§ 3.5, Q15)                   */
/* -------------------------------------------- */

function actorHasFlag(actor, flag, namePattern) {
  if (!actor) return false;
  if (actor.itemFlags?.boolean?.[flag]) return true;
  // PF1 v12 lists contained items in actor.items; an item in a bag grants nothing.
  return actor.items?.some((i) => !i.inContainer && (i.isActive ?? true) && (i.hasItemBooleanFlag?.(flag)
    || (namePattern && i.type === "feat" && namePattern.test(i.name?.trim() ?? "")))) ?? false;
}

/** What the attacker ignores on this action: Improved Precise Shot, Seeking. */
function ignoresFor(actionUse) {
  const action = actionUse.action;
  if (!RANGED.has(action?.actionType)) return { cover: false, concealment: false, missChance: false };
  const actor = actionUse.token?.actor ?? actionUse.actor;
  const precise = actorHasFlag(actor, "ignoreCoverRanged", /^improved precise shot$/i);
  const item = actionUse.item;
  const seeking = !!item?.hasItemBooleanFlag?.("ignoreMissChance") || /\bseeking\b/i.test(item?.name ?? "");
  return {
    cover: precise,
    concealment: actorHasFlag(actor, "ignoreConcealmentRanged", /^improved precise shot$/i),
    missChance: seeking,
  };
}

/* -------------------------------------------- */
/*  Defaults                                    */
/* -------------------------------------------- */

export function modeFor(action) {
  if (MELEE.has(action?.actionType)) return "melee";
  return "ranged";
}

/**
 * The use's targets, else the user's. `shared.targets` is a Set, filled only when PF1 runs `getTargets`
 * (it skips that on a client with no scene, such as a tablet).
 */
function targetsOf(actionUse) {
  const shared = [...(actionUse.shared?.targets ?? [])];
  const list = shared.length ? shared : [...(game.user?.targets ?? [])];
  return list.map(tokenOf).filter(Boolean);
}

/* -------------------------------------------- */
/*  Which targets the attack roll is against    */
/* -------------------------------------------- */

const attackTargetPickers = new Map();

/**
 * § 10.16: a module that knows which of a use's targets its attack roll is really against (a
 * splash weapon's direct hit) registers `(actionUse) => Token[] | null`. Called once the use's
 * targets are final; null means "not mine". An empty array: no creature is attacked (a splash
 * thrown at a square), so no cover and no concealment.
 */
export function registerAttackTargets(id, picker) {
  attackTargetPickers.set(id, picker);
  return () => attackTargetPickers.delete(id);
}

function pickedTargets(actionUse) {
  for (const [id, pick] of attackTargetPickers) {
    try {
      const picked = pick(actionUse);
      if (Array.isArray(picked)) return picked.map(tokenOf).filter(Boolean);
    } catch (err) {
      console.error(`${MODULE_ID} | attack dialog: target picker "${id}" failed`, err);
    }
  }
  return null;
}

/* -------------------------------------------- */
/*  Without a canvas (§ 10.21)                  */
/* -------------------------------------------- */

let remoteAssess = null;

/**
 * A client with no canvas (party-tablets) cannot run `assess`. It registers
 * `(attacker, target, { mode, actionUse }) => { cover: { grade }, concealment: { grade } } | null`, answering
 * from facts a client with a canvas worked out. `attacker` may be null there. Used only while
 * `canvas.ready` is false. Returns an unregister function.
 */
export function registerRemoteAssess(fn) {
  remoteAssess = fn;
  return () => { if (remoteAssess === fn) remoteAssess = null; };
}

function assessFor(attacker, target, mode, actionUse) {
  if (canvas?.ready) return attacker ? assess(attacker, target, { mode }) : null;
  if (!remoteAssess) return null;
  try {
    return remoteAssess(attacker, target, { mode, actionUse }) ?? null;
  } catch (err) {
    console.error(`${MODULE_ID} | attack dialog: remote cover failed`, err);
    return null;
  }
}

/**
 * The computed cover and concealment for this use, with a reason per target.
 * @returns {{cover: string, concealment: string, reasons: string[], noTarget: boolean}}
 */
export function defaultsFor(actionUse, { targets: given } = {}) {
  const attacker = tokenOf(actionUse.token) ?? (actionUse.token?.actor ?? actionUse.actor)?.getActiveTokens?.()[0] ?? null;
  const targets = (given ?? targetsOf(actionUse)).filter((t) => t !== attacker);
  if (!targets.length) {
    return { cover: "none", concealment: "total", reasons: [loc("PF1CS.Dialog.NoTarget", null, "No target: total concealment")], noTarget: true };
  }
  const mode = modeFor(actionUse.action);
  let cover = "none";
  let concealment = "none";
  const reasons = [];
  for (const target of targets) {
    // Cover between levels is not modeled yet (v14-migration plan, CS-7).
    if (canvas?.ready && attacker && !sameLevel(attacker, target)) {
      reasons.push(`${target.name}: ${loc("PF1CS.Dialog.OtherLevel", null, "on another level, not assessed")}`);
      continue;
    }
    const result = assessFor(attacker, target, mode, actionUse);
    const c = result?.cover?.grade ?? "none";
    const k = result?.concealment?.grade ?? "none";
    cover = worst(COVER_CHOICES, cover, c);
    concealment = worst(CONCEALMENTS, concealment, k);
    const hidden = result?.remote ? ` (${loc("PF1CS.Dialog.Remote", null, "from the table")})`
      : result ? ` (${Math.round(result.cover.hidden * 100)}% hidden${result.cover.soft ? ", soft" : ""})` : "";
    reasons.push(`${target.name}: ${c}${hidden}; concealment ${k}`);
  }
  const ignores = ignoresFor(actionUse);
  if (ignores.cover && cover !== "total" && cover !== "none") {
    cover = "none";
    reasons.push(loc("PF1CS.Dialog.IgnoreCover", null, "Improved Precise Shot: cover ignored"));
  }
  if (ignores.missChance && concealment !== "none") {
    concealment = "none";
    reasons.push(loc("PF1CS.Dialog.IgnoreMissChance", null, "Seeking: miss chance ignored"));
  } else if (ignores.concealment && concealment === "normal") {
    concealment = "none";
    reasons.push(loc("PF1CS.Dialog.IgnoreConcealment", null, "Improved Precise Shot: concealment ignored"));
  }
  return { cover, concealment, reasons, noTarget: false };
}

/* -------------------------------------------- */
/*  The dialog                                  */
/* -------------------------------------------- */

function select(name, choices, value, auto, labelOf, onChange) {
  const el = document.createElement("select");
  el.name = name;
  for (const choice of choices) {
    const option = document.createElement("option");
    option.value = choice;
    option.textContent = labelOf(choice) + (choice === auto ? ` ${loc("PF1CS.Dialog.Auto", null, "(auto)")}` : "");
    option.selected = choice === value;
    el.append(option);
  }
  el.addEventListener("change", () => onChange(el.value));
  return el;
}

const coverLabel = (g) => loc(`PF1CS.Dialog.Cover.${g}`, null, { none: "None", partial: "Partial (+2)", cover: "Cover (+4)", improved: "Improved (+8)", total: "Total" }[g]);
const concealmentLabel = (g) => loc(`PF1CS.Dialog.Concealment.${g}`, null, { none: "None", normal: "Concealment (20%)", total: "Total (50%)" }[g]);

/** ActionDialog's element is the form. Its `main` part re-renders on each change; the group is redrawn with it. */
function onRender(dialog, form, context, options) {
  const actionUse = dialog.actionUse;
  if (!actionUse?.action?.hasAttack || !options.parts.includes("main")) return;
  form.querySelector(`.${GROUP_CLASS}`)?.remove();

  const state = (dialog[STATE] ??= { cover: null, concealment: null, defaults: null, key: null });
  if (actionUse.shared) actionUse.shared[DIALOG_KEY] = state;
  // PF1 re-renders on every toggle; work the defaults out again only when the targets change.
  const key = targetsOf(actionUse).map((t) => t.id).join(",");
  if (state.key !== key || !state.defaults) {
    state.defaults = defaultsFor(actionUse);
    state.key = key;
  }
  const defaults = state.defaults;
  const cover = state.cover ?? defaults.cover;
  const concealment = state.concealment ?? defaults.concealment;

  // A fieldset, like PF1's own Miscellaneous group.
  const group = document.createElement("fieldset");
  group.className = GROUP_CLASS;
  const heading = document.createElement("legend");
  heading.textContent = loc("PF1CS.Dialog.Heading", null, "Cover & Concealment");
  heading.dataset.tooltip = defaults.reasons.join("<br>");
  const fields = document.createElement("div");
  fields.className = "pf1cs-dialog-fields";
  group.append(heading, fields);

  const field = (labelKey, fallback, el) => {
    const label = document.createElement("label");
    const text = document.createElement("span");
    text.textContent = loc(labelKey, null, fallback);
    label.append(text, el);
    fields.append(label);
  };
  // Cover adds to AC, not CMD (Q13): maneuvers show concealment only.
  if (!MANEUVERS.has(actionUse.action.actionType)) {
    field("PF1CS.Dialog.CoverLabel", "Cover", select(FORM_COVER, COVER_CHOICES, cover, defaults.cover, coverLabel, (v) => (state.cover = v)));
  }
  field("PF1CS.Dialog.ConcealmentLabel", "Concealment", select(FORM_CONCEALMENT, CONCEALMENTS, concealment, defaults.concealment, concealmentLabel, (v) => (state.concealment = v)));
  if (defaults.noTarget) {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = loc("PF1CS.Dialog.NoTarget", null, "No target: total concealment");
    group.append(hint);
  }

  const anchor = form.querySelector(".astora-co-group") ?? form.querySelector(".flag-groups");
  if (anchor) anchor.after(group);
  else (form.querySelector('[data-application-part="main"]') ?? form).prepend(group);
  dialog.setPosition({ height: "auto" });
}

/* -------------------------------------------- */
/*  Applying the choice                         */
/* -------------------------------------------- */

const PENALTY_LABELS = { partial: "Partial cover", cover: "Cover", improved: "Improved cover" };
const PENALTY_KEY = "_pf1csPenalty";

/**
 * § 10.16: the use's final choice, once its targets are final (after a template is placed). A
 * select the player changed stands; the rest are worked out against the final targets, or the
 * creature a picker names. Then the cover penalty goes on the attack roll, which hasn't been
 * rolled yet.
 */
function finalize(actionUse) {
  const shared = actionUse.shared;
  if (!actionUse.action?.hasAttack || !shared) return;
  const changed = shared[DIALOG_KEY] ?? {};
  const picked = pickedTargets(actionUse);
  const targets = picked ?? targetsOf(actionUse);
  const defaults = picked && !picked.length
    ? { cover: "none", concealment: "none", reasons: [] }
    : defaultsFor(actionUse, { targets });
  const cover = MANEUVERS.has(actionUse.action.actionType) ? "none" : (changed.cover ?? defaults.cover);
  const concealment = changed.concealment ?? defaults.concealment;
  shared[SHARED_KEY] = {
    cover: COVER_CHOICES.includes(cover) ? cover : "none",
    concealment: CONCEALMENTS.includes(concealment) ? concealment : "none",
    chosen: changed.cover != null || changed.concealment != null,
    reasons: defaults.reasons,
  };

  if (!Array.isArray(shared.attackBonus)) return;
  // Called again (a re-rolled use): ours replaces the last one rather than adding up.
  if (shared[PENALTY_KEY]) shared.attackBonus = shared.attackBonus.filter((entry) => entry !== shared[PENALTY_KEY]);
  shared[PENALTY_KEY] = null;
  const ac = AC[shared[SHARED_KEY].cover];
  if (ac > 0) {
    const label = loc(`PF1CS.Penalty.${shared[SHARED_KEY].cover}`, null, PENALTY_LABELS[shared[SHARED_KEY].cover]);
    shared[PENALTY_KEY] = `-${ac}[${label}]`;
    shared.attackBonus.push(shared[PENALTY_KEY]);
  }
}

/** PF1 calls this once the targets are final, before any roll (`ActionUse#process`). */
async function generateChatAttacksWrapper(wrapped, ...args) {
  try {
    finalize(this);
  } catch (err) {
    console.error(`${MODULE_ID} | attack dialog: could not apply cover`, err);
  }
  return wrapped(...args);
}

/** C8: attacking through total cover asks first; the GM can still go ahead. */
async function confirmTotalCover(actionUse) {
  const result = await foundry.applications.api.DialogV2.wait({
    window: { title: actionUse.item?.name ?? loc("PF1CS.Dialog.Heading", null, "Cover & Concealment"), icon: "fa-solid fa-shield-halved" },
    position: { width: 380 },
    content: `<p>${loc("PF1CS.Dialog.TotalCover", null, "The target has total cover: there is no line of effect to it.")}</p>`,
    buttons: [
      { action: "go", label: loc("PF1CS.Dialog.Override", null, "Attack anyway"), icon: "fa-solid fa-check" },
      { action: "cancel", label: loc("PF1CS.Dialog.Cancel", null, "Cancel"), icon: "fa-solid fa-xmark", default: true },
    ],
    rejectClose: false,
  });
  return result === "go";
}

/** The cover the dialog closed on: the player's choice, else the computed one. Null without the dialog. */
function dialogCover(actionUse) {
  const state = actionUse.shared?.[DIALOG_KEY];
  if (!state || MANEUVERS.has(actionUse.action?.actionType)) return null;
  return state.cover ?? state.defaults?.cover ?? null;
}

/** `promptUse` resolves false when the dialog is canceled; a canceled confirm cancels the same way. */
async function promptUseWrapper(wrapped, ...args) {
  const result = await wrapped(...args);
  if ((result === false) || (dialogCover(this) !== "total")) return result;
  try {
    return (await confirmTotalCover(this)) ? result : false;
  } catch (err) {
    console.error(`${MODULE_ID} | attack dialog: the total cover confirm failed; proceeding`, err);
    return result;
  }
}

/** A tag on the card for the cover and concealment attacked through. */
function onPreDisplay(actionUse) {
  const choice = actionUse.shared?.[SHARED_KEY];
  const properties = actionUse.shared?.templateData?.properties;
  if (!choice || !Array.isArray(properties)) return;
  const texts = [];
  if (choice.cover !== "none") texts.push(loc(`PF1CS.Tag.${choice.cover}`, null, { partial: "Partial cover +2", cover: "Cover +4", improved: "Improved cover +8", total: "Total cover" }[choice.cover]));
  if (choice.concealment !== "none") texts.push(loc(`PF1CS.Tag.concealment.${choice.concealment}`, null, { normal: "Concealment 20%", total: "Total concealment 50%" }[choice.concealment]));
  if (!texts.length) return;
  let group = properties.find((p) => p.css === "common-notes");
  if (!Array.isArray(group?.value)) {
    group = { header: loc("PF1CS.Dialog.Heading", null, "Cover & Concealment"), value: [], css: "pf1cs-notes" };
    properties.push(group);
  }
  for (const text of texts) if (!group.value.some((v) => v.text === text)) group.value.push({ text });
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

Hooks.on("renderActionDialog", (dialog, form, context, options) => {
  try {
    onRender(dialog, form, context, options);
  } catch (err) {
    console.error(`${MODULE_ID} | attack dialog: drawing cover and concealment failed`, err);
  }
});
// Returns nothing: false would cancel the card.
Hooks.on("pf1.action.message.configure", (actionUse) => {
  try {
    onPreDisplay(actionUse);
  } catch (err) {
    console.error(`${MODULE_ID} | attack dialog: tagging the card failed`, err);
  }
});
Hooks.once("setup", () => {
  if (!game.modules.get("lib-wrapper")?.active) {
    console.error(`${MODULE_ID} | attack dialog: libWrapper not active; no cover penalty or total cover confirm.`);
    return;
  }
  libWrapper.register(MODULE_ID, "pf1.components.ActionUse.prototype.generateChatAttacks", generateChatAttacksWrapper, "WRAPPER");
  libWrapper.register(MODULE_ID, "pf1.components.ActionUse.prototype.promptUse", promptUseWrapper, "WRAPPER");
});

