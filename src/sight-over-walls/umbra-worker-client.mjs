// The main thread's side of umbra-worker.js (DESIGN.md § 15): one job at a time, and per observer only
// the newest job waits, since an older one would be stale before it started.

import { MODULE_ID } from "../const.mjs";
const WORKER_PATH = `modules/${MODULE_ID}/src/sight-over-walls/umbra-worker.js`;

// A job this late means the worker is stuck; the observer's umbras would never update.
const WATCHDOG_MS = 3000;

let worker = null;
let failed = false;
let nextJob = 1;
let nextRing = 1;
let ringIds = new WeakMap();
let inFlight = null;
let watchdog = null;
const waiting = new Map();
const stats = { submitted: 0, superseded: 0, completed: 0, failures: 0, lastMs: 0, maxMs: 0, totalMs: 0 };

function start() {
  if (worker || failed) return !!worker;
  try {
    worker = new Worker(new URL(foundry.utils.getRoute(WORKER_PATH), window.location.href).href, { name: `${MODULE_ID} umbras` });
    worker.onmessage = onMessage;
    worker.onerror = (event) => fail(event.message ?? "worker error");
    worker.onmessageerror = () => fail("unreadable worker message");
    return true;
  } catch (error) {
    fail(error.message);
    return false;
  }
}

/** Give up on the worker: everything outstanding is told to do its own work. */
function fail(reason) {
  console.error(`${MODULE_ID} | sight-over-walls: umbra worker failed (${reason}); merging on the main thread.`);
  failed = true;
  stats.failures++;
  clearTimeout(watchdog);
  worker?.terminate();
  worker = null;
  const outstanding = [...(inFlight ? [inFlight] : []), ...waiting.values()];
  inFlight = null;
  waiting.clear();
  for (const job of outstanding) job.done(null);
}

function onMessage({ data }) {
  const job = inFlight;
  if (!job || (data.id !== job.id)) return;
  clearTimeout(watchdog);
  inFlight = null;
  if (data.error) return fail(data.error);
  stats.completed++;
  stats.lastMs = +data.ms.toFixed(1);
  stats.maxMs = Math.max(stats.maxMs, stats.lastMs);
  stats.totalMs += data.ms;
  const rings = [];
  let at = 0;
  for (const size of data.sizes) {
    rings.push(data.rings.subarray(at, at + size));
    at += size;
  }
  job.done(rings);
  sendNext();
}

// Packed when sent, not when submitted, so a superseded job costs nothing.
function send(job) {
  const defIds = [];
  const fresh = [];
  const ringId = (polygon) => {
    let id = ringIds.get(polygon);
    if (id === undefined) {
      id = nextRing++;
      ringIds.set(polygon, id);
      defIds.push(id);
      fresh.push(polygon);
    }
    return id;
  };
  const groups = job.groups.map(({ subject, clip }) => ({ count: subject.length, clip: clip.map(ringId) }));
  // In reading order, in one buffer: transferring one per band costs more than the band math.
  const order = [...job.whole, ...job.groups.flatMap(({ subject }) => subject), ...fresh];
  const sizes = new Uint32Array(order.length);
  let total = 0;
  order.forEach(({ points }, i) => total += (sizes[i] = points.length));
  const data = new Float64Array(total);
  let at = 0;
  for (const { points } of order) {
    data.set(points, at);
    at += points.length;
  }
  const message = {
    type: "job",
    id: job.id,
    scale: CONST.CLIPPER_SCALING_FACTOR,
    wholeCount: job.whole.length,
    groups,
    defIds,
    sizes,
    data,
  };
  inFlight = job;
  watchdog = setTimeout(() => fail("no answer"), WATCHDOG_MS);
  worker.postMessage(message, [sizes.buffer, data.buffer]);
}

function sendNext() {
  if (inFlight || !worker) return;
  const next = waiting.entries().next();
  if (next.done) return;
  const [key, job] = next.value;
  waiting.delete(key);
  send(job);
}

/** Can a job be sent? Starts the worker on first use. */
export const available = () => start();

/**
 * Merge bands off the main thread.
 *
 * @param {object} key  Whose job this is; a newer job with the same key replaces one still waiting
 * @param {object} job
 * @param {PIXI.Polygon[]} job.whole  Bands that need no clipping
 * @param {{subject: PIXI.Polygon[], clip: PIXI.Polygon[]}[]} job.groups  Bands, and the cell rings they land on
 * @param {(rings: Float64Array[]|null) => void} done  Flat canvas coordinates; null when the worker failed
 */
export function submit(key, { whole, groups }, done) {
  const job = { id: nextJob++, whole, groups, done };
  stats.submitted++;
  if (waiting.has(key)) stats.superseded++;
  waiting.delete(key);
  waiting.set(key, job);
  sendNext();
}

/** The partition changed: forget the rings the worker holds, and anything still waiting. */
export function forgetRings() {
  waiting.clear();
  ringIds = new WeakMap();
  worker?.postMessage({ type: "clear" });
}

export const workerStats = () => ({
  ...stats,
  avgMs: stats.completed ? +(stats.totalMs / stats.completed).toFixed(1) : 0,
  totalMs: Math.round(stats.totalMs),
  running: !!worker,
  failed,
});
