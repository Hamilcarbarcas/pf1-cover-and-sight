// Concealment from the scene (DESIGN.md § 10.11): what the attacker perceives (pf1-lighting), a
// pf1-selective-vision deny, and walls that hide without stopping attacks. One pairwise provider,
// so pf1-lighting's perception is asked once per pair.

import { MODULE_ID } from "../const.mjs";
import { registerConcealmentProvider } from "./concealment.mjs";
import { adjacent, obscuredBy } from "../cover/geometry.mjs";
import { bodyOf, concealingWallsBetween } from "../cover/scene.mjs";
import { seenPastCover } from "../sight-over-walls/over-walls.mjs";

const LIGHTING_ID = "pf1-lighting";
const SELECTIVE_VISION_ID = "pf1-selective-vision";

/** Detection modes that make concealment irrelevant. */
const NON_VISUAL = new Set(["blindSight"]);
/** Modes that only pinpoint: the attacker knows the square, but concealment stands as if unperceived. */
const PINPOINT = new Set(["feelTremor"]);
/** Modes that don't need light (PF1 puts darkvision in basicSight). */
const LIGHT_INDEPENDENT = new Set(["basicSight", ...NON_VISUAL]);
/** Default average hidden fraction past concealing walls that conceals (§ 10.11); a setting overrides. */
export const WALL_THRESHOLD = 0.5;

/** The corners setting of cover (§ 10.35), which concealing walls follow. */
function outerCorners() {
  try {
    return game.settings.get(MODULE_ID, "largeCreatureCorners") === "outer";
  } catch (_) {
    return false;
  }
}

function wallThreshold() {
  try {
    const value = Number(game.settings.get(MODULE_ID, "concealmentThreshold"));
    return Number.isFinite(value) ? value / 100 : WALL_THRESHOLD;
  } catch (_) {
    return WALL_THRESHOLD;
  }
}
/** pf1-lighting's Dim tier, if its API doesn't say. */
const DIM = 2;

const lightingApi = () => {
  const mod = game.modules.get(LIGHTING_ID);
  return mod?.active ? mod.api ?? null : null;
};

/**
 * § 10.18: only what concealment reads. No distance or wall-collision test, and the light level only
 * when no light-independent mode sees the target.
 */
const PERCEIVE_OPTIONS = Object.freeze({
  lean: true,
  needTier: (reasons) => !reasons.some((r) => LIGHT_INDEPENDENT.has(r)),
});

/**
 * pf1-lighting's record for each target, as if the walls that give it cover weren't there (§ 10.25):
 * those are cover's business, and only what else hides a target conceals it.
 */
const perceive = (api, from, targets) =>
  seenPastCover(targets, () => api.perceive(from, targets, PERCEIVE_OPTIONS)) ?? [];

/** § 10.16: one batch of perception records for a viewer, for a pass over many tokens. */
let primed = null;

/**
 * Ask pf1-lighting once for every target (one vision source, one field build), so a pass over the
 * scene doesn't pay per token. Cleared with {@link clearPerception}.
 */
export function primePerception(from, targets) {
  primed = null;
  if (!from || from.document?.sight?.enabled === false || !targets?.length) return;
  const api = lightingApi();
  if (typeof api?.perceive !== "function") return;
  try {
    const records = perceive(api, from, [...targets]);
    primed = { from, records: new Map(records.map((r) => [r.observed?.id, r])) };
  } catch (err) {
    console.error(`${MODULE_ID} | concealment: pf1-lighting perceive failed`, err);
  }
}

export function clearPerception() {
  primed = null;
}

/** How the attacker perceives the target, or null when that can't be asked (no sight, no pf1-lighting). */
function perceptionOf(from, to) {
  if (from.document?.sight?.enabled === false) return null;
  if (primed?.from === from && primed.records.has(to?.id)) return primed.records.get(to.id);
  const api = lightingApi();
  if (typeof api?.perceive !== "function") return null;
  try {
    return perceive(api, from, [to])[0] ?? null;
  } catch (err) {
    console.error(`${MODULE_ID} | concealment: pf1-lighting perceive failed`, err);
    return null;
  }
}

/** A pf1-selective-vision deny hides the target from this attacker (Stealth's unaware observers). */
function denied(from, to) {
  const mod = game.modules.get(SELECTIVE_VISION_ID);
  if (!mod?.active || typeof mod.api?.verdict !== "function") return false;
  try {
    return mod.api.verdict(to, from)?.kind === "deny";
  } catch (_) {
    return false;
  }
}

/** Walls between them hide at least half the target on average (K1); never for adjacent melee (K2). */
function behindConcealingWalls(from, to, mode) {
  const attacker = bodyOf(from);
  const target = bodyOf(to);
  if (!attacker || !target) return false;
  if (mode !== "ranged" && adjacent(attacker, target, {}, canvas.dimensions.distance)) return false;
  const walls = concealingWallsBetween(attacker, target);
  return walls.length > 0 && obscuredBy(attacker, target, walls, { outerCorners: outerCorners() }) >= wallThreshold();
}

/**
 * The scene's concealment of `to` from `from`: total when denied, not perceived, or only pinpointed
 * (tremorsense); nothing (and invisibility waived) when perceived by blindsight; normal in dim light
 * seen only by light, or behind concealing walls.
 * @param {{mode?: "auto"|"melee"|"ranged"|"reach"}} [options]  "auto": melee rules when adjacent.
 * @returns {{variant: "normal"|"total"|null, seen: boolean}}
 */
export function sceneConcealment(from, to, { mode = "auto" } = {}) {
  if (denied(from, to)) return { variant: "total", seen: false };
  const perceived = perceptionOf(from, to);
  if (perceived && !perceived.visible) return { variant: "total", seen: false };
  const found = perceived?.reasons ?? [];
  const reasons = found.filter((r) => !PINPOINT.has(r));
  if (found.length && !reasons.length) return { variant: "total", seen: false };
  if (reasons.some((r) => NON_VISUAL.has(r))) return { variant: null, seen: true };

  const dim = lightingApi()?.TIER?.DIM ?? DIM;
  const byLightOnly = perceived && !reasons.some((r) => LIGHT_INDEPENDENT.has(r));
  if (byLightOnly && Number.isFinite(perceived.tier) && perceived.tier <= dim) return { variant: "normal", seen: true };
  if (behindConcealingWalls(from, to, mode)) return { variant: "normal", seen: !!perceived };
  return { variant: null, seen: !!perceived };
}

registerConcealmentProvider(`${MODULE_ID}.scene`, sceneConcealment);
