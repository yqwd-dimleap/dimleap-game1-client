# 符石战场原型

Cocos Creator 3.8.8 / TypeScript / 750×1334 / Box2D。

启动场景为 `assets/scenes/boot.scene`。配置、版本和游客会话准备完成后先进入轻量 `main` 场景，大厅 UI 在首屏背景上异步加载。流程为：大厅 → MatchView → VS → 选卡部署 → 自动战斗 → BattleSettlement。

## Bundle 结构

| Bundle | 交付方式 | 优先级 | 依赖 | 职责 |
| --- | --- | ---: | --- | --- |
| 主包 | 本地主包 | - | - | 启动场景、轻量主场景、全部业务脚本、启动配置/表 |
| `ui_bundle` | 本地分包 | 6 | - | 大厅壳、首页、导航、PlayerInfo、ModalLayer、共享按钮和头像 |
| `settings_ui` | 远程包 | 4 | `ui_bundle` | 玩家设置、头像设置、昵称修改、侧边栏与转盘游戏 |
| `heroes_bundle` | 远程包 | 4 | `ui_bundle` | 英雄页 Prefab、英雄肖像与卡牌底图 |
| `battle_runtime` | 本地分包 | 5 | `ui_bundle` | 战斗场景、核心 HUD、匹配/VS、手牌、单位、教程地图、暂停、回合结算与最终结算 |
| `combat_shared` | 远程包 | 4 | `ui_bundle` | 公共战斗底座、兵种批量 Spine 与战斗特效 |
| `combat_heroes` | 远程包 | 4 | `ui_bundle` | 各英雄专属 Spine 与攻击特效 |
| `map_bundle` | 远程包 | 4 | - | 24 张常规地图 Prefab 与地图内部资源 |
| `season_content` | 远程包 | 4 | `ui_bundle` | 赛季页、排行榜、共享段位 Prefab、段位图、军功奖励与领奖动画 |

Bundle 是资源加载边界，不是代码模块。业务脚本统一留在主包 `assets/scripts`，不得在远程包放 `.js`/`.ts`。所有跨包资源通过 `ResourceScope.load(bundle, path, type)` 加载，并由场景、页面或弹窗作用域释放；Prefab 的静态跨包引用必须写入 `assets/resources/config/app.json` 的依赖声明。

Bundle 名称集中定义在 `assets/scripts/core/Bundles.ts`。公共战斗素材与英雄专属素材分别发布到 `combat_shared`、`combat_heroes`，共享段位 Prefab 与段位图统一发布到 `season_content`；远程包可以依赖优先级更高的共享包，但必须保持无环，公共 UI 和设置页只从本地 `ui_bundle` 加载。

远程源目录直接按 Bundle 名称平铺，不额外增加业务分类层：

```text
assets/bundles/remote/
├─ combat_heroes/
├─ combat_shared/
├─ heroes_bundle/
├─ map_bundle/
├─ season_content/
└─ settings_ui/
```

## 性能边界

- 微信主包预算 4 MiB，主包加本地分包预算 20 MiB；`npm run audit:wx` 和 `npm run audit:tt` 会在超出预算、远程包误入本地目录、启动预载异常时失败。
- 启动只预载 `resources`、`main`、`ui_bundle`。新玩家在 LoadingView 阶段按需加载 `battle_runtime` 及其中的教学地图；老玩家不会加载新手引导资源。
- 老玩家的 Loading 会挂到持久 `GlobalUI`，预加载主场景、MainShell、HomeView 和 ModalLayer，并等待 `HomeView` 首屏初始化完成后再隐藏，避免露出只有背景和底部导航的中间状态。匹配遮罩也挂到 `GlobalUI`，在大厅切到战斗场景后用新场景首帧衔接，避免场景清屏色露出。
- 老玩家回到大厅后，在空闲阶段预取 `battle_runtime`；战斗场景与战斗 UI 仍从同一 Bundle 获取。远程资源按“Bundle 配置 → 战斗资源 → 英雄 UI → 地图”分阶段预热，战斗入口会中断推测性下载并在返回大厅后继续。
- 战斗展示资源全部随 `battle_runtime` 本地分包加载；进入战斗时一次性准备好暂停、回合结算和最终结算，不再依赖远程战斗展示包。
- 调参和英雄攻击 GM Prefab 存放在不入 Bundle 的 `assets/prefabs/debug`，正式包不会携带这些调试资源。
- 教学结束后在空闲阶段低优先级预取战斗入口所需资源：`battle_runtime`、英雄战斗头像/卡框、全部英雄战斗 Spine，以及远程地图 Prefab。随后继续缓存所有远程 Bundle 的剩余资源，包括设置、赛季和音频；资产按小批次和受控并发进入空闲队列，推测性资源使用 Bundle 缓存而不占用应用级 retain。
- 设置页改为远程 Bundle，在大厅中按操作加载并显示加载状态。
- 首页 `btn_wheelgame` 打开远程 `WheelGameView`。每日转盘组、10 次保底和免费次数由服务端维护；
  抖音免费抽奖必须先完整播放激励视频，真实广告位 ID 配置在 `app.json` 的
  `douyinRewardedAdUnitId`。Web 预览只模拟广告完成，便于本地联调。
- 战斗结算 `btn_double` 使用同一抖音激励视频广告位；完整观看后调用 `/battles/double`，
  金币和军功翻倍，星数保持基础结算结果。
- 抖音构建使用 `wasm` 原生代码模式并启用 Brotli，不再同时打包 asmjs 版本和未压缩 wasm；当前主包约 3.72 MiB。
- 英雄页先显示已编排界面和卡片状态，头像、品质底图、详情/上阵弹窗在首帧后并行预热；不再让详情 Prefab 阻塞整个页面入口。
- 军功奖励短按进入领取界面，长按进入奖励详情；未领取、已领取和锁定状态都支持长按。奖励表只展示编号大于 0 的最多 6 个物品；详情卡片保持 0.4 倍，并锚定在对应军功节点上方，领取界面为 1:1。
- 战斗保留 Spine 按纹理/混合模式分页合批、对象池、虚拟列表和单位深度批量重排；移动平台维持 30 FPS，避免无收益的高频逻辑与发热。
- 当前构建设置 `skipCompressTexture: false`，资源经过构建期纹理压缩；新增图片仍需检查导入设置和最终包体。
- 正式包必须配置真实 AppID 和 HTTPS CDN。远程资源的下载、缓存、弱网和真机帧率仍需在微信开发者工具及 iOS/Android 真机复测。

## 常用命令

```sh
npm run verify
npm run prepare:wx -- --local
npm run prepare:tt -- --local
npm run audit:wx
npm run audit:tt
npm run stage:wx
npm run stage:tt
```

本地试构建使用 `--local`。正式构建前必须在 `config/release.json` 填写真实 AppID，并在 `assets/resources/config/app.json` 的 `remoteBaseUrl` 中填写微信/抖音 HTTPS CDN；缺少任一项时构建与发布暂存会直接失败。

编辑器 Game View 与浏览器预览会自动改用 `app.json` 的 `devApiBaseUrl`（默认 `http://127.0.0.1:3000/api/v1`），真机构建和小游戏包始终使用 `apiBaseUrl`。预览需要连正式服时把 `devApiBaseUrl` 置空；该字段只接受 `127.0.0.1`/`localhost` 的 HTTP 地址。

## 平台登录

微信小游戏使用 `wx.login()`，抖音小游戏使用带授权流程的 `tt.login({ force: true })`。
客户端只向 `POST /api/v1/auth/login` 提交一次性 `code`，服务端再使用 `.env` 中的
AppID/AppSecret 调用平台 `code2session`。平台密钥、`session_key` 和原始登录响应不得写入客户端配置或构建产物。

抖音侧边栏福利使用 `tt.checkScene({ scene: "sidebar" })` 检查入口，并通过
`tt.navigateToScene({ scene: "sidebar" })` 跳转。只有 `tt.onShow` 确认玩家返回游戏后才记录
“已进入”；奖励每天按北京时间 0 点刷新，服务端限制每个玩家每天领取一次 200 金币。
`HomeView/btn_cebianlan` 仅在 Web 预览和抖音小游戏显示，微信小游戏运行时自动隐藏。

Gravity Engine 只随抖音小游戏构建加载。客户端从 `/auth/login` 或 `/player/bootstrap`
取得服务端 `code2session` 验证后的真实抖音 `openid`，将其作为 Gravity `clientId` 初始化；
首次业务注册由 `created=true` 触发 `registerEvent()`。Gravity access token 配置在
`assets/resources/config/app.json`，AppSecret、`session_key` 与媒体 access token 不得进入客户端。
激励视频关闭后上报标准广告观看事件 `$AdShow`（`$ad_type=reward`），广告收入与 eCPM
仍由引力后台按抖音 access token 自动拉取。
转盘成功抽取上报 `WheelSpin`（`ad_draw_count` / `coin_draw_count`）；战斗结算的
普通领取和双倍领取分别上报 `BattleVictory`（胜利）或 `Battlelose`（失败），属性为
`normal_gain_count` / `double_gain_count`。每次成功操作将对应计数记为 1。

## 远程资源版本目录

远程包使用不可变版本目录，禁止用新构建覆盖线上同名目录。CDN 结构如下：

```text
<cdn-root>/
├─ config/remote_version.json
├─ remote_v1.0.0/remote/<bundle>/
├─ remote_v1.0.1/remote/<bundle>/
├─ remote_v1.2.0/remote/<bundle>/
└─ remote_v1.3.0/remote/<bundle>/
```

启动时 `RemoteVersionManager` 先拉取 `<platform-remote-base>/config/remote_version.json`，再按清单的 `current`（以及 `bundles` 覆盖、灰度或回滚选择结果）让每个远程 Bundle 从 `remote_v<version>/remote/<bundle>/` 加载。清单按平台域名分别部署。远端 Bundle 版本只由 CDN 清单决定，不再读取主包内的版本号；`app.json` 的 `appVersion` 只表示提包审核的主包版本，并用于校验清单的 `min_package_version` / `max_package_version` 兼容范围。主包 `appVersion` 与远端版本号相互独立，发布远程热更时不需要修改 `appVersion` 或重新提包。

清单拉取失败或与当前主包不兼容时，只有本地缓存存在且仍兼容当前 `appVersion` 才会用缓存版本离线启动；首次安装且无可用缓存时会明确报错并允许重试，不会用 `appVersion` 猜测 `remote_v<appVersion>` 目录。

每次发布新远程资源：

```sh
npm run stage:remote -- 1.3.0 --source build/wechatgame/remote
npm run verify:remote
```

脚本会在 `release/` 生成新的 `remote_v1.3.0/remote/`、发布摘要和 `config/remote_version.json`。它拒绝覆盖已存在的版本目录。先上传整个新版本目录，再最后上传版本清单，避免玩家提前看到半成品。

已发布主包的 Cocos `settings` 会固定记录每个远程 Bundle 的 MD5 配置文件名，例如 `config_bundle` 请求 `config.9fb67.json`。修改配置数据后，新构建可能改为生成 `config.8487c.json`。`stage` 默认把 `app.json` 的 `appVersion` 作为 `min_package_version`；若要兼容更旧的主包，用 `--min-package` 显式放宽。脚本会按 `--min-package` 到本次远端版本的范围收集历史远端目录的旧配置名，把新版本的原生配置元数据复制到这些旧文件名下。例如 `--min-package 1.2.12` 生成的 `1.2.13` 同时包含内容相同的 `config.8487c.json` 和 `config.9fb67.json`；旧主包仍加载 `1.2.13` 中的新数据，不需要修改 `app.json` 或重新提审。`min_package_version` 必须按实际数据格式和主包代码兼容性设置，不能仅为了热更绕过不兼容检查。

回滚只改版本清单，不删除或重传远程文件：

```sh
npm run rollback:remote -- 1.0.0
```

上传新的 `config/remote_version.json` 并刷新该 URL 的 CDN 缓存后，玩家下次冷启动会按新清单的 `current` 加载新目录；已经启动并进入游戏的玩家继续使用启动时解析到内存中的旧版本，不受影响。建议保留最近 2～3 个版本目录。`remote_version.json` 应设置 `Cache-Control: no-cache`，版本目录中的资源可长期缓存；构建必须保持 `md5Cache: true`。微信与抖音后台都需配置 CDN 的 request/downloadFile 合法域名，COS 还需允许远程 Bundle 的跨域读取。

版本清单支持 `bundles` 单独指定某些 Bundle 的目录，也预留了 `next` + `gray_percent` 设备稳定灰度。正常回滚直接修改 `current`，不要依赖 `rollback_to` 长期覆盖。

发布脚本会保留已下线或改名的 Bundle 映射。例如 `combat_content` 拆分为 `combat_shared`、`combat_heroes` 后，清单仍会把旧客户端显式指向旧目录，避免新版本切换导致旧主包 404；`battle_presentation` 合并回本地 `battle_runtime` 后，新版本不再生成该目录，但清单仍让它指向 `remote_v1.2.0`，供尚未更新的旧客户端继续使用。确认旧版本玩家清空后再删除该兼容映射。

`verify` 检查 Bundle 元数据与清单、优先级、依赖方向/循环、跨包静态引用、脚本层依赖、动态资源路径、启动资源边界、远程包禁用脚本、空目录/临时文件和 Prefab 内部 ID。`check-maps` 检查 25 张地图清单、路径、ID 和 Prefab 文件集合是否一致；`check-prefabs` 检查 Prefab JSON、`.meta` 和组件 `fileId` 唯一性。
