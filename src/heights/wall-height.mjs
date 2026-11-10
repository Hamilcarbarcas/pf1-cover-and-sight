// Every wall-height read for cover goes through here (DESIGN.md § 10.5), so replacing wall-height
// at the v14 port touches one file.

const WALL_HEIGHT_ID = "wall-height";

export const wallHeightActive = () => !!game.modules.get(WALL_HEIGHT_ID)?.active;

/** An edge's bottom and top in scene units. Unbounded without wall-height or without heights set. */
export function edgeBounds(edge) {
  if (!wallHeightActive()) return { bottom: -Infinity, top: Infinity };
  const owner = edge?.object;
  // Walls and solid tiles' stand-ins both carry wall-height's flags on `document`.
  if (owner?.document && typeof globalThis.WallHeight?.getWallBounds === "function") {
    try {
      const { bottom, top } = globalThis.WallHeight.getWallBounds(owner);
      return { bottom: Number.isFinite(bottom) ? bottom : -Infinity, top: Number.isFinite(top) ? top : Infinity };
    } catch (_) {
      // Fall through to the raw flags.
    }
  }
  const flags = owner?.document?.flags?.[WALL_HEIGHT_ID] ?? {};
  const bottom = Number(flags.bottom);
  const top = Number(flags.top);
  return {
    bottom: (flags.bottom ?? null) !== null && Number.isFinite(bottom) ? bottom : -Infinity,
    top: (flags.top ?? null) !== null && Number.isFinite(top) ? top : Infinity,
  };
}

/**
 * A token's vertical extent in scene units: its feet, and its eye (wall-height's `losHeight`), which
 * also stands for the top of its body. Without wall-height, about a Medium creature's eye per square.
 */
export function tokenHeights(token) {
  const doc = token.document;
  const bottom = doc.elevation ?? 0;
  const fallback = 5.7 * Math.max(doc.width ?? 1, doc.height ?? 1);
  const eye = Number.isFinite(token.losHeight) ? token.losHeight : bottom + fallback;
  return { bottom, top: Math.max(eye, bottom + 0.01), eye };
}
