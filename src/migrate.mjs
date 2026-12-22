// Moving data stored by astora-mod into this module's scope (DESIGN.md § 10.1).
// Reads fall back to the legacy scope, so nothing breaks before this runs.

import { MODULE_ID, LEGACY_ID } from "./const.mjs";
import { LEGACY_BEHAVIOR_TYPE } from "./floor-height/floor-height.mjs";

const WORLD_KEYS = [
  "sightOverWalls", "revealTiles", "umbraFullDepth", "umbraSeeHeight", "wallUmbras",
  "floorHeight", "tileHoverFade", "tokenHeightAutomation", "defaultMediumHeight",
];
const CLIENT_KEYS = ["umbraWorker"];
const MIGRATED_SETTING = "legacySettingsMigrated";

const TILE_KEYS = ["solid", "revealMode", "occlusionLinkId", "occlusionLinkSource"];
/** v13's "Fade When Under", in either scope: core's Fade and Vision modes together on v14. */
const FADE_UNDER_KEY = "fadeWhenUnder";
const TOKEN_KEYS = ["vaultHeight"];
const ACTOR_KEYS = ["heightCalcHeight", "heightCalcSize", "heightCalcStature", "heightCalcProne"];
const EFFECT_KEYS = ["concealedVariant"];

const parse = (raw) => {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return raw;
  }
};

/* -------------------------------------------- */
/*  Settings: automatic, once                   */
/* -------------------------------------------- */

async function migrateWorldSettings() {
  if (!game.user.isGM || game.settings.get(MODULE_ID, MIGRATED_SETTING)) return;
  const storage = game.settings.storage.get("world");
  const copied = [];
  for (const key of WORLD_KEYS) {
    const legacy = storage.getSetting?.(`${LEGACY_ID}.${key}`);
    if (!legacy || storage.getSetting?.(`${MODULE_ID}.${key}`)) continue;
    await game.settings.set(MODULE_ID, key, parse(legacy.value));
    copied.push(key);
  }
  await game.settings.set(MODULE_ID, MIGRATED_SETTING, true);
  if (copied.length) console.error(`${MODULE_ID} | migrate: world settings copied from ${LEGACY_ID}:`, copied);
}

async function migrateClientSettings() {
  for (const key of CLIENT_KEYS) {
    const legacy = localStorage.getItem(`${LEGACY_ID}.${key}`);
    if ((legacy === null) || (localStorage.getItem(`${MODULE_ID}.${key}`) !== null)) continue;
    await game.settings.set(MODULE_ID, key, parse(legacy));
  }
}

/* -------------------------------------------- */
/*  Documents: console, dry run by default      */
/* -------------------------------------------- */

/** Flag updates copying legacy keys this module doesn't have yet; null if none. */
function copiedFlags(doc, keys) {
  const legacy = doc.flags?.[LEGACY_ID];
  if (!legacy) return null;
  const update = {};
  for (const key of keys) {
    if (!(key in legacy) || (doc.flags?.[MODULE_ID]?.[key] !== undefined)) continue;
    update[`flags.${MODULE_ID}.${key}`] = legacy[key];
  }
  return Object.keys(update).length ? update : null;
}

/**
 * A tile's "Fade When Under" as core modes: Fade added where Vision is set, the flag removed from both
 * scopes. Null if the tile has no such flag.
 */
function fadeUnderUpdate(tile) {
  const ours = tile.flags?.[MODULE_ID]?.[FADE_UNDER_KEY];
  const legacy = tile.flags?.[LEGACY_ID]?.[FADE_UNDER_KEY];
  if ((ours === undefined) && (legacy === undefined)) return null;
  const update = {};
  if (ours !== undefined) update[`flags.${MODULE_ID}.${FADE_UNDER_KEY}`] = _del;
  if (legacy !== undefined) update[`flags.${LEGACY_ID}.${FADE_UNDER_KEY}`] = _del;
  const M = CONST.OCCLUSION_MODES;
  const modes = tile.occlusion.modes;
  if ((ours ?? legacy) && modes.has(M.VISION) && !modes.has(M.FADE)) update["occlusion.modes"] = [...modes, M.FADE];
  return update;
}

/**
 * Copy tile, token, actor, and effect flags into this module's scope, replace legacy Floor Height
 * behaviors with this module's type, and turn "Fade When Under" into core's Fade + Vision modes.
 * Other legacy flags are left in place. GM only.
 * @param {object} [options]
 * @param {boolean} [options.dryRun=true]  Report only.
 */
export async function migrate({ dryRun = true } = {}) {
  if (!game.user.isGM) throw new Error(`${MODULE_ID} | migrate: GM only.`);
  const report = { dryRun, tiles: 0, fadeWhenUnder: 0, tokens: 0, prototypeTokens: 0, actors: 0, effects: 0, floorBehaviors: 0 };
  // Concealed variants on effects of world actors and of unlinked tokens.
  const effectActors = [...game.actors];

  for (const scene of game.scenes) {
    const tiles = scene.tiles.map((t) => {
      const fade = fadeUnderUpdate(t);
      if (fade) report.fadeWhenUnder++;
      return { _id: t.id, ...copiedFlags(t, TILE_KEYS), ...fade };
    }).filter((u) => Object.keys(u).length > 1);
    const tokens = scene.tokens.map((t) => ({ _id: t.id, ...copiedFlags(t, TOKEN_KEYS) })).filter((u) => Object.keys(u).length > 1);
    report.tiles += tiles.length;
    report.tokens += tokens.length;
    if (!dryRun && tiles.length) await scene.updateEmbeddedDocuments("Tile", tiles);
    if (!dryRun && tokens.length) await scene.updateEmbeddedDocuments("Token", tokens);
    for (const token of scene.tokens) if (!token.actorLink && token.actor) effectActors.push(token.actor);

    for (const region of scene.regions) {
      const legacy = region.behaviors.filter((b) => b.type === LEGACY_BEHAVIOR_TYPE);
      if (!legacy.length) continue;
      report.floorBehaviors += legacy.length;
      if (dryRun) continue;
      await region.createEmbeddedDocuments("RegionBehavior", legacy.map((b) => ({
        name: b.name, type: `${MODULE_ID}.floorHeight`, disabled: b.disabled, system: b.system.toObject(),
      })));
      await region.deleteEmbeddedDocuments("RegionBehavior", legacy.map((b) => b.id));
    }
  }

  for (const actor of game.actors) {
    const own = copiedFlags(actor, ACTOR_KEYS);
    const proto = copiedFlags(actor.prototypeToken, TOKEN_KEYS);
    if (own) report.actors++;
    if (proto) report.prototypeTokens++;
    if (dryRun || (!own && !proto)) continue;
    const update = { ...own };
    for (const [path, value] of Object.entries(proto ?? {})) update[`prototypeToken.${path}`] = value;
    await actor.update(update);
  }

  for (const actor of effectActors) {
    const updates = actor.effects.map((e) => ({ _id: e.id, ...copiedFlags(e, EFFECT_KEYS) })).filter((u) => Object.keys(u).length > 1);
    report.effects += updates.length;
    if (!dryRun && updates.length) await actor.updateEmbeddedDocuments("ActiveEffect", updates);
  }

  console.error(`${MODULE_ID} | migrate:`, report);
  return report;
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, MIGRATED_SETTING, {
    scope: "world",
    config: false,
    type: Boolean,
    default: false,
  });
});

Hooks.once("ready", async () => {
  try {
    await migrateWorldSettings();
    await migrateClientSettings();
  } catch (err) {
    console.error(`${MODULE_ID} | migrate: copying settings from ${LEGACY_ID} failed`, err);
  }
});
