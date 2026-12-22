// Sight over walls settings, cached: `isVisible` reads them for every token on every visibility
// refresh, and `game.settings.get` is a linear scan.

import { MODULE_ID } from "../const.mjs";

const asNumber = (value) => Number(value) || 0;
const asHeight = (value) => Math.max(0, Number(value) || 0);

/**
 * In Configure Settings order. `effects`: what a change refreshes, from `registerSettings`. Labels are
 * `PF1CS.Settings.<label>.Name` / `.Hint`.
 */
const SETTINGS = {
  sightOverWalls: { label: "SightOverWalls", scope: "world", type: Boolean, default: true, effects: ["umbras", "vision"] },
  // § 13.4: tile reveals, a world switch of their own (one switch per failure mode).
  revealTiles: { label: "RevealTiles", scope: "world", type: Boolean, default: true, effects: ["reveals"] },
  // § 14.5: the clearance (ft) at which an umbra is fogged like ground behind a full wall; 0 is flat.
  umbraFullDepth: { label: "UmbraFullDepth", scope: "world", type: Number, default: 6, read: asNumber, effects: ["umbras"] },
  // § 17: ground counts as seen when the sightline reaches this height (ft) above it.
  umbraSeeHeight: { label: "UmbraSeeHeight", scope: "world", type: Number, default: 0, read: asHeight, effects: ["umbras", "vision"] },
  // § 15: a client switch, since the choice only affects this client's frame rate.
  umbraWorker: { label: "UmbraWorker", scope: "client", type: Boolean, default: true, effects: [] },
  wallUmbras: { label: "WallUmbras", scope: "world", type: Boolean, default: true, effects: ["umbras", "vision"] },
};

const cache = {};

/** A setting's value; before the settings are ready, false or 0 and not cached. */
function read(key) {
  if (!(key in cache)) {
    const { type, read: convert } = SETTINGS[key];
    try {
      const value = game.settings.get(MODULE_ID, key);
      cache[key] = convert ? convert(value) : value;
    } catch (_) {
      return (type === Boolean) ? false : 0;
    }
  }
  return cache[key];
}

export const isEnabled = () => read("sightOverWalls");
export const revealsEnabled = () => read("revealTiles");
export const fullDepth = () => read("umbraFullDepth");
export const seeHeight = () => read("umbraSeeHeight");
export const workerEnabled = () => read("umbraWorker");
export const umbrasEnabled = () => read("wallUmbras");

/** Register every setting at init. `effects`: `{ umbras, reveals, vision }`, each a function. */
export function registerSettings(effects) {
  for (const [key, { label, scope, type, default: initial, read: convert, effects: refresh }] of Object.entries(SETTINGS)) {
    game.settings.register(MODULE_ID, key, {
      name: `PF1CS.Settings.${label}.Name`,
      hint: `PF1CS.Settings.${label}.Hint`,
      scope,
      config: true,
      type,
      default: initial,
      onChange: (value) => {
        cache[key] = convert ? convert(value) : value;
        for (const effect of refresh) effects[effect]?.();
      },
    });
  }
}
