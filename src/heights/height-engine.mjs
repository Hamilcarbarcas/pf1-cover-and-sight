// Height engine: wall and token heights on top of core v14 (DESIGN.md § 10.5). Core has Scene Levels
// but no numeric wall height, so this does at run time what the wall-height module did on v13. It
// reads wall-height's flag layout (heights.mjs), so v13 worlds carry over with no data change.
//
//   - Filters every sight, light, darkness, sound and movement sweep by wall height: a wall stops a
//     sweep only if the source's height span lies within the wall's bottom and top.
//   - Gives a token's vision and light their origin at its eye, and its visibility test points the
//     same height, so short-range senses measure eye to eye.
//   - Adds the config fields: wall top and bottom, light and sound range top, the scene switch.
//     (Token Height sits with Vault Height in vault-height.mjs.)
//   - Draws each wall's "top / bottom" label on the Walls layer.
//   - Refreshes perception when a height changes: core does not for a flags-only update.
//   - Raises a door's art to its bottom, so a door on a raised floor draws above that floor.
//
// Not carried over from wall-height: its "advanced lighting" switch (every light and sound here uses
// its own elevation and range top, as wall-height does with that switch on, which it is in both live
// worlds), and its per-viewer hiding of darkness regions and door icons by eye height.

import { MODULE_ID } from "../const.mjs";
import {
  WALL_HEIGHT_ID, SETTING_KEYS, SETTING_DEFAULTS, sceneHeightsOn, ownerOf, wallBounds, eyeHeight, stepTopOf,
  invalidateHeightSettings,
} from "./heights.mjs";

const LABEL_NAME = `${MODULE_ID}-wall-height`;

let refreshPerception = () => {};

/* -------------------------------------------- */
/*  Settings                                    */
/* -------------------------------------------- */

function registerSettings() {
  const onChange = () => {
    invalidateHeightSettings();
    refreshPerception();
    redrawLabels();
  };
  game.settings.register(MODULE_ID, "autoTokenHeight", {
    name: "Automatic Token Height",
    hint: "A token without its own Token Height sees from a height set by its size: multiplier × grid distance × size in squares × texture scale. Off: the default Token Height below.",
    scope: "world", config: true, type: Boolean, default: SETTING_DEFAULTS.autoTokenHeight, onChange,
  });
  game.settings.register(MODULE_ID, "defaultTokenHeight", {
    name: "Default Token Height",
    hint: "How far above its feet a token without its own Token Height sees from, in scene units, while automatic height is off.",
    scope: "world", config: true, type: Number, default: SETTING_DEFAULTS.defaultTokenHeight, onChange,
  });
  game.settings.register(MODULE_ID, "tokenHeightMultiplier", {
    name: "Token Height Multiplier",
    hint: "Automatic height per square of token size, as a fraction of the grid distance.",
    scope: "world", config: true, type: Number, default: SETTING_DEFAULTS.tokenHeightMultiplier,
    range: { min: 0.1, max: 2, step: 0.01 }, onChange,
  });
  game.settings.register(MODULE_ID, "wallHeightLabels", {
    name: "Wall Height Labels",
    hint: "On the Walls layer, show each wall's top / bottom where it has either.",
    scope: "world", config: true, type: Boolean, default: SETTING_DEFAULTS.wallHeightLabels, onChange,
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
 * Copy wall-height's stored world settings into any of ours never set, once. wall-height has no v14
 * version, so its settings are no longer registered, but their stored values remain. Without the copy,
 * every token with no height of its own would change eye level (both live worlds use non-default ones).
 */
async function copyWallHeightSettings() {
  if (!game.user.isGM) return;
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

/* -------------------------------------------- */
/*  Sweeps                                      */
/* -------------------------------------------- */

/** Each sweep's height span, worked out on its first edge test. Keyed by the polygon. */
const spans = new WeakMap();

/** Core's movement origin is mid-body; a token's feet are half its depth below it. */
function feetBelow(origin, doc) {
  const distance = (doc.parent?.grid ?? globalThis.canvas?.scene?.grid)?.distance ?? 5;
  return origin.elevation - (((doc.depth ?? 1) * distance) / 2);
}

/**
 * The height span a sweep tests walls against, or null for none (every wall counts, as in core).
 * A token sees and lights from its origin, which is its eye (eyeOrigin below), and moves from its feet
 * to its vault top; lights and sounds span their elevation to their range top. A caller may set `b`
 * and `t` on the origin or config.
 * @param {ClockwiseSweepPolygon} poly
 */
function spanFor(poly) {
  const { origin, config } = poly;
  const b = origin?.b ?? config?.b;
  const t = origin?.t ?? config?.t;
  if ((b !== undefined) || (t !== undefined)) return { bottom: b ?? -Infinity, top: t ?? Infinity };
  const object = config?.source?.object ?? origin?.object;
  const { Token, AmbientLight, AmbientSound } = foundry.canvas.placeables;
  if (object instanceof Token) {
    if (config.type === "move") {
      const feet = feetBelow(origin, object.document);
      return { bottom: feet, top: stepTopOf(object, feet) };
    }
    return { bottom: origin.elevation, top: origin.elevation };
  }
  if ((object instanceof AmbientLight) || (object instanceof AmbientSound)) {
    const doc = object.document;
    return { bottom: doc.elevation ?? -Infinity, top: doc.flags?.levels?.rangeTop ?? doc.elevation ?? Infinity };
  }
  return null;
}

/** A polygon's span, cached until it is initialized again (which gives it a new origin object). */
function spanOf(poly) {
  const cached = spans.get(poly);
  if (cached && (cached.origin === poly.origin)) return cached.span;
  const span = sceneHeightsOn(poly.scene) ? spanFor(poly) : null;
  spans.set(poly, { origin: poly.origin, span });
  return span;
}

function testEdgeInclusion(wrapped, edge, edgeTypes) {
  const result = wrapped(edge, edgeTypes);
  if (!result || (edge.type !== "wall")) return result;
  const owner = ownerOf(edge);
  // Most walls have no heights: skip them without building bounds.
  if (!owner?.flags?.[WALL_HEIGHT_ID]) return result;
  const span = spanOf(this);
  if (!span) return result;
  const { bottom, top } = wallBounds(owner);
  return (span.bottom >= bottom) && (span.top <= top);
}

/* -------------------------------------------- */
/*  Token eye                                   */
/* -------------------------------------------- */

/** The eye elevation for a position override (or the document's own position). */
const eyeFor = (doc, data) => (data.elevation ?? doc.elevation ?? 0) + eyeHeight(doc, data);

/** TokenDocument#getVisionOrigin and #getLightOrigin: same point, at the eye. */
function eyeOrigin(wrapped, data = {}) {
  const origin = wrapped(data);
  origin.elevation = eyeFor(this, data);
  return origin;
}

/** TokenDocument#getVisibilityTestPoints: a token is seen at its eye height, as it sees. */
function eyeTestPoints(wrapped, data = {}) {
  const points = wrapped(data);
  const elevation = eyeFor(this, data);
  for (const point of points) point.elevation = elevation;
  return points;
}

/* -------------------------------------------- */
/*  Doors                                       */
/* -------------------------------------------- */

/** A door with a bottom draws at that height, above the floor it stands on. */
function raiseDoor(mesh) {
  const bottom = Number(mesh.object?.document?.flags?.[WALL_HEIGHT_ID]?.bottom);
  if (!Number.isFinite(bottom) || !sceneHeightsOn(mesh.object.document.parent)) return;
  mesh._closedPosition.elevation = bottom + 0.001;
  mesh._closedPosition.sort = Infinity;
}

/**
 * Core adds each DoorMesh to the primary group before initializing it, so a `childAdded` listener can
 * subscribe to its `configure` event, emitted before the closed position is copied into its animation
 * state. The primary group lives as long as the canvas, so this subscribes once.
 */
function watchDoorMeshes() {
  const primary = canvas.primary;
  if (!primary || primary[LABEL_NAME]) return;
  primary[LABEL_NAME] = true;
  primary.on("childAdded", (child) => {
    if (child instanceof foundry.canvas.containers.DoorMesh) child.on("configure", raiseDoor);
  });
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

const valueOf = (n) => (Number.isFinite(n) ? n : "");
const unitsOf = (scene) => (scene?.grid?.units ?? game.system?.grid?.units) || "units";

function onRenderWallConfig(app, element) {
  if (!sceneHeightsOn(app.document.parent) || element.querySelector(`[name="flags.${WALL_HEIGHT_ID}.top"]`)) return;
  const anchor = element.querySelector('[name="door"]')?.closest("fieldset");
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
  app.setPosition({ height: "auto" });
}

/** Range top for lights and sounds, after their Elevation field. */
function onRenderRangeTop(app, element) {
  if (!sceneHeightsOn(app.document.parent) || element.querySelector('[name="flags.levels.rangeTop"]')) return;
  const anchor = element.querySelector('[name="elevation"]')?.closest(".form-group");
  if (!anchor) return;
  const top = Number(app.document.flags?.levels?.rangeTop);
  anchor.insertAdjacentHTML("afterend", `<div class="form-group slim">
    <label>Range Top <span class="units">(${unitsOf(app.document.parent)})</span></label>
    <div class="form-fields">
      <input name="flags.levels.rangeTop" type="number" step="any" value="${valueOf(top)}" placeholder="Infinity">
    </div>
    <p class="hint">Highest elevation this reaches, for wall heights. Blank: its own elevation.</p>
  </div>`);
  app.setPosition({ height: "auto" });
}

function onRenderSceneConfig(app, element) {
  if (element.querySelector(`[name="flags.${WALL_HEIGHT_ID}.advancedVision"]`)) return;
  const anchor = element.querySelector('[name="environment.globalLight.enabled"]')?.closest("fieldset");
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
}

/* -------------------------------------------- */
/*  Refreshes                                   */
/* -------------------------------------------- */

/** Whether an update touched a flag scope (set, or deleted with `-=`). */
const touchesScope = (changes, scope) => Object.keys(changes?.flags ?? {}).some((k) => (k === scope) || (k === `-=${scope}`));

/** Restricted regions are cut by walls; a wall's height decides which it cuts on each level. */
function updateRegionConstraints(scene) {
  for (const level of scene.levels ?? []) level.updateRegionShapeConstraints();
}

function onUpdateWall(doc, changes) {
  if (!touchesScope(changes, WALL_HEIGHT_ID) || !doc.parent?.isView) return;
  refreshPerception();
  updateRegionConstraints(doc.parent);
  const wall = doc.object;
  if (!wall) return;
  drawLabel(wall);
  // The door's art keeps its closed position until it is drawn again.
  if (wall.doorMeshes.size) wall.createDoorMeshes();
}

function onUpdateToken(doc, changes) {
  // Elevation, depth and size already re-initialize the token's sources in core.
  if (!touchesScope(changes, WALL_HEIGHT_ID) && !("texture" in changes)) return;
  doc.object?.initializeSources();
}

function onUpdateSource(doc, changes) {
  if (touchesScope(changes, "levels") && doc.parent?.isView) refreshPerception();
}

function onUpdateScene(doc, changes) {
  if (!touchesScope(changes, WALL_HEIGHT_ID) || !doc.isView) return;
  refreshPerception();
  updateRegionConstraints(doc);
  redrawLabels();
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

Hooks.once("init", () => {
  registerSettings();
  if (!game.modules.get("lib-wrapper")?.active) {
    console.error(`${MODULE_ID} | heights: libWrapper is not active; walls block at full height.`);
    return;
  }

  refreshPerception = foundry.utils.debounce(() => {
    if (!canvas?.ready) return;
    canvas.perception.update({
      initializeLighting: true, initializeSounds: true, initializeVision: true,
      refreshLighting: true, refreshSounds: true, refreshVision: true, refreshOcclusion: true,
    });
  }, 16);

  libWrapper.register(MODULE_ID, "foundry.canvas.geometry.ClockwiseSweepPolygon.prototype._testEdgeInclusion",
    testEdgeInclusion, "WRAPPER", { perf_mode: "FAST" });
  const token = "foundry.documents.TokenDocument.prototype";
  libWrapper.register(MODULE_ID, `${token}.getVisionOrigin`, eyeOrigin, "WRAPPER");
  libWrapper.register(MODULE_ID, `${token}.getLightOrigin`, eyeOrigin, "WRAPPER");
  libWrapper.register(MODULE_ID, `${token}.getVisibilityTestPoints`, eyeTestPoints, "WRAPPER");

  Hooks.on("canvasInit", watchDoorMeshes);
  Hooks.on("refreshWall", drawLabel);
  Hooks.on("activateWallsLayer", redrawLabels);
  Hooks.on("updateWall", onUpdateWall);
  Hooks.on("updateToken", onUpdateToken);
  Hooks.on("updateAmbientLight", onUpdateSource);
  Hooks.on("updateAmbientSound", onUpdateSource);
  Hooks.on("updateScene", onUpdateScene);
  Hooks.on("renderWallConfig", onRenderWallConfig);
  Hooks.on("renderAmbientLightConfig", onRenderRangeTop);
  Hooks.on("renderAmbientSoundConfig", onRenderRangeTop);
  Hooks.on("renderSceneConfig", onRenderSceneConfig);
});

Hooks.once("ready", () => {
  copyWallHeightSettings().catch((err) => console.error(`${MODULE_ID} | heights: could not copy wall-height's settings.`, err));
});
