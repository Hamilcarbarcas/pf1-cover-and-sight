// PF1 Cover and Sight: entry point. Each feature registers its own hooks on import.

import "./migrate.mjs";
import "./heights/height-engine.mjs";
import "./heights/vault-height.mjs";
import "./heights/token-height-automation.mjs";
import "./sight-over-walls/sight-over-walls.mjs";
import "./floor-height/floor-height.mjs";
import "./tile-options/tile-options.mjs";
import "./concealment/concealment.mjs";
import "./concealment/sources.mjs";
import "./cover/cover.mjs";
import "./attack/attack-dialog.mjs";
import "./attack/miss-chance.mjs";
import "./display/icons.mjs";
import "./settings-groups.mjs";
import "./api.mjs";
