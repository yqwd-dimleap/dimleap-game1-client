/**
 * 音效与音乐清单（AudioCatalog）
 *
 * 1. 路径规则：所有条目都是所在 bundle 内的相对路径，省略 `.mp3` 后缀。
 *    大厅常驻音频放在 ui_bundle/audio，其余战斗音频放在 audio_bundle 根目录。
 * 2. AUDIO_CLIPS：单个音频文件（资源层，一个名字对应一个 .mp3）。
 * 3. AUDIO_CUES：对外播放的音效名（业务层），一个 cue 可以随机取自一组素材，
 *    业务代码只写 AudioService.play('cue 名')，不直接引用文件名。
 *    成组的素材定义在下方 ATTACK_* / IMPACT / COIN 等常量里。
 * 4. 只有被 cue 引用到的素材才会进入预加载与加载逻辑；改素材名时需同步这里。
 */
export const AUDIO_CLIPS = {
    // —— 界面交互 ——
    button: 'button_click_2',           // 通用按钮点击（AudioService.playButton）
    cardUncover: 'card_uncover',        // 卡牌翻开
    increaseNumber: 'increase_number',  // 英雄数量增加

    // —— 弹窗 ——
    popupShow: 'popup_show',            // 弹窗出现
    show: 'show',                       // 展示/亮出（与 popup_show 叠放使用）

    // —— 资源与状态 ——
    rewardClaim: 'Reward_Claim_1',      // 领取奖励
    lootDrop: 'loot_drop',              // 战利品掉落
    textDrop: 'text_drop',              // 文字飘出

    // —— 转盘 ——
    wheelSpin: 'wheel_bg',              // 转盘开始旋转

    // —— 战斗节奏 ——
    battleStart: 'battle_start',        // 战斗开始
    roundStart: 'round_start',          // 回合（Round）开始
    turnStart: 'turn_start',            // 出手（Turn）开始
    roundWon: 'round_won',              // 单回合胜利
    roundLost: 'round_lost',            // 单回合失败
    playerWon: 'player_won',            // 对局胜利
    playerLost: 'player_lost',          // 对局失败
    playerFound: 'matchmaking_player_found_2', // 匹配到玩家
    matchmakingStart: 'matchmaking_start', // 开始匹配
    matchmakingRoll: 'matchmaking_player_roll', // 匹配中滚动

    // —— 战斗表现 ——
    tokenSpawn: 'token_spawn',          // 单位上场（通用）
    tokenSpawnUnits: 'token_spawn_units', // 多单位齐上
    slingRelease: 'sling_release',      // 弹弓释放
    slingRotation: 'sling_rotation',    // 弹弓旋转瞄准
    resolutionShot: 'resolution_projectile_shot', // 结算阶段投射物发射
    archerAttackOne: 'archer_attack_1', // 局数结算逐箭生成
    roudVs: 'roud_vs',                  // 局数结算射箭
    wingSwing: 'wing_swing_normal',     // 翅膀挥动（旋风类攻击）
    cikeAttack: 'cike_attack',          // 刺客攻击
    cikeTeleport: 'cike_chuansong',     // 刺客传送（walk → born）
    dileiExplosion: 'dilei_baozha',     // 地雷爆炸
    huotongbingAttack: 'huotongbing_attack', // 火统兵攻击
    jiantalouAttack: 'jiantalou_attack', // 箭塔楼攻击
    xiangbingAttack: 'xiangbing_attack', // 象兵攻击

    // —— 音乐 ——
    musicMenu: 'Music_Menu',            // 大厅/菜单 BGM（循环）
} as const;

export type AudioClipName = typeof AUDIO_CLIPS[keyof typeof AUDIO_CLIPS];
export type MusicName = typeof AUDIO_CLIPS['musicMenu'];

// 攻击/打击类音效按武器分组，播放时随机取一条，避免重复感。
const ATTACK_LIGHT = [              // 单手剑/轻武器挥砍
    'sword_attack_light_1', 'sword_attack_light_2', 'sword_attack_light_3',
    'sword_attack_light_4', 'sword_attack_light_5',
] as const;
const ATTACK_HEAVY = [              // 重武器挥砍
    'sword_attack_heavy_1', 'sword_attack_heavy_2', 'sword_attack_heavy_3',
    'sword_attack_heavy_4', 'sword_attack_heavy_5',
] as const;
const ATTACK_DAGGER = [             // 匕首/短刃
    'dagger_attack_1', 'dagger_attack_2', 'dagger_attack_3', 'dagger_attack_4', 'dagger_attack_5',
] as const;
const ATTACK_ARCHER = [             // 弓弩射击
    'archer_attack_1', 'archer_attack_2', 'archer_attack_3', 'archer_attack_4', 'archer_attack_5',
] as const;
const IMPACT = ['Hit_Normal_1', 'Hit_Normal_2', 'Hit_Normal_3', 'Hit_Normal_4', 'Hit_Normal_5', 'Hit_Normal_6'] as const; // 普通命中
const EXPLODE = ['bombbeetle_explode_1', 'bombbeetle_explode_2', 'bombbeetle_explode_3'] as const; // 爆炸/溅射命中
const COLLISION = [                 // 单位碰撞
    'token_collision_1', 'token_collision_2', 'token_collision_3', 'token_collision_4', 'token_collision_5',
] as const;
const SPAWN = ['spawn_unit_1', 'spawn_unit_2', 'spawn_unit_3', 'spawn_unit_4', 'spawn_unit_5'] as const; // 单位出现
const WHOOSH = ['whoosh_1', 'whoosh_2'] as const;          // 挥空/风声
const WYRM_SHOOT = ['wyrmling_shoot_1', 'wyrmling_shoot_2', 'wyrmling_shoot_3'] as const; // 飞行单位喷射
const SLING_DRAW = ['sling_draw_1', 'sling_draw_2', 'sling_draw_3', 'sling_draw_4', 'sling_draw_5', 'sling_draw_6'] as const; // 拉弓蓄力

export const AUDIO_CUES = {
    button: [AUDIO_CLIPS.button],                             // 任意按钮点击
    cardUncover: [AUDIO_CLIPS.cardUncover],                   // 战斗中翻开卡牌
    increaseNumber: [AUDIO_CLIPS.increaseNumber],              // 战斗增益数量增加
    popupOpen: [AUDIO_CLIPS.popupShow],                       // 弹窗打开（详情类弹窗）
    popupShow: [AUDIO_CLIPS.show, AUDIO_CLIPS.popupShow],     // 弹窗展示/回合战平提示
    rewardClaim: [AUDIO_CLIPS.rewardClaim],                   // 领取奖励
    rewardDrop: [AUDIO_CLIPS.lootDrop, AUDIO_CLIPS.textDrop], // 奖励掉落
    wheelSpin: [AUDIO_CLIPS.wheelSpin],                       // 转盘开始旋转
    battleStart: [AUDIO_CLIPS.battleStart],                   // 对局开始
    roundStart: [AUDIO_CLIPS.roundStart],                     // 回合开始
    turnStart: [AUDIO_CLIPS.turnStart],                       // VS 转场/出手开始
    roundWon: [AUDIO_CLIPS.roundWon],                         // 本回合胜利
    roundLost: [AUDIO_CLIPS.roundLost],                       // 本回合失败
    playerWon: [AUDIO_CLIPS.playerWon],                       // 对局胜利
    playerLost: [AUDIO_CLIPS.playerLost],                     // 对局失败
    playerFound: [AUDIO_CLIPS.playerFound],                   // 匹配到对手
    matchmakingStart: [AUDIO_CLIPS.matchmakingStart],         // 进入匹配
    matchmakingRoll: [AUDIO_CLIPS.matchmakingRoll],           // 匹配滚动
    tokenSpawn: [AUDIO_CLIPS.tokenSpawn, ...SPAWN],           // 单位上场（随机素材）
    tokenSpawnUnits: [AUDIO_CLIPS.tokenSpawnUnits],           // 多单位齐上
    slingDraw: [...SLING_DRAW, AUDIO_CLIPS.slingRotation],    // 拉弓蓄力（含旋转）
    slingRelease: [AUDIO_CLIPS.slingRelease],                 // 弹弓释放
    collision: COLLISION,                                     // 单位碰撞
    attackLight: ATTACK_LIGHT,                                // 轻武器攻击（HeroId 映射见 AudioService）
    attackHeavy: ATTACK_HEAVY,                                // 重武器攻击
    attackDagger: ATTACK_DAGGER,                              // 匕首攻击
    attackArcher: ATTACK_ARCHER,                              // 弓弩攻击
    archerAttackOne: [AUDIO_CLIPS.archerAttackOne],            // 局数结算逐箭生成
    roudVs: [AUDIO_CLIPS.roudVs],                              // 局数结算射箭
    attackWhoosh: [...WHOOSH, AUDIO_CLIPS.wingSwing],         // 法术/旋风类挥击
    attackShoot: [...WYRM_SHOOT, AUDIO_CLIPS.resolutionShot], // 投射物攻击
    attackCike: [AUDIO_CLIPS.cikeAttack],                     // 刺客攻击
    attackJiantalou: [AUDIO_CLIPS.jiantalouAttack],           // 箭塔楼攻击
    attackHuotongbing: [AUDIO_CLIPS.huotongbingAttack],       // 火统兵攻击
    attackXiangbing: [AUDIO_CLIPS.xiangbingAttack],           // 象兵攻击
    cikeTeleport: [AUDIO_CLIPS.cikeTeleport],                 // 刺客传送
    dileiExplosion: [AUDIO_CLIPS.dileiExplosion],             // 地雷爆炸
    impact: IMPACT,                                           // 普通命中
    explode: EXPLODE,                                         // 爆炸命中（溅射/火系）
    coinMultiple: ['Collect_Coin_Multiple'] as const,         // 一次性大量金币
} as const satisfies Record<string, readonly string[]>;

export type AudioCue = keyof typeof AUDIO_CUES;
