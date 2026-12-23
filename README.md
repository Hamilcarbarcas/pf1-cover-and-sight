# PF1 Cover and Sight

**Manifest URL:** `https://github.com/Hamilcarbarcas/pf1-cover-and-sight/releases/latest/download/module.json`

## Requirements

- Foundry VTT v13
- Pathfinder 1e system v11.11
- [libWrapper](https://github.com/ruipin/fvtt-lib-wrapper)
- [Wall Height](https://github.com/theripper93/wall-height), optional: without it this module provides wall and token heights itself
  ([Wall and token heights](#wall-and-token-heights)).
- [PF1 Lighting](https://github.com/Hamilcarbarcas/pf1-lighting), recommended: wall umbras, raised-tile
  reveals, and roofs seen from above need it. Without it, seeing over walls still works.

## Contents

- [Overview](#overview)
- [Sight over walls](#sight-over-walls)
  - [What changes](#what-changes)
  - [When a token can be seen](#when-a-token-can-be-seen)
  - [What it looks like](#what-it-looks-like)
  - [Looking down over a wall](#looking-down-over-a-wall)
  - [Roofs](#roofs)
  - [Raised tiles](#raised-tiles)
  - [Known limits](#known-limits)
- [Floor Height](#floor-height)
  - [Setting one up](#setting-one-up)
  - [Who follows the floor](#who-follows-the-floor)
  - [Stacked floors](#stacked-floors)
  - [Stepping onto tiles](#stepping-onto-tiles)
  - [Cliffs and tall platforms](#cliffs-and-tall-platforms)
  - [Floors and sight](#floors-and-sight)
  - [Known limits](#known-limits-1)
- [Tile options](#tile-options)
  - [The tile sheet](#the-tile-sheet)
  - [Which tokens fade tiles](#which-tokens-fade-tiles)
  - [Tokens beside low tiles](#tokens-beside-low-tiles)
  - [Moving from Better Roofs](#moving-from-better-roofs)
  - [Known limits](#known-limits-2)
- [Cover](#cover)
  - [How it is worked out](#how-it-is-worked-out)
  - [Which walls count](#which-walls-count)
- [Concealment](#concealment)
  - [Concealment from the scene](#concealment-from-the-scene)
  - [Miss chance on attack cards](#miss-chance-on-attack-cards)
- [Icons on tokens](#icons-on-tokens)
- [In the attack dialog](#in-the-attack-dialog)
- [Token heights](#token-heights)
  - [Wall and token heights](#wall-and-token-heights)
  - [Vault height](#vault-height)
  - [Automatic token heights](#automatic-token-heights)
- [Settings](#settings)
- [Moving from Astora Homebrew Mod](#moving-from-astora-homebrew-mod)
- [API](#api)
  - [Sight over walls API](#sight-over-walls-api)
  - [Floor Height API](#floor-height-api)
  - [Tile options API](#tile-options-api)
  - [Cover API](#cover-api)
  - [Concealment API](#concealment-api)
  - [Attack API](#attack-api)
  - [Icons API](#icons-api)
  - [Token heights API](#token-heights-api)
  - [For other modules](#for-other-modules)
- [Credits](#credits)

## Overview

Height-aware sight for Pathfinder 1e. Tokens see each other over walls lower than the line between
them, the ground just behind a low wall stays fogged, raised tiles and Floor Height regions act as
surfaces, and tokens step up onto raised floors. The Concealed condition carries a rolled miss chance
on attack cards. Cover between two tokens is worked out from walls, heights, and creatures in the
way; the attack dialog's cover and concealment choices, and the icons on tokens, are planned.

## Sight over walls

Tokens see each other over walls that are lower than the line between them. A creature standing on
a ledge behind a 10 ft wall can see over it, and now whoever is on the other side can see the
creature back, if the geometry allows. Looking down over a wall works the other way too: the ground
right behind it stays hidden, and so does anyone crouched there.

### What changes

The height filter (Wall Height's, or this module's without it) gives each token's vision a single
height, its eye level. A wall below that eye is
ignored completely, and a wall that reaches it blocks completely. So a raised token sees over a
wall, but a token below the top of that wall can never see the raised one back, however far away
it stands.

With this on, a token that would be hidden gets one more check: a straight line from the observer's
eye to the token. If that line passes over (or under) every wall in the way, the token is seen.

Everything else about seeing still applies. The token has to be within sight range, lit or within
darkvision, and in front of a creature with a limited vision cone.

### When a token can be seen

It depends on how far the observer is from the wall, not just on how close the token is to it.

With a 6 ft eye, a 10 ft wall, and a target whose top is at 11 ft, the target is visible when it is
within a quarter of the observer's distance to the wall on the far side:

| Observer distance from wall | Target visible if within this far past the wall |
| --- | --- |
| 5 ft | 1.25 ft |
| 30 ft | 7.5 ft |
| 60 ft | 15 ft |

Standing right against a wall makes it harder to see over, not easier.

Walls without a height block at any height, as they always have. A wall with a bottom set (an
overhang, a portcullis raised off the floor) can be seen under.

### What it looks like

The ground behind the wall stays fogged. Only the token itself appears, drawn above the fog with a
steady amber outline, so players can tell it is a glimpse over a wall rather than a clear view.

### Looking down over a wall

From above, a wall lower than your eyes hides the ground just behind it: the closer the ground is to
the wall, the steeper you would have to look down to see it. That hidden strip is a **wall umbra**.
It is never explored by looking from up there, for ordinary sight and darkvision alike, but it is
not drawn like ground behind a full wall: you are looking straight across it, so it shows its current
light level under thinner fog than ordinary (PF1 Lighting's *Obstructed ground memory* slider sets
how thin), never brighter than if you could see it. Unexplored ground in it stays black. It fades
with depth: right behind the wall, where the hidden part reaches highest, it is fogged like ground
behind a full wall, and it lightens toward its far edge, where your sightline meets the ground. A low
hedge hides little anywhere, so its umbra stays light throughout.

How deep it runs depends on how high your eyes are above the wall's top. A lookout with eyes 2.7 ft
above an 8 ft wall loses about three times their distance from the wall behind it; a lookout much
higher up loses only a little.

The world setting **Minimum height to see** loosens this: ground counts as seen once you could see
that high above it. At 3 ft, the 8 ft wall above hides five-eighths as much (only 5 ft of it stands
above the 3 ft mark), and a wall no taller than 3 ft hides no ground at all. A token standing in the
strip this reveals is seen, even one shorter than the setting.

A token standing in a wall umbra is hidden, unless it is tall enough for its top to show over the
wall, in which case it appears with the same amber outline. A token partly out of the umbra is seen
normally.

A raised token over lower shadowed ground is drawn whole: a token on a crate keeps its art where it
hangs over the crate's own shadow, and the shadow stays on the ground around it.

The ground height behind the wall comes from [Floor Height](#floor-height) regions with **Cast
Shadows** on, so a raised stage behind a wall shortens the hidden strip. Draw floor regions along the
walls that bound them.

A raised region's own edge does not hide anything. Where it should (the top of a cliff), put a wall
along that edge at the region's height.

### Roofs

Every tile above the ground at full opacity, and not hidden, is a **surface**: a horizontal wall at
its elevation. So is the top of every Floor Height region with **Affects Sight** on. A surface tile
with **Restricts Light** (on the tile's Overhead tab) is a **roof**, which also hides tokens beneath
it. Nothing else needs setting up.

- **Nobody sees through a surface.** A creature flying over a building does not see the tokens
  inside, nor a token under a deck; a creature indoors does not see a flyer through the ceiling or
  someone standing on its roof.
- **From above, a surface hides the ground just past it**: its own outline, projected away from you
  onto whatever lies lower. Surfaces are open-sided; the walls under a roof do the rest, as they
  would anyway. The walls under a roof hide nothing from up there, since all you see is the roof.
- **Each surface gets the umbras that land on it, at its own height.** A low wall's hidden strip runs
  shorter across a raised stage or a lower roof than across the ground, and nothing hides a surface
  that is as high as whatever would cast on it: a roof's own edges, a lower roof beside it, and a
  garden wall in front of it never fog the roof. A tower taller than the roof still does.
- **Windows work** if built as two walls on the same line: a sill (say 0 to 3 ft) and a lintel (7 to
  10 ft). A token deeper inside than a sightline through the window can reach is cut off by the
  lintel, or by the roof if there is none. To let players below the roofline see into a room through
  its window, set the roof tile's occlusion mode to **Vision**.
- **A token under a roof is only ever shown where the roof is cut away on your screen**: faded, or
  cut open by one of your tokens inside under a Vision or Radial roof. A token you would see through
  a window from above the roofline stays hidden, since the roof is drawn over it.
- **Flying over a building does not explore it.** Its roof shows, but the rooms under the roof stay
  unexplored until a token actually sees inside: through a door or window, or under the roof. This
  applies to roof tiles with an **Occlusion Mode** set; a tile with none is never treated this way.
- **Door icons follow the same rules.** A door's icon shows whenever you can see either side of the
  door, even with your eyes above the door's top. It stays hidden under a roof you are looking down
  on, and behind a wall whose hidden strip covers it. A door above your eyes (a balcony seen from the
  street) still shows no icon.

A tile below full opacity is not a surface. Its shape is traced from the visible part of its image,
so transparent corners and margins (beside the stem of a T-shaped roof, say) are open ground. The
tile's **Alpha Threshold** decides how opaque a pixel must be to count. Gaps narrower than half a
square, such as the cracks between a boardwalk's planks, count as solid; a wider opening (a
stairwell, a courtyard) stays open.

### Raised tiles

A tile above your token's eyes, behind a wall that would normally fog it (a tower top behind a town
wall, a roof seen from the street), can show over that wall. Each tile's **Reveal** setting (on its
Overhead tab, from [Tile options](#tile-options)) decides how:

| Reveal | Shows |
| --- | --- |
| **Whole tile** (default) | All of the tile, once any of it is in your view: its eave from the street, or any part that clears the walls in front of it, like rooftops over a town wall. |
| **Seen part** | Only what you could really see over the walls in the way: a strip from the tile's near edge, longer the farther back you stand. |
| **Off** | Nothing beyond your normal view. |

A revealed tile is lit by whatever light reaches it, or seen by darkvision within range, and is
**never added to explored fog**: when you lose sight of it, it fogs over again, and the inside of a
building stays unexplored. Nothing beneath a tile is ever revealed: the edge of the art is trimmed by
a couple of pixels, and a tile that is faded or hovered on your screen, or cut open around a token
without vision, reveals nothing. A **Vision** roof cut away along your tokens' sight still shows
everywhere else: the cut only shows ground you can see anyway.
Nothing is revealed past where a fog or another Limits region ends your sight, in either mode. A
single tile that wraps around a building (scaffolding merged into one tile) should be **Seen part**:
as **Whole tile**, seeing its near side shows its far side through the building.

### Known limits

- **Rows of limited walls (hedges) hide nothing behind them from above.** One limited wall is seen
  past, so it casts no umbra, but two in a row should, and do not yet.
- **A wall with a gap beneath it** can show a token whose top is actually behind the wall.
- **Lights that grant vision** reveal their whole area to everyone, wall umbras included.
- **The aim point is the target's eye, at its center.** Automatic token heights are 95% of the
  creature's height, and only the center of the token is checked, so a head that barely clears a
  wall, or a large creature only partly past it, can stay hidden.
- **Light does not reach over walls.** A light on the observer's side of the wall does not light the
  far side. A target lit only by such a light, and outside darkvision range, stays hidden.
- **Blindsight, blindsense, and lifesense are unchanged.** They are not sight, and work as before.
- **Surfaces are open-sided.** A sightline can pass under a roof's edge wherever no wall stands
  beneath it, so draw a building's walls even where its roof covers them.
- **A token whose eyes are above a roof sees the roof, not the rooms**, even standing under it: the
  roof does not fade or cut away for it. A creature tall enough to put its eyes through a roof sees
  only roofs.

## Floor Height

Mark an area whose ground is raised (a stack of crates, a stage, a plateau) and tokens step up onto
it as they walk on, and back down as they walk off. Their elevation changes at the edge of the area,
part way through the move, without adding to the distance moved.

### Setting one up

1. Draw a Region over the raised area.
2. Set the region's **elevation**: the bottom where the area stands (usually 0) and the **top at the
   height of the floor**. A 5 ft stack of crates is a region from 0 to 5. Tokens always stand on the
   top; the bottom decides who can step onto it (see [Walkways and bridges](#walkways-and-bridges)).
3. Add the **Floor Height** behavior. The region's top is the floor.
4. Turn on **Affects Sight** if players looking over or past the raised area should see it at its real
   height (see [Floors and sight](#floors-and-sight)). It is off by default. Turn it on for every
   tier of stepped ground, such as an amphitheater or terraces.

Floor heights do not have to match the grid: a 2.5 ft step next to a 5 ft one works, including when
moving one square at a time with the arrow keys.

A region with no top set cannot be a floor; the GM gets a warning naming it.

Draw the region along the walls that bound the area where there are any, so its edge and theirs
match. Other features that ask how high the ground is rely on that.

### Who follows the floor

A token follows the floor when it is **standing on the ground it is leaving**: its elevation matches
the floor under it. That covers walking, crawling, climbing, and anything else that moves along the
ground.

- **A flying token keeps its height.** A token at 30 ft passing over a 5 ft crate is not standing on
  anything, so nothing changes.
- **Changing elevation yourself wins.** A move that sets its own elevation is left alone.
- **Teleports land on the floor.** A token that blinks onto a stage arrives at the stage's height.
- **Macros and other direct moves** that set a position without an elevation also land on the floor
  at the destination.

The step up or down is a free, instant hop at the edge of the area, so walking onto a crate is still
a 5 ft step and costs no extra movement. Undoing the move undoes the hop.

### Stacked floors

Regions can overlap. Where they do, the highest top wins: a crate on a stage lifts a token to the
crate's height while it stands on the crate, and back down to the stage when it steps off.

### Walkways and bridges

A token whose feet are below a region's bottom walks **under** it, not onto it. For a platform with
open space beneath, raise the region's bottom off the ground:

- Stairs up to a 10 ft landing: each step is a region from 0 to its height (2.5, 5, 7.5), and the
  landing is a region from **7.5 to 10**.
- A token climbing the stairs reaches 7.5, which is the landing's bottom, so it steps up onto the
  landing at 10.
- A token walking along the ground below is at 0, under the landing's bottom, so it passes
  underneath at 0.

The landing's bottom must be no higher than the top step, or tokens on the stairs pass under it too.
The gap between the ground and the bottom is the headroom beneath; how tall the walker is does not
matter.

### Stepping onto tiles

Tokens step up onto a low **Solid** tile as they walk over it, and back down off it, as with a Floor
Height region but with nothing to draw. A 6 ft creature (Vault Height 2) crossing a 2 ft crate rises to
2 ft while it is on the crate, so it shows on top of it rather than under it.

- The tile's elevation must be no more than the token's [Vault Height](#vault-height) above where the
  token stands. A taller one is left alone: its walls stop the token as before.
- Stepping down has the same limit. A token walking off a 20 ft tile keeps its height instead of dropping.
- A token flying, or moved with an elevation of its own, is left alone, and so are mounted riders, who go
  where their mount does.
- The token's center decides when it is on the tile.
- Stacked tiles work as stairs, but a tile's walls are judged from where the move started: climb one
  step per move.
- Tiles with **Solid** unchecked (roofs) are never stepped onto.

### Cliffs and tall platforms

The region raises tokens; it does not block movement or sight at its edge. Where the edge should
behave like a wall (a 30 ft cliff face), put a wall along it with the matching height, the same as
any other wall. A crate needs nothing.

### Floors and sight

With [wall umbras](#looking-down-over-a-wall) on, the behavior's **Affects Sight** option decides
whether sight uses the floor's height.

- **On:** walls are measured from the top of the floor, so a 20 ft wall on a 20 ft floor hides nothing
  on that floor. The floor's edge also hides the lower ground just past it from anyone looking down.
- **Off (the default):** sight ignores the floor and uses whatever ground is under it. A 20 ft wall on
  a 20 ft floor then hides ground as a full 20 ft wall would.

Either way, tokens still step up onto it.

### Known limits

- **Tokens already on a floor stay put when it changes.** Deleting or lowering a region leaves tokens
  that were standing on it at their old height until they are moved by hand, and a region drawn under
  a token does not lift it until it moves.
- **The center decides.** A Large creature half on a stage is on the stage if its center is.
- **Climbing rules are not applied.** Stepping up is free. Add core's *Modify Movement Cost* behavior
  to the same region if climbing onto it should cost more.

## Tile options

Tile settings: solid tiles that carry their own walls, and overhead behaviors that replace Better
Roofs (tiles that fade together, a switch for Foundry's hover fade, and a roof that cuts away along
your tokens' sight from outside but fades whole once a token is under it).

**Better Roofs must be disabled.** While it is active these options stay off, and the GM gets a
warning on load. Both would change the same fading behavior.

### The tile sheet

Five fields on a tile's **Overhead** tab, right under **Occlusion Mode**:

| Field | Does |
| --- | --- |
| **Solid** | On by default. The tile gets walls around its art, from the floor beneath it up to its elevation, which everything in the game treats as walls you drew: they block vision, light, sound, and movement, by height. They move, turn, resize, and change height with the tile, and vanish when it is deleted. Tokens step onto it when it is within their Vault Height ([Stepping onto tiles](#stepping-onto-tiles)), and are drawn over it when it is low enough beside them ([Tokens beside low tiles](#tokens-beside-low-tiles)). Set a crate's elevation to its height. **Uncheck it for roofs**, or the roof's overhanging edge becomes a wall that keeps tokens out of the building. |
| **Reveal** | *Whole tile* (default), *Seen part*, or *Off*: how this tile shows over walls to a token whose eyes are below it. See [Raised tiles](#raised-tiles). Replaces Better Roofs' *Reveals Fog of War*, lit by real lights and never explored. |
| **Fade When Under** | Shown for **Vision** occlusion only. From outside, the roof cuts away only where your tokens can see, as Vision normally does. Once one of your tokens is under it, the whole roof fades, so the building's whole interior shows. |
| **Occlusion Link** | Any name. Tiles sharing it fade together when a *link source* among them fades. |
| **Link Source** | Marks this tile as one that makes the others with its link fade. A tile that is not a source fades with them but does not set them off. |

Typical use: a two-part roof, with both parts sharing a link and both marked as sources, so walking
under either fades both.

### Which tokens fade tiles

For players, only the tokens they control fade overhead tiles while they control any. With none
controlled, every token they own does, as in Foundry. So a token left inside a building no longer
fades the roof while you control another standing on it. The GM's tokens behave as in Foundry.

### Tokens beside low tiles

A token standing beside or partly over a **Solid** tile is drawn on top of it when the tile is low
enough for the token: no more than **Tokens over low tiles** (75% by default) of the token's height
above its feet. A 6 ft creature next to a 4 ft crate is drawn over the crate, its head showing above
it; next to a 5 ft wall it is still drawn under the wall. Foundry would draw both over the creature,
since it goes by elevation alone.

- Only the drawing changes. The token's elevation, its sight, and the tile's walls are as before, and
  a roof over the token still fades as usual.
- A token on top of a crate (see [Stepping onto tiles](#stepping-onto-tiles)) is already drawn over it.
- The token's height is its Token Height, the same one it sees from.
- Set the setting to 0 to leave drawing order to Foundry.

### Moving from Better Roofs

Better Roofs' settings are not carried over; re-enter them on each tile:

- Its occlusion link fields become **Occlusion Link** and **Link Source**, with the same meaning.
- Its hover fade setting becomes **Tile hover fade**.
- Its **Reveals Fog of War** becomes **Reveal**, on by default as *Whole tile*, shown lit by real
  lights instead of full-bright.

### Known limits

- **Fade When Under lags a token by a moment.** Foundry waits 50 ms before deciding a token is under
  a tile, so the switch from cut-away to faded follows that.
- **A token counts as under a roof by its own footprint**, the same test Foundry uses for Fade.
- **Solid only for visible, fully opaque tiles above the ground.** A hidden, see-through, or
  floor-level tile gets no walls.
- **Low walls do not stop walking.** Like any wall with a height, a solid tile only blocks a token
  whose height it fully covers: a 3 ft crate stops sight over it at low eye heights, not a Medium
  token's movement. Draw a wall for a crate that must block movement.
- **Editing a solid tile refreshes vision and lighting** once it is dropped, the same as moving a
  wall: a brief hitch on a heavily lit scene. Nothing happens while dragging.
- **Walls follow the art's outline, simplified.** A small notch in the art may be smoothed over.
- **Tokens over low tiles goes by the tile's bounding box.** A token near a tile with an irregular
  outline can be drawn over it without touching its art; nothing looks different, but it is also drawn
  over anything lower than that tile's top in the same spot, such as another token flying below it.
- **Occlusion links need libWrapper.** Without it links do nothing, with a line in the console
  saying so; the other options still work.

## Cover

Cover is worked out between two tokens: you can have cover against one creature and not another.
In this version it is something to ask for (the API and its overlay below); the attack dialog and the
token icons come next.

### How it is worked out

- **Four lines.** For ranged attacks and reach, lines run from a corner of the attacker's square to
  the four corners of the target's square. The attacker gets its best corner, and against a big
  target its most favorable square. Each line is judged only up to where it first touches the
  target's square.
- **How much each line hides.** Where a line touches the target's square, every wall it crossed is
  projected from the attacker's eyes onto the target's height there: a wall close to the target
  hides almost its own height of it, a wall near the attacker hides little, and a wall with a gap
  under it (a window's lintel) hides only the part it covers. With heights off for the scene, every
  wall is full height.
- **The average of the four lines** sets the grade:

  | Hidden (average) | Cover |
  | --- | --- |
  | under 20% | none |
  | 20% to under 50% | **partial** (+2 AC) |
  | 50% to under 90% | **cover** (+4 AC) |
  | 90% or more | **improved** (+8 AC) |

  So a wall corner blocking one line of four (25%) is partial, and a 3 ft wall right in front of a
  4 ft creature is cover. Settings turn partial and improved off (each becomes cover).
- **Total cover:** no straight path from any part of the attacker to any part of the target past
  walls that block attacks. A gap of any width counts as a path, so an arrow slit leaves the archer
  behind it improved cover, not total.
- **Creatures in the way** count against ranged attacks and reach (not adjacent melee), and give at
  most cover (+4): **soft cover**. Each is a round body of its own height in the middle of its space
  (60% of its width, a setting), so a line skimming the edge of a neighbor's square doesn't count.
  Not counted: Tiny or smaller creatures, creatures more than one size smaller than the target, and
  (setting) prone, unconscious, or dead creatures unless they are larger than the target. A **mount** gives no
  cover to its rider, nor to anything its rider attacks (with a riding module that tells this one
  who rides what; astora's Mounting does).
- **Adjacent melee:** every corner of the attacker's square counts, so its worst corner decides (the
  rules let any line give cover in melee). Each side picks its most favorable square.

### Which walls count

A wall that **blocks movement** blocks attacks: a solid wall, and also a window, which you see through
but can't shoot through (total cover while still seen). A wall that blocks only sight (a curtain)
gives no cover. Open doors give none. Solid tiles count like walls, and so does the border of every
[Floor Height](#floor-height) region, from the region's bottom to its top (for cover only: it still
doesn't block sight or movement).

Each wall gets a **Line of Effect** field in its configuration, under Movement:

| Line of Effect | Does |
| --- | --- |
| **Auto** (default) | Blocks attacks if it blocks movement. |
| **Cover only** | Gives cover, never more (no improved or total): bars, grates, a portcullis. |
| **None** | Gives no cover. |

## Concealment

A **Concealed** condition, normal (20% miss chance) or total (50%).

- **Turning it on by hand** asks which. The choice shows in the effect's name: *Concealed (Total)*.
- **Invisible** creatures are totally concealed (Invisible brings Concealed with it), except from an
  attacker who perceives them anyway: see invisibility, blindsight, tremorsense (see below).
- **A buff** that grants Concealed is normal unless the buff has the boolean flag `totalConcealment`
  (Advanced tab → Boolean Flags).
- **Its rules page** is in this module's **Cover and Sight Rules** compendium.

### Concealment from the scene

Concealment between two tokens is also worked out from where they stand, against the attacker's
own senses:

- **Can't perceive it at all:** total concealment. Out of sight range, in darkness without
  darkvision, invisible without see invisibility, behind a curtain, or hidden from that observer by
  PF1 Selective Vision (Stealth). Walls that give cover, and creatures in the way, don't count here:
  they give cover, never concealment.
- **Dim light,** seen only by light (no darkvision reaching it): concealment. Low-light vision counts
  through PF1 Lighting's own light levels. The light level is the one most of the target is in.
- **Behind walls that hide but don't stop attacks:** concealment, when such walls hide at least half
  the target, judged with the same four lines as cover. A curtain or illusory wall (blocks sight,
  not movement), or vegetation drawn as limited sight with Line of Effect set to None.
  Never in adjacent melee.
- **Blindsight or tremorsense** reaching the target: no concealment from any of these, and
  invisibility doesn't count.

Perception needs PF1 Lighting and an attacker token with vision turned on. Without either (a GM's
NPC with vision off, say), only walls count, and invisibility stays total concealment.

### Miss chance on attack cards

When you attack through concealment, each attack on the card gets a **Concealment 20%: roll** button
with its other buttons (50% for total concealment). Click it once the attack hits: it rolls
percentile and the button shows the result, *Concealment 20%: 37 – hits*. A roll at or under the
chance misses. The attacker's owner or the GM can roll it.

- A **blinded** attacker treats every target as totally concealed.
- **Blind-Fight** rolls twice and keeps the higher roll. A feature counts as Blind-Fight if it has the
  boolean flag `blindFight`, or is a feat named Blind-Fight.
- With several concealed targets, the worst concealment applies.
- Other modules can add concealment that depends on who is attacking (fog between the two, say); see
  [Concealment API](#concealment-api).

## Icons on tokens

While you see through a single token (you control one with vision, or as a player you have only one
token seeing), every other token you can see shows its cover and concealment **against that token**,
as icons in its **top-right corner**, apart from its buff and condition icons (top left), since they
describe a relationship between two tokens rather than the creature itself:

| Icon | Means |
| --- | --- |
| Blue half shield | Partial cover |
| Blue shield | Cover |
| Blue person | Partial soft cover: a creature in the way |
| Blue person with a shield | Soft cover: a creature in the way |
| Blue shield with a plus | Improved cover |
| Blue shield struck through, on black | Total cover (seen but can't be attacked, as through a window) |
| Teal eye, low vision | Concealment |
| Teal eye struck through, on black | Total concealment (shown only when the token is drawn at all) |

Totals are drawn inverted, the color on a black square, so they stand out. Point at an icon for its name and effect. They're not buffs or
effects, and only you see them. Adjacent tokens use the melee rules, others the ranged ones. With
several tokens selected, nothing is shown. The icons update a moment after anything changes
(tokens, walls and doors, lights, regions, conditions and buffs), and once a moving token has stopped.

**In god's eye,** when no token's vision is being drawn (the scene's token vision off, or a GM whose
selected token doesn't become their view, as pf1-lighting's GM observer setting allows), the token
you have selected (one, with or without vision) is the one they're relative to, and only the tokens
you **target** get icons. They follow your targets as they change, including while you move an area
into place with live targeting on.
**Cover and concealment icons on tokens** (a setting for each player) turns them off.

## In the attack dialog

Every action with an attack roll gets a **Cover & Concealment** group in its dialog, with two
choices filled in from the targets:

- **Cover:** None, Partial (+2), Cover (+4), Improved (+8), or Total.
- **Concealment:** None, Concealment (20%), or Total (50%).

The worked-out choice is marked *(auto)*; hover the heading for why, one line per target. Change
either to override it. With several targets, the worst of each is chosen. A choice you leave alone
is worked out again once the attack's targets are final, after a template is placed: a thrown splash
weapon is judged against the creature it hits directly. With **no target**,
concealment starts at Total (you're attacking a square). Combat maneuvers show only concealment,
since cover adds to AC, not CMD.

- **Cover** goes on the attack roll as a penalty, *−4 [Cover]*, so the total compares straight against
  the target's normal AC, critical confirmations included.
- **Total cover** asks before attacking (there's no line of effect), with **Attack anyway** or
  **Cancel**.
- **Concealment** sets the miss chance button on the card (none for None).
- The card shows a tag for each: *Cover +4*, *Concealment 20%*.
- **Improved Precise Shot** (boolean flags `ignoreCoverRanged`, `ignoreConcealmentRanged`, or a feat
  by that name): ranged attacks start with less than total cover and concealment at None. A
  **Seeking** weapon (flag `ignoreMissChance`, set by PF1 Magic Equipment, or "seeking" in its name)
  starts concealment at None.
- An attack with no dialog (shift-click, NPC auto-rolls) uses the worked-out choices; total cover
  doesn't ask.

## Token heights

### Wall and token heights

Wall tops and bottoms, each token's Token Height, and each light's and sound's Range Top are stored in
[Wall Height](https://github.com/theripper93/wall-height)'s data on walls, tokens, lights, sounds and scenes. While Wall Height is active, it does the
height work. When it is not, this module does the same from the same data, so nothing is converted
either way and you can turn Wall Height back on at any time:

- A wall stops a token's sight and light only if it reaches the token's eye, and stops its movement
  only if it reaches above the token's Vault Height (or Token Height). Lights and sounds pass over or
  under walls by their own elevation and Range Top.
- **Wall Config** has Top and Bottom, **Token Config** has Token Height with Vault Height under it,
  light and sound configuration has Range Top, and **Scene Config** has a switch that turns heights
  off for that scene.
- On the Walls layer, each wall with a height is labeled top / bottom.

Wall Height's token height settings are copied into this module's (see [Settings](#settings))
whenever a GM loads the world with Wall Height on, and on the first load without it, so eye heights
don't change when you switch.

Not carried over from Wall Height: its *advanced lighting* switch (every light here uses its own
height, as Wall Height does with that switch on), and its hiding of darkness regions and door icons by
the selected token's eye height (door icons here follow this module's roof and umbra rules). Other
modules that check whether Wall Height itself is active, such as routinglib and Rideable, lose their
height features without it.

### Vault height

**Token Height** alone sets both sight and movement: a token with Token Height 5 sees
from 5 ft above its feet and can step over any wall whose top is lower than that. **Vault Height**,
a field added under Token Height in the token's configuration, sets the movement half separately:
the tallest wall top the token can step over, or tile it can step onto, in units above its feet. A top
at exactly that height counts. 0 or unset uses Token Height.

With Wall Height active, only a selected token **with vision** sets the eye height ambient lights
are traced from. Wall Height otherwise falls back to any selected token, so a GM selecting or moving a sightless NPC
re-traced every light from its eyes, a whole-map flash in the GM's view. With only sightless tokens
selected, lighting stays as it is with nothing selected. Lights a token carries are unaffected: its
own light uses its own height, and a PF1 Lighting light effect uses the bearer's eye height.

### Automatic token heights

With **Automatic Token Heights** on, an actor's Token Height and Vault Height are worked out from
its sheet and written to its prototype token and its tokens in every scene:

1. **Listed height** (Height on the sheet, written like `5'10"`, `5' 6"`, or `5'`). If the actor's
   size has been changed from its base size (Enlarge Person, say), the height scales by ×2 per size
   step: a Medium creature listed at 5 ft is 10 ft while Large.
2. **Otherwise from size**: **Default Medium Creature Height** doubled per size above Medium and
   halved per size below. Long creatures are half as tall as tall ones of the same size.

Token Height is 95% of that height (the eyes) and Vault Height a third of it. A creature lying down (prone,
unconscious, or dead) counts as a third as tall; a petrified one still stands. Heights update when the
sheet's height, size, or stature changes, when one of those conditions is applied or removed, and when an item with a size Change is added, removed, toggled, equipped, or
edited. An actor whose height can't be worked out keeps whatever its tokens had.

## Settings

| Setting | Default | Does |
| --- | --- | --- |
| **Sight over walls** | On | Off restores plain height filtering: walls block at full strength for anyone whose eye is below their top. |
| **Wall umbras** | On | Off shows the ground behind low walls again, and tokens standing there. Needs *Sight over walls* on. |
| **Reveal tiles** | On | Off stops raised tiles showing over walls. Needs PF1 Lighting. |
| **Work out wall umbras in the background** | On | Per client. Keeps movement smoother on busy scenes by working out wall umbras on a separate thread. They trail a moving token by a moment, and catch up when it stops. |
| **Wall umbra full-fog height** | 6 | How high (ft) the hidden part of an umbra must reach before it is fogged like ground behind a full wall. Lower parts fade lighter. 0 draws every umbra at its lightest. |
| **Minimum height to see** | 0 | Ground behind a low wall shows once a token can see this high (ft) above it. 0 means the ground itself must be in sight. |
| **Floor height** | On | Off stops tokens following floors. Regions keep their behavior and pick it up again when it is turned back on. |
| **Step onto low tiles** | On | Tokens step up onto Solid tiles within their Vault Height, and back down. Needs *Floor height* on. |
| **Tokens over low tiles (% of height)** | 75 | A token is drawn above a Solid tile it overlaps when the tile's top is no more than this share of the token's height above its feet. 0: off. |
| **Tile hover fade** | On | Off stops overhead tiles fading when the pointer rests on them. |
| **Automatic partial cover** | On | Cover hiding 20% up to half of the target gives +2 AC. Off: +4. |
| **Automatic improved cover** | On | Cover hiding 90% or more of the target, with line of effect left (an arrow slit), gives +8 AC. Off: +4. |
| **Partial cover starts at (% hidden)** | 20 | Average of the four lines; below this, no cover. |
| **Cover starts at (% hidden)** | 50 | |
| **Improved cover starts at (% hidden)** | 90 | Needs line of effect left. |
| **Walls conceal from (% hidden)** | 50 | Past walls that block sight but not attacks. |
| **Creatures lying down: soft cover only if bigger** | On | A prone, unconscious, or dead creature in the way gives soft cover only when larger than the target (by the next setting). |
| **Sizes larger for soft cover when lying down** | 1 | 1 means a Large corpse covers a Medium creature. |
| **Creature body for soft cover (% of its space)** | 60 | Lines count only through this round middle of a creature's space. 100 is a circle filling it. |
| **Cover and concealment icons on tokens** | On | Per player. Blue and teal icons on tokens, relative to the token you see through. |
| **Automatic Token Heights** | On | Works out Token Height and Vault Height from each actor's sheet. |
| **Default Medium Creature Height (ft)** | 6 | The height of a Medium tall creature with no listed height. |
| **Automatic Token Height** | On | Shown without Wall Height. A token with no Token Height of its own sees from a height set by its size: multiplier × grid distance × size in squares. Off: the default below. |
| **Default Token Height** | 6 | Shown without Wall Height. The eye height of a token with no Token Height of its own while automatic height is off. |
| **Token Height Multiplier** | 0.89 | Shown without Wall Height. Automatic height per square of token size, as a fraction of the grid distance. |
| **Wall Height Labels** | On | Shown without Wall Height. Labels walls that have a height on the Walls layer. |

## Moving from Astora Homebrew Mod

These features used to be part of Astora Homebrew Mod. On a world that used them there:

- **Settings** are copied over automatically the first time a GM loads the world with this module
  on (the per-client setting on each client's first load).
- **Tiles, tokens, actors, concealed effects, and Floor Height regions** keep working as they are: this module reads
  what astora-mod stored. To copy that data over for good, a GM runs this in the console, first as a
  dry run that only reports what it would change:

  ```js
  await game.modules.get("pf1-cover-and-sight").api.migrate();                    // report only
  await game.modules.get("pf1-cover-and-sight").api.migrate({ dryRun: false });   // copy
  ```

  Floor Height behaviors made by astora-mod show as **Floor Height (legacy)** until migrated; the
  migration replaces each with this module's Floor Height, keeping its name and its Affects Sight setting.

## API

Everything is on `game.modules.get("pf1-cover-and-sight").api`. The examples below use
`const api = game.modules.get("pf1-cover-and-sight").api;`.

### Sight over walls API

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

### Floor Height API

```js
// The floor height at a point on the viewed scene.
api.floorHeight.floorAt({ x: 1200, y: 800 });

// The floor for feet at 0 there: regions whose bottom is above 0 are overhead, not floor.
api.floorHeight.floorAt({ x: 1200, y: 800 }, canvas.scene, 0);

// Every floor region on the viewed scene, highest first, with its bottom, top, and whether it casts shadows.
api.floorHeight.regions();
```

### Tile options API

```js
// Tiles using these options: core's occlusion mode, the mode in effect right now, link, and whether a token is under it.
api.tileOptions.explain();

// Every solid tile's walls: tile id, wall count, bottom and top; and how often they were rebuilt.
api.tileOptions.solidWalls();
api.tileOptions.solidWallStats();

// Tokens drawn above their feet over a low Solid tile: feet, height, drawn elevation, and the tile.
api.tileOptions.drawOrder();
```

### Cover API

```js
// Cover of the target against the selected token. mode: "auto" (melee rules if adjacent, ranged
// otherwise), "melee", "ranged", or "reach".
const r = api.cover.assess(canvas.tokens.controlled[0], [...game.user.targets][0], { mode: "auto" });
r.cover.grade;          // "none" | "partial" | "cover" | "improved" | "total"
r.cover.hard;           // the same, from the walls alone: what's left without creatures' soft cover
r.cover.ac;             // 0, 2, 4, 8, or null for total
r.cover.soft;           // the cover comes from a creature in the way
r.cover.softBy;         // those creatures' token uuids
r.cover.hidden;         // the four lines' average hidden fraction, 0 to 1
r.cover.lines;          // each line: from, to, contact, hidden, walls, creatures
r.cover.lineOfEffect;   // false means total cover
r.concealment.grade;    // "none" | "normal" | "total": the target's own, the scene's, fog

// The same, drawn on the map: the chosen corner (white), the target square (blue), and each line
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

### Concealment API

```js
// A creature's own concealment: null, "normal", or "total".
api.concealment.concealmentOf(actor);

// The worst concealment among the targets, as this attacker sees them: { variant, blind } or null.
api.concealment.concealmentAgainst(attackerActor, targets, { attackerToken });

// Concealment that depends on the pair: (attackerToken, targetToken) => "normal" | "total" | null,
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

### Attack API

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

### Icons API

```js
api.icons.viewer();    // the token this client sees through, or null
api.icons.current();   // what's shown: { tokenId: [{ kind: "cover" | "concealment", grade, soft? }] }; soft: true for soft cover
api.icons.refresh();   // work them out again now
api.icons.profile();   // one pass timed, for a lag report: a summary (god's eye, tokens, ms spent) and the 25 slowest tokens
```

### Token heights API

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

Readers, answered by Wall Height while it is active and by this module otherwise. Read heights
through these rather than `token.losHeight` or the `WallHeight` global, which exist only with Wall
Height (this module defines `losHeight` too, for modules that still read it).

```js
api.heights.provider();                // "wall-height" or "pf1-cover-and-sight"
api.heights.ready();                   // whether heights work at all
api.heights.sceneOn(scene);            // the scene's height switch
api.heights.wallBounds(wall);          // { bottom, top }, ±Infinity where unset
api.heights.edgeBounds(edge);          // the same for a wall edge; other edges are unbounded
api.heights.eyeOf(token);              // the elevation a token sees from
api.heights.eyeHeight(token);          // its eye height above its feet
api.heights.vaultTopOf(token);         // the highest wall top it steps over
api.heights.lyingDown(actor);          // prone, dead, or unconscious: counted a third as tall
```

### For other modules

Published at `init`, so it can be used from `setup` on.

```js
// Add solids to the surface engine (a fog cloud's lid, say): (scene) => [{ region, top, kind }].
api.surfaces.registerSolids("my-module.fog", (scene) => []);
api.surfaces.invalidateSurfaces();      // after the solids change
api.surfaces.tileShape(tileOrToken);    // the traced outline of an image: { loops }

api.floorRegions(scene);                // [{ region, top, castShadows }], highest first
api.floorAt({ x, y }, scene);           // ground height at a point
api.isRoof(tileDocument);               // Restricts Light, fully opaque, not hidden
```

Floor changes are announced on the `pf1-cover-and-sight.floorHeightChanged` hook.

## Credits

The Concealed condition's icon is *Dodging* by Lorc, from [game-icons.net](https://game-icons.net),
licensed [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
