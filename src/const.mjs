export const MODULE_ID = "pf1-cover-and-sight";

/** A document flag of this module. */
export const flagOf = (doc, key) => doc?.flags?.[MODULE_ID]?.[key];

/** Whether an update touched one of this module's flags: set it, deleted it, or replaced the whole scope. */
export function touchesFlag(changes, ...keys) {
  const flags = changes?.flags;
  if (!flags) return false;
  if (`-=${MODULE_ID}` in flags) return true;
  if (!(MODULE_ID in flags)) return false;
  const own = flags[MODULE_ID];
  if (Object.getPrototypeOf(own ?? 0) !== Object.prototype) return true;
  return keys.some((key) => (key in own) || (`-=${key}` in own));
}
