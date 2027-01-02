# Changelog

All notable changes to this module are documented here. Release notes are taken from the section
matching each release tag.

## [0.2.1] - 2027-01-01

### Added

- Setting **Ranged cover and concealment for large creatures**: for creatures larger than one square, count
  every grid intersection in their space (default, more precise), or only its outer corners (rules as written).
  Applies to ranged and reach attacks, for attacker and target.

### Fixed

- Ranged and reach attacks against creatures larger than one square no longer count corners shared between
  their squares more than once, which gave too little cover when only their edge was hidden.

## [0.2.0] - 2027-01-01

### Added

- For other modules: walls flagged as the side of a hole (`rim`), which lights level with the top shine over
  and from below which a creature beside the edge can be seen; and `api.surfaces.registerOpenings`, for holes
  through raised floors, Foundry's Define Surface regions included. A hole's near edge hides its floor from above, unless the
  observer is beside it.

### Changed

- Requires Pathfinder 1e v12.2 and PF1 Lighting v0.3.2.

### Fixed

- Cover and concealment count walls at full height on a scene with **Wall and token heights** off, as sight already did.
- Ranged attacks, and melee attacks against targets that are not adjacent, work out cover and concealment from the whole of a creature larger than one square, not its easiest square. Adjacent melee still uses the easiest square.
- A ranged attack against an adjacent target counts concealing walls between the two.
- Tremorsense no longer removes concealment. A target perceived only by tremorsense has total concealment.
- Raised tiles shown over walls stop where a Limits region, such as fog, ends sight.

## [0.1.0] - 2026-12-23

First public release, for Foundry v14 and Pathfinder 1e v12.0. Requires libWrapper and PF1 Lighting.

### Added

- **Sight over walls:** tokens see each other over walls lower than the line between them, drawn above
  the fog with an amber outline. From above, the ground just behind a low wall stays fogged (a **wall
  umbra**), shaded by how much of it is hidden.
- **Surfaces and roofs:** opaque raised tiles, and Floor Height tops with **Affects Sight** on, are
  surfaces nobody sees through. Roofs hide what is under them and keep it out of explored fog. Raised
  tiles show over the walls that hide them, per their **Reveal** setting. Door icons follow the same
  rules.
- **Floor Height** region behavior: tokens standing on the ground step up onto raised areas and back
  down during the move, at no movement cost, and walk under a region whose bottom is above their feet.
  **Step onto low tiles** does the same for Solid tiles within a token's Vault Height.
- **Tile options**, replacing Better Roofs: **Solid** tiles carry walls around their art up to their
  elevation, **Occlusion Link** fades linked tiles together, and **Tile hover fade** switches core's
  hover fade. Players' roofs fade for the tokens they control, else for those they own. A token beside
  a low Solid tile is drawn over it (**Tokens over low tiles**), so a 6 ft creature next to a 4 ft
  crate shows over the crate instead of under it.
- **Wall and token heights:** sight, light, darkness, sound, and movement are filtered by wall height,
  with the wall, token, light, sound, and scene fields and the wall labels. **Vault Height** sets how
  high a token steps over walls apart from its Token Height, and **Token heights from actor sheets** works
  both out from each actor's height, size, stature, and whether it is lying down (prone, unconscious, or
  dead), at configurable percentages.
- **Cover between two tokens**, from the rules' four corner lines with every wall projected onto the
  target's height: none, partial, cover, improved, or total, at configurable thresholds. Creatures in
  the way give soft cover (a mount gives none to its rider). A **Line of Effect** field on each wall:
  Auto, Cover only, or None.
- **Concealment:** the **Concealed** condition, normal or total, and concealment worked out between
  attacker and target from what the attacker perceives: darkness and dim light, walls that hide without
  stopping attacks, and invisibility unless the attacker can see it. Blindsight and tremorsense ignore
  it. The condition has its own icon and a rules page in the **Cover and Sight Rules** compendium.
- **Attack dialog:** a **Cover & Concealment** group filled in from the targets and overridable, worked
  out again once the targets are final (after a template is placed). Cover goes on the roll as a
  penalty, total cover asks before attacking, and Improved Precise Shot and Seeking lower the defaults.
  On a party-tablets client the group can be filled in from another screen.
- **Miss chance button** on each attack through concealment, rolled on click. Blind-Fight rolls twice.
- **Icons on tokens:** blue (cover) and teal (concealment) icons relative to the token you see through,
  or on your targets in god's eye view. Point at one for its name and effect. Soft
  cover has its own icons.
- **API** at `game.modules.get("pf1-cover-and-sight").api`, published at `init`: cover, concealment,
  heights, floors, surfaces, sight over walls, icons, and the attack dialog. See API.md.
