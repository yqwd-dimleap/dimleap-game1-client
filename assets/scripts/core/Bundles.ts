/** Runtime bundle names shared by loading, routing, and feature code. */
export const BUNDLES = {
    config: 'config_bundle',
    ui: 'ui_bundle',
    settings: 'settings_ui',
    heroes: 'heroes_bundle',
    battleRuntime: 'battle_runtime',
    map: 'map_bundle',
    combatShared: 'combat_shared',
    combatHeroes: 'combat_heroes',
    seasonContent: 'season_content',
    audio: 'audio_bundle',
    debug: 'debug_bundle',
} as const;

export type BundleName = typeof BUNDLES[keyof typeof BUNDLES];
