// Height engine: what the wall-height module does at run time, for when it is not active
// (DESIGN.md § 10.5). It reads and writes wall-height's own flags, so either module can be the one
// turned on, with no data change between them.
//
// What it does, all only while wall-height is inactive:
//   - Filters every sight, light, sound and movement sweep by wall height: a wall stops a sweep only
//     if the source's height span lies within the wall's bottom and top.
//   - Gives token vision and light sources the token's eye elevation.
//   - Adds the config fields: wall top and bottom, light and sound range top, the scene switch.
//     (Token Height sits with Vault Height in vault-height.mjs.)
//   - Draws each wall's "top / bottom" label on the Walls layer.
//   - Refreshes perception when a height changes.
//   - Defines `Token#losHeight` for other modules that read it.
//
// Not carried over from wall-height: its "advanced lighting" switch (every light and sound here uses
// its own elevation and range top, as wall-height does with that switch on, which it is in both live
// worlds), and its per-viewer hiding of darkness regions and door icons by eye height.

import { MODULE_ID } from "../const.mjs";
import {
  WALL_HEIGHT_ID, SETTING_KEYS, SETTING_DEFAULTS, wallHeightActive, sceneHeightsOn, wallBounds, eyeOf, stepTopOf,
  invalidateHeightSettings,
} from "./heights.mjs";

const LABEL_NAME = `${MODULE_ID}-wall-height`;

/** Each sweep's height span, from its initialize call. */
const spans = new WeakMap();

let refreshPerception = () => {};

/* -------------------------------------------- */
/*  Settings                                    */
/* -------------------------------------------- */

function registerSettings() {
  const config = !wallHeightActive();
  const onChange = () => {
    invalidateHeightSettings();
    if (wallHeightActive()) return;
    refreshPerception();
    redrawLabels();
  };
  game.settings.register(MODULE_ID, "autoTokenHeight", {
    name: "Automatic Token Height",
    hint: "A token without its own Token Height sees from a height set by its size: multiplier × grid distance × size in squares × texture scale. Off: the default Token Height below. Used while wall-height is not active.",
    scope: "world", config, type: Boolean, default: SETTING_DEFAULTS.autoTokenHeight, onChange,
  });
  game.settings.register(MODULE_ID, "defaultTokenHeight", {
    name: "Default Token Height",
    hint: "How far above its feet a token without its own Token Height sees from, in scene units, while automatic height is off.",
    scope: "world", config, type: Number, default: SETTING_DEFAULTS.defaultTokenHeight, onChange,
  });
  game.settings.register(MODULE_ID, "tokenHeightMultiplier", {
    name: "Token Height Multiplier",
    hint: "Automatic height per square of token size, as a fraction of the grid distance.",
    scope: "world", config, type: Number, default: SETTING_DEFAULTS.tokenHeightMultiplier,
    range: { min: 0.1, max: 2, step: 0.01 }, onChange,
  });
  game.settings.register(MODULE_ID, "wallHeightLabels", {
    name: "Wall Height Labels",
    hint: "On the Walls layer, show each wall's top / bottom where it has either.",
    scope: "world", config, type: Boolean, default: SETTING_DEFAULTS.wallHeightLabels, onChange,
  });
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
 * Keep our settings equal to wall-height's. While it is active, copy its current values; once it is
 * not, copy its stored values into any of ours never set. Either way, turning wall-height off changes
 * no token's eye height.
 */
async function syncSettings() {
  if (!game.user.isGM) return;
  const storage = game.settings.storage.get("world");
  for (const [ours, theirs] of Object.entries(SETTING_KEYS)) {
    let value;
    if (wallHeightActive()) {
      value = game.settings.get(WALL_HEIGHT_ID, theirs);
    } else {
      if (storage.getSetting?.(`${MODULE_ID}.${ours}`)) continue;
      const stored = storage.getSetting?.(`${WALL_HEIGHT_ID}.${theirs}`);
      if (!stored) continue;
      value = parse(stored.value);
    }
    value = (typeof SETTING_DEFAULTS[ours] === "boolean") ? !!value : Number(value);
    if (Number.isNaN(value) || (game.settings.get(MODULE_ID, ours) === value)) continue;
    await game.settings.set(MODULE_ID, ours, value);
  }
}

/* -------------------------------------------- */
/*  Sweeps                                      */
/* -------------------------------------------- */

/**
 * The height span a sweep tests walls against, or null for none (every wall counts, as in core).
 * Tokens see and light from their eye, and move from their feet to their vault top; lights and sounds
 * span their elevation to their range top. A caller may set `b` and `t` on the origin or config.
 */
function spanFor(origin, config) {
  const b = origin?.b ?? config?.b;
  const t = origin?.t ?? config?.t;
  if ((b !== undefined) || (t !== undefined)) return { bottom: b ?? -Infinity, top: t ?? Infinity };
  const object = config?.source?.object ?? origin?.object;
  const { Token, AmbientLight, AmbientSound } = foundry.canvas.placeables;
  if (object instanceof Token) {
    if (config?.type === "move") return { bottom: object.document.elevation, top: stepTopOf(object) };
    const eye = eyeOf(object);
    return { bottom: eye, top: eye };
  }
  if ((object instanceof AmbientLight) || (object instanceof AmbientSound)) {
    const doc = object.document;
    return { bottom: doc.elevation ?? -Infinity, top: doc.flags?.levels?.rangeTop ?? doc.elevation ?? Infinity };
  }
  return null;
}

function initializeSweep(wrapped, origin, config, ...args) {
  const span = sceneHeightsOn(canvas.scene) ? spanFor(origin, config) : null;
  if (span) spans.set(this, span);
  else spans.delete(this);
  return wrapped(origin, config, ...args);
}

function testEdgeInclusion(wrapped, edge, edgeTypes) {
  const result = wrapped(edge, edgeTypes);
  if (!result) return result;
  const span = spans.get(this);
  if (!span) return result;
  const owner = edge.object;
  // Most walls have no heights: skip them without building bounds.
  if (!owner?.document?.flags?.[WALL_HEIGHT_ID]) return result;
  const { bottom, top } = wallBounds(owner);
  return (span.bottom >= bottom) && (span.top <= top);
}

/** A token's vision and light come from its eye. */
function eyeSourceData(wrapped, ...args) {
  const data = wrapped(...args);
  const eye = eyeOf(this);
  if (Number.isFinite(eye)) data.elevation = eye;
  return data;
}

/* -------------------------------------------- */
/*  Wall labels                                 */
/* -------------------------------------------- */

const labelText = (n, unbounded) => (Number.isFinite(n) ? String(n) : unbounded);

function drawLabel(wall) {
  const line = wall?.line;
  if (!line || line.destroyed) return;
  const old = line.children.find((c) => c.name === LABEL_NAME);
  const { bottom, top } = wallBounds(wall);
  const show = game.settings.get(MODULE_ID, "wallHeightLabels") && sceneHeightsOn(wall.document.parent)
    && (Number.isFinite(bottom) || Number.isFinite(top));
  if (!show) {
    if (old) {
      line.removeChild(old);
      old.destroy();
    }
    return;
  }
  const style = CONFIG.canvasTextStyle.clone();
  style.fontSize /= 1.5;
  style.fill = wall._getWallColor();
  const text = old ?? line.addChild(new foundry.canvas.containers.PreciseText("", style));
  text.name = LABEL_NAME;
  text.style = style;
  text.text = `${labelText(top, "Inf")} / ${labelText(bottom, "-Inf")}`;
  text.eventMode = "none";
  text.anchor.set(0.5, 0.5);
  text.position.set(wall.center.x, wall.center.y);
  const [x0, y0, x1, y1] = wall.document.c;
  text.angle = (((Math.atan2(y1 - y0, x1 - x0) * (180 / Math.PI)) + 90) % 180) - 90;
}

function redrawLabels() {
  if (!canvas?.ready) return;
  for (const wall of canvas.walls?.placeables ?? []) drawLabel(wall);
}

/* -------------------------------------------- */
/*  Config fields                               */
/* -------------------------------------------- */

const rootOf = (html) => html?.[0] ?? html;
const valueOf = (n) => (Number.isFinite(n) ? n : "");
const unitsOf = (scene) => (scene?.grid?.units ?? game.system?.grid?.units) || "units";

function onRenderWallConfig(app, html) {
  const root = rootOf(html);
  if (!sceneHeightsOn(app.document.parent) || root.querySelector(`[name="flags.${WALL_HEIGHT_ID}.top"]`)) return;
  const anchor = root.querySelector('[name="door"]')?.closest("fieldset");
  if (!anchor) return;
  const { bottom, top } = wallBounds(app.document);
  anchor.insertAdjacentHTML("afterend", `<fieldset>
    <legend>Wall Height</legend>
    <div class="form-group">
      <label>Top</label>
      <input name="flags.${WALL_HEIGHT_ID}.top" type="number" step="any" value="${valueOf(top)}" placeholder="Infinity">
    </div>
    <div class="form-group">
      <label>Bottom</label>
      <input name="flags.${WALL_HEIGHT_ID}.bottom" type="number" step="any" value="${valueOf(bottom)}" placeholder="-Infinity">
    </div>
  </fieldset>`);
  app.setPosition?.({ height: "auto" });
}

/** Range top for lights and sounds. The Levels module adds its own. */
function rangeTopField(anchorSelector) {
  return (app, html) => {
    if (game.modules.get("levels")?.active) return;
    const root = rootOf(html);
    if (!sceneHeightsOn(app.document.parent) || root.querySelector('[name="flags.levels.rangeTop"]')) return;
    const anchor = root.querySelector(anchorSelector)?.closest(".form-group");
    if (!anchor) return;
    const top = Number(app.document.flags?.levels?.rangeTop);
    anchor.insertAdjacentHTML("afterend", `<div class="form-group slim">
      <label>Range Top <span class="units">(${unitsOf(app.document.parent)})</span></label>
      <div class="form-fields">
        <input name="flags.levels.rangeTop" type="number" step="any" value="${valueOf(top)}" placeholder="Infinity">
      </div>
      <p class="hint">Highest elevation this reaches, for wall heights. Blank: its own elevation.</p>
    </div>`);
    app.setPosition?.({ height: "auto" });
  };
}

function onRenderSceneConfig(app, html) {
  const root = rootOf(html);
  if (root.querySelector(`[name="flags.${WALL_HEIGHT_ID}.advancedVision"]`)) return;
  const anchor = root.querySelector('[name="environment.globalLight.enabled"]')?.closest("fieldset");
  if (!anchor) return;
  const checked = sceneHeightsOn(app.document) ? "checked" : "";
  anchor.insertAdjacentHTML("afterend", `<fieldset>
    <legend>Wall Height</legend>
    <div class="form-group">
      <label>Wall and token heights</label>
      <input name="flags.${WALL_HEIGHT_ID}.advancedVision" type="checkbox" ${checked}>
      <p class="hint">Off: every wall blocks at full height in this scene.</p>
    </div>
  </fieldset>`);
  app.setPosition?.({ height: "auto" });
}

/* -------------------------------------------- */
/*  Refreshes                                   */
/* -------------------------------------------- */

/** Whether an update touched a flag scope (set, or deleted with `-=`). */
const touchesScope = (changes, scope) => Object.keys(changes?.flags ?? {}).some((k) => (k === scope) || (k === `-=${scope}`));

function onUpdateWall(doc, changes) {
  if (!touchesScope(changes, WALL_HEIGHT_ID) || !doc.parent?.isView) return;
  refreshPerception();
  drawLabel(doc.object);
}

function onUpdateToken(doc, changes) {
  // Elevation and size already re-initialize the token's sources in core.
  if (!touchesScope(changes, WALL_HEIGHT_ID) && !("texture" in changes)) return;
  doc.object?.initializeSources?.();
}

function onUpdateSource(doc, changes) {
  if (touchesScope(changes, "levels") && doc.parent?.isView) refreshPerception();
}

function onUpdateScene(doc, changes) {
  if (!touchesScope(changes, WALL_HEIGHT_ID) || !doc.isView) return;
  refreshPerception();
  redrawLabels();
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

Hooks.once("init", () => {
  registerSettings();
  if (wallHeightActive()) return;
  if (!game.modules.get("lib-wrapper")?.active) {
    console.error(`${MODULE_ID} | heights: neither wall-height nor libWrapper is active; walls block at full height.`);
    return;
  }

  refreshPerception = foundry.utils.debounce(() => {
    if (!canvas?.ready) return;
    canvas.perception.update({
      initializeLightSources: true, initializeSounds: true, initializeVision: true,
      refreshLighting: true, refreshSounds: true, refreshVision: true, refreshOcclusion: true,
    });
  }, 16);

  // For other modules that read wall-height's property.
  const TokenClass = foundry.canvas.placeables.Token;
  if (!Object.getOwnPropertyDescriptor(TokenClass.prototype, "losHeight")) {
    Object.defineProperty(TokenClass.prototype, "losHeight", { get() { return eyeOf(this); }, configurable: true });
  }

  const sweep = "foundry.canvas.geometry.ClockwiseSweepPolygon.prototype";
  libWrapper.register(MODULE_ID, `${sweep}.initialize`, initializeSweep, "WRAPPER");
  libWrapper.register(MODULE_ID, `${sweep}._testEdgeInclusion`, testEdgeInclusion, "WRAPPER", { perf_mode: "FAST" });
  libWrapper.register(MODULE_ID, "foundry.canvas.placeables.Token.prototype._getVisionSourceData", eyeSourceData, "WRAPPER");
  libWrapper.register(MODULE_ID, "foundry.canvas.placeables.Token.prototype._getLightSourceData", eyeSourceData, "WRAPPER");

  // A door with a bottom draws at that height, above the floor it stands on.
  const doorBottom = (mesh) => Number(mesh.object?.document?.flags?.[WALL_HEIGHT_ID]?.bottom);
  libWrapper.register(MODULE_ID, "foundry.canvas.containers.DoorMesh.prototype.elevation", function (wrapped, ...args) {
    const bottom = doorBottom(this);
    return Number.isFinite(bottom) ? bottom + 0.001 : wrapped(...args);
  }, "MIXED", { perf_mode: "FAST" });
  libWrapper.register(MODULE_ID, "foundry.canvas.containers.DoorMesh.prototype.sort", function (wrapped, ...args) {
    return Number.isFinite(doorBottom(this)) ? Infinity : wrapped(...args);
  }, "MIXED", { perf_mode: "FAST" });

  Hooks.on("refreshWall", (wall) => drawLabel(wall));
  Hooks.on("activateWallsLayer", redrawLabels);
  Hooks.on("updateWall", onUpdateWall);
  Hooks.on("updateToken", onUpdateToken);
  Hooks.on("updateAmbientLight", onUpdateSource);
  Hooks.on("updateAmbientSound", onUpdateSource);
  Hooks.on("updateScene", onUpdateScene);
  Hooks.on("renderWallConfig", onRenderWallConfig);
  Hooks.on("renderAmbientLightConfig", rangeTopField('[name="x"]'));
  Hooks.on("renderAmbientSoundConfig", rangeTopField('[name="radius"]'));
  Hooks.on("renderSceneConfig", onRenderSceneConfig);
  console.log(`${MODULE_ID} | heights: wall-height is not active; this module provides wall and token heights.`);
});

Hooks.once("ready", () => {
  syncSettings().catch((err) => console.error(`${MODULE_ID} | heights: could not copy wall-height's settings.`, err));
});
