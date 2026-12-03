# 构建模板预留

抖音小游戏在 Creator 3.8.8 自带模板上覆盖 `game.ejs`，仅增加 Gravity Engine 的按需加载入口；
SDK 文件位于 `bytedance-mini-game/gravity/`。微信端继续使用自带模板。
`subpackages` 由 Asset Bundle 构建配置生成；手写空数组覆盖会破坏分包。

确有模板差异时，再在 `wechatgame/` 或 `bytedance-mini-game/` 添加最小覆盖文件。
平台启动/前后台事件优先通过 Cocos 和 `scripts/sdk/` 收口，不复制两套业务代码。
