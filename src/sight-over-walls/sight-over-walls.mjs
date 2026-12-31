// ===========================================================================
// Sight Over Walls: a 3D sightline past low walls.
//
// The height engine (heights/height-engine.mjs) flattens each observer's sweep to its eye height: a wall
// spanning the eye blocks outright, one that does not is ignored. A token raised past a wall's top sees
// over it, but an observer below that top never sees the raised token back. Tokens core hides get a
// second, center-only visibility pass in which a failed line-of-sight test is retried as one 3D ray
// (sightline.mjs); a token found that way is drawn above the fog with an outline.
//
// Wall umbras (§ 11, umbras.mjs), roofs (§ 12, roofs.mjs), reveals (§ 13.4, token-reveals.mjs), landing
// spots (§ 16, landing.mjs) and the console tools (diagnostics.mjs) have their own files. This one holds
// the visibility wrappers (§ 3) and registration. Door icons take the same point test (§ 12.17).
//
// See DESIGN-sight-over-walls.md. Section markers point into it.
// ===========================================================================

import { askedAbout } from "./over-walls.mjs";
import { sightCollision, surfaceCollision } from "./surfaces.mjs";
import { lineOfEffectOf } from "../cover/scene.mjs";
import { CHANGED_HOOK as FLOOR_CHANGED_HOOK } from "../floor-height/floor-height.mjs";
import { clearRevealShapes, warmRevealShapes } from "./reveals.mjs";
import { MODULE_ID, touchesFlag } from "../const.mjs";
import { eyeHeight, eyeOf, sceneHeightsOn } from "../heights/heights.mjs";
import { isEnabled, revealsEnabled, registerSettings } from "./settings.mjs";
import { lighting } from "./lighting.mjs";
import { traceToToken, sightlineClears, doorFeet } from "./sightline.mjs";
import {
  roofOver, coveredByRoof, onOcclusionUpdate, invalidateRoofs, onRefreshTile, provideUnexplored,
} from "./roofs.mjs";
import { bumpUmbras, bumpWalls, umbrasActive, umbraStats, umbraSetFor, umbrasPending, provideUmbras, inCarve } from "./umbras.mjs";
import { overHole } from "./holes.mjs";
import { provideUmbraDepth } from "./umbra-depth.mjs";
import { provideReveals, checkReveals, onRefreshToken, recheckTokenReveals, tokenSignatures } from "./token-reveals.mjs";

export { sightOverWallsApi } from "./diagnostics.mjs";
export { isRoof } from "./roofs.mjs";
export { sweepConfig } from "./sightline.mjs";

const LIGHTING_ID = "pf1-lighting";
const REVEAL_PROVIDER_ID = `${MODULE_ID}.tileReveals`;
const UNEXPLORED_PROVIDER_ID = `${MODULE_ID}.roofsFromAbove`;
const PROVIDER_ID = `${MODULE_ID}.wallUmbras`;

// Warm amber: distinct from PF1's blue blindsight and core's tremor and invisibility tints.
const OUTLINE_COLOR = [1, 0.8, 0.35, 1];

// The token under re-test during the second pass (§ 3). Outside it, the _testLOS
// wrapper only ever narrows core's answer (§ 11.4's first question).
let pending = null;

let outlineFilter = null;

function getOutlineFilter() {
  if (!outlineFilter) {
    outlineFilter = foundry.canvas.rendering.filters.OutlineOverlayFilter.create({
      outlineColor: OUTLINE_COLOR,
      knockout: false,
      wave: false,
    });
    outlineFilter.animated = false;
  }
  return outlineFilter;
}

/* -------------------------------------------- */
/*  Wrappers (§ 3)                              */
/* -------------------------------------------- */

/** § 10.25: what a visibility question from outside asks here, where it can be answered; else null. */
function questionAbout(target, point) {
  const mode = askedAbout(target, point);
  if (!mode || (canvas.level && (target.document.level !== canvas.level.id))) return null;
  // Over walls: only where the outline pass runs. Past cover: always, since cover walls drop out.
  return (mode === "pastCover") || (isEnabled() && sceneHeightsOn(canvas.scene)) ? mode : null;
}

function testLOS(wrapped, visionSource, mode, target, test) {
  const result = wrapped(visionSource, mode, target, test);
  const isDoor = target instanceof foundry.canvas.containers.DoorControl;
  if (!isDoor && !(target instanceof foundry.canvas.placeables.Token)) return result;
  const question = isDoor ? null : questionAbout(target, test.point);
  const second = (target === pending) || !!question;
  // Core's own pass, where core says no: never widened outside the second pass.
  if (!result && !second) return result;

  // Sight modes that walls constrain; others never consult the flat polygon.
  if (!this.walls || this.type !== foundry.canvas.perception.DetectionMode.DETECTION_TYPES.SIGHT) return result;
  if (visionSource.constructor.sourceType !== "sight" || visionSource.blinded?.darkness) return result;
  if (!this._testAngle(visionSource, mode, target, test)) return result;

  // § 11.4: a point in this observer's wall umbra stands on fogged ground, so it is not seen there.
  // § 12.5: nor is a point a roof hides; the roof is drawn over it, so this needs no carve.
  let inUmbra = false;
  let underRoof = false;
  try {
    if (umbrasActive()) {
      const set = umbraSetFor(visionSource);
      // A question's point carries its own feet; a creature over a pit isn't on the ground its edge hides.
      const feet = question ? test.point.elevation : (target.document?.elevation ?? 0);
      inUmbra = inCarve(set, test.point) && !overHole(set, test.point, feet);
    }
    if (isEnabled() && sceneHeightsOn(canvas.scene)) {
      underRoof = !!roofOver(visionSource, test.point, isDoor ? doorFeet(target) : target.document.elevation);
    }
  } catch (err) {
    // Fail open: core's answer stands.
    console.error(`${MODULE_ID} | sight-over-walls: wall umbra or roof test failed.`, err);
  }

  if (isDoor) {
    if (inUmbra || underRoof) umbraStats.doorRejected++;
    return result && !inUmbra && !underRoof;
  }
  if (!second) {
    if (inUmbra) umbraStats.rejected++;
    if (underRoof) umbraStats.underRoof++;
    return result && !inUmbra && !underRoof;
  }
  if (result && !inUmbra && !underRoof) return true;

  // The second pass: blocked by a tall wall, in a wall umbra, or under a roof. Can its top be seen?
  const eye = eyeOf(visionSource.object);
  // A question's point carries the feet there, which on a path may not be where the token stands now.
  const top = question ? test.point.elevation + eyeHeight(target) : eyeOf(target);
  if (!Number.isFinite(eye) || !Number.isFinite(top)) return false;

  const keep = (question === "pastCover")
    ? (c) => !c.edge || lineOfEffectOf(c.edge, visionSource.origin) === "none" : undefined;
  return sightlineClears(traceToToken(visionSource, target, test.point, eye, top, keep));
}

// Core's pass runs untouched. Only a token it hides gets the second pass, so
// any success there came through the sightline and earns the outline.
function isVisible(wrapped) {
  const visible = wrapped();
  if (visible || pending || !isEnabled()) return visible;
  if (this.document.hidden && !game.user.isGM) return visible;
  // Core's own "no": a config preview, a filtered-out token, one culled while vision is off.
  if ((this._preview?._previewType === "config") || this.isFilteredOut || !canvas.visibility.tokenVision) return visible;
  if (!sceneHeightsOn(canvas.scene)) return visible;
  // § CS-7: sightlines between levels are not modeled yet.
  if (canvas.level && (this.document.level !== canvas.level.id)) return visible;

  pending = this;
  let seen;
  try {
    const { x, y } = this.center;
    seen = canvas.visibility.testVisibility({ x, y, elevation: eyeOf(this) }, { tolerance: 0, object: this });
  } finally {
    pending = null;
  }
  if (!seen) return false;

  // § 12.11: the outlined copy is drawn above every roof, so it never shows over roof art this client
  // has not cut away.
  try {
    if (coveredByRoof(this)) {
      umbraStats.roofCovered++;
      return false;
    }
  } catch (err) {
    console.error(`${MODULE_ID} | sight-over-walls: roof occlusion test failed.`, err);
  }

  // A special mode that succeeded keeps its own filter (§ 5).
  this.detectionFilter ??= getOutlineFilter();
  return true;
}

// Core re-tests a token's visibility on move and resize, not on a height change,
// which is irrelevant in 2D but decides the sightline here (§ 6).
function onUpdateToken(doc, changes) {
  if (!isEnabled()) return;
  const heightChanged = ("elevation" in changes)
    || touchesFlag(changes, "tokenHeight");
  if (heightChanged) doc.object?.renderFlags.set({ refreshVisibility: true });
}

/* -------------------------------------------- */
/*  Registration                                */
/* -------------------------------------------- */

const refreshVision = () => {
  if (canvas?.ready) canvas.perception.update({ refreshVision: true });
};

Hooks.once("init", () => {
  registerSettings({
    umbras: bumpUmbras,
    reveals: () => lighting.revealed?.invalidate(),
    vision: refreshVision,
  });

  if (!game.modules.get("lib-wrapper")?.active) {
    console.error(`${MODULE_ID} | sight-over-walls: libWrapper not active; walls keep blocking at full height.`);
    return;
  }

  libWrapper.register(
    MODULE_ID,
    "foundry.canvas.perception.DetectionMode.prototype._testLOS",
    testLOS,
    "WRAPPER",
    { perf_mode: "FAST" }
  );
  libWrapper.register(MODULE_ID, "foundry.canvas.placeables.Token.prototype.isVisible", isVisible, "WRAPPER");
  // § 19: holes through Define Surface floors, with or without sight over walls.
  libWrapper.register(MODULE_ID, "foundry.documents.Scene.prototype.testSurfaceCollision", surfaceCollision,
    "WRAPPER", { perf_mode: "FAST" });
  libWrapper.register(MODULE_ID, "foundry.canvas.perception.DetectionMode._testCollision", sightCollision,
    "WRAPPER", { perf_mode: "FAST" });
  // § 12.11: occlusion changes do not re-test visibility on their own. Each of core's three occlusion
  // steps reads token elevations: the mask, the occluded objects, and the occluded surfaces.
  for (const method of ["_updateOcclusionMask", "_updateOccludedObjects", "_updateOccludedSurfaces"]) {
    libWrapper.register(MODULE_ID, `foundry.canvas.layers.CanvasOcclusionMask.prototype.${method}`,
      onOcclusionUpdate, "WRAPPER");
  }

  Hooks.on("updateToken", onUpdateToken);
  for (const hook of ["createWall", "updateWall", "deleteWall", "canvasReady"]) Hooks.on(hook, bumpWalls);

  // § 12.9: roofs are rebuilt lazily after any change to a tile's data or shape.
  for (const hook of ["createTile", "updateTile", "deleteTile", "canvasReady"]) Hooks.on(hook, invalidateRoofs);
  Hooks.on("refreshTile", onRefreshTile);
});

// § 11.5: pf1-lighting publishes its API during its own init, which may run after this module's.
Hooks.once("setup", () => {
  if (!game.modules.get("lib-wrapper")?.active) return;
  const api = game.modules.get(LIGHTING_ID)?.active ? game.modules.get(LIGHTING_ID).api : null;
  if (!api?.withheld) {
    console.error(`${MODULE_ID} | sight-over-walls: pf1-lighting with withheld regions not active; wall umbras off.`);
    return;
  }
  // § 14: drawn as obstructed ground (lit, lighter fog), shaded by depth (§ 14.5).
  api.withheld.register(PROVIDER_ID, provideUmbras, { treatment: "obstructed", depth: provideUmbraDepth, pending: umbrasPending });
  lighting.withheld = api.withheld;
  Hooks.on(FLOOR_CHANGED_HOOK, bumpUmbras);

  // § 12.16: roofs seen from above stay out of fog.
  if (api.unexplored) {
    api.unexplored.register(UNEXPLORED_PROVIDER_ID, provideUnexplored);
    lighting.unexplored = api.unexplored;
  } else {
    console.error(`${MODULE_ID} | sight-over-walls: pf1-lighting without unexplored regions; interiors under roofs seen from above get explored.`);
  }

  // § 13.4: tile reveals, through pf1-lighting's `revealed` regions where it has them.
  if (!api.revealed) {
    console.error(`${MODULE_ID} | sight-over-walls: pf1-lighting without revealed regions; tile reveals off.`);
    return;
  }
  api.revealed.register(REVEAL_PROVIDER_ID, provideReveals);
  lighting.revealed = api.revealed;
  // § 13.13: tokens over umbras follow token moves, not just observers'.
  Hooks.on("refreshToken", onRefreshToken);
  Hooks.on("deleteToken", () => recheckTokenReveals());
  Hooks.on("canvasReady", () => tokenSignatures.clear());
  Hooks.on("canvasReady", () => {
    clearRevealShapes();
    if (revealsEnabled() && isEnabled() && sceneHeightsOn(canvas.scene)) warmRevealShapes();
  });
  // Hover fade has no hook; checked a few times a second, and only a change costs anything.
  let frame = 0;
  Hooks.once("canvasReady", () => canvas.app.ticker.add(() => {
    if ((++frame % 6) === 0) checkReveals();
  }));
});
