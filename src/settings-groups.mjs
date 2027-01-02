// Bins this module's tab of Configure Settings into collapsible groups, closed each time the window
// opens. Core renders the settings as one flat list; the rendered rows are moved, so every input stays
// in the form and keeps its name. A setting that depends on another is indented under it, and disabled
// while it has no effect. Core leaves disabled inputs out of the form data, so its value is kept.
//
// Core's search hides rows that don't match. Wrapped so a search opens each group with a match and
// hides the rest; clearing it restores the groups as they were.

import { MODULE_ID } from "./const.mjs";

/** Groups in display order, each with its settings in display order. Labels: `PF1CS.Settings.Groups.<id>`. */
export const GROUPS = Object.freeze({
  Sight: ["sightOverWalls", "umbraSeeHeight", "wallUmbras", "umbraFullDepth", "umbraWorker", "revealTiles"],
  Heights: ["tokenHeightAutomation", "defaultMediumHeight", "eyeHeightPercent", "autoTokenHeight",
    "tokenHeightMultiplier", "defaultTokenHeight", "defaultVaultPercent", "wallHeightLabels"],
  FloorsTiles: ["floorHeight", "stepOntoTiles", "tokenOverLowTiles", "tileHoverFade"],
  CoverConcealment: ["relativeIcons", "largeCreatureCorners", "partialCover", "partialThreshold", "coverThreshold", "improvedCover",
    "improvedThreshold", "concealmentThreshold"],
  SoftCover: ["softCoverBody", "softCoverDowned", "softCoverDownedSizes"],
});

/**
 * Setting -> the checkbox it depends on, listed right above it or its siblings. `when`: the parent's
 * value that gives it effect.
 */
export const PARENTS = Object.freeze({
  umbraSeeHeight: { key: "sightOverWalls", when: true },
  wallUmbras: { key: "sightOverWalls", when: true },
  umbraFullDepth: { key: "wallUmbras", when: true },
  umbraWorker: { key: "wallUmbras", when: true },
  revealTiles: { key: "sightOverWalls", when: true },
  defaultMediumHeight: { key: "tokenHeightAutomation", when: true },
  eyeHeightPercent: { key: "tokenHeightAutomation", when: true },
  tokenHeightMultiplier: { key: "autoTokenHeight", when: true },
  defaultTokenHeight: { key: "autoTokenHeight", when: false },
  stepOntoTiles: { key: "floorHeight", when: true },
  improvedThreshold: { key: "improvedCover", when: true },
  softCoverDownedSizes: { key: "softCoverDowned", when: true },
});

/** At or below this many settings (a player's own), the list stays flat. */
const FLAT_LIMIT = 4;
const GROUP_CLASS = "pf1cs-settings-group";
const TARGET = "foundry.applications.settings.SettingsConfig.prototype._onSearchFilter";

/** app -> ids of the groups open in it. */
const openGroups = new WeakMap();

function openSet(app) {
  if (!openGroups.has(app)) openGroups.set(app, new Set());
  return openGroups.get(app);
}

function buildGroup(app, id, rows) {
  const group = document.createElement("details");
  group.className = GROUP_CLASS;
  group.dataset.group = id;
  group.open = openSet(app).has(id);
  const summary = document.createElement("summary");
  summary.textContent = game.i18n.localize(`PF1CS.Settings.Groups.${id}`);
  // Runs before the browser toggles. A toggle during a search is not remembered.
  summary.addEventListener("click", () => {
    if (app.element?.querySelector("input[type=search]")?.value) return;
    if (group.open) openSet(app).delete(id);
    else openSet(app).add(id);
  });
  group.append(summary, ...rows);
  return group;
}

const controlOf = (row, key) => row?.querySelector(`[name="${MODULE_ID}.${key}"]`);

/** Indent each dependent row by its depth, and keep it disabled while its parents leave it no effect. */
function nestRows(rows) {
  // A player's list has no world settings; their stored values stand in.
  const valueOf = (key) => controlOf(rows.get(key), key)?.checked ?? game.settings.get(MODULE_ID, key);
  const usable = (key) => {
    const parent = PARENTS[key];
    return !parent || ((valueOf(parent.key) === parent.when) && usable(parent.key));
  };
  const refresh = () => {
    for (const [key, row] of rows) {
      if (!PARENTS[key]) continue;
      const off = !usable(key);
      controlOf(row, key).disabled = off;
      row.classList.toggle("pf1cs-setting-off", off);
    }
  };
  for (const [key, row] of rows) {
    let depth = 0;
    for (let parent = PARENTS[key]?.key; rows.has(parent); parent = PARENTS[parent]?.key) depth++;
    if (depth) {
      row.classList.add("pf1cs-setting-sub");
      row.style.setProperty("--pf1cs-depth", depth);
    }
  }
  // On each parent itself: core's Reset Defaults sends a change event that doesn't bubble.
  for (const key of new Set(Object.values(PARENTS).map((parent) => parent.key))) {
    controlOf(rows.get(key), key)?.addEventListener("change", refresh);
  }
  refresh();
}

function onRender(app, element) {
  const tab = element.querySelector(`[data-category="${MODULE_ID}"]`);
  if (!tab || tab.querySelector(`:scope > .${GROUP_CLASS}`)) return;
  const rows = new Map();
  for (const row of tab.querySelectorAll(":scope > .form-group")) {
    const name = row.querySelector(`[name^="${MODULE_ID}."]`)?.getAttribute("name");
    if (name) rows.set(name.slice(MODULE_ID.length + 1), row);
  }
  nestRows(rows);
  if (rows.size <= FLAT_LIMIT) return;
  const groups = Object.entries(GROUPS)
    .map(([id, keys]) => [id, keys.map((key) => rows.get(key)).filter(Boolean)])
    .filter(([, members]) => members.length)
    .map(([id, members]) => buildGroup(app, id, members));
  // A setting in no group stays below them, in view.
  tab.prepend(...groups);
}

function searchWrapper(wrapped, event, query, rgx, html, ...args) {
  const result = wrapped(event, query, rgx, html, ...args);
  for (const group of html?.querySelectorAll(`.${GROUP_CLASS}`) ?? []) {
    const matches = !!group.querySelector(":scope > .form-group:not([hidden])");
    group.hidden = !!query && !matches;
    group.open = query ? matches : openSet(this).has(group.dataset.group);
  }
  return result;
}

Hooks.on("renderSettingsConfig", (app, element) => {
  try {
    onRender(app, element);
  } catch (err) {
    console.error(`${MODULE_ID} | settings: could not group the list`, err);
  }
});
Hooks.on("closeSettingsConfig", (app) => openGroups.delete(app));
Hooks.once("setup", () => {
  if (game.modules.get("lib-wrapper")?.active) libWrapper.register(MODULE_ID, TARGET, searchWrapper, "WRAPPER");
});
