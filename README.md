# 轻音部费罐 · dsh-kon-fee-widget

DSH 上的《轻音少女》部费挂件：**原版大茶桌**当底座，五人坐成一排；平时不显示数字，点一下茶桌才弹「部费账本」。

> 不是桌宠、不做提示音轰炸：只干三件事——**看余额、看今天花了多少、看现在是不是高峰**。

![卡带气泡](docs/screenshots/01-bubble-cassette.png)

---

## 功能

| 功能 | 说明 | 截图 |
|---|---|---|
| 茶桌底座 | 原版 `desk00` 背景 + 五人坐姿 + `desk01` 前景三层切分，中间三人有坐姿动画 | 见下 |
| 点开账本 | 点茶桌弹出：右上角高峰/谷价标签、余额、今天花费、计价进度条、左下角更新时间；8 秒自动收起 | [卡带](docs/screenshots/01-bubble-cassette.png)｜[动物](docs/screenshots/02-bubble-mascot.png) |
| 高峰/谷价 | 标签配色区分（高峰橙红、谷价绿），进度条显示当前时段进度；周末与法定节假日全天谷价 | 同上 |
| 今天花费 | 宿主按 `turn/end` 累计当日金额，跨天自动归零 | 同上 |
| 花费历史 | 设置页「数据」→「花费历史」弹窗：近 7 / 30 天、按日金额 / tokens / 轮数、本月合计；JSON 可设 `monthlyBudget` 显示月度预算 | — |
| 峰谷切换提醒 | 进入/离开高峰时段时茶桌上方提示 6 秒；可在 JSON 里用 `priceReminder` 关闭 | — |
| 每轮消耗 | 一轮对话结束用**信息窗**弹出：右上角「本轮」、金额、今天累计、模型与 token、更新时间（和余额账本同一套卡面） | [截图](docs/screenshots/06-turn-cost.png) |
| 第三方计费估算 | 非 DeepSeek 官方 provider 在本轮窗显示「估算」徽标；按官方价目估算，实际以 provider 账单为准 | — |
| 双击彩蛋 | 按**在场的人**弹台词：单人在场只出本人台词；组合按概率触发 | [截图](docs/screenshots/05-easter-egg.png) |
| 中日对照 | 每条台词 `{zh, ja}`，配置里 `lang` 切换 | — |
| 语音 | 台词可带 `voice` 文件名，播放 `assets/voices/` 下的音频；齿轮菜单可关 | — |
| 剧本连播 | 律+澪同时在桌时，双击进入「阳台相会」剧本：**点一次播一句**（共 17 句，按顺序、不随机，带配音），播完循环；17 句内置在代码里，配置留空即可用 | — |
| 人物可勾选 | 设置页五个按钮，关掉谁就连它那段桌子一起收起；全关则整桌不显示 | [截图](docs/screenshots/08-settings.png) |
| 首次使用引导 | 第一次挂载时在茶桌上方提示「点茶桌看余额 · 双击小人出彩蛋 · 右键刷新」，点击关闭或 12 秒后自动消失（localStorage 记住） | — |
| 图包切换（暂时关闭） | v0.33.1 起暂时关闭：设置页不再显示「图包」下拉，挂件固定使用原版素材；图包代码、`assets/packs/` 素材与 `/packs` 接口均保留，将 `src/client.js` 中 `SKIN_PACK_ENABLED` 改回 `true` 并重新构建部署即可恢复 | — |
| 拖拽 / 吸附 / Q 弹 | 拖动挪位置，边缘 24px 内自动贴边，按下有回弹 | — |
| 齿轮菜单 | 右上角齿轮：大小滑杆 + 声音开关 + 回到右下角 | [截图](docs/screenshots/07-gear-menu.png) |
| 气泡可切换 | 设置页「气泡」下拉选四种卡面，旁边按钮可**当场预览**（会真的弹一次账本） | 见截图 |
| 气泡比例 | 气泡面积 =（桌子+人物面积）× `bubbleAreaRatio`（默认 1.3），人少时自动变小 | [0.7× 示例](docs/screenshots/09-scale-07.png) |
| 审批 / 确认提醒 | 当 DSH 有权限审批、提问或计划待审时，小人头顶弹出确认气泡；不在 DSH 窗口时闪 Windows 任务栏图标并发系统通知；点气泡前往对应会话 | — |
| 配置 | `~/.dsh/kon-fee-widget.json`（带注释 JSON）或设置页「编辑配置」弹窗 | — |

### 两种气泡背景

| 卡带 | 动物 |
|---|---|
| ![卡带](docs/screenshots/01-bubble-cassette.png) | ![动物](docs/screenshots/02-bubble-mascot.png) |

### 其它截图

| 单人在场（桌子收短、气泡变小） | 双击彩蛋 |
|---|---|
| ![单人](docs/screenshots/04-single-character.png) | ![彩蛋](docs/screenshots/05-easter-egg.png) |

| 每轮消耗 | 齿轮菜单 |
|---|---|
| ![消耗](docs/screenshots/06-turn-cost.png) | ![齿轮](docs/screenshots/07-gear-menu.png) |

| 设置页 | 整张卡带原图 |
|---|---|
| ![设置](docs/screenshots/08-settings.png) | ![整图](docs/screenshots/03-bubble-cassette-full.png) |

---

## 交互一览

| 操作 | 效果 |
|---|---|
| 单击茶桌 | 开/关账本 |
| 双击茶桌 | 弹彩蛋台词：单人在场只出本人一句；组合台词按「上一句 → 下一句」依次播放 |
| 点茶桌外任意处 | 收起账本 / 收起台词 |
| 台词显示时单击茶桌 | 剧本站下一句（律+澪场景） |
| 拖动 | 挪位置，松手吸附 |
| 右键 | 刷新余额并开账本 |
| 齿轮 | 开/关小菜单（会先收起账本） |
| 齿轮 → 大小 | 缩放整张桌子（气泡按面积比例跟随） |
| 齿轮 → 声音 | 开/关配音 |
| 齿轮 → 回到右下角 | 一键贴右下角 |

---

## 安装

### 桌面客户端（Electron）

**普通安装（推荐）**

1. 从 [GitHub Releases](https://github.com/xiao2236/dsh-kon-fee-widget/releases) 下载固定版本资产，例如 `dsh-kon-fee-widget-0.35.0.tgz`；
2. 在 DSH 插件市场/插件管理器中安装该 tgz，或 `dsh plugin add <tgz 路径>`；
3. 重启 DSH；访问 `/dsh-kon-fee-widget/health` 确认 `ok:true` 与版本号。

> 不要用可变的 `main.tar.gz` 作为安装源：pnpm 的 lockfile 会缓存旧版本，装其他插件时可能把本插件回滚到旧版。

**本机开发（link 模式）**

- 把 profile 依赖改为 `"dsh-kon-fee-widget": "link:<仓库路径>"`（本机为 `link:D:/DSH-KON/05_当前项目副本/dsh-kon-fee-widget`），加进 `dsh.profile.bundles`；
- 可运行 `scripts/switch-profile-link.cmd`（会要求先完全退出 DSH；含备份、pnpm install、junction 校验、失败回滚）；
- 之后改代码只需 `node scripts/build-client.mjs`；改宿主/客户端后重启 DSH。

> 兼容性：支持 DSH `0.2.0-rc.1` ～ `0.3.x`（当前验证到 `0.3.0-rc.3`）。
> DSH 大版本升级后如果插件显示 `incompatible-version`，检查 `package.json` 的 `peerDependencies` 范围是否覆盖当前版本。

### DSH Web

```bash
dsh plugin --profile web add github:xiao2236/dsh-kon-fee-widget
```

---

## 配置

完整字段、默认值、范围、示例：[`docs/config.md`](docs/config.md)。

概要（文件在 `~/.dsh/kon-fee-widget.json`，带注释，手改后刷新页面生效）：

```jsonc
{
  "visible": true,
  "characters": { "mio": true, "ritsu": true, "yui": true, "tsumugi": true, "azusa": true },
  "scale": 1,
  "snap": true,
  "refreshSeconds": 60,
  "warnBelow": 5,
  "turnBubble": true,
  "panelDurationMs": 8000,
  "bubbleStyle": "cassette",
  "bubbleAreaRatio": 1.3,
  "skinPack": "default",
  "easterEgg": true,
  "eggLines": {},
  "eggComboChance": 0.5,
  "eggSequential": ["mio+ritsu"],
  "lang": "zh",
  "voice": true,
  "easterEggLines": []
}
```

---

## 余额与消耗怎么来的

```
浏览器 GET /dsh-kon-fee-widget/balance
  → 宿主 lib/index.js
     ├─ ctx.credentials.get("DEEPSEEK_API_KEY") → GET api.deepseek.com/user/balance
     ├─ 没 key 时退到 DSH 账号服务 deepseekAccount.getBalance()（充值钱包 + 赠金相加）
     ├─ 45 秒缓存 + 并发合并
     └─ 失败沿用上次余额（前端标注）
```

每轮消耗：宿主订阅 `session/event`，`assistant/message` 带真实 `usage`，按 `(session, turn)` 聚合，
`turn/end` 时用官方价目表（Flash / Pro，谷价/高峰两档）算钱，写进当天累计与 `last-turn`。
API key 不会下发到前端。

### 计费口径（v0.35.0）

- 价目来自 [DeepSeek 官方定价页](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)：`deepseek-flash`（V4.1 Flash：命中 0.02/0.04、未命中 1/2、输出 4/8 元/百万 token）与 `deepseek-v4-pro`（0.15/0.3、4.5/9、13.5/27），高峰价=谷价×2。
- 兼容官方列出的旧名 `deepseek-v4-flash`、`deepseek-v4-flash-vision-exp`，以及 DSH 里实际出现的 `deepseek-v4.1-flash`。
- **未识别或非 DeepSeek 模型**（如 `kimi-k3.2-flash`、`hy4flash-free`、未知模型）不再套 Flash 价：本轮显示「未计价」并提示未计入今天，token 数仍照常统计。
- 如果通过第三方 provider（如 `dsh-opencode-go`）使用模型，这里按 DeepSeek 官方价目估算，实际以 provider 账单为准。

### 审批 / 确认提醒怎么工作（v0.34.0）

- **提醒来源**：客户端只读订阅 DSH 官方的 `uiSession.pendingInteractions`（待处理交互快照），覆盖 `approval`（权限确认）、`question`（提问）、`plan-review`（计划待审）。
  只包含真正弹给当前客户端看的卡片——审批策略为 `never`（自动拒绝）时不会触发提醒；插件绝不代替用户作答。
- **触发条件**：只要存在待确认项，小人头顶就会弹出确认气泡（在 DSH 窗口里也能立刻看到）；如果此时窗口不在前台（`blur` / 页面隐藏），或切到其他窗口时已有待确认项，会请求宿主闪 Windows 任务栏按钮（默认 6 次，4 秒冷却防连发）。切回 DSH 自动停闪，气泡保留。
- **系统通知（v0.36.0）**：不在 DSH 窗口时（包括 DSH 藏到系统托盘）会额外弹 Windows 系统通知「有任务需要你确认」；若系统开启免打扰/专注助手可能被收进通知中心。
- **提醒设置（v0.37.0）**：设置页只保留两个开关——「提醒」和「免打扰」。「提醒」开启后右侧显示「测试」按钮；系统通知 / 点击自动跳转 / 提醒类型（`attentionToast` / `attentionJump` / `attentionKinds`）等高级项请编辑 JSON 配置。
- **免打扰**：设置页打开开关会写入固定时段 `19:00-08:00`（跨午夜；期间只保留头顶气泡，不闪任务栏、不发系统通知），留空即关闭；要改时间请编辑 JSON 的 `attentionQuietHours`（格式 `HH:MM-HH:MM`）。
- **「测试」按钮**：点一下会立刻弹出示例气泡并闪任务栏 6 次（8 秒后自动消失），同时尝试系统通知，方便不用等真实审批就能确认功能正常。
- **外观一致**：小人头顶的确认气泡复用账本/本轮消耗同一套卡面（跟随设置里的「气泡」样式：卡带 / 整张卡带 / 动物玩偶 / 纯色卡片），不再单独画一套橙色卡片。
- **通用文案**：气泡只显示「有任务需要你确认」/「有 N 个任务待确认」+「点击前往处理」，不再显示工具名、问题内容或会话标题；标题字号 15px、副标题 11.5px。
- **多个任务**：每个有待确认项的会话占一项；气泡显示总数和当前序号（如 `1 / 3`），点击按顺序跳到第 1、2、3 个，全部看过再循环；处理完的任务自动从数量里去掉。
- **切回 DSH**：自动停止任务栏闪烁；小人头顶气泡保留为通用提醒（不显示具体工具/会话内容），方便点它依次处理。
- **点气泡**：如果 DSH 已经在前台（通常如此），只停闪 + 调官方 `ctx.uiWorkspace.openSession(sessionId)` 跳到对应会话（DSH 是单主视图，会替换当前会话页面）；只有 DSH 不在前台时才调宿主 `/attention { action: "focus" }` 唤回窗口（脚本会保持窗口最大化/原始大小，不会改动窗口状态）。**气泡不会在点击后消失**：只要待确认项还没被回答/处理，回来时气泡仍在；提问/计划待审还会自动重新露出问答卡片。右上角 `×` 只是临时关闭提醒气泡，不处理审批。
- **接口**：`POST /dsh-kon-fee-widget/attention`，body `{ "action": "flash" | "stop" | "focus", "count"?: 1~30 }`，沿用前缀默认的登录认证（`auth: required`），只接受白名单动作；仅 Windows 执行 Win32 调用（通过固定 PowerShell 脚本 `FlashWindowEx` / `ShowWindow`），非 Windows 返回 `skipped`。
- **已知边界**：
  - 窗口**最小化**时任务栏图标仍在，闪烁正常；若点右上角 X **藏进系统托盘**（窗口被 `hide()`，任务栏无按钮），Windows 无法闪一个不存在的任务栏按钮，需切回/点开 DSH 或依赖系统通知才能发现。
  - Windows 有前台焦点保护：极少数情况下系统会拦截后台进程强抢焦点，此时窗口已恢复可见、任务栏会继续闪提示你点击。
  - `pendingInteractions` 每个会话只暴露优先级最高的一个待处理交互；若同一会话同时存在提问卡与审批卡，先显示排在前面的那张。

---

## 开发与测试

```bash
node scripts/build-client.mjs   # src/core.cjs + src/client.js → lib/client.js
node scripts/check.mjs          # 清单/素材/常量自检
node --test test/core.test.mjs test/host.test.mjs

npm run deploy                  # 原子部署到桌面 profile（拷贝 → 校验 → 整体替换）
npm run deploy:dry              # 只拷贝+校验，不替换
npm run pack:dist               # 打 dist/dsh-kon-fee-widget-<版本>.tgz（可挂 Release / 给 npm 装）
npm run release                 # build + check + test + pack + deploy 一条龙
node scripts/verify-install.mjs <安装目录>  # 单独校验某个安装副本是否漏文件
curl http://127.0.0.1:<端口>/dsh-kon-fee-widget/health  # 健康检查：{ ok, missing[], version, warnings[], holidayYears[] }
```

> 启动自检会把同一份健康报告追加到 `~/.dsh/kon-fee-health.log`（JSONL，每次启动一行）。
> `ok` 只表示安装素材完整；`warnings[]` 列出配置问题（不合法 `bubbleStyle`、`eggSequential` 含未知角色、`eggLines[*].voice` 文件不存在、`skinPack` 目录缺失、节假日表未覆盖当前年份）。

> 部署为什么要「原子」：直接删目录再拷到运行中的插件目录，Windows 文件占用或杀软扫描会让部分文件复制失败，
> 结果是一个缺 `assets/table/` 的半成品——canvas 拿不到贴图，表现就是「挂件完全不显示」，而宿主接口照常返回 200。
> `deploy.mjs` 先拷到同级隐藏目录、逐个文件比对通过后才整体改名替换，失败会回滚到旧目录。

> ⚠️ **别在 DSH 运行时用市场/`dsh plugin add` 重装本插件**：pnpm 会把包导入到 `node_modules/dsh-kon-fee-widget_tmp_*` 再改名替换，
> DSH 占着目录时这一步会 `EPERM`，留下一个**缺 `assets/table/` 的半成品**（现象：茶桌位置是空白、人物消失）。
> 遇到这种情况：退出 DSH → `npm run deploy` → 再启动；或直接 `curl /dsh-kon-fee-widget/health` 看 `missing`。

目录：

```
src/core.cjs     纯逻辑（几何、峰谷、金额、吸附、彩蛋选择）
src/client.js    React 挂件 + 设置页（h() 创建元素，无打包器）
lib/index.js     宿主（静态素材、余额、配置、每轮消耗）
lib/client.js    构建产物
assets/table/    茶桌与五人坐姿
assets/ui/       气泡背景（卡带、动物、Logo）
assets/voices/   语音文件（放这里）
docs/            配置文档与截图
test/            单元测试 + 本地夹具
```

---

## 素材与许可

- **代码**：MIT。
- **茶桌、角色立绘**：取自原版 Windows 桌宠 `MascotTable.exe`（经 `dsh-k-on-pet` 项目整理），
  不属于 MIT，详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- **气泡背景（卡带 / 动物 / Logo）**：由使用者提供，版权归《K-ON!》相关权利方。
- 与 `dsh-whale-widget` 只有交互思路上的参考，**未复制其代码或素材**，见 [`NOTICE`](NOTICE)。
- 本项目是非官方同人作品，与权利方无关联。
