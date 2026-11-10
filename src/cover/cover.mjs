// Cover between two tokens: `assess`, the `explain` overlay, settings, and the Wall Config field
// (DESIGN.md § 3, § 6).

import { MODULE_ID } from "../const.mjs";
import { concealmentAgainst } from "../concealment/concealment.mjs";
import { GRADES, adjacent, assessCover } from "./geometry.mjs";
import { LOE_CHOICES, LOE_FLAG, bodyOf, creaturesNear, wallsBetween } from "./scene.mjs";

const SETTING_PARTIAL = "partialCover";
const SETTING_DOWNED = "softCoverDowned";
const SETTING_DOWNED_SIZES = "softCoverDownedSizes";
/** Sample columns per square side for exposure (§ 3.4). */
const COLUMNS = 4;

const tokenOf = (t) => t?.object ?? t ?? null;
const setting = (key) => game.settings.get(MODULE_ID, key);

/* -------------------------------------------- */
/*  assess                                      */
/* -------------------------------------------- */

/**
 * Cover (and, for now, concealment as `concealmentAgainst` sees it) of `to` against `from`.
 * @param {Token|TokenDocument} from  the attacker or viewer
 * @param {Token|TokenDocument} to    the target
 * @param {{mode?: "auto"|"melee"|"ranged"|"reach"}} [options]  "auto": melee rules when adjacent,
 *   ranged otherwise. "melee" against a target that isn't adjacent becomes "reach" (C3).
 * @returns {object|null}
 */
export function assess(from, to, { mode = "auto" } = {}) {
  const attacker = bodyOf(from);
  const target = bodyOf(to);
  if (!attacker || !target || attacker.id === target.id) return null;
  const pxPerFt = canvas.dimensions.distancePixels;
  const isAdjacent = adjacent(attacker, target, { pxPerFt }, canvas.dimensions.distance);
  let rules = mode;
  if (mode === "auto") rules = isAdjacent ? "melee" : "ranged";
  else if (mode === "melee" && !isAdjacent) rules = "reach";

  const world = {
    walls: wallsBetween(attacker, target),
    creatures: rules === "melee" ? [] : creaturesNear(attacker, target),
    pxPerFt,
    partialCover: setting(SETTING_PARTIAL),
    columns: COLUMNS,
    softCover: { downed: setting(SETTING_DOWNED), downedSizes: setting(SETTING_DOWNED_SIZES) },
  };
  const cover = assessCover(attacker, target, world, { mode: rules === "melee" ? "melee" : "ranged" });
  const found = concealmentAgainst(attacker.token.actor, [target.token], { attackerToken: attacker.token });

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
 * Draw the attacker's chosen aim point, the target square it picked, and the lines between them
 * (green clear, red wall, orange creature), and log the assessment. Returns the assessment.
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
  for (const line of cover.lines) {
    const color = line.blocked ? 0xff3333 : (line.soft ? 0xff9900 : 0x33dd55);
    overlay.lineStyle(2, color, 1).moveTo(line.from.x, line.from.y).lineTo(line.to.x, line.to.y);
  }
  if (cover.point) overlay.lineStyle(0).beginFill(0xffffff, 1).drawCircle(cover.point.x, cover.point.y, 6).endFill();
  canvas.interface.addChild(overlay);

  const name = (t) => tokenOf(t)?.name ?? "?";
  console.error(`${MODULE_ID} | cover: ${name(to)} against ${name(from)}: ${cover.grade}`
    + `${cover.soft ? " (soft)" : ""}, exposure ${Math.round(cover.exposure * 100)}%, line of effect ${cover.lineOfEffect},`
    + ` ${result.mode} rules; concealment ${result.concealment.grade}`, result);
  return result;
}

/* -------------------------------------------- */
/*  Wall Config                                 */
/* -------------------------------------------- */

function onRenderWallConfig(app, html) {
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root || root.querySelector(`[name="flags.${MODULE_ID}.${LOE_FLAG}"]`)) return;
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
  app.setPosition?.({ height: "auto" });
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, SETTING_PARTIAL, {
    name: "PF1CS.Settings.PartialCover.Name",
    hint: "PF1CS.Settings.PartialCover.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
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
  Hooks.on("renderWallConfig", (app, html) => {
    try {
      onRenderWallConfig(app, html);
    } catch (err) {
      console.error(`${MODULE_ID} | cover: could not add the Line of Effect field`, err);
    }
  });
});

/** Console and API surface (`api.cover`). */
export const coverApi = { assess, explain, clearExplain, GRADES };
