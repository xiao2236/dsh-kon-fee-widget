# v0.35.0 优化工作流（可安装、可信任）

> 开始日期：2026-12-23
> 目标版本：v0.35.0（当前 package.json 已是 0.35.0，尚未 tag）
> 原则：先修「装上不会坏、数字不会错、提醒不会漏」，再补功能。

## 0. 验收标准

- **安装稳定**：干净 profile 走市场/包安装后再装其他插件，本插件版本仍为 0.35.0、`/health ok:true`；运行中安装不出现 EPERM 半成品。
- **计费可信**：已知 DeepSeek 模型按官方价目；非 DeepSeek/未知模型显示「未计价」，不累计到今日花费；测试覆盖别名、非 DeepSeek、未知模型。
- **发布可重复**：打 `vX.Y.Z` tag 自动跑 build/check/test + 打包 tgz + 创建 GitHub Release（已具备 release workflow）。
- **CI 保护**：push main / PR 自动跑 build/check/unit tests。
- **文档同步**：README 计费口径、提醒行为、已知限制与实际一致。

## 1. 阶段

### Phase 1 · 计费准确性（已完成代码）
- `lib/index.js`：模型白名单价目（Flash/Pro），支持官方旧名与 DSH 实际名 `deepseek-v4.1-flash`；未知/非 DeepSeek 模型不套 Flash 价，标记 `unpriced`。
- `lib/index.js`：`lastTurn` 增加 `provider`、`unpriced`。
- `src/client.js`：本轮消耗窗显示「未计价 / 该模型暂无价目，未计入今天」。
- 测试：新增「按模型白名单计价，非 DeepSeek/未知模型标未计价」；无头 Edge 验证客户端展示。

### Phase 2 · CI（已完成）
- `.github/workflows/ci.yml`：push main / PR 跑 build-client、check、单测。
- `.github/workflows/release.yml` 已在 v0.34.5 建立。
- ✅ DSH 兼容性守卫（2026-12-28）：`scripts/check.mjs` 校验 `dsh.compatibility.dshReleases` 中标记 compatible 的每个版本都被所有 `@deepseek-ai/dsh-*` peer 范围接受；防止 DSH 升级后插件被静默跳过。

### Phase 3 · 分发/安装链路（本机已完成，市场条目待更新）
- 备份 profile 的 `package.json`、`pnpm-lock.yaml`。
- 已准备切换脚本：`scripts/switch-profile-link.mjs`（或双击 `scripts/switch-profile-link.cmd`）；会检测 DSH 是否运行、备份 profile、改依赖为 `link:`、跑 pnpm install、校验 junction/版本/verify-install，失败自动回滚。已在临时 profile 完整跑通（Junction 指向仓库），真实 profile 待 DSH 完全退出后执行。
- 本机 profile 依赖改为 `link:D:/DSH-KON/05_当前项目副本/dsh-kon-fee-widget`，退出 DSH 后 `pnpm install`，验证是链接。
- 市场条目/安装地址改为固定版本（GitHub Release asset 或 npm），不再用 `main.tar.gz`。
- ✅ 干净 profile 验收：`scripts/accept-clean-install.mjs` 在临时 profile 跑通 tgz 安装 → 再装 dummy 其他插件 → 卸载 → 重装 → 自检（版本 0.40.0）；真实 DSH 市场安装待新 PR 合并后复验。
- 回滚：恢复备份并重新 install。
- 2026-12-23 14:48：本机已执行切换：profile 依赖为 `link:D:/DSH-KON/05_当前项目副本/dsh-kon-fee-widget`，`node_modules/dsh-kon-fee-widget` 为 Junction；14:48:56 启动自检 `0.35.0 ok:true`；备份在 `.kon-fee-link-backup-2026-12-23T06-48-45-261Z`。市场条目仍待更新为固定 Release 版本。

### Phase 4 · 提醒 2.0（进行中，第一批已完成）
- ✅ DSH 藏托盘场景补系统 Toast/通知：新增 `/attention {action:"toast"}`，Windows NotifyIcon 系统通知，实机验证 `notified:true`。
- ✅ 提醒总开关 `attentionEnabled`、系统通知开关 `attentionToast`、点击行为 `attentionJump`（自动跳转 / 只唤回窗口不切会话）、提醒类型 `attentionKinds`；**设置页精简为「提醒」一个开关 + 开启后的「测试」按钮**，这些细项通过 JSON 配置。
- ✅ 免打扰 `attentionQuietHours`（本地时间，支持跨午夜；期间只保留气泡）；**设置页精简为「免打扰」一个开关，打开写入固定 `19:00-08:00`**，要改时间编辑 JSON。
- ✅ 点击行为可配置：自动跳转 vs 只唤回窗口不切会话（`attentionJump`）。
- ✅ 多任务 hover/详情提示：气泡 `title` 显示最多 6 条待确认类型 + 会话标题；超过显示总数。

### Phase 5 · 设置与数据（大部分完成）
- ✅ 每轮消耗窗显示模型与 token 数（v0.38.0）。
- ✅ 首次使用引导：第一次挂载提示 点茶桌 / 双击彩蛋 / 右键刷新，点击关闭或 12 秒自动消失（localStorage 记住）。
- ✅ 历史花费：每日历史落盘 `kon-fee-history.json`，`/history?days=7|30`，设置页「数据」→「花费历史」弹窗；`monthlyBudget` 配置用于显示本月用量/预算。
- ⏳ 设置页常用项控件化（已撤回，暂缓）：v0.40.0 曾加入控件，后按要求恢复原设置页（仅人物/气泡/提醒/免打扰/数据/配置，其他项改 JSON）；待确定哪些可编辑后再做。
- ✅ 峰谷切换提醒：每 15 秒检查时段，进入高峰/谷价时茶桌上方提示 6 秒；可在 JSON 通过 `priceReminder` 关闭。
- ✅ 暗色主题（纯色卡片 / 蛋提示 / 弹窗 / 历史 / 输入框）+ `prefers-reduced-motion` + 窗口不可见时暂停余额/轮询与峰谷检查。
- ✅ 字号微调（账本/状态行）+ `:focus-visible` 焦点样式 + 弹窗 `role="dialog"` / `aria-modal` / `aria-label`。
- ✅ 计费估算标识：非官方 provider（如 `dsh-opencode-go`）本轮窗显示「估算」徽标（tooltip 说明按官方价估算，以 provider 账单为准）。
- ✅ 跨平台通知兜底：Windows 走宿主 Toast；macOS/Linux 用 Web Notification。
- ⏳ 卡带/动物图包保留原图，不做反色（纯文字/弹窗/蛋提示已暗色适配）；完整无障碍审计与素材相关项后续。

### Phase 6 · 内容与发布（后续）
- 第一季 ED 梓、律向日葵发带、舞台小剧场澪动画、高清重制其余角色与椅子适配。
- 素材版权处理（代码/素材分离或授权），再恢复皮肤切换。
- CHANGELOG、npm、市场描述/截图同步。

## 2. 进度记录

- 2026-12-23：Phase 1 完成；Phase 2 完成；Phase 3 本机 link 切换完成，市场条目 PR #25782 待合并；Phase 4 第一批完成（Toast + 提醒设置）；Phase 5-6 待排期。v0.35.0、v0.36.0 均已发布。
- 2026-12-24：v0.38.0 发布；Phase 5 第一批（模型/token、首次引导）完成；历史花费/月度预算 v0.39.0 已提交；P1 大部分（峰谷提醒、暗色/减少动效、隐藏暂停轮询）v0.40.0 待验证；设置页常用项控件化/保存反馈已按要求撤回（暂缓，待确定可编辑范围）；市场 PR #25782 已合并到 v0.37.0。
- 2026-12-24：P0 收尾——干净 profile 安装验收脚本通过（tgz→其他插件→卸载→重装→自检）；计费估算徽标；跨平台通知兜底；版权声明（NOTICE / THIRD_PARTY_NOTICES / README 素材与许可）已齐；v0.40.0 待发布。
- 2026-12-28：DSH 升级到 0.4.0-rc.1 后插件被兼容性检查跳过；放宽两个 peer 范围并发布 v0.41.1，10:47:50 启动成功（`version: 0.41.1`, `ok: true`）；新增 DSH 兼容性 CI 守卫。
