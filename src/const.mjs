export const MODULE_ID = "pf1-cover-and-sight";

/** A document flag of this module. */
export const flagOf = (doc, key) => doc?.flags?.[MODULE_ID]?.[key];
