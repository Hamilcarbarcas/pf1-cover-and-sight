// Merges wall umbra bands off the main thread (DESIGN-sight-over-walls.md § 15). A classic worker,
// because Clipper is a classic script that assigns ClipperLib to self.

// Relative to modules/pf1-cover-and-sight/src/sight-over-walls/, so a route prefix still works.
importScripts("../../../../scripts/clipper/clipper.js");

const { Clipper, ClipType, Paths, PolyFillType, PolyType } = ClipperLib;

// Partition rings sent once and kept: they don't change as an observer moves.
const rings = new Map();

let scale = 1;

function toPath(flat) {
  const path = new Array(flat.length / 2);
  for (let i = 0; i < path.length; i++) {
    path[i] = { X: Math.round(flat[i * 2] * scale), Y: Math.round(flat[(i * 2) + 1] * scale) };
  }
  return path;
}

// Every path in one buffer, and each one's length.
function fromPaths(paths) {
  const sizes = new Uint32Array(paths.length);
  let total = 0;
  paths.forEach((path, i) => total += (sizes[i] = path.length * 2));
  const rings = new Float64Array(total);
  let at = 0;
  for (const path of paths) {
    for (let i = 0; i < path.length; i++) {
      rings[at++] = path[i].X / scale;
      rings[at++] = path[i].Y / scale;
    }
  }
  return { sizes, rings };
}

// The same operation as sight-over-walls.mjs' clipperOp: non-zero fill on both sides.
function op(clipType, subject, clip) {
  const c = new Clipper();
  c.AddPaths(subject, PolyType.ptSubject, true);
  if (clip.length) c.AddPaths(clip, PolyType.ptClip, true);
  const solution = new Paths();
  c.Execute(clipType, solution, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  return solution;
}

// In the order the client packed them: whole bands, each group's subject, new rings.
function merge({ wholeCount, groups, defIds, sizes, data }) {
  let at = 0;
  let index = 0;
  const next = () => {
    const size = sizes[index++];
    const flat = data.subarray(at, at + size);
    at += size;
    return toPath(flat);
  };
  const pieces = [];
  for (let i = 0; i < wholeCount; i++) pieces.push(next());
  const subjects = groups.map(({ count }) => Array.from({ length: count }, next));
  for (const id of defIds) rings.set(id, next());
  groups.forEach(({ clip }, i) => {
    pieces.push(...op(ClipType.ctIntersection, subjects[i], clip.map((id) => rings.get(id))));
  });
  return pieces.length ? op(ClipType.ctUnion, pieces, []) : [];
}

self.onmessage = ({ data }) => {
  if (data.type === "clear") {
    rings.clear();
    return;
  }
  const t0 = performance.now();
  try {
    scale = data.scale;
    const { sizes, rings: result } = fromPaths(merge(data));
    self.postMessage({ id: data.id, sizes, rings: result, ms: performance.now() - t0 }, [sizes.buffer, result.buffer]);
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error?.message ?? error) });
  }
};
