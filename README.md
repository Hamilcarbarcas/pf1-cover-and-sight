# PF1 Cover and Sight

Adds wall and token heights, sight over low walls, cover, and concealment to Pathfinder 1e.

**Manifest URL:** `https://github.com/Hamilcarbarcas/pf1-cover-and-sight/releases/latest/download/module.json`

## Requirements

- Foundry VTT v14
- Pathfinder 1e system v12.2 or newer
- [libWrapper](https://github.com/ruipin/fvtt-lib-wrapper)
- [PF1 Lighting](https://github.com/Hamilcarbarcas/pf1-lighting) v0.3.2 or newer

## Contents

- [Core features](#core-features)
  - [Cover](#cover)
  - [Concealment](#concealment)
    - [Miss chance](#miss-chance)
  - [Attack dialog](#attack-dialog)
  - [Icons on tokens](#icons-on-tokens)
  - [Sight over walls](#sight-over-walls)
    - [Wall umbras](#wall-umbras)
    - [Roofs and surfaces](#roofs-and-surfaces)
    - [Raised tiles](#raised-tiles)
  - [Wall and token heights](#wall-and-token-heights)
    - [Automatic token heights](#automatic-token-heights)
  - [Floor Height](#floor-height)
    - [Stepping onto tiles](#stepping-onto-tiles)
  - [Tile options](#tile-options)
- [Compatibility](#compatibility)
- [Known limits](#known-limits)
- [More](#more)
- [Credits](#credits)

# Core features

- Cover and concealment are automatically determined between tokens based on sight lines
- Tokens have icons showing relative cover and concealment from selected tokens
- Attack dialogs come with cover and concealment options, auto-populated by determined values
- Attacks with concealment have a miss chance button added to the cards
- Tokens and walls can carry their own height values
- Sight is calculated over low walls
- Ground just past a low wall is hidden from sight according to view angles
- Raised tiles can block sight from above or below them
- Tokens can automatically step up onto raised tiles or regions
- Tiles can have built-in walls up to their height

## Cover

Cover is worked out between two tokens from the walls, heights, and creatures between them. Lines run from
the attacker's best corner to the corners of the target's square. Each line counts how much of the
target's height is hidden along it, and the average sets the cover:

| Hidden | Cover |
| --- | --- |
| under 20% | None |
| 20% to under 50% | Partial (+2 AC) |
| 50% to under 90% | Cover (+4 AC) |
| 90% or more | Improved (+8 AC) |
| No open path to the target | Total |

The percentages can be changed in the settings, and partial and improved cover can be turned off (both
become +4).

- **Ranged attacks**, and melee attacks against a target that is not adjacent, count the whole space of a
  creature larger than one square. By default, lines run to every grid intersection in its space, edges
  included, which is closer to how much of it is really hidden. For the rules as written, set **Ranged cover
  and concealment for large creatures** to **Outer corners (RAW)**: only the four outer corners of its space
  count, for attacker and target.
- **Adjacent melee** uses the attacker's worst corner, and whichever of the target's squares is easiest
  to hit.
- **Creatures in the way** give soft cover, +4 at most, against ranged and reach attacks. Tiny or smaller
  creatures, and creatures more than one size smaller than the target, are not counted. By default, prone,
  unconscious, and dead creatures count only when larger than the target.
- **Walls** give cover if they block movement, so a closed window blocks attacks and a curtain does not.
  Solid tiles and the edges of Floor Height regions also give cover.

Wall configuration has a **Line of Effect** field for exceptions:

| Line of Effect | What it does |
| --- | --- |
| **Auto** (default) | Blocks attacks if the wall blocks movement |
| **Cover only** | Gives cover, but not improved or total. For bars, grates, and portcullises |
| **None** | Gives no cover |

## Concealment

Adds a **Concealed** condition. Turning it on asks for normal (20% miss chance) or total (50%). A buff that
grants it gives normal concealment, or total with the boolean flag `totalConcealment`. Invisible creatures
are totally concealed.

Concealment also comes from what the attacker can perceive:

| Situation | Concealment |
| --- | --- |
| The attacker cannot perceive the target (darkness, out of sight range, invisibility, behind a curtain) | Total |
| The target is in dim light and the attacker has no darkvision reaching it | Normal |
| Walls that block sight but not attacks hide at least half the target. Not for melee attacks against an adjacent target | Normal |
| The attacker is blinded | Total |

Blindsight that reaches the target ignores the first three rows, and an attacker who sees invisibility
ignores invisibility. Tremorsense only pinpoints: a target perceived by nothing else has total concealment.
Cover never gives concealment.

Darkness, dim light, and special senses count only when the attacker's token has vision enabled.

### Miss chance

An attack through concealment gets a **Concealment 20%: roll** button on its card (50% for total). Click
it if the attack hits. A roll at or under the chance is a miss. The attacker's owner or a GM can roll it.

**Blind-Fight** rolls twice and keeps the higher roll. It is recognized by the feat's name or the boolean
flag `blindFight`.

## Attack dialog

Attacks get a **Cover & Concealment** group in their dialog, filled in from the targets. The worked-out
choice is marked *(auto)*, and hovering the heading shows the reason for each target. Either choice can be
changed before rolling.

- Cover is applied to the attack roll as a penalty, so the total compares against the target's normal AC.
- Total cover asks for confirmation before attacking.
- With several targets, the worst cover and concealment among them are used.
- With no target, concealment starts at Total.
- Combat maneuvers show only concealment.
- An attack made without the dialog uses the worked-out choices, and does not ask about total cover.
- A target on another scene level is not worked out. Set it by hand.

**Improved Precise Shot** starts ranged attacks with cover (short of total) and concealment at None, and a
**Seeking** weapon starts with concealment at None. Both are recognized by name, or by boolean flags:
`ignoreCoverRanged` and `ignoreConcealmentRanged`, or `ignoreMissChance`.

## Icons on tokens

While you see through one token, the other tokens you can see show their cover and concealment from it in
their top-right corner. Hover an icon for its name and effect. Only you see them.

| Icon | Means |
| --- | --- |
| Blue half shield | Partial cover |
| Blue shield | Cover |
| Blue person | Partial soft cover: a creature in the way |
| Blue person with a shield | Soft cover: a creature in the way |
| Blue shield with a plus | Improved cover |
| Blue shield struck through, on black | Total cover |
| Teal eye | Concealment |
| Teal eye struck through, on black | Total concealment |

A GM whose view is not limited to a token sees icons only on targeted tokens, worked out from the selected
token. Nothing is shown with several tokens selected.

## Sight over walls

A token hidden by a wall gets a second check: a straight line from the viewer's eyes to the target's. If
the line passes over (or under) every wall in the way, the target is seen. It still has to be otherwise
able to be seen.

A token seen where the ground around it is not is drawn above the fog with an amber outline. The
ground around it remains fogged.

Walls with no height set behave as normal walls, blocking all sight.

### Wall umbras

A wall lower than the viewer's eyes hides the ground immediately behind it, referred to here as a
**wall umbra**. The hidden section is shorter the higher the vision source is above it and the closer
to the wall that vision source is.

- Explored ground in an umbra shows its current light level under a thinner fog, darkening as the
height of the blocked vision increases. Unexplored ground stays black, and is not explored unless the
viewer's vision extends all the way to the ground.
- A token in an umbra is hidden unless it is tall enough to be seen over the wall.
- **Minimum height to see** in the settings shortens umbras: ground counts as seen once the viewer
has vision lower than this value over the ground.

PF1 Lighting's **Obstructed ground memory** setting controls how thin this fog is.

### Roofs and surfaces

A visible, fully opaque tile above the ground is a **surface**, and so is the top of a
[Floor Height](#floor-height) region with **Affects Sight** on. Sight does not pass through a surface in
either direction, and from above it hides the ground just past its edge.

A surface tile with **Restricts Light** enabled (on its **Overhead** tab) is a **roof**:

- Tokens under it are hidden except where the roof is faded or cut away on your screen.
- Flying over it does not explore the rooms beneath, if the tile has an **Occlusion Mode** set.
- Door icons beneath it are hidden while you look down on it.

Transparent parts of a tile's image are open, going by the tile's **Alpha Threshold**. Gaps narrower than
half a grid square count as solid.

Surfaces have no sides, so a building still needs walls under its roof. To make a window that respects
height, draw two walls on the same line: a sill (0 to 3 ft) and a lintel (7 to 10 ft).

### Raised tiles

A tile higher than the viewer's eyes, such as a tower top behind a town wall, can show over the walls in
front of it. The tile's **Reveal** setting (**Overhead** tab) decides how much:

| Reveal | Shows |
| --- | --- |
| **Whole tile** (default) | The whole tile, once any part of it can be seen |
| **Seen part** | Only the part that can be seen over the walls |
| **Off** | Nothing beyond the normal view |

A revealed tile is lit by the light that reaches it, and is not added to explored fog. Use **Seen part**
for a single tile that wraps around a building.

## Wall and token heights

| Where | Field | What it does |
| --- | --- | --- |
| Wall | **Top**, **Bottom** | The heights the wall covers. Blank is unlimited |
| Token | **Token Height** | How far above its feet the token sees from. 0 uses the default from the settings |
| Token | **Vault Height** | The highest wall top the token steps over, and the highest tile it steps onto. 0 uses a share of Token Height, from the settings |
| Light, sound | **Range Top** | The highest elevation it reaches. Blank uses its own elevation |
| Scene | **Wall and token heights** | Turns heights off for that scene, so every wall blocks at full height |

A wall blocks a token's sight if it reaches the token's eyes, and its movement if it is higher than the
token's Vault Height. Walls with a height are labeled top / bottom on the Walls layer.

### Automatic token heights

With **Token heights from actor sheets** on, Token Height and Vault Height are filled in from the actor's sheet,
on its prototype token and on its tokens in every scene:

- The creature's height is the **Height** on its sheet (`5'10"`, `5' 6"`, or `5'`), doubled or halved for
  each step its current size is from its base size.
- With no height listed, it comes from the creature's size, starting from **Default Medium Creature
  Height**. Long creatures are half as tall as tall ones.
- Token Height is 95% of that height, and Vault Height 35% of Token Height. Both can be changed in the
  settings, which updates tokens except for heights set by hand.
- A creature lying down (prone, unconscious, or dead) counts as a third as tall. A petrified one still stands.

Heights update when the actor's height, size, or stature changes, or it lies down or gets up.

## Floor Height

A **region** behavior that marks raised ground, such as a stage or a plateau. Tokens step up onto it as
they walk in and back down as they walk out, at no movement cost.

1. Draw a region over the raised area.
2. Set the region's **top** elevation to the height of the floor, and its **bottom** to where the area
   stands (usually 0).
3. Add the **Floor Height** behavior.

| Control | What it does |
| --- | --- |
| **Affects Sight** | Sight uses the floor's height: walls on it are measured from its top, and its edge hides the lower ground past it. Off by default |

- Only tokens standing on the ground follow the floor. A flying token, or a move that sets its own
  elevation, is left alone. A teleport lands on the floor.
- Where regions overlap, the highest top wins.
- A token whose feet are below a region's bottom walks under it. For a 10 ft landing at the top of
  stairs, set the region from 7.5 to 10: tokens on the 7.5 ft step go up onto it, and tokens on the
  ground pass beneath.
- Regions count only on the scene levels they are in.
- A region does not block anything at its edge. Draw a wall along a cliff.
- The token's center decides whether it is on the floor.
- Changing or deleting a region does not move the tokens already standing on it.

### Stepping onto tiles

Tokens step onto a **Solid** tile the same way, with no region needed, when its elevation is no more than
their Vault Height above where they stand. They step down under the same limit, so a token walking off a
20 ft tile keeps its elevation.

## Tile options

Fields on a tile's **Overhead** tab:

| Control | What it does |
| --- | --- |
| **Solid** | Gives the tile walls around its art, from the floor up to its elevation. They move, turn, and resize with the tile. On by default. **Turn it off for roofs**, or the overhang keeps tokens out of the building |
| **Reveal** | How the tile shows over walls. See [Raised tiles](#raised-tiles) |
| **Occlusion Link** | Any name. Tiles that share it fade together |
| **Link Source** | This tile makes the others with its link fade. A tile that is not a source only fades along with them |

Only visible, fully opaque tiles above the floor of their level get walls. A solid tile that is low
enough to step over does not stop movement.

**Which tokens fade tiles:** a player's overhead tiles fade for the tokens they control, or for every
token they own when they control none.

**Tokens over low tiles:** a token beside or partly over a **Solid** tile is drawn on top of it when the
tile is no higher than 75% of the token's height. The share can be changed in the settings.

**Tile hover fade** in the settings turns off Foundry's fading of overhead tiles under the pointer.

# Compatibility

**Better Roofs** conflicts with the [tile options](#tile-options), which stay off while it is active. Its
settings are not carried over:

| Better Roofs | This module |
| --- | --- |
| Occlusion link fields | **Occlusion Link** and **Link Source** |
| Reveals Fog of War | **Reveal** |
| Hover fade | **Tile hover fade** |

A roof that cuts away along sight from outside and fades once a token is under it is a Foundry option:
select both **Fade** and **Vision** in the tile's **Occlusion Modes**.

# Known limits

- Two limited-sight walls in a row (hedges) hide nothing behind them from above.
- A wall with a gap beneath it can show a token whose top is behind the wall.
- Light does not reach over walls.
- Only the center of a target is checked, at eye height, so a large creature partly past a wall can stay
  hidden in some cases.
- A token tall enough to have its eyes above a roof it stands under sees the roof, not the area it is
  standing in.
- Lights that grant vision show their whole area, wall umbras included.
- Sight over walls, umbras, and roofs work within the scene level being viewed.

# More

- **[API.md](API.md)** - Cover, concealment, heights, and floors for other modules and macros, and the
  console commands for checking why something is or is not seen.

# Credits

The Concealed condition's icon is *Dodging* by Lorc, from [game-icons.net](https://game-icons.net),
licensed [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
