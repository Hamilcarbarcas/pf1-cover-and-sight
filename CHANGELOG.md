# Changelog

All notable changes to this module are documented here. Release notes are taken from the section
matching each release tag.

## [Unreleased]

### Added
- **Sight over walls**: tokens see each other over walls lower than the line between them, drawn
  above the fog with an amber outline. Wall umbras keep the ground just behind a low wall fogged from
  above, with depth shading; opaque raised tiles and shadow-casting Floor Height tops are surfaces;
  roofs hide what is under them and stay out of explored fog; raised tiles show over walls per their
  **Reveal** setting; door icons follow the same rules. Wall umbras, reveals, and roofs seen from
  above need PF1 Lighting.
- **Floor Height** region behavior: tokens standing on the ground step up onto raised areas and back
  down off them during the move, at no movement cost. Optional **Cast Shadows**.
- **Tile options**: **Solid** tiles carry walls around their art up to their elevation; overhead
  options replacing Better Roofs (occlusion links, a tile hover fade switch, **Fade When Under**).
- **Vault Height**: a token's tallest steppable wall, separate from wall-height's Token Height; only
  a selected token with vision sets wall-height's lighting eye height.
- **Automatic Token Heights** from each actor's listed height, size, stature, and prone.
- **Cover between two tokens** (`api.cover.assess`, `api.cover.explain`): corner-to-corner lines
  as in the rules, judged by height with wall-height; low walls within 30 ft; partial cover when more
  than half the target shows (setting); total cover with no path past walls that block attacks;
  soft cover from creatures in the way, with size rules and a setting for prone or dead ones. Walls
  that block movement block attacks (windows included); a **Line of Effect** field on each wall
  (Auto, Cover only, None) overrides it.
- **Concealed** condition, normal or total (asked when set by hand; Invisible brings total; a buff's
  `totalConcealment` flag makes it total), and a rolled miss chance on each attack against a
  concealed target. Blind attackers treat every target as totally concealed; Blind-Fight (the
  `blindFight` boolean flag, or a feat by that name) rolls twice. Other modules can add pairwise
  concealment.
- API at `game.modules.get("pf1-cover-and-sight").api`, published at `init`.
- Moving from Astora Homebrew Mod, where these features started: settings copy over on first load,
  data stored there keeps working, and `api.migrate()` copies it for good (dry run by default).
