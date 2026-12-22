// One-time conversion of v13 data that v14 core now covers natively.

import { MODULE_ID } from "./const.mjs";

/** v13's "Fade When Under": core's Fade and Vision modes together on v14. */
const FADE_UNDER_KEY = "fadeWhenUnder";

/** A tile's "Fade When Under" as core modes: Fade added where Vision is set, the flag removed. Null if unset. */
function fadeUnderUpdate(tile) {
  const value = tile.flags?.[MODULE_ID]?.[FADE_UNDER_KEY];
  if (value === undefined) return null;
  const update = { [`flags.${MODULE_ID}.${FADE_UNDER_KEY}`]: _del };
  const M = CONST.OCCLUSION_MODES;
  const modes = tile.occlusion.modes;
  if (value && modes.has(M.VISION) && !modes.has(M.FADE)) update["occlusion.modes"] = [...modes, M.FADE];
  return update;
}

/**
 * Turn every tile's "Fade When Under" into core's Fade + Vision modes. GM only.
 * @param {object} [options]
 * @param {boolean} [options.dryRun=true]  Report only.
 */
export async function migrate({ dryRun = true } = {}) {
  if (!game.user.isGM) throw new Error(`${MODULE_ID} | migrate: GM only.`);
  const report = { dryRun, fadeWhenUnder: 0 };
  for (const scene of game.scenes) {
    const tiles = scene.tiles.map((t) => {
      const update = fadeUnderUpdate(t);
      return update && { _id: t.id, ...update };
    }).filter(Boolean);
    report.fadeWhenUnder += tiles.length;
    if (!dryRun && tiles.length) await scene.updateEmbeddedDocuments("Tile", tiles);
  }
  console.error(`${MODULE_ID} | migrate:`, report);
  return report;
}
