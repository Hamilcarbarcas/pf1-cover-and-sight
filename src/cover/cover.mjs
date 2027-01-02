// Cover between two tokens: `assess`, the `explain` overlay, settings, and the Wall Config field
// (DESIGN.md § 3, § 6).

import { MODULE_ID } from "../const.mjs";
import { concealmentAgainst } from "../concealment/concealment.mjs";
import { GRADES, SOFT_BODY, adjacent, assessCover } from "./geometry.mjs";
import { LOE_CHOICES, LOE_FLAG, bodyOf, creaturesNear, wallsBetween } from "./scene.mjs";

const SETTING_PARTIAL = "partialCover";
const SETTING_IMPROVED = "improvedCover";
/** Which corners count at range for creatures larger than one square (§ 10.35). */
export const SETTING_CORNERS = "largeCreatureCorners";
export const OUTER_CORNERS = "outer";
/** Thresholds in percent of the target hidden (§ 10.12): setting key → geometry key and default. */
const THRESHOLD_SETTINGS = Object.freeze({
  partialThreshold: ["partial", 20],
  coverThreshold: ["cover", 50],
  improvedThreshold: ["improved", 90],
});
export const SETTING_CONCEALMENT_THRESHOLD = "concealmentThreshold";
const SETTING_DOWNED = "softCoverDowned";
const SETTING_DOWNED_SIZES = "softCoverDownedSizes";
const SETTING_BODY = "softCoverBody";
/** Sample columns per square side for exposure (§ 3.4). */
const COLUMNS = 4;

const tokenOf = (t) => t?.object ?? t ?? null;
// game.settings.get scans every Setting document per call, and assess reads several per pair; read
// once, dropped whenever any setting is written. A read that throws (before registration) isn't kept.
const settingCache = new Map();
const setting = (key) => {
  if (settingCache.has(key)) return settingCache.get(key);
  const value = game.settings.get(MODULE_ID, key);
  settingCache.set(key, value);
  return value;
};
for (const hook of ["updateSetting", "createSetting", "clientSettingChanged"]) Hooks.on(hook, () => settingCache.clear());

/** The cover thresholds from settings, as fractions. */
export function thresholds() {
  const out = {};
  for (const [key, [name, fallback]] of Object.entries(THRESHOLD_SETTINGS)) {
    const value = Number(setting(key));
    out[name] = (Number.isFinite(value) ? value : fallback) / 100;
  }
  return out;
}

/** Soft cover body size from settings, as a fraction of the space. */
function bodyFraction() {
  const value = Number(setting(SETTING_BODY));
  return (Number.isFinite(value) ? value : Math.round(SOFT_BODY * 100)) / 100;
}

/* -------------------------------------------- */
/*  Exclusions                                  */
/* -------------------------------------------- */

/**
 * § 10.22: creatures that never stand between a given pair, whatever the geometry: a rider's mount
 * covers neither the rider nor what the rider targets. Each function gets the attacker's and the
 * target's Token and returns token ids, or Tokens and TokenDocuments (falsy entries are skipped).
 */
const exclusions = new Map();

/** Register `(attackerToken, targetToken) => Iterable`; returns a function that unregisters it. */
export function registerExclusion(id, fn) {
  exclusions.set(id, fn);
  return () => exclusions.delete(id);
}

/** The token ids every registered exclusion leaves out between these two, as a Set. */
export function excludedBetween(from, to) {
  const out = new Set();
  const a = tokenOf(from);
  const b = tokenOf(to);
  if (!a || !b) return out;
  for (const [id, fn] of exclusions) {
    try {
      for (const entry of fn(a, b) ?? []) {
        const tokenId = typeof entry === "string" ? entry : entry?.id;
        if (tokenId) out.add(tokenId);
      }
    } catch (err) {
      console.error(`${MODULE_ID} | cover: exclusion "${id}" failed`, err);
    }
  }
  return out;
}

/* -------------------------------------------- */
/*  assess                                      */
/* -------------------------------------------- */

/** Whether two tokens stand on the same level of their scene. */
export const sameLevel = (a, b) => (a?.document?.level ?? a?.level) === (b?.document?.level ?? b?.level);

/**
 * Cover (and, for now, concealment as `concealmentAgainst` sees it) of `to` against `from`.
 * @param {Token|TokenDocument} from  the attacker or viewer
 * @param {Token|TokenDocument} to    the target
 * @param {{mode?: "auto"|"melee"|"ranged"|"reach"}} [options]  "auto": melee rules when adjacent,
 *   ranged otherwise. "melee" against a target that isn't adjacent becomes "reach" (C3).
 * @returns {object|null}
 */
export function assess(from, to, { mode = "auto", concealment = true } = {}) {
  const attacker = bodyOf(from);
  const target = bodyOf(to);
  if (!attacker || !target || attacker.id === target.id) return null;
  // Cover between levels is not modeled yet (v14-migration plan, CS-7); the attack dialog says so.
  if (!sameLevel(attacker.token, target.token)) return null;
  const pxPerFt = canvas.dimensions.distancePixels;
  const isAdjacent = adjacent(attacker, target, { pxPerFt }, canvas.dimensions.distance);
  let rules = mode;
  if (mode === "auto") rules = isAdjacent ? "melee" : "ranged";
  else if (mode === "melee" && !isAdjacent) rules = "reach";

  const world = {
    walls: wallsBetween(attacker, target),
    creatures: rules === "melee" ? [] : creaturesNear(attacker, target, excludedBetween(attacker.token, target.token)),
    pxPerFt,
    partialCover: setting(SETTING_PARTIAL),
    improvedCover: setting(SETTING_IMPROVED),
    thresholds: thresholds(),
    outerCorners: setting(SETTING_CORNERS) === OUTER_CORNERS,
    columns: COLUMNS,
    softCover: { downed: setting(SETTING_DOWNED), downedSizes: setting(SETTING_DOWNED_SIZES), body: bodyFraction() },
  };
  const cover = assessCover(attacker, target, world, { mode: rules });
  // Stealth S16: which creatures give the soft cover.
  cover.softBy = cover.soft
    ? [...new Set(cover.lines.flatMap((l) => l.creatures))].map((id) => canvas.tokens.get?.(id)?.document?.uuid).filter(Boolean)
    : [];
  // `concealment: false` (the icons, § 10.18) leaves it to the caller, who skips it under total cover.
  const found = concealment
    ? concealmentAgainst(attacker.token.actor, [target.token], { attackerToken: attacker.token, mode: rules })
    : null;

  return {
    mode: rules,
    adjacent: isAdjacent,
    cover,
    concealment: { grade: found?.variant ?? "none", blind: !!found?.blind },
    walls: world.walls.length,
    creatures: world.creatures.length,
  };
}

/* -------------------------------------------- */
/*  explain                                     */
/* -------------------------------------------- */

let overlay = null;

export function clearExplain() {
  overlay?.destroy({ children: true });
  overlay = null;
}

/**
 * Draw the attacker's chosen aim point, the target square it picked (its whole space at range), and each
 * line up to where it meets that, colored by how much it hides (green under 20%, yellow partial, red 50% or more),
 * with the hidden percentage at the contact. Logs the assessment and returns it.
 */
export function explain(from, to, options) {
  clearExplain();
  const result = assess(from, to, options);
  if (!result) {
    console.error(`${MODULE_ID} | cover: explain needs two different tokens`);
    return null;
  }
  const { cover } = result;
  overlay = new PIXI.Graphics();
  if (cover.square) overlay.lineStyle(3, 0x33ccff, 1).drawRect(cover.square.x, cover.square.y, cover.square.width, cover.square.height);
  const size = canvas.dimensions.size;
  const t = thresholds();
  for (const line of cover.lines) {
    const color = line.hidden >= t.cover ? 0xff3333 : (line.hidden >= t.partial ? 0xffcc00 : 0x33dd55);
    overlay.lineStyle(2, color, 1).moveTo(line.from.x, line.from.y).lineTo(line.contact.x, line.contact.y);
    overlay.lineStyle(0).beginFill(color, 1).drawCircle(line.contact.x, line.contact.y, 4).endFill();
    const label = new PIXI.Text(`${Math.round(line.hidden * 100)}%`, {
      fontFamily: "Signika", fontSize: Math.max(12, size * 0.16), fill: color, stroke: 0x000000, strokeThickness: 3,
    });
    label.anchor.set(0.5, 1.2);
    label.position.set(line.contact.x, line.contact.y);
    overlay.addChild(label);
  }
  if (cover.point) overlay.lineStyle(0).beginFill(0xffffff, 1).drawCircle(cover.point.x, cover.point.y, 6).endFill();
  canvas.interface.addChild(overlay);

  const name = (t) => tokenOf(t)?.name ?? "?";
  console.error(`${MODULE_ID} | cover: ${name(to)} against ${name(from)}: ${cover.grade}`
    + `${cover.soft ? " (soft)" : ""}, ${Math.round(cover.hidden * 100)}% hidden (lines `
    + `${cover.lines.map((l) => Math.round(l.hidden * 100)).join("/")}), line of effect ${cover.lineOfEffect},`
    + ` ${result.mode} rules; concealment ${result.concealment.grade}`, result);
  return result;
}

/* -------------------------------------------- */
/*  Wall Config                                 */
/* -------------------------------------------- */

function onRenderWallConfig(app, root) {
  if (root.querySelector(`[name="flags.${MODULE_ID}.${LOE_FLAG}"]`)) return;
  const anchor = root.querySelector('[name="move"]')?.closest(".form-group");
  if (!anchor) return;
  const current = app.document?.flags?.[MODULE_ID]?.[LOE_FLAG] ?? "auto";
  const group = document.createElement("div");
  group.className = "form-group";
  const label = document.createElement("label");
  label.textContent = game.i18n.localize("PF1CS.Wall.LineOfEffect.Label");
  const fields = document.createElement("div");
  fields.className = "form-fields";
  const select = document.createElement("select");
  select.name = `flags.${MODULE_ID}.${LOE_FLAG}`;
  for (const [value, key] of Object.entries(LOE_CHOICES)) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = game.i18n.localize(`PF1CS.Wall.LineOfEffect.${key}`);
    option.selected = value === current;
    select.append(option);
  }
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = game.i18n.localize("PF1CS.Wall.LineOfEffect.Hint");
  fields.append(select);
  group.append(label, fields, hint);
  anchor.after(group);
  app.setPosition({ height: "auto" });
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, SETTING_CORNERS, {
    name: "PF1CS.Settings.LargeCreatureCorners.Name",
    hint: "PF1CS.Settings.LargeCreatureCorners.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      all: "PF1CS.Settings.LargeCreatureCorners.All",
      [OUTER_CORNERS]: "PF1CS.Settings.LargeCreatureCorners.Outer",
    },
    default: "all",
  });
  game.settings.register(MODULE_ID, SETTING_PARTIAL, {
    name: "PF1CS.Settings.PartialCover.Name",
    hint: "PF1CS.Settings.PartialCover.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });
  game.settings.register(MODULE_ID, SETTING_IMPROVED, {
    name: "PF1CS.Settings.ImprovedCover.Name",
    hint: "PF1CS.Settings.ImprovedCover.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });
  for (const [key, [name, fallback]] of Object.entries(THRESHOLD_SETTINGS)) {
    const label = name[0].toUpperCase() + name.slice(1);
    game.settings.register(MODULE_ID, key, {
      name: `PF1CS.Settings.Threshold${label}.Name`,
      hint: `PF1CS.Settings.Threshold${label}.Hint`,
      scope: "world",
      config: true,
      type: Number,
      range: { min: 0, max: 100, step: 5 },
      default: fallback,
    });
  }
  game.settings.register(MODULE_ID, SETTING_CONCEALMENT_THRESHOLD, {
    name: "PF1CS.Settings.ThresholdConcealment.Name",
    hint: "PF1CS.Settings.ThresholdConcealment.Hint",
    scope: "world",
    config: true,
    type: Number,
    range: { min: 0, max: 100, step: 5 },
    default: 50,
  });
  game.settings.register(MODULE_ID, SETTING_DOWNED, {
    name: "PF1CS.Settings.SoftCoverDowned.Name",
    hint: "PF1CS.Settings.SoftCoverDowned.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });
  game.settings.register(MODULE_ID, SETTING_DOWNED_SIZES, {
    name: "PF1CS.Settings.SoftCoverDownedSizes.Name",
    hint: "PF1CS.Settings.SoftCoverDownedSizes.Hint",
    scope: "world",
    config: true,
    type: Number,
    range: { min: 0, max: 8, step: 1 },
    default: 1,
  });
  game.settings.register(MODULE_ID, SETTING_BODY, {
    name: "PF1CS.Settings.SoftCoverBody.Name",
    hint: "PF1CS.Settings.SoftCoverBody.Hint",
    scope: "world",
    config: true,
    type: Number,
    range: { min: 20, max: 100, step: 5 },
    default: Math.round(SOFT_BODY * 100),
  });
  Hooks.on("renderWallConfig", (app, html) => {
    try {
      onRenderWallConfig(app, html);
    } catch (err) {
      console.error(`${MODULE_ID} | cover: could not add the Line of Effect field`, err);
    }
  });
});

/** Console and API surface (`api.cover`). */
export const coverApi = { assess, explain, clearExplain, registerExclusion, excludedBetween, GRADES };
