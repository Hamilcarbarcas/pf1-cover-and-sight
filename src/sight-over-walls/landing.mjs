// Landing spots (§ 16): where something set down at a point lands for a token, and whether the token
// can see it there.

import { MODULE_ID } from "../const.mjs";
import { eyeHeight, eyeOf, sceneHeightsOn } from "../heights/heights.mjs";
import { floorAt } from "../floor-height/floor-height.mjs";
import { isEnabled, seeHeight } from "./settings.mjs";
import { traceSightline, sightlineClears } from "./sightline.mjs";
import { roofs, roofHolds, onRoof } from "./roofs.mjs";

// What traceSightline reads off a vision source, for a token that may not have one: an uncomputed sight
// polygon from its eye, on its own level.
function sightlineSource(token) {
  const doc = token.document;
  const origin = { x: token.center.x, y: token.center.y, elevation: eyeOf(token) };
  const polygon = new CONFIG.Canvas.polygonBackends.sight();
  polygon.initialize(origin, {
    type: "sight",
    level: doc.parent?.levels?.get(doc.level) ?? canvas.level,
    source: { object: token, elevation: origin.elevation },
    useThreshold: true,
    externalRadius: token.externalRadius,
  });
  return { object: token, origin: polygon.origin, los: polygon };
}

// § 16.1: the highest roof below the eye at the point, else the floor, and any roofs above the eye. A
// roof's top can only be seen from above, and one the token stands under with its eye through it is
// not a surface for it (§ 12.7).
function landingCandidates(source, point, eye) {
  const feet = source.object.document.elevation;
  const floor = floorAt(point);
  let elevation = floor;
  const above = [];
  for (const roof of roofs()) {
    const h = roof.elevation;
    if ((h <= floor) || !roofHolds(roof, point)) continue;
    if ((feet < h) && (h <= eye) && onRoof(roof, source.origin)) continue;
    if (h >= eye) above.push(h);
    else if (h > elevation) elevation = h;
  }
  return { elevation, above: above.sort((a, b) => a - b) };
}

// § 16.2: how tall an actor's token will stand, from its prototype token, before it is on the scene.
const actorTokenHeight = (actor) => eyeHeight(actor.prototypeToken);

/**
 * Where something set down at a point lands for this token, and whether the token can see that spot,
 * or the top of the space an actor would fill there. Null when heights don't apply here, which callers
 * treat as no answer.
 * @param {Token} token
 * @param {{x: number, y: number}} point
 * @param {object} [options]
 * @param {Actor} [options.actor]  What is being set down; without one, only the ground is tested.
 * @returns {{elevation: number, clear: boolean}|null}
 */
export function landing(token, point, { actor } = {}) {
  if (!token || !isEnabled() || !sceneHeightsOn(canvas.scene)) return null;
  const eye = eyeOf(token);
  if (!Number.isFinite(eye)) return null;
  try {
    const source = sightlineSource(token);
    const { elevation, above } = landingCandidates(source, point, eye);
    const clears = (top) => sightlineClears(traceSightline(source, point, eye, top));
    const height = actor ? actorTokenHeight(actor) : 0;
    // § 17: the ground counts as seen at the see height above it, as umbras draw it.
    if (clears(elevation + seeHeight()) ||((height > 0) && clears(elevation + height))) return { elevation, clear: true };

    // § 16.3: the near edge of a roof overhead. Only the top counts: a line to the roof's own surface
    // arrives from beneath it, and only a roof's plane above the end of a line stops it.
    if (height > 0) {
      const edge = above.find((h) => clears(h + height));
      if (edge !== undefined) return { elevation: edge, clear: true };
    }
    return { elevation, clear: false };
  } catch (err) {
    console.error(`${MODULE_ID} | sight-over-walls: landing test failed.`, err);
    return null;
  }
}
