// Asking pf1-lighting whether tokens are seen, past the walls this module knows better about
// (DESIGN.md § 10.25). Its `perceive` runs core's visibility test, which a token behind a low wall
// fails; the outline pass that finds such a token isn't part of it. Inside `fn`, the `_testLOS`
// wrapper (sight-over-walls.mjs) judges these tokens by their sightline instead.

let asked = null;

function asking(mode, tokens, fn, points) {
  const outer = asked;
  const at = points ? new Set(points.map((p) => `${p.x},${p.y}`)) : null;
  asked = { mode, tokens: new Set(tokens), at };
  try {
    return fn();
  } finally {
    asked = outer;
  }
}

/**
 * Seen as the canvas shows them: over a low wall counts. `points`: centers to judge in place of where
 * the tokens stand now, for a path.
 */
export const seenOverWalls = (tokens, fn, { points } = {}) => asking("overWalls", tokens, fn, points);

/** Seen but for the walls that give cover: what's left to hide them is concealment. */
export const seenPastCover = (tokens, fn) => asking("pastCover", tokens, fn);

/** What is being asked about this token at this test point: "overWalls", "pastCover", or null. */
export function askedAbout(token, point) {
  if (!asked?.tokens.has(token)) return null;
  // The center only, as the outline pass tests: not the points core spreads around it.
  const { x, y } = token.center;
  const center = asked.at ? asked.at.has(`${point.x},${point.y}`) : (point.x === x) && (point.y === y);
  return center ? asked.mode : null;
}
