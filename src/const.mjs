export const MODULE_ID = "pf1-cover-and-sight";

/** The module these features lived in before the move (DESIGN.md § 10.1). Read as a fallback. */
export const LEGACY_ID = "astora-mod";

/** A document flag of this module, else the value stored under the legacy scope. */
export const flagOf = (doc, key) => doc?.flags?.[MODULE_ID]?.[key] ?? doc?.flags?.[LEGACY_ID]?.[key];
