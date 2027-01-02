# PF1 Cover and Sight API

Everything is on `game.modules.get("pf1-cover-and-sight").api`. The examples below use
`const api = game.modules.get("pf1-cover-and-sight").api;`.

# Contents

- [Sight over walls](#sight-over-walls)
- [Floor Height](#floor-height)
- [Tile options](#tile-options)
- [Cover](#cover)
- [Concealment](#concealment)
- [Attack](#attack)
- [Icons](#icons)
- [Token heights](#token-heights)
- [For other modules](#for-other-modules)
- [Wall Height import](#wall-height-import)

# Sight over walls

```js
// Trace the sightline between two tokens and list every wall and roof it crosses, with heights,
// whether the target stands in one of the observer's wall umbras, and any roof hiding it.
api.sightOverWalls.explain(canvas.tokens.controlled[0], [...game.user.targets][0]);

// Ask pf1-lighting whether a token is seen, counting one seen over a low wall (its own test doesn't).
// For perceivedAlong, pass the path's centers as a third argument: { points }.
api.sightOverWalls.seenOverWalls([target], () => lighting.perceive(observer, target));

// Why a door's icon shows or not for the selected token: both test points, each in sight, in an
// umbra, or under a roof. Replace WALL_ID with the door wall's id.
api.sightOverWalls.explainDoor(canvas.tokens.controlled[0], "WALL_ID");

// Where something set down at the cursor lands for a token, and whether it can see the spot.
// Pass an actor to also count the top of the space that actor would fill there.
// { elevation, clear }, or null when heights don't apply on this scene.
api.sightOverWalls.landing(canvas.tokens.controlled[0], canvas.mousePosition, { actor });

// The selected token's wall umbras: each wall or roof, its heights, the floor behind it, and the band.
api.sightOverWalls.wallUmbras(canvas.tokens.controlled[0]);

// Every roof on the scene: tile id, elevation, and the traced outline used.
api.sightOverWalls.roofs();

// Draw the umbras (orange) and roofs (blue) on the map, to compare with the fog; clear them again.
api.sightOverWalls.drawWallUmbras(canvas.tokens.controlled[0]);
api.sightOverWalls.clearWallUmbras();

// Every surface (opaque tiles above the ground, shadow-casting Floor Height regions), lowest first.
api.sightOverWalls.surfaces();

// Which surface is on top where, seen from the selected token's eyes; draw it, colored by height.
api.sightOverWalls.partition(canvas.tokens.controlled[0]);
api.sightOverWalls.drawSurfaces(canvas.tokens.controlled[0]);
api.sightOverWalls.clearSurfaces();

// Raised-tile reveals: how many tiles the last build showed whole or in part, and skipped as opened.
api.sightOverWalls.revealStats();

// Why each raised tile is or is not revealed to the selected token: one row per tile.
api.sightOverWalls.explainReveals(canvas.tokens.controlled[0]);

// Draw every raised tile's reveal shape (green, holes red) over its bounds (gray); clear it again.
api.sightOverWalls.drawRevealShapes();
api.sightOverWalls.clearRevealShapes();

// Draw the selected token's reveals (green) as handed to PF1 Lighting; clear them again.
api.sightOverWalls.drawReveals(canvas.tokens.controlled[0]);
api.sightOverWalls.clearReveals();
```

`explain` traces walls and roofs only. If it reports `clears: true` and the token is still hidden,
the cause is range, light, or the observer's vision cone.

# Floor Height

```js
// The floor height at a point on the viewed scene.
api.floorHeight.floorAt({ x: 1200, y: 800 });

// The floor for feet at 0 there: regions whose bottom is above 0 are overhead, not floor.
api.floorHeight.floorAt({ x: 1200, y: 800 }, canvas.scene, 0);

// On another level (a Level or its id); the viewed level by default.
api.floorHeight.floorAt({ x: 1200, y: 800 }, canvas.scene, Infinity, "levelId");

// Every floor region on the viewed level, highest first, with its bottom, top, and whether it casts shadows.
api.floorHeight.regions();
api.floorHeight.regions(canvas.scene, "levelId");
```

# Tile options

```js
// Tiles using these options: core's occlusion mode, the mode in effect right now, link, and whether a token is under it.
api.tileOptions.explain();

// Every solid tile's walls: tile id, wall count, bottom and top; and how often they were rebuilt.
api.tileOptions.solidWalls();
api.tileOptions.solidWallStats();

// Tokens drawn above their feet over a low Solid tile: feet, height, drawn elevation, and the tile.
api.tileOptions.drawOrder();

// Draw tokens above their feet (a creature down a pit, say): the least elevation to draw a token at, or null.
// Drawing only. Runs every animation frame; set a token's `refreshElevation` render flag when the answer changes.
api.tileOptions.registerDrawLift("my-module.pit", (token) => null);
```

# Cover

```js
// Cover of the target against the selected token. mode: "auto" (melee rules if adjacent, ranged
// otherwise), "melee", "ranged", or "reach".
const r = api.cover.assess(canvas.tokens.controlled[0], [...game.user.targets][0], { mode: "auto" });
r.cover.grade;          // "none" | "partial" | "cover" | "improved" | "total"
r.cover.hard;           // the same, from the walls alone: what's left without creatures' soft cover
r.cover.ac;             // 0, 2, 4, 8, or null for total
r.cover.soft;           // the cover comes from a creature in the way
r.cover.softBy;         // those creatures' token uuids
r.cover.hidden;         // the lines' average hidden fraction, 0 to 1
r.cover.lines;          // each line: from, to, contact, hidden, walls, creatures, weight (its share of the average; 1 if absent)
r.cover.lineOfEffect;   // false means total cover
r.concealment.grade;    // "none" | "normal" | "total": the target's own, the scene's, fog

// The same, drawn on the map: the chosen corner (white), the target square (blue; its whole space at range), and each line
// up to where it touches the square, with how much it hides there (green under 20%, yellow partial,
// red 50% or more). Logged to the console too.
api.cover.explain(canvas.tokens.controlled[0], [...game.user.targets][0]);
api.cover.clearExplain();

// Creatures that never count as in the way between a pair (a rider's mount). The function gets the
// attacker's and target's Tokens and returns token ids, Tokens, or TokenDocuments. Returns an
// unregister function. Register from `setup`.
const off = api.cover.registerExclusion("my-module.mounts", (from, to) => [mountOf(from), mountOf(to)]);
api.cover.excludedBetween(from, to);    // the Set of excluded token ids for that pair
```

# Concealment

```js
// A creature's own concealment: null, "normal", or "total".
api.concealment.concealmentOf(actor);

// The worst concealment among the targets, as this attacker sees them: { variant, blind } or null.
api.concealment.concealmentAgainst(attackerActor, targets, { attackerToken, mode });   // mode as for assess

// Concealment that depends on the pair: (attackerToken, targetToken, { mode }) => "normal" | "total" | null,
// or { variant, seen } where seen: true means the attacker perceives the target (invisibility then
// doesn't count). Returns a function that unregisters it. Register from `setup` on.
const off = api.concealment.registerConcealmentProvider("my-module.fog", (attacker, target) => null);

// This module's own scene check for one pair: { variant, seen }.
api.concealment.sceneConcealment(canvas.tokens.controlled[0], [...game.user.targets][0]);
```

Each attack with a miss chance carries `chatAttack.missChance` (`{ variant, chance, blindFight,
pending: true }`) when the card is made. When the button is rolled, the card's
`flags.pf1-cover-and-sight.missChance.<attack index>` gets `{ variant, chance, rolls, missed }` and the
hook `pf1-cover-and-sight.missChanceRolled` fires with `(message, attackIndex, outcome)`. To give the Concealed condition your own art or rules page,
listen for `pf1-cover-and-sight.concealedCondition`, which is called with the condition's entry
(`texture`, `journal`, ...) during PF1's init, just before it is registered.

# Attack

```js
// What the dialog would fill in for a use: { cover, concealment, reasons, noTarget }.
api.attack.defaultsFor(actionUse);

// Which of a use's targets its attack roll is really against (a splash weapon's direct hit), once the
// targets are final: return Token[] (empty: no creature attacked), or null when it isn't yours.
api.attack.registerAttackTargets("my-module.splash", (actionUse) => null);
// The dialog's form keys, and where the choice lands: actionUse.shared[api.attack.SHARED_KEY]
// = { cover, concealment, chosen }.
api.attack.FORM_COVER; api.attack.FORM_CONCEALMENT;
```

# Icons

```js
api.icons.viewer();    // the token this client sees through, or null
api.icons.current();   // what's shown: { tokenId: [{ kind: "cover" | "concealment", grade, soft? }] }; soft: true for soft cover
api.icons.refresh();   // work them out again now
api.icons.profile();   // one pass timed, for a lag report: a summary (god's eye, tokens, ms spent) and the 25 slowest tokens
```

# Token heights

Each setter takes a canvas Token, a TokenDocument, a PrototypeToken, or an Actor (an Actor sets its
prototype token). Pass 0 to clear a value back to the default.

```js
await api.heights.setVisionHeight(token, 5.7);            // Token Height
await api.heights.setVaultHeight(token, 2);               // Vault Height
await api.heights.setTokenHeights(token, { visionHeight: 5.7, vaultHeight: 2 });

api.heights.computeActorHeight(actor);                    // feet, or null
await api.heights.applyHeightsToActor(actor);             // prototype + its tokens on every scene
await api.heights.applyHeightsToAllActors();              // every world actor (GM)
```

Readers. Use these in place of Foundry v13's `token.losHeight` and the `WallHeight` global, which
no longer exist.

```js
api.heights.provider();                // "pf1-cover-and-sight"
api.heights.ready();                   // whether heights work at all
api.heights.active(scene);             // the scene's height switch (also sceneOn)
api.heights.wallBounds(wall);          // { bottom, top }, ±Infinity where unset
api.heights.edgeBounds(edge);          // the same for a wall edge; other edges are unbounded
api.heights.ownerOf(edge);             // the WallDocument (or solid tile stand-in) behind an edge
api.heights.eyeOf(token);              // the elevation a token sees from
api.heights.eyeHeight(token);          // its eye height above its feet
api.heights.vaultTopOf(token);         // the highest wall top it steps over
api.heights.lyingDown(actor);          // prone, dead, or unconscious: counted a third as tall
```

# For other modules

Published at `init`, so it can be used from `setup` on.

```js
// Add solids to the surface engine (a fog cloud's lid, say): (scene) => [{ region, top, kind }].
api.surfaces.registerSolids("my-module.fog", (scene) => []);
// Holes through surfaces (a pit in a raised floor): (scene) => [{ bottom, top, contains(x, y), polygons? }].
// With its outline as `polygons`, the hole's near edge hides its floor and the creatures on it from above.
// Sight and movement pass through core's Define Surface floors there too, on the viewed level.
api.surfaces.registerOpenings("my-module.pit", (scene) => []);
api.surfaces.invalidateSurfaces();      // after either changes
api.surfaces.tileShape(tileOrToken);    // the traced outline of an image: { loops }

api.floorRegions(scene, level);         // [{ region, top, castShadows }], highest first; viewed level by default
api.floorAt({ x, y }, scene, elevation, level);  // ground height at a point
api.isRoof(tileDocument);               // Restricts Light, fully opaque, not hidden
```

A wall with `flags["pf1-cover-and-sight"].rim: true` is the side of a hole, its top the rim: a light level
with the rim shines over it, and a creature standing beside the rim can be seen from below.

Floor changes are announced on the `pf1-cover-and-sight.floorHeightChanged` hook.

# Wall Height import

```js
// Report what is left to convert from Wall Height. The import runs by itself on the first GM load.
await api.migrate();

// Convert it.
await api.migrate({ dryRun: false });
```
