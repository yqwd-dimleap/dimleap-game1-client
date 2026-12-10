/**
 * Shared runtime visual scales for battle tokens and units.
 * Keep all three values here so they can be tuned together.
 */
export const BATTLE_VISUAL_SCALE = Object.seal({
    /** The animated base under a deployed token. */
    tokenBase: 1,
    /** Heroes riding on a token before combat begins. */
    tokenTroop: 0.6,
    /** Heroes spawned for both sides when combat begins. */
    combatTroop: 0.6,
});
