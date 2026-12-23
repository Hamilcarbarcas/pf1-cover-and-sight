// Brings Wall Height's data from Foundry v13 into this module's own flags and settings, and v13's Fade
// When Under into core's occlusion modes. Nothing outside this file reads Wall Height's data.
//
//   from (Wall Height)                  to (flags.pf1-cover-and-sight)   on
//   flags.wall-height.top, .bottom      wallTop, wallBottom              walls
//   flags.wall-height.tokenHeight       tokenHeight                      tokens, prototype tokens
//   flags.wall-height.advancedVision    heights                          scenes
//   flags.levels.rangeTop               rangeTop                         lights, sounds
//
// The world is converted once, by the active GM, on the first load. Anything created later with the old
// flags (compendium scenes and actors, presets, attached walls) is converted as it is created. A value
// of this module's always wins, blank ones are skipped, and the old flags are left in place.

import { MODULE_ID, flagOf } from "./const.mjs";
import { SETTING_DEFAULTS } from "./heights/heights.mjs";

const WALL_HEIGHT_ID = "wall-height";
const DONE_KEY = "wallHeightImported";
const FADE_UNDER_KEY = "fadeWhenUnder";

/** This module's height settings, and Wall Height's stored key for each. */
const SETTING_KEYS = {
  autoTokenHeight: "autoLOSHeight",
  defaultTokenHeight: "defaultLosHeight",
  tokenHeightMultiplier: "losHeightMulti",
  wallHeightLabels: "enableWallText",
};

/* -------------------------------------------- */
/*  What each document converts to              */
/* -------------------------------------------- */

const isSet = (value) => (value !== null) && (value !== undefined) && (value !== "") && Number.isFinite(Number(value));

/** Old numeric values as this module's flags: `[old value, our key]` pairs. Null when there is nothing to copy. */
function numbers(doc, pairs) {
  const flags = {};
  for (const [value, key] of pairs) {
    if (isSet(value) && (flagOf(doc, key) === undefined)) flags[key] = Number(value);
  }
  return Object.keys(flags).length ? flags : null;
}

const wallFlags = (doc) => {
  const old = doc.flags?.[WALL_HEIGHT_ID];
  return old ? numbers(doc, [[old.top, "wallTop"], [old.bottom, "wallBottom"]]) : null;
};

/** 0 meant "use the default", as an unset height does. */
const tokenFlags = (doc) => numbers(doc, [[doc.flags?.[WALL_HEIGHT_ID]?.tokenHeight || null, "tokenHeight"]]);

const rangeFlags = (doc) => numbers(doc, [[doc.flags?.levels?.rangeTop, "rangeTop"]]);

/** Heights are on unless a scene turns them off, so only "off" is copied. */
const sceneFlags = (doc) =>
  (((doc.flags?.[WALL_HEIGHT_ID]?.advancedVision === false) && (flagOf(doc, "heights") === undefined)) ? { heights: false } : null);

/** What a scene holds that can carry old heights: document name, collection, converter. */
const EMBEDDED = [
  ["Wall", "walls", wallFlags],
  ["Token", "tokens", tokenFlags],
  ["AmbientLight", "lights", rangeFlags],
  ["AmbientSound", "sounds", rangeFlags],
];

const asUpdate = (flags) => ({ flags: { [MODULE_ID]: flags } });

/** A tile's Fade When Under as core modes: Fade added where Vision is set, the flag removed. */
function fadeUnderUpdate(tile) {
  const value = flagOf(tile, FADE_UNDER_KEY);
  if (value === undefined) return null;
  const update = { [`flags.${MODULE_ID}.${FADE_UNDER_KEY}`]: _del };
  const M = CONST.OCCLUSION_MODES;
  const modes = tile.occlusion.modes;
  if (value && modes.has(M.VISION) && !modes.has(M.FADE)) update["occlusion.modes"] = [...modes, M.FADE];
  return update;
}

/* -------------------------------------------- */
/*  On creation                                 */
/* -------------------------------------------- */

const convertNew = (converter) => (doc) => {
  const flags = converter(doc);
  if (flags) doc.updateSource(asUpdate(flags));
};

function onPreCreateScene(scene) {
  convertNew(sceneFlags)(scene);
  for (const [, collection, converter] of EMBEDDED) scene[collection].forEach(convertNew(converter));
}

function onPreCreateActor(actor) {
  const flags = tokenFlags(actor.prototypeToken);
  if (flags) actor.updateSource({ prototypeToken: asUpdate(flags) });
}

/* -------------------------------------------- */
/*  The world                                   */
/* -------------------------------------------- */

async function migrateScene(scene, report, dryRun) {
  const own = sceneFlags(scene);
  if (own) {
    report.scenes++;
    if (!dryRun) await scene.update(asUpdate(own));
  }
  const jobs = EMBEDDED.map(([name, collection, converter]) => [name, collection, (doc) => {
    const flags = converter(doc);
    return flags && asUpdate(flags);
  }]);
  jobs.push(["Tile", "tiles", fadeUnderUpdate]);
  for (const [name, collection, toUpdate] of jobs) {
    const updates = [];
    for (const doc of scene[collection]) {
      const update = toUpdate(doc);
      if (update) updates.push({ _id: doc.id, ...update });
    }
    report[collection] += updates.length;
    if (!dryRun && updates.length) await scene.updateEmbeddedDocuments(name, updates);
  }
}

/**
 * Convert the world's Wall Height data and Fade When Under tiles. GM only; a second run finds nothing.
 * @param {object} [options]
 * @param {boolean} [options.dryRun=true]  Report only.
 * @returns {Promise<object>}  How many documents of each kind convert, and the names of any that failed.
 */
export async function migrate({ dryRun = true } = {}) {
  if (!game.user.isGM) throw new Error(`${MODULE_ID} | migrate: GM only.`);
  const report = { dryRun, scenes: 0, walls: 0, tokens: 0, lights: 0, sounds: 0, tiles: 0, actors: 0, failed: [] };
  for (const scene of game.scenes) {
    try {
      await migrateScene(scene, report, dryRun);
    } catch (err) {
      report.failed.push(scene.name);
      console.error(`${MODULE_ID} | migrate: scene "${scene.name}" failed.`, err);
    }
  }
  const actors = [];
  for (const actor of game.actors) {
    const flags = tokenFlags(actor.prototypeToken);
    if (flags) actors.push({ _id: actor.id, prototypeToken: asUpdate(flags) });
  }
  report.actors = actors.length;
  if (!dryRun && actors.length) {
    try {
      await Actor.implementation.updateDocuments(actors);
    } catch (err) {
      report.failed.push(game.i18n.localize("DOCUMENT.Actors"));
      console.error(`${MODULE_ID} | migrate: actors failed.`, err);
    }
  }
  console.log(`${MODULE_ID} | migrate:`, report);
  return report;
}

const parse = (raw) => {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return raw;
  }
};

/**
 * Copy Wall Height's stored world settings into any of this module's never set. They are no longer
 * registered, but their stored values remain. Without the copy, every token with no height of its own
 * would change eye level wherever they were changed.
 */
async function copySettings() {
  const storage = game.settings.storage.get("world");
  for (const [ours, theirs] of Object.entries(SETTING_KEYS)) {
    if (storage.getSetting(`${MODULE_ID}.${ours}`)) continue;
    const stored = storage.getSetting(`${WALL_HEIGHT_ID}.${theirs}`);
    if (!stored) continue;
    const raw = parse(stored.value);
    const value = (typeof SETTING_DEFAULTS[ours] === "boolean") ? !!raw : Number(raw);
    if (Number.isNaN(value)) continue;
    await game.settings.set(MODULE_ID, ours, value);
  }
}

/** The one-time import. It is tried again on the next load until nothing fails. */
async function importOnce() {
  if (!game.users.activeGM?.isSelf || game.settings.get(MODULE_ID, DONE_KEY)) return;
  await copySettings();
  const report = await migrate({ dryRun: false });
  if (report.failed.length) {
    ui.notifications.error(game.i18n.format("PF1CS.Import.Failed", { names: report.failed.join(", ") }), { permanent: true });
    return;
  }
  await game.settings.set(MODULE_ID, DONE_KEY, true);
  const { scenes, walls, tokens, lights, sounds, tiles, actors } = report;
  if (scenes + walls + tokens + lights + sounds + tiles + actors) {
    ui.notifications.info("PF1CS.Import.Done", { localize: true });
  }
}

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, DONE_KEY, { scope: "world", config: false, type: Boolean, default: false });
  Hooks.on("preCreateScene", onPreCreateScene);
  Hooks.on("preCreateActor", onPreCreateActor);
  for (const [name, , converter] of EMBEDDED) Hooks.on(`preCreate${name}`, convertNew(converter));
});

Hooks.once("ready", () => {
  importOnce().catch((err) => console.error(`${MODULE_ID} | migrate: the import from Wall Height failed.`, err));
});
