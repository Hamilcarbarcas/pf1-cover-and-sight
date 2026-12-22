// pf1-lighting's `revealed` regions (§ 13.4, § 13.13): tile reveals (reveals.mjs) and the art of raised
// tokens over lower cells, which an umbra would otherwise fog with the ground beneath them.

import { eyeOf, edgeBounds, sceneHeightsOn } from "../heights/heights.mjs";
import { tileShape, partitionFor } from "./surfaces.mjs";
import { revealsFor, checkOpened } from "./reveals.mjs";
import { includesEdge, sweepConfig } from "./sightline.mjs";
import { isEnabled, umbrasEnabled, revealsEnabled } from "./settings.mjs";
import { lighting } from "./lighting.mjs";
import { umbraSetFor, inCarve, clipperOp } from "./umbras.mjs";

// Ground outside every surface (surfaces.mjs' groundElevation): the viewed level's base. A token above
// it can stand over a lower cell.
const groundElevation = () => canvas.level?.elevation.base ?? 0;

/** pf1-lighting's `revealed` provider (§ 13.4, § 13.13): fail-open per its registry. */
export function provideReveals(visionSource) {
  if (!isEnabled() || !sceneHeightsOn(canvas.scene)) return null;
  const tiles = revealsEnabled() ? revealsFor(visionSource, { includesEdge, edgeBounds, sweepConfig }) : null;
  const tokens = umbrasEnabled() ? tokensOverUmbras(visionSource) : null;
  if (!tokens?.length) return tiles;
  return tiles?.length ? [...tiles, ...tokens] : tokens;
}

// A tile opening or closing (occlusion, hover) changes reveals without changing any `los`.
export const checkReveals = () => {
  if (lighting.revealed && revealsEnabled()) checkOpened(() => lighting.revealed.invalidate());
};

/* -------------------------------------------- */
/*  Tokens over umbras (§ 13.13)                */
/* -------------------------------------------- */

// Per raised token: where it stood and whether it showed when reveals were last re-collected for it.
export const tokenSignatures = new Map();

const tokenSignature = (token) => {
  const b = token.bounds;
  return `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)},${Math.round(b.height)},`
    + `${token.document.elevation},${token.visible},${token.document.texture.src}`;
};

/**
 * § 13.13: an umbra is a hole in the vision mask, and core fogs everything in the primary group over
 * a hole, tokens included. A visible token whose art overhangs cells lower than its feet (a token on
 * a crate, over the crate's own shadow) gets its art silhouette back as a reveal, clipped to those
 * lower cells. An umbra on the token's own level still covers it, as on the ground.
 */
// Per raised token, its art over lower cells. Nothing here depends on where the observer stands.
const overhangs = new WeakMap();

function overhangOf(token, cells) {
  const signature = `${tokenSignature(token)},${token.document.rotation}`;
  const known = overhangs.get(token);
  if (known && (known.cells === cells) && (known.signature === signature)) return known.polygons;

  const scalingFactor = CONST.CLIPPER_SCALING_FACTOR;
  const toPath = (p) => p.toClipperPoints({ scalingFactor });
  const box = token.bounds;
  const feet = token.document.elevation;
  const lowerRings = cells.filter((c) => c.elevation < feet)
    .flatMap((c) => c.polygons.filter((_, i) => c.bounds[i].intersects(box)));
  const shape = lowerRings.length ? tileShape(token) : null;
  const polygons = shape
    ? clipperOp(ClipperLib.ClipType.ctIntersection, shape.loops.map(toPath), lowerRings.map(toPath))
      .map((path) => PIXI.Polygon.fromClipperPoints(path, { scalingFactor }))
      .filter((p) => Math.abs(p.signedArea()) >= 1)
    : [];
  overhangs.set(token, { cells, signature, polygons });
  return polygons;
}

function tokensOverUmbras(visionSource) {
  const eye = eyeOf(visionSource.object);
  const los = visionSource.los;
  if (!Number.isFinite(eye) || !los) return null;
  const { carve, carveBounds } = umbraSetFor(visionSource);
  if (!carve.length) return null;

  let cells = null;
  const out = [];
  for (const token of canvas.tokens.placeables) {
    if (token.isPreview) continue;
    const feet = token.document.elevation;
    if (!token.visible || !token.mesh?.visible || !(feet > groundElevation())) continue;
    const box = token.bounds;
    if (!carveBounds.some((r) => r.intersects(box))) continue;
    // Seen by this observer in its own right, not only through a detection mode's copy above the fog.
    const center = token.center;
    if ((token !== visionSource.object) && (!los.contains(center.x, center.y) || inCarve(umbraSetFor(visionSource), center))) continue;

    cells ??= partitionFor(eye);
    out.push(...overhangOf(token, cells));
  }
  // Clipper winds every outer ring alike; pf1-lighting unions reveals under non-zero fill, so positive.
  const largest = out.reduce((m, p) => ((Math.abs(p.signedArea()) > Math.abs(m?.signedArea() ?? 0)) ? p : m), null);
  if (largest && (largest.signedArea() < 0)) for (const p of out) p.reverseOrientation();
  return out;
}

// A token moving, or turning visible, changes no observer's `los`, so reveals are re-collected here
// once its animation settles. Only on a change from the recorded state: the perception update this
// asks for refreshes every token's visibility, which lands back here.
export const recheckTokenReveals = foundry.utils.debounce(() => {
  if (!lighting.revealed || !canvas?.ready) return;
  let changed = false;
  const present = new Set();
  for (const token of canvas.tokens.placeables) {
    if (token.isPreview) continue;
    const raised = token.document.elevation > groundElevation();
    if (!raised && !tokenSignatures.has(token.id)) continue;
    present.add(token.id);
    const signature = tokenSignature(token);
    if (tokenSignatures.get(token.id) === signature) continue;
    changed = true;
    if (raised) tokenSignatures.set(token.id, signature);
    else tokenSignatures.delete(token.id);
  }
  // Deleted tokens, and tokens of a scene left behind.
  for (const id of tokenSignatures.keys()) {
    if (present.has(id)) continue;
    tokenSignatures.delete(id);
    changed = true;
  }
  if (changed) lighting.revealed.invalidate();
}, 50);

export function onRefreshToken(token, flags) {
  if (token.isPreview || !umbrasEnabled() || !isEnabled()) return;
  // What the recheck looks at. Every token refreshes on every vision step, so a debounce per token adds up.
  if (!(token.document.elevation > groundElevation()) && !tokenSignatures.has(token.id)) return;
  if (flags.refreshPosition || flags.refreshVisibility || flags.refreshMesh || flags.refreshElevation) {
    recheckTokenReveals();
  }
}
