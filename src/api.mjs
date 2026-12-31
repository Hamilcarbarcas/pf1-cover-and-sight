// game.modules.get("pf1-cover-and-sight").api, published at init so other modules can use it from setup.

import { MODULE_ID } from "./const.mjs";
import { sightOverWallsApi, isRoof } from "./sight-over-walls/sight-over-walls.mjs";
import { registerSolids, registerOpenings, invalidateSurfaces, tileShape } from "./sight-over-walls/surfaces.mjs";
import { bumpUmbras } from "./sight-over-walls/umbras.mjs";
import { floorHeightApi, floorRegions, floorAt } from "./floor-height/floor-height.mjs";
import { tileOptionsApi } from "./tile-options/tile-options.mjs";
import { setVisionHeight, setVaultHeight, setTokenHeights } from "./heights/vault-height.mjs";
import { heightReaders } from "./heights/heights.mjs";
import {
  computeActorHeight, applyHeightsToActor, applyHeightsToAllActors,
} from "./heights/token-height-automation.mjs";
import { concealmentApi } from "./concealment/concealment.mjs";
import { sceneConcealment } from "./concealment/sources.mjs";
import { coverApi } from "./cover/cover.mjs";
import { FORM_CONCEALMENT, FORM_COVER, SHARED_KEY, defaultsFor, registerAttackTargets, registerRemoteAssess } from "./attack/attack-dialog.mjs";
import { ROLLED_HOOK } from "./attack/miss-chance.mjs";
import { iconsApi } from "./display/icons.mjs";
import { migrate } from "./migrate.mjs";

export const api = {
  sightOverWalls: sightOverWallsApi,
  /** The Concealed condition, pairwise providers, and the attack-card miss chance. */
  concealment: { ...concealmentApi, sceneConcealment },
  /** Cover between two tokens: `assess(from, to, { mode })`, and `explain` to draw it. */
  cover: coverApi,
  /** The attack dialog: computed defaults for a use, the form keys, where the choice lands on `shared`. */
  attack: { defaultsFor, registerAttackTargets, registerRemoteAssess, FORM_COVER, FORM_CONCEALMENT, SHARED_KEY, ROLLED_HOOK },
  /** Icons on tokens relative to the viewing token: `viewer()`, `current()`, `refresh()`. */
  icons: iconsApi,
  floorHeight: floorHeightApi,
  tileOptions: tileOptionsApi,
  /** Solids and openings other modules add to the surface engine, and the tile outline tracer. */
  surfaces: {
    registerSolids, registerOpenings, tileShape,
    // pf1-lighting keeps the umbras it was given until told otherwise.
    invalidateSurfaces: () => {
      invalidateSurfaces();
      bumpUmbras();
    },
  },
  /** Floor Height regions on a scene, highest top first: `{ region, top, castShadows }`. */
  floorRegions,
  floorAt,
  /** Restricts Light, fully opaque, not hidden. */
  isRoof,
  /**
   * Wall and token heights, from this module's height engine (heights.mjs): `wallBounds(wall)`,
   * `edgeBounds(edge)`, `ownerOf(edge)`, `eyeOf(token)`, `eyeHeight(token)`, `vaultTopOf(token)`, `lyingDown(actor)`,
   * `active(scene)` (also `sceneOn`), `ready()`, `provider()`; and the writers below. In place of
   * Wall Height's `token.losHeight` and `WallHeight.getWallBounds`.
   */
  heights: {
    ...heightReaders,
    setVisionHeight, setVaultHeight, setTokenHeights,
    computeActorHeight, applyHeightsToActor, applyHeightsToAllActors,
  },
  /** Convert the world's Wall Height data (migrate.mjs); runs by itself on the first load. Dry run unless `{ dryRun: false }`. */
  migrate,
};

Hooks.once("init", () => {
  game.modules.get(MODULE_ID).api = api;
});
