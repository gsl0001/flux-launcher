/**
 * The two list caps the editors share.
 *
 * Both are enforced wherever a list can grow — onboarding and Settings alike —
 * so the overlay never has to render an entry it has no way to reach.
 */

/**
 * Nine, because the pinned grid's shortcut is Alt+1 through Alt+9: a tenth pin
 * would be a tile with no keyboard route to it.
 */
export const MAX_PINS = 9;

/** A workspace launches everything in it at once; past a dozen that is a fork bomb with a name. */
export const MAX_WORKSPACE_APPS = 12;
