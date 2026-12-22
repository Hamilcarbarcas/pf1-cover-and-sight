# Changelog

All notable changes to this module are documented here. Release notes are taken from the section
matching each release tag.

## [Unreleased]

### Added

- **Tooltips on the token icons:** point at a cover or concealment icon to see its name and effect
  ("Partial cover: +2 AC").

### Changed

- **Foundry v14 and PF1 v12.** This version needs Foundry v14 and Pathfinder 1e v12.0; Foundry v13
  stays on the earlier line.
- **This module is the height engine.** Wall Height has no v14 version, so this module always filters
  sight, light, darkness, sound and movement by wall height, from the data Wall Height stored. Wall
  Height is listed as a conflict. Its token height settings are copied into this module's the first
  time a GM loads the world, and the height settings are always shown.
- **Tokens are seen at their eye height**, so short-range senses measure eye to eye, and a door with a
  bottom is drawn at that height.
- **Scene levels:** Floor Height regions count only on their levels, and off every floor the ground is
  the bottom of the token's level. Solid tiles get walls on each level they are on, from that level's
  floor. Roofs, raised tiles and sight over walls work within the viewed level. Cover is not worked
  out across levels; the attack dialog names such a target.
- **Fade When Under is now core's Fade and Vision occlusion modes together.** `api.migrate({ dryRun: false })`
  converts tiles that had it and removes the old flag.
- **Which tokens fade roofs for players:** controlled tokens, else owned tokens that are not hidden.
  Foundry v14's own default for players is every token in view.
- **`api.heights`:** `provider()` is always `"pf1-cover-and-sight"`; `active(scene)` and
  `ownerOf(edge)` are added. `api.floorAt` and `api.floorRegions` take a level.

### Removed

- `token.losHeight` and any `WallHeight` stand-in. Read `api.heights.eyeOf`, `wallBounds`,
  `edgeBounds` and `ownerOf` instead.
- The **Fade When Under** tile field (see Changed).
- The lighting eye-height rule for selected tokens without vision: it was a workaround for Wall
  Height, and lights now always use their own height.

### Fixed

- **Walls that give cover never give concealment.** A creature behind a low wall, or partly behind a
  corner, had total concealment as well as cover. Only what gives no cover conceals now: darkness and
  dim light, fog, and walls that block sight but not movement. A wall set to **Cover only** no longer
  conceals either.
- **Token icons no longer keep cover and concealment from partway through a move.** They are worked out
  once the token has stopped.
- Cover and concealment icons showed as empty boxes on Foundry v14.
- `api.heights.setVisionHeight` and `setVaultHeight` given an Actor set its prototype token, as
  documented.

### Added

- **Tokens step onto low tiles:** a token walking over a Solid tile no higher than its Vault Height rises
  to the tile's elevation, so it shows on top of a crate instead of under it, and comes back down as it
  walks off. Setting: **Step onto low tiles**.
- **Vault Height is inclusive:** a wall exactly as high as a token's Vault Height is stepped over, as the
  field says. Before, a 2 ft wall stopped a token with Vault Height 2.
- **Wall and token heights without Wall Height:** with Wall Height not active, this module filters
  sight, light, sound and movement by wall height itself, from Wall Height's own data, and adds its
  fields (wall top and bottom, Token Height, Range Top, the scene switch) and wall labels. Wall Height
  is optional and can be turned back on at any time. Its token height settings are copied over, so eye
  heights stay the same.
- **`api.heights` readers** (`wallBounds`, `edgeBounds`, `eyeOf`, `eyeHeight`, `vaultTopOf`,
  `sceneOn`, `ready`, `provider`), answered by whichever module provides heights.
- **Mounts give their riders no cover:** a mount doesn't give soft cover to its rider, nor to what
  its rider attacks. A riding module says who rides what through `api.cover.registerExclusion(id, fn)`;
  astora's Mounting does.
- **Attack dialog on a client without a canvas** (party-tablets): `api.attack.registerRemoteAssess(fn)`
  lets such a client pre-fill cover and concealment from facts worked out on the GM's or a display's
  screen. The dialog and its overrides are unchanged.
- **Sight over walls**: tokens see each other over walls lower than the line between them, drawn
  above the fog with an amber outline. Wall umbras keep the ground just behind a low wall fogged from
  above, with depth shading measured from the floor it falls on; opaque raised tiles (cracks narrower than half a square count as solid) and Floor Height tops with **Affects Sight** on are surfaces;
  roofs hide what is under them and stay out of explored fog; raised tiles show over walls per their
  **Reveal** setting, never past where a Limits region (such as fog) ends sight; door icons follow
  the same rules. Wall umbras, reveals, and roofs seen from above need PF1 Lighting.
- **Floor Height** region behavior: tokens standing on the ground step up onto raised areas and back
  down off them during the move, at no movement cost. Tokens below a region's bottom walk under it,
  so a landing with a raised bottom has open space beneath. Optional **Affects Sight**.
- **Tile options**: **Solid** tiles carry walls around their art up to their elevation; overhead
  options replacing Better Roofs (occlusion links, a tile hover fade switch, **Fade When Under**).
- **Vault Height**: a token's tallest steppable wall, separate from wall-height's Token Height; only
  a selected token with vision sets wall-height's lighting eye height.
- **Automatic Token Heights** from each actor's listed height, size, stature, and prone.
- **Icons on tokens:** while you see through one token, every other token you can see shows blue
  (cover) or teal (concealment) icons relative to it in its top-right corner, apart from its effect icons. Only you see them; a
  per-player setting turns them off. Totals are drawn inverted. In god's eye (no token's vision drawn:
  token vision off, or a GM whose selection doesn't become their view), only your targets get icons, relative to your selected token, following targets as they change (live area placement
  included); the work is spread across frames so selecting a token doesn't stall. Results are kept
  until something changes, so switching between tokens already worked out costs nothing, and targeting
  while seeing through a token (as when placing an area) no longer recomputes anything. Total cover is found
  much faster on scenes with many walls, and tokens under it skip the light and concealment checks.
- **Cover and concealment are settled once an attack's targets are final** (after a template is placed),
  so splash weapons get their cover penalty against the creature they hit directly; dialog choices
  you changed still stand. Other modules can name an attack's real target
  (`api.attack.registerAttackTargets`).
- **Attack dialog: Cover & Concealment.** Two choices filled in from the targets and overridable: cover
  goes on the attack roll as a penalty (−2 / −4 / −8), total cover asks before attacking, concealment
  sets the miss chance; a tag on the card for each. Improved Precise Shot and Seeking lower the
  defaults for ranged attacks; no target means total concealment.
- **Miss chance button:** each attack through concealment gets a button among the card's buttons that
  rolls the percentile when clicked and shows the result on the button (Dice So Nice shown if
  active). Hook `pf1-cover-and-sight.missChanceRolled` for other modules.
- **Configurable thresholds:** where partial, cover, and improved cover start, and how much concealing
  walls must hide, as percent hidden.
- **Concealment from the scene**, between each attacker and target: total when the attacker can't
  perceive the target (PF1 Lighting) or PF1 Selective Vision denies it; concealment in dim light seen
  only by light, or behind walls that hide at least half the target without stopping attacks
  (curtains, limited-sight vegetation not set to block attacks); none against blindsight or
  tremorsense. An attacker who perceives an invisible target (see invisibility, blindsight) no longer
  rolls the 50% miss chance.
- **Cover between two tokens** (`api.cover.assess`, `api.cover.explain`): the rules' four corner
  lines, each judged where it touches the target's square, with every wall it crossed projected onto
  the target's height there (wall-height); the average of the four sets none / partial / cover /
  improved (20%, 50%, 90%), total cover when no path is left. Creatures in the way count as round bodies
  of their height in the middle of their space (a setting sizes them) and give at most cover (soft
  cover), with size rules and a setting for prone or dead ones. Walls that block movement block attacks (windows included); a **Line of Effect** field on
  each wall (Auto, Cover only, None) overrides it. Floor Height region borders count as walls of the
  region's height for cover. Settings for automatic partial and improved cover.
- **Concealed** condition, normal or total (asked when set by hand; Invisible brings total; a buff's
  `totalConcealment` flag makes it total), and a rolled miss chance on each attack against a
  concealed target. Blind attackers treat every target as totally concealed; Blind-Fight (the
  `blindFight` boolean flag, or a feat by that name) rolls twice. Other modules can add pairwise
  concealment.
- API at `game.modules.get("pf1-cover-and-sight").api`, published at `init`.
- Moving from Astora Homebrew Mod, where these features started: settings copy over on first load,
  data stored there keeps working, and `api.migrate()` copies it for good (dry run by default).
