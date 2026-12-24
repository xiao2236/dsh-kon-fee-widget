/**
 * dsh-kon-fee-widget — Web 客户端源码。
 *
 * 挂件就是原版的大茶桌（desk00 背景 + 五人坐姿 + desk01 前景三层切分），
 * 默认五个人全坐满；平时不显示余额，点一下才弹出账本：余额 + 峰谷 + 更新时间。
 */
;(() => {
	window.__ModuleLoader__.load({
		id: "dsh-kon-fee-widget",
		factory: (require) => {
			const React = require("react");
			const { useCallback, useEffect, useMemo, useRef, useState } = React;
			const h = React.createElement;
			const Core = globalThis.KonFeeCore;
			if (!Core) throw new Error("dsh-kon-fee-widget: 缺少 KonFeeCore，请先运行 node scripts/build-client.mjs");

			const ASSET_BASE = "/dsh-kon-fee-widget";
			const ASSET_REV = "__FEE_ASSET_REV__";
			const TABLE = Core.TABLE;
			const SNAP_DISTANCE = 24;
			const PANEL_MS = 8000;
const EGG_BEAT_MS = 1600;
const PREVIEW_MS = 12000; // 设置页「预览气泡」的停留时长
// 图包/皮肤切换总开关：暂时关闭（隐藏设置页下拉，挂件固定用原版素材）。
// 素材（assets/packs/）与宿主 /packs 接口都保留，以后要恢复只需改回 true 再重新 build + deploy。
const SKIN_PACK_ENABLED = false;
// 审批/提问确认提醒（方案 A）：不在 DSH 窗口时闪任务栏 + 小人头顶气泡，点气泡唤回窗口并跳到待确认会话
const APPROVAL_ALERT_ENABLED = true;
const FLASH_COOLDOWN_MS = 4000; // 任务栏闪烁冷却，避免同时多条请求连续闪
			const ATTENTION_KIND_LABELS = { approval: "权限确认", question: "待回答问题", "plan-review": "计划待审" };
			const ATTENTION_KIND_IDS = ["approval", "question", "plan-review"];
			const DEFAULT_QUIET_HOURS = "19:00-08:00";
			const formatTokenCount = (value) => {
				const count = Number(value) || 0;
				if (count >= 1e6) return `${(count / 1e6).toFixed(count >= 1e7 ? 0 : 1)}M`;
				if (count >= 1e3) return `${(count / 1e3).toFixed(count >= 1e4 ? 0 : 1)}K`;
				return String(count);
			};

			// ---------------- 配置（宿主下发；设置页管「谁坐上桌」） ----------------
			// 默认值来自 src/defaults.json（构建时注入），不要在这里再写一份
			const DEFAULT_CONFIG = __FEE_DEFAULT_CONFIG__;
			const POS_KEY = "dsh-kon-fee:pos";
			const ONBOARDING_KEY = "dsh-kon-fee:onboarded:v1";
			const configListeners = new Set();
			// 设置页 → 挂件 的「预览气泡」信号（设置页和挂件是两个独立挂载点）
			const bubblePreviewListeners = new Set();
			function previewBubble() {
				for (const listener of bubblePreviewListeners) {
					try { listener(); } catch { /* 单个订阅失败不影响其它 */ }
				}
			}
			// 气泡样式：值与配置里的 bubbleStyle 一一对应
			const BUBBLE_STYLES = [
				{ id: "cassette", name: "卡带", note: "裁到卡带本体，最干净" },
				{ id: "cassette-full", name: "整张卡带", note: "含灰底与右下角 Logo" },
				{ id: "mascot", name: "动物玩偶", note: "整张图，占地方最大" },
				{ id: "plain", name: "纯色卡片", note: "无背景图，奶油色卡片" },
			];
			let currentConfig = null;
			let configPath = "";
			let configLoaded = false;

			function readPos() {
				try {
					const raw = localStorage.getItem(POS_KEY);
					const parsed = raw ? JSON.parse(raw) : null;
					return parsed && Number.isFinite(Number(parsed.x)) && Number.isFinite(Number(parsed.y))
						? { x: Math.round(Number(parsed.x)), y: Math.round(Number(parsed.y)) }
						: null;
				} catch {
					return null;
				}
			}

			function writePos(pos) {
				try {
					localStorage.setItem(POS_KEY, JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y) }));
				} catch {
					/* 隐私模式下不可写 */
				}
			}

			function getConfig() {
				return currentConfig || DEFAULT_CONFIG;
			}

			function setConfig(patch, path) {
				currentConfig = { ...getConfig(), ...(patch && typeof patch === "object" ? patch : {}) };
				if (typeof path === "string" && path) configPath = path;
				for (const listener of configListeners) {
					try { listener(); } catch { /* 单个订阅失败不影响别人 */ }
				}
			}

			async function loadConfig() {
				if (configLoaded) return;
				configLoaded = true;
				try {
					const response = await fetch(`${ASSET_BASE}/config`, { cache: "no-store" });
					const body = response.ok ? await response.json() : null;
					if (body && body.config) setConfig(body.config, body.path);
				} catch {
					/* 宿主不给就只用默认配置 */
				}
			}

			async function updateConfig(patch) {
				setConfig(patch);
				try {
					const response = await fetch(`${ASSET_BASE}/config`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(patch),
					});
					const body = response.ok ? await response.json() : null;
					if (body && body.config) setConfig(body.config, body.path);
					return response.ok;
				} catch {
					/* 写失败时页面上已经生效，下次刷新回退 */
					return false;
				}
			}

			function useConfig() {
				const [, force] = useState(0);
				useEffect(() => {
					const listener = () => force((value) => value + 1);
					configListeners.add(listener);
					loadConfig();
					return () => configListeners.delete(listener);
				}, []);
				return getConfig();
			}

			// ---------------- 审批 / 提问确认提醒（方案 A：任务栏闪烁 + 小人头顶气泡） ----------------
			// 数据源是官方只读 HostObservable `ctx.uiSession.pendingInteractions`：
			// 只包含真正弹给当前客户端看的待处理卡片（策略 never 自动拒绝不会进来），
			// 不去监听 approval/request 瀑布事件，因此绝不会干扰或代替用户做审批决定。
			let attentionCtx = null;
			let attentionItems = [];
			let attentionAlerted = false; // 当前这一批是否触发过提醒（提醒过后切回 DSH 也保留气泡，方便点过去）
			let attentionDismissed = new Set();
			let attentionWindowFocused = true;
			let attentionFlashActive = false;
			let lastAttentionFlashAt = 0;
			let attentionEnabled = true;
			let attentionToastEnabled = true;
			let attentionJumpEnabled = true;
			let attentionToastActive = false;
			let attentionKinds = ATTENTION_KIND_IDS.slice();
			let attentionQuietHours = "";
			let attentionTestItem = null;
			let attentionTestTimer = 0;
			let attentionCursor = 0;
			const attentionListeners = new Set();

			function clipAttentionText(value, max = 20) {
				const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
				return text.length > max ? `${text.slice(0, max)}…` : text;
			}

			function summarizeAttention(sessionId, interaction) {
				if (!sessionId || !interaction || typeof interaction !== "object") return null;
				const kind = String(interaction.kind || "");
				const sid = String(sessionId);
				if (kind === "approval") {
					const detail = clipAttentionText(interaction.toolName || interaction.reason || "工具操作", 20) || "工具操作";
					const rawKey = interaction.key || interaction.callId || interaction.toolName || "";
					return { sessionId: sid, kind, kindLabel: ATTENTION_KIND_LABELS[kind], detail, callId: interaction.callId || "", key: `${sid}:approval:${rawKey}` };
				}
				if (kind === "question" || kind === "plan-review") {
					const q0 = Array.isArray(interaction.questions) && interaction.questions[0] ? interaction.questions[0] : null;
					const rawText = (q0 && (q0.header || q0.question)) || (kind === "plan-review" ? "执行计划" : "问题");
					const detail = clipAttentionText(rawText, 20) || "问题";
					const rawKey = interaction.key || interaction.callId || rawText || "";
					return { sessionId: sid, kind, kindLabel: ATTENTION_KIND_LABELS[kind], detail, callId: interaction.callId || "", key: `${sid}:${kind}:${rawKey}` };
				}
				return null;
			}

			function postAttention(action, count) {
				try {
					const body = { action };
					if (count !== undefined) body.count = count;
					fetch(`${ASSET_BASE}/attention`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(body),
					}).catch(() => {});
				} catch {
					/* 提醒失败不影响主界面 */
				}
			}

			function lookupAttentionSessionTitle(sessionId) {
				try {
					const sessions = attentionCtx && typeof attentionCtx.get === "function" ? attentionCtx.get("sessions") : null;
					const snapshot = sessions && sessions.list && typeof sessions.list.getSnapshot === "function" ? sessions.list.getSnapshot() : null;
					const entry = snapshot && snapshot.byId ? snapshot.byId[sessionId] : null;
					const title = entry && (entry.displayTitle || entry.title);
					return title ? clipAttentionText(title, 14) : "";
				} catch {
					return "";
				}
			}

			function getAttentionView() {
				const realItems = attentionItems
					.filter((item) => attentionKinds.includes(item.kind) && !attentionDismissed.has(item.key))
					.map((item) => ({ ...item, sessionTitle: lookupAttentionSessionTitle(item.sessionId) }));
				// 设置页「测试提醒」按钮的假数据：只有真的没有待确认项时才展示
				const visibleItems = realItems.length ? realItems : (attentionTestItem ? [attentionTestItem] : []);
				const count = visibleItems.length;
				const currentIndex = count ? attentionCursor % count : 0;
				return {
					items: attentionItems,
					visibleItems,
					count,
					currentIndex,
					current: visibleItems[currentIndex] || null,
					show: attentionEnabled && count > 0,
				};
			}

			function emitAttention() {
				for (const listener of attentionListeners) {
					try { listener(); } catch { /* 单个订阅失败不影响其它 */ }
				}
			}

			function setAttentionWindowFocused(next) {
				const value = Boolean(next);
				const was = attentionWindowFocused;
				attentionWindowFocused = value;
				if (value && !was && attentionFlashActive) {
					// 切回 DSH 窗口：停止任务栏闪烁（气泡保留，方便点它跳到具体会话）
					postAttention("stop");
					attentionFlashActive = false;
					attentionToastActive = false;
				} else if (!value && was && getAttentionView().count > 0) {
					// 切到别的窗口时已经有待确认项：立刻闪任务栏并弹系统通知
					triggerAttentionFlash();
					triggerAttentionToast();
				}
				emitAttention();
			}

			function triggerAttentionFlash(force = false) {
				if (!attentionEnabled) return;
				if (isAttentionQuietNow()) return;
				const now = Date.now();
				if (!force && now - lastAttentionFlashAt < FLASH_COOLDOWN_MS) return;
				lastAttentionFlashAt = now;
				attentionAlerted = true;
				attentionFlashActive = true;
				postAttention("flash", 6);
			}

			function triggerAttentionToast(force = false) {
				if (!attentionEnabled || !attentionToastEnabled) return;
				if (isAttentionQuietNow()) return;
				if (!force && attentionToastActive) return;
				attentionToastActive = true;
				postAttention("toast");
			}

			function triggerAttentionTest() {
				attentionTestItem = { sessionId: "__test__", kind: "approval", kindLabel: "测试提醒", detail: "这是一条测试提醒", key: `test:${Date.now()}`, test: true };
				attentionAlerted = true;
				emitAttention();
				triggerAttentionFlash(true);
				triggerAttentionToast(true);
				window.clearTimeout(attentionTestTimer);
				attentionTestTimer = window.setTimeout(() => { attentionTestItem = null; emitAttention(); }, 8000);
			}

			/** 本地时间的免打扰时间段：支持跨午夜（如 23:00-08:00）；未配置或起止相同视为关闭。 */
			function isAttentionQuietNow() {
				const match = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(attentionQuietHours);
				if (!match) return false;
				const start = Number(match[1]) * 60 + Number(match[2]);
				const end = Number(match[3]) * 60 + Number(match[4]);
				if (start === end) return false;
				const now = new Date();
				const minutes = now.getHours() * 60 + now.getMinutes();
				return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
			}

			function syncAttentionPending(snapshot) {
				const next = [];
				if (snapshot && typeof snapshot.entries === "function") {
					for (const [sid, interaction] of snapshot.entries()) {
						const item = summarizeAttention(sid, interaction);
						if (item) next.push(item);
					}
				} else if (snapshot && typeof snapshot === "object") {
					for (const [sid, interaction] of Object.entries(snapshot)) {
						const item = summarizeAttention(sid, interaction);
						if (item) next.push(item);
					}
				}
				const prevKeys = new Set(attentionItems.map((item) => item.key));
				const stillKeys = new Set(next.map((item) => item.key));
				attentionDismissed = new Set([...attentionDismissed].filter((key) => stillKeys.has(key)));
				const activeNext = next.filter((item) => attentionKinds.includes(item.kind));
				const hasNew = activeNext.some((item) => !prevKeys.has(item.key));
				if (!activeNext.length) {
					attentionAlerted = false;
					attentionCursor = 0;
					attentionToastActive = false;
					if (attentionFlashActive) {
						postAttention("stop");
						attentionFlashActive = false;
					}
				} else if (!attentionWindowFocused) {
					// 不在 DSH 窗口时有待确认项 → 新出现的请求触发闪任务栏（带冷却）
					if (hasNew) {
						attentionToastActive = false;
						triggerAttentionFlash();
						triggerAttentionToast();
					}
				}
				if (activeNext.length && attentionCursor >= activeNext.length) attentionCursor = 0;
				attentionItems = next;
				emitAttention();
			}

			function dismissAttentionBatch() {
				for (const item of attentionItems) attentionDismissed.add(item.key);
				attentionTestItem = null;
				attentionCursor = 0;
				window.clearTimeout(attentionTestTimer);
				emitAttention();
			}

			function jumpToAttention(item) {
				if (!item) return;
				if (item.test) {
					attentionTestItem = null;
					window.clearTimeout(attentionTestTimer);
					emitAttention();
					return;
				}
				// 1) 已经在前台就只停闪，不做任何 Win32 窗口操作；不在前台才唤回窗口
				let focused = true;
				try { focused = typeof document.hasFocus !== "function" || document.hasFocus(); } catch { focused = true; }
				if (focused) {
					if (attentionFlashActive) {
						postAttention("stop");
						attentionFlashActive = false;
					}
				} else {
					postAttention("focus");
					attentionFlashActive = false;
					try { window.focus(); } catch { /* 浏览器可能拒绝 */ }
				}
				// 2) 切到待确认会话
				if (attentionJumpEnabled) {
					try {
						const ctx = attentionCtx;
						const uiWorkspace = ctx && typeof ctx.get === "function" ? ctx.get("uiWorkspace") : null;
						if (uiWorkspace && typeof uiWorkspace.openSession === "function") {
							uiWorkspace.openSession(item.sessionId);
						}
						// 提问/计划待审：切过去后主动把问答卡片重新露出来（防止切会话时卡片被隐藏）
						if (item.callId) {
							const panels = ctx && typeof ctx.get === "function" ? ctx.get("userQuestionPanels") : null;
							if (panels && typeof panels.reveal === "function") {
								try { panels.reveal(item.sessionId, item.callId); } catch { /* 卡片已显示或已结束 */ }
							}
						}
					} catch {
						/* 会话切换异常时窗口已尽力唤回 */
					}
					// 多个会话同时待确认时，点击按顺序轮换到下一个；全部看过再从头循环
					const view = getAttentionView();
					const list = view.visibleItems;
					const index = list.findIndex((entry) => entry.key === item.key);
					if (list.length > 1) attentionCursor = ((index >= 0 ? index : view.currentIndex) + 1) % list.length;
					else attentionCursor = 0;
					emitAttention();
				}
				// 注意：这里不把条目标记成 dismissed。只要待确认项还在（还没回答/处理），
				// 气泡就必须继续留着，这样从别的会话回来时还能看到提醒。
			}

			function initApprovalAttention(rootCtx, uiSession) {
				attentionCtx = rootCtx || attentionCtx;
				if (!uiSession || !uiSession.pendingInteractions) return undefined;
				const source = uiSession.pendingInteractions;
				const onFocus = () => setAttentionWindowFocused(true);
				const onBlur = () => setAttentionWindowFocused(false);
				const onVisibility = () => {
					try {
						setAttentionWindowFocused(document.visibilityState !== "hidden" && (typeof document.hasFocus !== "function" || document.hasFocus()));
					} catch {
						setAttentionWindowFocused(true);
					}
				};
				try { attentionWindowFocused = document.visibilityState !== "hidden" && (typeof document.hasFocus !== "function" || document.hasFocus()); } catch { attentionWindowFocused = true; }
				window.addEventListener("focus", onFocus);
				window.addEventListener("blur", onBlur);
				document.addEventListener("visibilitychange", onVisibility);
				const unsubscribe = typeof source.subscribe === "function" ? source.subscribe(() => {
					try { syncAttentionPending(source.getSnapshot()); } catch { /* ignore */ }
				}) : null;
				try { syncAttentionPending(typeof source.getSnapshot === "function" ? source.getSnapshot() : null); } catch { /* ignore */ }
				return () => {
					window.removeEventListener("focus", onFocus);
					window.removeEventListener("blur", onBlur);
					document.removeEventListener("visibilitychange", onVisibility);
					if (typeof unsubscribe === "function") unsubscribe();
				};
			}

			function useApprovalAttention() {
				const [view, setView] = useState(getAttentionView);
				useEffect(() => {
					const listener = () => setView(getAttentionView());
					attentionListeners.add(listener);
					listener();
					return () => attentionListeners.delete(listener);
				}, []);
				return view;
			}

			// ---------------- 样式 ----------------
			const CSS = `
.konfee-root{position:fixed;inset:0;z-index:2147481900;pointer-events:none;font-family:inherit}
.konfee-table{position:absolute;left:0;top:0;pointer-events:auto;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;will-change:transform;filter:drop-shadow(0 10px 18px rgba(40,30,55,.22))}
.konfee-table.is-drag{cursor:grabbing}
.konfee-stage{position:absolute;inset:0;transform-origin:50% 100%;transition:transform .16s cubic-bezier(.2,1.6,.4,1)}
.konfee-table.is-press .konfee-stage{transform:scale(.965)}
.konfee-missing{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:6;background:rgba(196,86,63,.94);color:#fff;font-size:10px;line-height:1.4;padding:4px 8px;border-radius:6px;white-space:nowrap;pointer-events:none}
.konfee-back,.konfee-front{position:absolute;left:0;top:0;width:100%;height:100%;image-rendering:pixelated;pointer-events:none}
.konfee-back{z-index:0}
.konfee-front{z-index:3}
.konfee-seat{position:absolute;z-index:1;pointer-events:none}
.konfee-seat canvas{width:100%;height:100%;image-rendering:pixelated;display:block}
.konfee-gear{position:absolute;right:2px;top:2px;z-index:8;width:22px;height:22px;padding:0;border:1px solid rgba(163,131,94,.4);border-radius:50%;background:rgba(255,253,246,.88);box-shadow:0 2px 6px rgba(60,45,30,.18);color:#8a6a4a;font-size:13px;line-height:1;display:flex;align-items:center;justify-content:center;cursor:pointer;opacity:.7;transition:opacity .15s,transform .2s}
.konfee-gear:hover{opacity:1;transform:rotate(35deg)}
.konfee-menu{position:absolute;right:0;bottom:calc(100% + 6px);z-index:9;width:210px;padding:8px 10px;border-radius:12px;background:rgba(255,253,246,.98);border:1px solid rgba(163,131,94,.35);box-shadow:0 14px 30px rgba(60,45,30,.24);font-size:12px;color:#4a3d33}
.konfee-menu.is-below{top:calc(100% + 6px);bottom:auto}
.konfee-menu-row{display:flex;align-items:center;gap:7px;margin-bottom:6px}
.konfee-menu-row:last-child{margin-bottom:0}
.konfee-menu-row input[type=range]{flex:1;min-width:0;accent-color:#8a6aa8}
.konfee-menu-label{color:#a4886b;flex:none}
.konfee-menu-value{width:38px;text-align:right;flex:none;font-variant-numeric:tabular-nums;color:#8a6a4a}
.konfee-menu-btn{flex:1;border:1px solid rgba(127,127,127,.3);background:transparent;border-radius:8px;padding:4px 8px;font:inherit;font-size:11.5px;cursor:pointer;color:inherit;white-space:nowrap}
.konfee-menu-btn:hover{background:rgba(127,127,127,.08)}
.konfee-menu-toggle{flex:none;border:1px solid rgba(124,90,166,.45);background:rgba(124,90,166,.1);color:#6c4c94;border-radius:999px;padding:3px 10px;font:inherit;font-size:11px;cursor:pointer}
.konfee-menu-toggle.is-off{border-color:rgba(127,127,127,.3);background:transparent;color:#9b7f61}
.konfee-panel{position:fixed;transform:translate(-50%,-100%);box-sizing:border-box;border-radius:12px;color:#4a3d33;box-shadow:0 18px 38px rgba(60,45,30,.3);pointer-events:none;z-index:2147481910;animation:konfee-pop .2s cubic-bezier(.2,1.5,.45,1)}
.konfee-panel.is-below{transform:translate(-50%,0)}
.konfee-panel.is-cassette{width:260px;height:170px;background:url(/dsh-kon-fee-widget/ui/cassette.png) center/100% 100% no-repeat}
.konfee-panel.is-mascot{width:320px;height:240px;background:url(/dsh-kon-fee-widget/ui/mascot.png) center/100% 100% no-repeat}
.konfee-panel.is-cassette-full{width:300px;height:226px;background:url(/dsh-kon-fee-widget/ui/cassette-full.png) center/100% 100% no-repeat}
.konfee-panel.is-plain{width:250px;padding:11px 14px 10px;background:linear-gradient(180deg,#fffdf8 0%,#fdf6e9 100%);border:1px solid rgba(163,131,94,.34)}
.konfee-logo{position:absolute;right:10px;bottom:4px;width:52px;height:auto;opacity:.9;pointer-events:none}
.konfee-body{position:absolute;display:flex;flex-direction:column;justify-content:space-between;padding:5px 8px}
.konfee-panel.is-cassette .konfee-body{left:24px;right:22px;top:24px;bottom:34px}
.konfee-panel.is-mascot .konfee-body{left:40px;right:38px;top:40px;bottom:88px}
.konfee-panel.is-cassette-full .konfee-body{left:84px;right:76px;top:66px;bottom:60px}
.konfee-panel.is-plain .konfee-body{position:static;padding:0;background:transparent;box-shadow:none}
@keyframes konfee-pop{from{opacity:0}to{opacity:1}}
.konfee-head{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.konfee-title{font-size:10px;letter-spacing:.16em;color:#ab8a68;font-weight:600;white-space:nowrap}
.konfee-amount-row{display:flex;align-items:baseline;gap:3px;margin:3px 0 5px}
.konfee-currency{font-size:13px;color:#8d7256;font-weight:600;transform:translateY(-1px)}
.konfee-amount{font-size:24px;line-height:1;font-weight:700;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.konfee-amount.tone-warn{color:#c4563f}
.konfee-amount.tone-error{color:#a0836a;font-size:15px;font-weight:600;transform:translateY(-2px)}
.konfee-amount.tone-cost{color:#c4563f;font-size:34px;letter-spacing:-.01em}
.konfee-amount.tone-unpriced{color:#a0836a;font-size:18px;font-weight:600;transform:translateY(-2px)}
.konfee-meter{margin:0}
.konfee-today{margin:0 0 7px;font-size:15px;font-weight:600;color:#6f5a42;font-variant-numeric:tabular-nums}
.konfee-today-tokens{opacity:.6}
.konfee-schedule{margin:0 0 4px;font-size:9.5px;color:#a4886b;line-height:1.5}
.konfee-schedule-note{opacity:.7}
.konfee-track{height:5px;border-radius:999px;background:rgba(166,133,96,.18);overflow:hidden}
.konfee-track i{display:block;height:100%;border-radius:999px;transition:width .6s ease}
.konfee-track i.is-peak{background:linear-gradient(90deg,#eaa78f,#d0604a)}
.konfee-track i.is-valley{background:linear-gradient(90deg,#a9cfae,#5f9a6d)}
.konfee-meter-text{display:flex;justify-content:space-between;gap:8px;margin-top:4px;font-size:9.5px;color:#9b7f61;font-variant-numeric:tabular-nums}
.konfee-divider{height:1px;margin:9px 0 8px;background:repeating-linear-gradient(90deg,rgba(163,131,94,.35) 0 4px,transparent 4px 8px)}
.konfee-tag{flex:none;font-size:10px;padding:1.5px 7px;border-radius:999px;border:1px solid transparent;font-weight:600;letter-spacing:.03em}
.konfee-tag.is-peak{color:#b3503f;background:rgba(214,88,88,.13);border-color:rgba(214,88,88,.34)}
.konfee-tag.is-valley{color:#4d7a5c;background:rgba(95,138,106,.15);border-color:rgba(95,138,106,.34)}
.konfee-tag.is-cost{color:#b3503f;background:rgba(214,88,88,.12);border-color:rgba(214,88,88,.3)}
.konfee-line{font-size:11px;line-height:1.55;color:#7c6752}
.konfee-foot{display:flex;justify-content:space-between;gap:8px;margin-top:5px;font-size:9px;color:#a4886b}
.konfee-model{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.konfee-status{font-size:9.5px;color:#a4886b}
.konfee-status.tone-error{color:#c4563f}
.konfee-spend{position:fixed;transform:translate(-50%,-100%);display:flex;align-items:center;gap:6px;padding:6px 11px;border-radius:999px;background:rgba(56,44,32,.93);color:#fff6e7;font-size:11px;box-shadow:0 10px 22px rgba(40,28,16,.28);pointer-events:none;z-index:2147481912;white-space:nowrap;animation:konfee-spend-in .22s cubic-bezier(.2,1.4,.4,1)}
.konfee-spend b{font-size:13px;font-weight:700;font-variant-numeric:tabular-nums}
.konfee-spend span{opacity:.72;font-variant-numeric:tabular-nums}
.konfee-spend .konfee-spend-tag{opacity:1;font-size:9.5px;padding:1.5px 6px;border-radius:999px;background:rgba(255,255,255,.15)}
.konfee-spend.is-below{transform:translate(-50%,0)}
@keyframes konfee-spend-in{from{opacity:0}to{opacity:1}}
.konfee-egg{position:fixed;transform:translate(-50%,-100%);max-width:270px;padding:9px 13px;border-radius:14px;background:#fff8e6;border:1px solid rgba(163,131,94,.35);box-shadow:0 12px 26px rgba(60,45,30,.24);color:#5a4632;font-size:12.5px;line-height:1.5;pointer-events:none;z-index:2147481912;white-space:nowrap;animation:konfee-spend-in .22s cubic-bezier(.2,1.4,.4,1)}
.konfee-egg.is-below{transform:translate(-50%,0)}
.konfee-onboard{pointer-events:auto;cursor:pointer}
.konfee-set{padding:2px 0 26px;font-size:13px;line-height:1.6;color:inherit}
.konfee-set h2{font-size:18px;font-weight:650;margin:0 0 4px}
.konfee-set-sub{font-size:12px;opacity:.6;margin:0 0 16px}
.konfee-set-card{border:1px solid rgba(127,127,127,.2);border-radius:14px;padding:6px 16px;margin:0 0 14px;background:rgba(127,127,127,.035)}
.konfee-set-row{display:flex;align-items:flex-start;flex-wrap:wrap;gap:12px;padding:9px 0;border-top:1px solid rgba(127,127,127,.12)}
.konfee-set-row:first-child{border-top:0}
.konfee-set-switches{display:flex;flex-wrap:wrap;align-items:center;gap:14px;flex:1 1 auto;min-width:0}
.konfee-set-switch{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:24px;color:inherit;cursor:pointer}
.konfee-set-name{flex:1;min-width:0}
.konfee-set-name b{display:block;font-size:13px;font-weight:600}
.konfee-set-label{flex:0 0 88px;font-size:13px;font-weight:600;white-space:nowrap;line-height:26px}
.konfee-set-name small{display:block;font-size:11px;opacity:.55}
.konfee-range{width:150px;flex:none;accent-color:#8a6aa8}
.konfee-value{width:64px;text-align:right;font-size:12px;opacity:.6;flex:none;font-variant-numeric:tabular-nums}
.konfee-btn{border:1px solid rgba(127,127,127,.25);background:transparent;border-radius:8px;padding:5px 10px;font:inherit;font-size:12px;cursor:pointer;color:inherit}
.konfee-btn:hover{background:rgba(127,127,127,.08)}
.konfee-btn.is-on{border-color:rgba(127,127,127,.6);background:rgba(127,127,127,.1)}
.konfee-btn:disabled{opacity:.45;cursor:default}
.konfee-btn.is-empty{border-style:dashed}
.konfee-note{font-size:11px;line-height:1.7;opacity:.55;margin:10px 0 0}
.konfee-switch{position:relative;width:36px;height:20px;flex:none;border:0;border-radius:999px;background:rgba(127,127,127,.3);cursor:pointer;padding:0;transition:background .15s}
.konfee-switch i{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .15s}
.konfee-switch.is-on{background:#7c5aa6}
.konfee-switch.is-on i{transform:translateX(16px)}
.konfee-switch:disabled{opacity:.45;cursor:default}
.konfee-chars{display:flex;flex-wrap:wrap;gap:6px;flex:1 1 auto;min-width:0}
.konfee-select{flex:0 0 auto;width:180px;min-width:0;font:inherit;font-size:12px;color:inherit;background:rgba(127,127,127,.06);border:1px solid rgba(127,127,127,.28);border-radius:8px;padding:5px 8px;cursor:pointer}
.konfee-select.is-compact{width:118px}
.konfee-num{width:96px;font:inherit;font-size:12px;color:inherit;background:rgba(127,127,127,.06);border:1px solid rgba(127,127,127,.28);border-radius:8px;padding:4px 7px}
.konfee-num:focus{outline:none;border-color:rgba(163,131,94,.7);box-shadow:0 0 0 3px rgba(163,131,94,.15)}
.konfee-save-hint{display:inline-block;margin-left:8px;font-size:11px;color:#8a6a4a;opacity:.85}
.konfee-select:disabled{opacity:.5;cursor:default}
.konfee-set-note{flex:1 1 100%;min-width:0;font-size:11px;line-height:1.6;opacity:.55;margin:4px 0 0 0;color:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.konfee-path{font-size:10.5px;color:#8a7a6a;background:rgba(127,127,127,.08);padding:3px 7px;border-radius:6px;word-break:break-all;max-width:48%;text-align:right}
.konfee-btn.is-primary{background:#7c5aa6;border-color:#7c5aa6;color:#fff}
.konfee-btn.is-primary:hover{background:#6c4c94}
.konfee-modal{position:fixed;inset:0;z-index:2147481920;display:flex;align-items:center;justify-content:center;background:rgba(24,18,12,.42)}
.konfee-modal-card{width:min(560px,86vw);max-height:82vh;display:flex;flex-direction:column;gap:10px;background:#fffdf8;border:1px solid rgba(163,131,94,.34);border-radius:16px;box-shadow:0 24px 60px rgba(40,28,16,.35);padding:16px 18px}
.konfee-modal-title{font-size:14px;font-weight:650;color:#4a3d33}
.konfee-modal-sub{font-size:11px;color:#9b7f61;line-height:1.6}
.konfee-json{width:100%;box-sizing:border-box;flex:1;min-height:260px;resize:vertical;font:12px/1.55 ui-monospace,Consolas,monospace;color:#4a3d33;background:#fffaf0;border:1px solid rgba(163,131,94,.3);border-radius:10px;padding:10px 12px;outline:none}
.konfee-json:focus{border-color:rgba(163,131,94,.7);box-shadow:0 0 0 3px rgba(163,131,94,.15)}
.konfee-modal-actions{display:flex;justify-content:flex-end;align-items:center;gap:8px}
.konfee-modal-error{font-size:11px;color:#c4563f}
.konfee-history-card{width:min(480px,88vw)}
.konfee-history-tabs{display:flex;gap:6px;align-items:center}
.konfee-history-body{display:flex;flex-direction:column;gap:6px;max-height:52vh;overflow:auto}
.konfee-history-summary{font-size:12px;color:#6f5a42;font-weight:600}
.konfee-history-budget{font-size:11px;color:#8a6a4a}
.konfee-history-budget.is-over{color:#c4563f;font-weight:600}
.konfee-history-list{display:flex;flex-direction:column;gap:2px}
.konfee-history-row{display:flex;align-items:center;gap:8px;font-size:11px;color:#5a4632;line-height:1.8}
.konfee-history-date{width:46px;color:#8a6a4a;font-variant-numeric:tabular-nums}
.konfee-history-amount{width:72px;font-weight:600;font-variant-numeric:tabular-nums}
.konfee-history-meta{margin-left:auto;color:#9b7f61;font-size:10px}
.konfee-history-empty{font-size:12px;color:#9b7f61;padding:10px 0}
.konfee-confirm-panel{pointer-events:auto;cursor:pointer;z-index:2147481916}
.konfee-confirm-body{justify-content:center;gap:2px}
.konfee-confirm-head{display:flex;align-items:center;gap:6px;padding-right:18px}
.konfee-confirm-count{font-size:11px;color:#8a6a4a;font-weight:600}
.konfee-confirm-title{font-size:15px;font-weight:700;line-height:1.3;color:#4a3d33;white-space:normal;word-break:break-word}
.konfee-confirm-sub{font-size:11.5px;line-height:1.35;color:#8a6a4a;white-space:normal}
.konfee-confirm-close{position:absolute;right:0;top:0;width:20px;height:20px;padding:0;border:0;border-radius:50%;background:transparent;color:#a58368;font-size:14px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center}
.konfee-confirm-close:hover{background:rgba(180,120,70,.14);color:#6b4b2e}
@media (prefers-color-scheme: dark){
 .konfee-panel.is-plain{background:linear-gradient(180deg,#2c2520 0%,#241f1b 100%);border-color:rgba(220,190,150,.28);color:#f0e2ce}
 .konfee-panel.is-plain .konfee-title,.konfee-panel.is-plain .konfee-currency,.konfee-panel.is-plain .konfee-today,.konfee-panel.is-plain .konfee-line,.konfee-panel.is-plain .konfee-schedule,.konfee-panel.is-plain .konfee-meter-text,.konfee-panel.is-plain .konfee-foot,.konfee-panel.is-plain .konfee-status,.konfee-panel.is-plain .konfee-confirm-title,.konfee-panel.is-plain .konfee-confirm-sub,.konfee-panel.is-plain .konfee-confirm-count{color:#d9c5ab}
 .konfee-panel.is-plain .konfee-amount.tone-unpriced,.konfee-panel.is-plain .konfee-amount.tone-error{color:#d9c5ab}
 .konfee-panel.is-plain .konfee-tag.is-peak{color:#ffb4a2;background:rgba(214,88,88,.22);border-color:rgba(214,88,88,.45)}
 .konfee-panel.is-plain .konfee-tag.is-valley{color:#a7d8b3;background:rgba(95,138,106,.25);border-color:rgba(95,138,106,.45)}
 .konfee-egg{background:#2c2520;color:#f0e2ce;border-color:rgba(220,190,150,.28)}
 .konfee-modal-card{background:#2c2520;border-color:rgba(220,190,150,.28);color:#f0e2ce}
 .konfee-modal-title{color:#f0e2ce}
 .konfee-json{background:#241f1b;color:#f0e2ce;border-color:rgba(220,190,150,.28)}
 .konfee-history-summary,.konfee-history-row,.konfee-history-budget{color:#d9c5ab}
 .konfee-history-date,.konfee-history-meta,.konfee-history-empty,.konfee-modal-sub{color:#b9a58d}
 .konfee-save-hint{color:#d9c5ab}
}
@media (prefers-reduced-motion: reduce){
 .konfee-root *,.konfee-set *{animation:none!important;transition:none!important}
}
`;

			function styleElement() {
				return h("style", { "data-konfee-style": "inline", dangerouslySetInnerHTML: { __html: CSS } });
			}

			// ---------------- 余额 ----------------
			const EMPTY_BALANCE = {
				loading: true,
				ok: false,
				amount: 0,
				currency: "",
				updatedAt: 0,
				error: "",
				configMissing: false,
				stale: false,
			};

			function useBalance(config) {
				const [state, setState] = useState(EMPTY_BALANCE);
				const alive = useRef(true);

				const refresh = useCallback(async () => {
					try {
						const response = await fetch(`${ASSET_BASE}/balance?ts=${Date.now()}`, { cache: "no-store" });
						const body = response.ok ? await response.json() : { ok: false, error: `http-${response.status}` };
						if (!alive.current) return;
						if (body && body.ok) {
							setState({
								loading: false,
								ok: true,
								amount: Number(body.amount) || 0,
								currency: body.currency || "",
								updatedAt: Number(body.at) || Date.now(),
								error: "",
								configMissing: false,
								stale: Boolean(body.stale),
							});
							return;
						}
						setState((previous) => ({
							loading: false,
							ok: false,
							amount: Number(body.amount) || previous.amount,
							currency: body.currency || previous.currency,
							updatedAt: Number(body.at) || previous.updatedAt,
							error: (body && body.error) || "request-failed",
							configMissing: Boolean(body && body.error === "no-key"),
							stale: Boolean(body && body.stale),
						}));
					} catch {
						if (!alive.current) return;
						setState((previous) => ({ ...previous, loading: false, ok: false, error: "network", stale: previous.updatedAt > 0 }));
					}
				}, []);

				useEffect(() => {
					alive.current = true;
					refresh();
					const interval = Math.max(10, Number(config.refreshSeconds) || 60) * 1000;
					const timer = window.setInterval(() => {
						if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
						refresh();
					}, interval);
					return () => {
						alive.current = false;
						window.clearInterval(timer);
					};
				}, [refresh, config.refreshSeconds]);

				return { ...state, refresh };
			}

			/** 轮询宿主记的「上一轮消耗」和「今天合计」；只有出现新的 at 才算新的一轮。 */
			function useTurnCost(config) {
				const [turn, setTurn] = useState(null);
				const [today, setToday] = useState(null);
				const seen = useRef(0);
				const primed = useRef(false);
				useEffect(() => {
					if (!config.turnBubble) return undefined;
					let alive = true;
					const poll = async () => {
						try {
							if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
							const response = await fetch(`${ASSET_BASE}/last-turn?ts=${Date.now()}`, { cache: "no-store" });
							const body = response.ok ? await response.json() : null;
							if (!alive || !body) return;
							if (body.today) setToday(body.today);
							const at = body.turn ? Number(body.turn.at) || 0 : 0;
							if (!primed.current) {
								// 第一次只记住基线（包括"还没有记录"=0），不把旧结果弹出来
								primed.current = true;
								seen.current = at;
								return;
							}
							if (!at || at <= seen.current) return;
							seen.current = at;
							setTurn({ ...body.turn, at });
						} catch {
							/* 宿主没有这个路由时静默 */
						}
					};
					poll();
					const timer = window.setInterval(poll, 5000);
					return () => {
						alive = false;
						window.clearInterval(timer);
					};
				}, [config.turnBubble]);
				return { turn, today };
			}

			// ---------------- 茶桌素材 ----------------
			const imageCache = new Map();

			function loadImage(src) {
				if (imageCache.has(src)) return imageCache.get(src);
				const image = new Image();
				const promise = new Promise((resolve, reject) => {
					image.onload = () => resolve(image);
					image.onerror = () => reject(new Error(`加载失败：${src}`));
					image.src = src;
				});
				imageCache.set(src, promise);
				return promise;
			}

			/** 图片宽度：Image 用 naturalWidth，合成出来的 canvas 用 width。 */
			function imageWidth(image) {
				return Number(image && (image.naturalWidth || image.width)) || 0;
			}

			/** 皮肤色：换装图里露出的皮肤，不能当布料用。 */
			function isSkinPixel(r, g, b) {
				return r >= 195 && r <= 255 && g >= 145 && g <= 232 && b >= 120 && b <= 212 && r > g && g > b && (r - b) >= 22;
			}

			/**
			 * 把「一张换装图」+「原版动作帧」合成出动画帧表：
			 *   固定层（所有动作帧里完全相同的像素：身体/头发/衣服主体）→ 用换装图
			 *   动作层（帧与帧之间会变的位置：手臂/手/袖口）→ 用原帧形状，颜色按换装图主色重映射
			 * 返回一张 4×2 的画布，可直接当帧表用。
			 */
			function composeSkinSheet(baseImage, skinImage, id) {
				const w = TABLE.widths[id] || TABLE.charWidth;
				const h = TABLE.charHeight;
				const cols = Core.FRAME.columns;
				const rows = Core.FRAME.rows;
				const used = Core.ANIM[id] && Core.ANIM[id].length ? Core.ANIM[id] : [0];

				const base = document.createElement("canvas");
				base.width = imageWidth(baseImage);
				base.height = Number(baseImage.naturalHeight || baseImage.height) || 0;
				const bctx = base.getContext("2d", { willReadFrequently: true });
				bctx.drawImage(baseImage, 0, 0);
				const baseData = bctx.getImageData(0, 0, base.width, base.height).data;

				const skin = document.createElement("canvas");
				skin.width = w;
				skin.height = h;
				const sctx = skin.getContext("2d", { willReadFrequently: true });
				sctx.drawImage(skinImage, 0, 0, w, h);
				const skinData = sctx.getImageData(0, 0, w, h).data;

				const out = document.createElement("canvas");
				out.width = w * cols;
				out.height = h * rows;
				const ctx = out.getContext("2d");
				const outData = ctx.createImageData(out.width, out.height);
				const od = outData.data;

				const pixelOf = (frameIndex, x, y) => {
					const col = frameIndex % cols;
					const row = Math.floor(frameIndex / cols);
					const sx = col * w + x;
					const sy = row * h + y;
					const i = (sy * base.width + sx) * 4;
					return [baseData[i], baseData[i + 1], baseData[i + 2], baseData[i + 3]];
				};

				// 固定层：所有用到的帧里完全相同且不透明
				const fixed = new Uint8Array(w * h);
				for (let y = 0; y < h; y += 1) {
					for (let x = 0; x < w; x += 1) {
						const first = pixelOf(used[0], x, y);
						if (first[3] <= 60) continue;
						let same = true;
						for (let k = 1; k < used.length; k += 1) {
							const other = pixelOf(used[k], x, y);
							if (other[0] !== first[0] || other[1] !== first[1] || other[2] !== first[2] || other[3] !== first[3]) { same = false; break; }
						}
						if (same) fixed[y * w + x] = 1;
					}
				}

				// 布料主色：分「上衣 / 下装」两段取平均（腰线 62%），动作层按所在段上色，
				// 否则上衣的浅色和裤子的深色会被平均成一坨灰。
				const waist = Math.round(h * 0.62);
				const cloth = {
					top: { r: 0, g: 0, b: 0, n: 0 },
					bottom: { r: 0, g: 0, b: 0, n: 0 },
				};
				for (let y = 0; y < h; y += 1) {
					const bucket = y < waist ? cloth.top : cloth.bottom;
					for (let x = 0; x < w; x += 1) {
						const i = (y * w + x) * 4;
						if (skinData[i + 3] <= 60) continue;
						const r = skinData[i], g = skinData[i + 1], b = skinData[i + 2];
						if (isSkinPixel(r, g, b)) continue;
						const lum = (r + g + b) / 3;
						if (lum < 55 || lum > 250) continue;
						bucket.r += r; bucket.g += g; bucket.b += b; bucket.n += 1;
					}
				}
				const colorOf = (bucket, fallback) => (bucket.n
					? { r: bucket.r / bucket.n, g: bucket.g / bucket.n, b: bucket.b / bucket.n }
					: fallback);
				const clothTop = colorOf(cloth.top, colorOf(cloth.bottom, { r: 120, g: 140, b: 170 }));
				const clothBottom = colorOf(cloth.bottom, clothTop);

				for (const frameIndex of used) {
					const col = frameIndex % cols;
					const row = Math.floor(frameIndex / cols);
					for (let y = 0; y < h; y += 1) {
						for (let x = 0; x < w; x += 1) {
							const gi = (y * w + x) * 4;
							const oi = ((row * h + y) * out.width + (col * w + x)) * 4;
							if (fixed[y * w + x]) {
								// 固定层：换装图
								const a = skinData[gi + 3];
								od[oi] = skinData[gi]; od[oi + 1] = skinData[gi + 1]; od[oi + 2] = skinData[gi + 2]; od[oi + 3] = a;
								continue;
							}
							// 动作层：原帧形状
							const p = pixelOf(frameIndex, x, y);
							if (p[3] <= 60) { od[oi + 3] = 0; continue; }
							const lum = (p[0] + p[1] + p[2]) / 3;
							const skinLike = isSkinPixel(p[0], p[1], p[2]);
							if (skinLike || lum < 55) {
								od[oi] = p[0]; od[oi + 1] = p[1]; od[oi + 2] = p[2];
							} else {
								// 布料：把原像素的明暗压到换装图对应段的颜色上
								const base = y < waist ? clothTop : clothBottom;
								const k = Math.max(0.55, Math.min(1.25, lum / 96));
								od[oi] = Math.min(255, Math.round(base.r * k));
								od[oi + 1] = Math.min(255, Math.round(base.g * k));
								od[oi + 2] = Math.min(255, Math.round(base.b * k));
							}
							od[oi + 3] = p[3];
						}
					}
				}
				ctx.putImageData(outData, 0, 0);
				return out;
			}

			function useTableAssets(pack, overrides, meta) {
				const [assets, setAssets] = useState(null);
				const [missing, setMissing] = useState(false);
				// 图包可以声明 scale（素材像素 = 逻辑像素 × scale）与自定义帧序（高清重制版用）
				const scale = Math.max(1, Math.min(8, Math.round(Number(meta && meta.scale) || 1)));
				const smooth = Boolean(meta && meta.smooth);
				const fps = Number(meta && meta.fps) > 0 ? Number(meta.fps) : TABLE.fps;
				const animsKey = JSON.stringify(meta && meta.animations ? meta.animations : null);
				useEffect(() => {
					let live = true;
					setAssets(null);
					setMissing(false);
					const owned = overrides instanceof Set ? overrides : new Set();
					const suffix = `?v=${ASSET_REV}&pack=${encodeURIComponent(pack || "default")}`;
					const anims = (meta && meta.animations && typeof meta.animations === "object") ? meta.animations : {};
					const composeFlag = Boolean(meta && meta.compose);
					const framesOf = (id) => (Array.isArray(anims[id]) && anims[id].length ? anims[id] : (Core.ANIM[id] || [0]));
					// 动画角色三种情况：
					//   ① 图包给了帧表 → 直接用（最精确）
					//   ② 只给了静态图 → 该角色就用这张静态图（不再做「原版四肢 + 新身体」的合成，
					//      那样拼出来的比例会错位，看起来像变形）
					//   ③ 什么都没给 → 原版帧表
					const plan = {};
					for (const seat of TABLE.seats) {
						const frameList = framesOf(seat.id);
						const isAnimated = frameList.length > 1;
						const framesFile = `${seat.id}-frames.png`;
						const staticFile = `${seat.id}.png`;
						// 只有被这个图包覆盖的文件才按 scale 解释；没覆盖的回退原版（1 倍），混用不会画歪
						const ownScale = owned.has(`table/${framesFile}`) || owned.has(`table/${staticFile}`) ? scale : 1;
						if (!isAnimated) {
							plan[seat.id] = { file: staticFile, animated: false, compose: false, frames: frameList, scale: ownScale };
						} else if (owned.has(`table/${framesFile}`)) {
							plan[seat.id] = { file: framesFile, animated: true, compose: false, frames: frameList, scale: ownScale };
						} else if (owned.has(`table/${staticFile}`)) {
							// 只有静态图：图包声明 compose 时用「新身体 + 原版动作帧」合成（手臂会动），否则静态
							const canCompose = composeFlag && ownScale === 1;
							plan[seat.id] = { file: staticFile, animated: canCompose, compose: canCompose, frames: frameList, scale: ownScale };
						} else {
							plan[seat.id] = { file: framesFile, animated: true, compose: false, frames: frameList, scale: 1 };
						}
					}
					(async () => {
						try {
							const [desk00, desk01, ...seats] = await Promise.all([
								loadImage(`${ASSET_BASE}/table/desk00.png${suffix}`),
								loadImage(`${ASSET_BASE}/table/desk01.png${suffix}`),
								...TABLE.seats.map((seat) => loadImage(`${ASSET_BASE}/table/${plan[seat.id].file}${suffix}`)),
							]);
							if (!live) return;
							const seatImages = {};
							TABLE.seats.forEach((seat, index) => { seatImages[seat.id] = seats[index]; });
							// 需要合成的角色：再取一张原版帧表当「动作层」来源
							const needsCompose = TABLE.seats.filter((seat) => plan[seat.id].compose);
							const originals = await Promise.all(needsCompose.map((seat) =>
								loadImage(`${ASSET_BASE}/table/${seat.id}-frames.png?v=${ASSET_REV}`)));
							if (!live) return;
							needsCompose.forEach((seat, index) => {
								try {
									seatImages[seat.id] = composeSkinSheet(originals[index], seatImages[seat.id], seat.id);
								} catch (error) {
									console.error("[dsh-kon-fee-widget] 图包合成失败，退回静态图", seat.id, error);
									plan[seat.id].animated = false;
								}
							});
							const deskScale = owned.has("table/desk00.png") || owned.has("table/desk01.png") ? scale : 1;
					setAssets({ desk00, desk01, seats: seatImages, plan, scale, deskScale, smooth, fps });
						} catch (error) {
							// 素材缺失时画布会全空（看起来像「挂件不见了」），必须留下可查的痕迹
							console.error("[dsh-kon-fee-widget] 茶桌素材加载失败，检查 assets/table/*.png 是否完整", error);
							if (live) setMissing(true);
						}
					})();
					return () => { live = false; };
				}, [pack, overrides, scale, smooth, fps, animsKey]);
				return { assets, missing };
			}

			/** 图包列表：宿主读 assets/packs.json；关闭图包功能时不请求 /packs，保持空列表。 */
			function usePacks(enabled = SKIN_PACK_ENABLED) {
				const [packs, setPacks] = useState([]);
				useEffect(() => {
					if (!enabled) {
						setPacks([]);
						return undefined;
					}
					let live = true;
					(async () => {
						try {
							const response = await fetch(`${ASSET_BASE}/packs?ts=${Date.now()}`, { cache: "no-store" });
							const body = response.ok ? await response.json() : null;
							if (live && body && Array.isArray(body.packs) && body.packs.length) setPacks(body.packs);
						} catch {
							/* 宿主没有这个路由时保持空列表（设置页就不显示图包那一行） */
						}
					})();
					return () => { live = false; };
				}, [enabled]);
				return packs;
			}

			/** 桌面背景：desk00 是 4 帧横向动画，按座位段抽切后拼起来。 */
			function TableBack({ image, frame, scale = 1, smooth = false }) {
				const ref = useRef(null);
				useEffect(() => {
					const canvas = ref.current;
					if (!canvas || !image) return undefined;
					const context = canvas.getContext("2d");
					context.imageSmoothingEnabled = smooth;
					const frames = Math.max(1, Math.floor(imageWidth(image) / (TABLE.width * scale)));
					let raf = 0;
					let acc = 0;
					let last = performance.now();
					let tickFrame = 0;
					const draw = () => {
						context.clearRect(0, 0, frame.width, TABLE.height);
						for (const segment of frame.segments) {
							context.drawImage(
								image,
								(tickFrame % frames) * TABLE.width * scale + segment.from * scale, 0, segment.width * scale, TABLE.height * scale,
								segment.from - segment.offset + frame.offset, 0, segment.width, TABLE.height,
							);
						}
					};
					const tick = (now) => {
						acc += now - last;
						last = now;
						const interval = 1000 / Math.max(1, TABLE.fps);
						if (acc >= interval) {
							acc %= interval;
							tickFrame += 1;
							draw();
						}
						raf = requestAnimationFrame(tick);
					};
					draw();
					raf = requestAnimationFrame(tick);
					return () => cancelAnimationFrame(raf);
				}, [image, frame, scale, smooth]);
				return h("canvas", { ref, width: frame.width, height: TABLE.height, className: "konfee-back", "aria-hidden": "true" });
			}

			/** 前景：desk01 盖在人物前面，同样按座位段抽切。 */
			function TableFront({ image, frame, scale = 1, smooth = false }) {
				const ref = useRef(null);
				useEffect(() => {
					const canvas = ref.current;
					if (!canvas || !image) return;
					const context = canvas.getContext("2d");
					context.imageSmoothingEnabled = smooth;
					context.clearRect(0, 0, frame.width, TABLE.height);
					for (const segment of frame.segments) {
						context.drawImage(
							image,
							segment.from * scale, 0, segment.width * scale, TABLE.height * scale,
							segment.from - segment.offset + frame.offset, 0, segment.width, TABLE.height,
						);
					}
				}, [image, frame, scale, smooth]);
				return h("canvas", { ref, width: frame.width, height: TABLE.height, className: "konfee-front", "aria-hidden": "true" });
			}

			/**
			 * 座位立绘。
			 * 图包可以声明 scale（素材像素 = 逻辑像素 × scale）和自定义帧序 animations，
			 * 所以高清重制版（256×512 甚至更大、帧数自定）也能直接跑，不被原版 3/5 帧限制。
			 */
			function SeatSprite({ id, image, animated, scale = 1, smooth = false, frames: frameList, fps = TABLE.fps }) {
				const ref = useRef(null);
				const willAnimate = animated === undefined ? Boolean(Core.ANIM[id]) : Boolean(animated);
				useEffect(() => {
					const canvas = ref.current;
					if (!canvas || !image) return undefined;
					const context = canvas.getContext("2d");
					context.imageSmoothingEnabled = smooth;
					const width = TABLE.widths[id] || TABLE.charWidth;
					const sourceFrames = Array.isArray(frameList) && frameList.length ? frameList : (Core.ANIM[id] || [0]);
					const frames = willAnimate ? sourceFrames : [sourceFrames[0]];
					const cellW = width * scale;
					const cellH = TABLE.charHeight * scale;
					const cols = Math.max(1, Math.floor(imageWidth(image) / cellW));
					let raf = 0;
					let acc = 0;
					let last = performance.now();
					let frame = 0;
					const draw = () => {
						const index = frames[frame % frames.length];
						const sx = (index % cols) * cellW;
						const sy = Math.floor(index / cols) * cellH;
						context.clearRect(0, 0, width, TABLE.charHeight);
						context.drawImage(image, sx, sy, cellW, cellH, 0, 0, width, TABLE.charHeight);
					};
					const tick = (now) => {
						acc += now - last;
						last = now;
						const interval = 1000 / Math.max(1, fps || TABLE.fps);
						if (acc >= interval) {
							acc %= interval;
							frame += 1;
							draw();
						}
						raf = requestAnimationFrame(tick);
					};
					draw();
					if (willAnimate && frames.length > 1) raf = requestAnimationFrame(tick);
					return () => { if (raf) cancelAnimationFrame(raf); };
				}, [id, image, willAnimate, scale, smooth, frameList, fps]);
				return h("canvas", { ref, width: TABLE.widths[id] || TABLE.charWidth, height: TABLE.charHeight, "aria-hidden": "true" });
			}

			// ---------------- 挂件 ----------------
			function FeeWidget() {
				const config = useConfig();
				const attention = useApprovalAttention();
				useEffect(() => {
					attentionEnabled = config.attentionEnabled !== false;
					attentionToastEnabled = config.attentionToast !== false;
					attentionJumpEnabled = config.attentionJump !== false;
					attentionKinds = Array.isArray(config.attentionKinds) ? config.attentionKinds.slice() : ATTENTION_KIND_IDS.slice();
					attentionQuietHours = typeof config.attentionQuietHours === "string" ? config.attentionQuietHours : "";
					if (!attentionEnabled) {
						attentionTestItem = null;
						window.clearTimeout(attentionTestTimer);
						if (attentionFlashActive) {
							postAttention("stop");
							attentionFlashActive = false;
						}
					}
					emitAttention();
				}, [config.attentionEnabled, config.attentionToast, config.attentionJump, config.attentionKinds, config.attentionQuietHours]);
				const balance = useBalance(config);
				const { turn, today } = useTurnCost(config);
				const packs = usePacks(SKIN_PACK_ENABLED);
				// 关闭图包功能时忽略配置里的 skinPack，固定用原版，避免旧配置停在半成品图包上
				const activePackId = SKIN_PACK_ENABLED ? (config.skinPack || "default") : "default";
				const activePack = useMemo(() => packs.find((pack) => pack.id === activePackId) || null, [packs, activePackId]);
				const packOverrides = useMemo(() => new Set(Array.isArray(activePack && activePack.overrides) ? activePack.overrides : []), [activePack]);
				// 高清图包元信息：素材倍率、是否平滑、帧率、自定义帧序
				const packMeta = useMemo(() => ({
					scale: (activePack && activePack.scale) || 1,
					compose: Boolean(activePack && activePack.compose),
					smooth: Boolean(activePack && activePack.smooth),
					fps: (activePack && activePack.fps) || null,
					animations: (activePack && activePack.animations) || null,
				}), [activePack]);
				const { assets, missing: assetsMissing } = useTableAssets(activePackId, packOverrides, packMeta);
				// 谁坐桌上就切出哪几段；一个都不选时保留整张空桌
				const visibleIds = Core.ROSTER.filter((member) => config.characters[member.id]).map((member) => member.id);
				const seatKey = visibleIds.join(",");
				// 座位/盒子用 memo：对象身份稳定，缩放时不会让 canvas 效果反复重启（否则画面会闪）
				const layout = useMemo(() => Core.layoutSegments(visibleIds.length ? visibleIds : null), [seatKey]);
				const frame = useMemo(() => Core.frameBounds(layout), [layout]);
				const showSeats = visibleIds.length > 0;
				const [scaleDraft, setScaleDraft] = useState(config.scale);
				const size = {
					width: Math.round(frame.width * scaleDraft),
					height: Math.round(TABLE.height * scaleDraft),
				};
				const [pos, setPos] = useState(() => readPos() || Core.defaultPosition(size, { width: window.innerWidth, height: window.innerHeight }));
				const [pressing, setPressing] = useState(false);
				const [dragging, setDragging] = useState(false);
				const [open, setOpen] = useState(false);
				const [now, setNow] = useState(() => Date.now());
				const [cost, setCost] = useState(null);
				const [panelMode, setPanelMode] = useState("balance");
				const [menuOpen, setMenuOpen] = useState(false);
				const [egg, setEgg] = useState("");
				const [onboardOpen, setOnboardOpen] = useState(() => {
					try { return !localStorage.getItem(ONBOARDING_KEY); } catch { return false; }
				});
				const [priceTip, setPriceTip] = useState("");
				const dragRef = useRef(null);
				const panelTimer = useRef(0);
				const scaleTimer = useRef(0);
				const menuRef = useRef(null);
				const tableRef = useRef(null);
				const clickTimer = useRef(0);
				const eggTimer = useRef(0);
				const eggBeatTimer = useRef(0);
				const priceTipTimer = useRef(0);
				const lastPeakRef = useRef(null);
				const seqCursor = useRef({});
				const lastClick = useRef(0);
				const audioRef = useRef(null);

				// 外部改了 scale（比如设置页/配置文件）时同步滑杆
				useEffect(() => { setScaleDraft(config.scale); }, [config.scale]);
				const dismissOnboarding = useCallback(() => {
					setOnboardOpen(false);
					try { localStorage.setItem(ONBOARDING_KEY, "1"); } catch { /* 隐私模式下不可写 */ }
				}, []);
				useEffect(() => {
					if (!onboardOpen) return undefined;
					const timer = window.setTimeout(dismissOnboarding, 12000);
					return () => window.clearTimeout(timer);
				}, [onboardOpen, dismissOnboarding]);
				useEffect(() => {
					if (open && onboardOpen) dismissOnboarding();
				}, [open, onboardOpen, dismissOnboarding]);
				// 峰谷切换提醒：每 15 秒检查一次价格时段；窗口不可见时暂停
				useEffect(() => {
					const currentPeak = () => Core.priceWindow(Date.now()).peak;
					lastPeakRef.current = currentPeak();
					if (config.priceReminder === false) setPriceTip("");
					const tick = () => {
						if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
						const next = currentPeak();
						if (lastPeakRef.current !== null && next !== lastPeakRef.current && config.priceReminder !== false) {
							setPriceTip(next ? "现在进入高峰时段（价格更高）" : "现在进入谷价时段（价格更低）");
							window.clearTimeout(priceTipTimer.current);
							priceTipTimer.current = window.setTimeout(() => setPriceTip(""), 6000);
						}
						lastPeakRef.current = next;
					};
					const timer = window.setInterval(tick, 15000);
					return () => {
						window.clearInterval(timer);
						window.clearTimeout(priceTipTimer.current);
					};
				}, [config.priceReminder]);

				// 齿轮菜单开着时，点别处关掉
				useEffect(() => {
					if (!menuOpen) return undefined;
					const onDown = (event) => {
						if (menuRef.current && !menuRef.current.contains(event.target)) setMenuOpen(false);
					};
					document.addEventListener("pointerdown", onDown, true);
					return () => document.removeEventListener("pointerdown", onDown, true);
				}, [menuOpen]);

				const changeScale = (value) => {
					const next = Math.max(Core.SCALE_MIN, Math.min(Core.SCALE_MAX, Math.round(value * 100) / 100));
					setScaleDraft(next);
					window.clearTimeout(scaleTimer.current);
					scaleTimer.current = window.setTimeout(() => updateConfig({ scale: next }), 350);
				};

				const goBottomRight = () => {
					const next = { x: Math.max(0, window.innerWidth - size.width), y: Math.max(0, window.innerHeight - size.height) };
					setPos(next);
					writePos(next);
					setMenuOpen(false);
				};

				// 新一轮结算 → 用信息窗弹出「本轮消耗」
				useEffect(() => {
					if (!turn) return undefined;
					setCost(turn);
					setPanelMode("cost");
					setOpen(true);
					setNow(Date.now());
					window.clearTimeout(panelTimer.current);
					panelTimer.current = window.setTimeout(() => setOpen(false), config.panelDurationMs || PANEL_MS);
					return undefined;
				}, [turn]);

				useEffect(() => {
					const onResize = () => {
						setPos((previous) => {
							const next = Core.snapToEdge(previous, size, { width: window.innerWidth, height: window.innerHeight }, { enabled: config.snap, threshold: SNAP_DISTANCE });
							return { x: next.x, y: next.y };
						});
					};
					window.addEventListener("resize", onResize);
					return () => window.removeEventListener("resize", onResize);
				}, [config.snap, size.width, size.height]);

				// 大小/人物显隐变化后把位置重新夹回可视范围
				useEffect(() => {
					setPos((previous) => {
						const next = Core.snapToEdge(previous, size, { width: window.innerWidth, height: window.innerHeight }, { enabled: config.snap, threshold: SNAP_DISTANCE });
						return { x: next.x, y: next.y };
					});
				}, [frame, config.scale]);

				// 账本开着的时候每分钟刷新一次峰谷状态
				useEffect(() => {
					if (!open) return undefined;
					const timer = window.setInterval(() => setNow(Date.now()), 1000);
					return () => window.clearInterval(timer);
				}, [open]);

				useEffect(() => () => window.clearTimeout(panelTimer.current), []);

				const showPanel = useCallback(() => {
					setPanelMode("balance");
					setOpen(true);
					setNow(Date.now());
					window.clearTimeout(panelTimer.current);
					panelTimer.current = window.setTimeout(() => setOpen(false), config.panelDurationMs || PANEL_MS);
				}, []);

				const hidePanel = useCallback(() => {
					setOpen(false);
					window.clearTimeout(panelTimer.current);
				}, []);

				// 设置页点「预览气泡」→ 立刻用当前样式弹一次账本（停留更久，方便看）
				useEffect(() => {
					const listener = () => {
						setPanelMode("balance");
						setOpen(true);
						setNow(Date.now());
						window.clearTimeout(panelTimer.current);
						panelTimer.current = window.setTimeout(() => setOpen(false), PREVIEW_MS);
					};
					bubblePreviewListeners.add(listener);
					return () => bubblePreviewListeners.delete(listener);
				}, []);

				// 语音：和桌宠一样，用一个 Audio 元素播 assets/voices/ 下的文件
				const playVoice = useCallback((file) => {
					try {
						const audio = audioRef.current || (audioRef.current = new Audio());
						// 按路径分段编码，保留子目录的 /（"balcony/xxx.wav" 不会被整串编码成 %2F）
					const voicePath = String(file).split("/").map((part) => encodeURIComponent(part)).join("/");
					audio.src = `${ASSET_BASE}/voices/${voicePath}?v=${ASSET_REV}`;
						audio.volume = 0.7;
						audio.play().catch(() => {});
					} catch { /* 不支持播放时静默 */ }
				}, []);

				// 剧本台词：命中 eggSequential 的组合时按顺序取下一句（不随机）
				const nextSequential = useCallback(() => {
					const seq = Core.sequentialKey(visibleIds, config.eggSequential);
					if (!seq) return null;
					// 配置里没有就用内置剧本（阳台相会 17 句），避免"启用了但没有数据"的空转
					const pool = Core.sequentialPool(seq, config.eggLines);
					if (!pool.length) return null;
					const cursor = seqCursor.current[seq] || 0;
					seqCursor.current[seq] = cursor + 1;
					return Core.normalizeEggEntry(pool[cursor % pool.length]);
				}, [config.eggSequential, config.eggLines, visibleIds]);

				// 把一条台词画到蛋上（组合对白一人一句；带配音就播）
				const showEggEntry = useCallback((entry) => {
					window.clearTimeout(eggTimer.current);
					window.clearTimeout(eggBeatTimer.current);
					if (!entry) {
						setEgg("");
						return;
					}
					const beats = Core.eggBeats(entry, config.lang);
					setEgg(beats[0] || "");
					if (entry.voice && config.voice !== false) playVoice(entry.voice);
					if (beats.length > 1) {
						let index = 1;
						const step = () => {
							if (index >= beats.length) return;
							setEgg(beats[index]);
							index += 1;
							eggBeatTimer.current = window.setTimeout(step, EGG_BEAT_MS);
						};
						eggBeatTimer.current = window.setTimeout(step, EGG_BEAT_MS);
					}
					const total = Math.max(PANEL_MS, beats.length * EGG_BEAT_MS + 1200);
					eggTimer.current = window.setTimeout(() => setEgg(""), total);
				}, [config.lang, config.voice]);

				// 单击：开/关账本（开彩蛋时延迟一点，等双击判定）；双击：弹一句彩蛋
				const clickTable = useCallback(() => {
					if (config.easterEgg === false) {
						if (open) hidePanel();
						else { balance.refresh(); showPanel(); }
						return;
					}
					const stamp = Date.now();
					if (stamp - lastClick.current < 320) {
						window.clearTimeout(clickTimer.current);
						lastClick.current = 0;
						hidePanel();
						// 配了 eggSequential 的组合（默认 律+澪）按剧本顺序走，点一次播一句，不随机
						const entry = nextSequential() || Core.pickEgg(visibleIds, {
							lines: config.eggLines,
							fallback: config.easterEggLines,
							comboChance: config.eggComboChance,
						});
						showEggEntry(entry);
						return;
					}
					lastClick.current = stamp;
					window.clearTimeout(clickTimer.current);
					clickTimer.current = window.setTimeout(() => {
						lastClick.current = 0;
						// 剧本台词正在显示时，单击就是「下一句」
						if (egg) {
							const next = nextSequential();
							if (next) {
								showEggEntry(next);
								return;
							}
						}
						if (open) hidePanel();
						else { balance.refresh(); showPanel(); }
					}, 240);
				}, [config, egg, nextSequential, showEggEntry, visibleIds, open, showPanel, hidePanel, balance]);

				// 账本/台词开着时点别处也收起
				useEffect(() => {
					if (!open && !egg) return undefined;
					const onDown = (event) => {
						if (tableRef.current && tableRef.current.contains(event.target)) return;
						if (open) hidePanel();
						if (egg) {
							window.clearTimeout(eggTimer.current);
							window.clearTimeout(eggBeatTimer.current);
							setEgg("");
						}
					};
					document.addEventListener("pointerdown", onDown, true);
					return () => document.removeEventListener("pointerdown", onDown, true);
				}, [open, egg, hidePanel]);

				if (!config.visible) return null;
				// 一个人都没选：整张桌子也不显示
				if (!showSeats) return null;

				const costMode = panelMode === "cost" && Boolean(cost);
				const padClock = (stamp) => {
					const date = new Date(Number(stamp) || Date.now());
					return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
				};
				const peak = Core.priceWindow(now);
				const status = Core.statusInfo(balance);
				const warn = Boolean(balance.ok && balance.amount <= config.warnBelow);
				const tone = warn ? "warn" : balance.ok || balance.stale ? "ok" : "error";
				const amountText = balance.ok || balance.stale
					? Core.formatMoney(balance.amount, balance.currency)
					: balance.configMissing ? "未配置" : balance.error ? "读取失败" : "…";
				// 把「¥」和数字拆开，金额排版更干净
				const moneyMatch = amountText.match(/^([^\d]*)([\d.,]+.*)$/);
				const moneyParts = moneyMatch ? [moneyMatch[1], moneyMatch[2]] : ["", amountText];

				const clampToViewport = (x, y) => ({
					x: Core.clamp(x, 0, Math.max(0, window.innerWidth - size.width)),
					y: Core.clamp(y, 0, Math.max(0, window.innerHeight - size.height)),
				});

				const onPointerDown = (event) => {
					if (event.button !== undefined && event.button !== 0 && event.pointerType !== "touch") return;
					event.preventDefault();
					const target = event.currentTarget;
					if (target.setPointerCapture) {
						try { target.setPointerCapture(event.pointerId); } catch { /* ignore */ }
					}
					dragRef.current = {
						pointerId: event.pointerId,
						startX: event.clientX,
						startY: event.clientY,
						originX: pos.x,
						originY: pos.y,
						moved: false,
					};
					setPressing(true);
				};

				const onPointerMove = (event) => {
					const drag = dragRef.current;
					if (!drag || drag.pointerId !== event.pointerId) return;
					const dx = event.clientX - drag.startX;
					const dy = event.clientY - drag.startY;
					if (!drag.moved && Math.hypot(dx, dy) > 4) {
						drag.moved = true;
						setDragging(true);
					}
					if (!drag.moved) return;
					setPos(clampToViewport(drag.originX + dx, drag.originY + dy));
				};

				const onPointerUp = (event) => {
					const drag = dragRef.current;
					if (!drag || drag.pointerId !== event.pointerId) return;
					dragRef.current = null;
					setPressing(false);
					setDragging(false);
					if (!drag.moved) {
						clickTable();
						return;
					}
					const next = Core.snapToEdge(pos, size, { width: window.innerWidth, height: window.innerHeight }, { enabled: config.snap, threshold: SNAP_DISTANCE });
					setPos({ x: next.x, y: next.y });
					writePos(next);
				};

				const onContextMenu = (event) => {
					event.preventDefault();
					balance.refresh();
					showPanel();
				};

				const onKeyDown = (event) => {
					if (event.key === "Enter" || event.key === " ") {
						event.preventDefault();
						if (open) hidePanel();
						else { balance.refresh(); showPanel(); }
					}
				};

				const panelStyle = config.bubbleStyle || "cassette";
				const PANEL_SIZES = { cassette: { width: 260, height: 170 }, "cassette-full": { width: 300, height: 226 }, mascot: { width: 320, height: 240 }, plain: { width: 230, height: 150 } };
				const panelSize = PANEL_SIZES[panelStyle] || PANEL_SIZES.cassette;
				// 气泡面积 = 桌子+人物面积 × bubbleAreaRatio（默认 1.3）；人少时气泡跟着变小
				const ratio = Math.max(0.5, Math.min(3, Number(config.bubbleAreaRatio) || 1.3));
				const widgetArea = frame.width * TABLE.height;
				const bubbleScale = Core.clamp(Math.sqrt((widgetArea * ratio) / (panelSize.width * panelSize.height)), 0.7, 1.6);
				const PANEL_HALF = Math.round((panelSize.width * bubbleScale) / 2) + 8;
				const panelLeft = Core.clamp(
					pos.x + size.width / 2,
					8 + PANEL_HALF,
					Math.max(8 + PANEL_HALF, window.innerWidth - 8 - PANEL_HALF),
				);
				const panelBelow = pos.y < panelSize.height + 24;
				// 气泡跟着桌子一起缩放：以贴边的那条边为原点，缩放后仍贴着桌子
				const bubbleTransform = (below) => `translate(-50%, ${below ? "0" : "-100%"}) scale(${scaleDraft * bubbleScale})`;
				const bubbleOrigin = (below) => (below ? "50% 0" : "50% 100%");
				const menuBelow = pos.y < 200;

				// 小人头顶确认气泡：默认紧贴茶桌上方；账本/彩蛋已打开时往上叠，贴屏幕上沿时改为往下显示
				const attentionTarget = attention.current || null;
				const attentionHoverText = attention.visibleItems
					.slice(0, 6)
					.map((entry, index) => `${index + 1}. ${entry.kindLabel || "待确认"}${entry.sessionTitle ? ` · ${entry.sessionTitle}` : ""}`)
					.join("\n") + (attention.visibleItems.length > 6 ? `\n… 共 ${attention.visibleItems.length} 项` : "");
				const attentionBelow = pos.y < 210;
				const openH = open ? Math.round(panelSize.height * bubbleScale * scaleDraft) : 0;
				const stackAbove = panelBelow ? 0 : (open ? openH + 22 : 0) + (egg ? 48 : 0);
				const stackBelow = panelBelow ? (open ? openH + 14 : 0) + (egg ? 46 : 0) : 0;
				const attentionHalf = Math.round((panelSize.width * bubbleScale * scaleDraft) / 2) + 8;
				const attentionLeft = Core.clamp(pos.x + size.width / 2, attentionHalf, Math.max(attentionHalf, window.innerWidth - attentionHalf));
				const attentionTop = attentionBelow
					? pos.y + size.height + 12 + stackBelow
					: pos.y - 12 - stackAbove;
				const onboardBelow = pos.y < 150;
				const onboardLeft = Core.clamp(pos.x + size.width / 2, 160, Math.max(160, window.innerWidth - 160));

				return h("div", { className: "konfee-root" },
					styleElement(),
					h("div", {
						className: `konfee-table${pressing ? " is-press" : ""}${dragging ? " is-drag" : ""}`,
						"data-konfee": "table",
						"data-width": layout.width,
					"data-box": frame.width,
						"data-state": assetsMissing ? "assets-missing" : balance.ok ? (warn ? "warn" : "ok") : balance.configMissing ? "no-key" : "error",
						"data-peak": peak.peak ? "peak" : "valley",
						style: {
							width: `${frame.width}px`,
							height: `${TABLE.height}px`,
							transformOrigin: "0 0",
							transform: `translate3d(${pos.x}px, ${pos.y}px, 0) scale(${scaleDraft})`,
						},
						role: "button",
						tabIndex: 0,
						ref: tableRef,
						"aria-label": "轻音部费罐：点击查看余额与峰谷",
						title: "点击看部费 · 双击彩蛋 · 拖动挪位置 · 右键刷新",
						onPointerDown,
						onPointerMove,
						onPointerUp,
						onPointerCancel: onPointerUp,
						onContextMenu,
						onKeyDown,
					},
						h("div", { className: "konfee-stage" },
							assets ? h(TableBack, { image: assets.desk00, frame, scale: assets.deskScale || 1, smooth: Boolean(assets.smooth) }) : null,
							showSeats ? layout.segments.map((segment) => h("div", {
								key: segment.id,
								className: "konfee-seat",
								"data-char": segment.id,
								style: {
									left: `${segment.x + frame.offset}px`,
									top: `${segment.y}px`,
									width: `${TABLE.widths[segment.id] || TABLE.charWidth}px`,
									height: `${TABLE.charHeight}px`,
								},
							}, assets ? h(SeatSprite, {
								id: segment.id,
								image: assets.seats[segment.id],
								animated: assets.plan && assets.plan[segment.id] ? assets.plan[segment.id].animated : undefined,
								scale: (assets.plan && assets.plan[segment.id] && assets.plan[segment.id].scale) || 1,
								smooth: Boolean(assets.smooth),
								frames: assets.plan && assets.plan[segment.id] ? assets.plan[segment.id].frames : undefined,
								fps: assets.fps,
							}) : null)) : null,
							assets ? h(TableFront, { image: assets.desk01, frame, scale: assets.deskScale || 1, smooth: Boolean(assets.smooth) }) : null,
						),
						// 素材没加载成功时画布是空的，给一句能看懂的提示（否则像「挂件消失了」）
						assetsMissing ? h("div", { className: "konfee-missing", "data-konfee": "missing" }, "素材缺失 · 运行 npm run deploy") : null,
						h("button", {
							type: "button",
							className: "konfee-gear",
							"aria-label": "设置",
							title: "设置",
							"data-konfee": "gear",
							onPointerDown: (event) => event.stopPropagation(),
							onPointerUp: (event) => event.stopPropagation(),
							onClick: (event) => {
								event.stopPropagation();
								// 账本/彩蛋挡着齿轮时，先收起它们再开菜单
								hidePanel();
								setEgg("");
								window.clearTimeout(clickTimer.current);
								lastClick.current = 0;
								setMenuOpen((value) => !value);
							},
						}, "⚙"),
						menuOpen ? h("div", {
							className: `konfee-menu${menuBelow ? " is-below" : ""}`,
							ref: menuRef,
							"data-konfee": "menu",
							onPointerDown: (event) => event.stopPropagation(),
							onPointerUp: (event) => event.stopPropagation(),
						},
							h("div", { className: "konfee-menu-row" },
								h("span", { className: "konfee-menu-label" }, "大小"),
								h("input", {
									type: "range",
									min: Core.SCALE_MIN,
									max: Core.SCALE_MAX,
									step: 0.05,
									value: scaleDraft,
									"aria-label": "大小",
									onChange: (event) => changeScale(Number(event.target.value)),
								}),
								h("span", { className: "konfee-menu-value" }, `${scaleDraft.toFixed(2)}×`),
							),
							h("div", { className: "konfee-menu-row" },
								h("span", { className: "konfee-menu-label" }, "声音"),
								h("button", {
									type: "button",
									className: `konfee-menu-toggle${config.voice === false ? " is-off" : ""}`,
									"aria-pressed": config.voice !== false,
									"data-konfee": "voice-toggle",
									onClick: () => updateConfig({ voice: config.voice === false }),
								}, config.voice === false ? "关闭" : "开启"),
								h("button", { type: "button", className: "konfee-menu-btn", onClick: goBottomRight }, "回到右下角"),
							),
						) : null,
					),
					egg ? h("div", {
						className: `konfee-egg${panelBelow ? " is-below" : ""}`,
						"data-konfee": "egg",
						style: {
							left: `${Math.round(panelLeft)}px`,
							top: `${Math.round(panelBelow ? pos.y + size.height + 12 : pos.y - 10)}px`,
							transform: bubbleTransform(panelBelow),
							transformOrigin: bubbleOrigin(panelBelow),
						},
					}, egg) : null,
					priceTip && !open && !attention.show ? h("div", {
						className: `konfee-egg${onboardBelow ? " is-below" : ""}`,
						"data-konfee": "price-tip",
						style: {
							left: `${Math.round(onboardLeft)}px`,
							top: `${Math.round(onboardBelow ? pos.y + size.height + 10 : pos.y - 10)}px`,
							transform: bubbleTransform(onboardBelow),
							transformOrigin: bubbleOrigin(onboardBelow),
						},
					}, priceTip) : onboardOpen && !open && !egg && !attention.show ? h("div", {
						className: `konfee-egg konfee-onboard${onboardBelow ? " is-below" : ""}`,
						"data-konfee": "onboard",
						role: "button",
						title: "点击关闭提示",
						style: {
							left: `${Math.round(onboardLeft)}px`,
							top: `${Math.round(onboardBelow ? pos.y + size.height + 10 : pos.y - 10)}px`,
							transform: bubbleTransform(onboardBelow),
							transformOrigin: bubbleOrigin(onboardBelow),
						},
						onClick: (event) => {
							event.stopPropagation();
							dismissOnboarding();
						},
					}, "点茶桌看余额 · 双击小人出彩蛋 · 右键刷新") : null,
					attention.show && attentionTarget ? h("div", {
						className: `konfee-panel konfee-confirm-panel is-${panelStyle}${attentionBelow ? " is-below" : ""}`,
						"data-konfee": "confirm",
						"data-kind": attentionTarget.kind,
						role: "button",
						tabIndex: 0,
						title: attentionHoverText || "点击前往处理",
						style: {
							left: `${Math.round(attentionLeft)}px`,
							top: `${Math.round(attentionTop)}px`,
							transform: bubbleTransform(attentionBelow),
							transformOrigin: bubbleOrigin(attentionBelow),
						},
						onPointerDown: (event) => event.stopPropagation(),
						onPointerUp: (event) => event.stopPropagation(),
						onClick: (event) => {
							event.stopPropagation();
							jumpToAttention(attentionTarget);
						},
						onKeyDown: (event) => {
							if (event.key === "Enter" || event.key === " ") {
								event.preventDefault();
								event.stopPropagation();
								jumpToAttention(attentionTarget);
							}
						},
					},
						panelStyle === "cassette" ? h("img", { className: "konfee-logo", src: "/dsh-kon-fee-widget/ui/logo.png", alt: "" }) : null,
						h("div", { className: "konfee-body konfee-confirm-body" },
							h("div", { className: "konfee-confirm-head" },
								h("span", { className: "konfee-tag is-cost" }, "待确认"),
								attention.count > 1 ? h("span", { className: "konfee-confirm-count" }, `${attention.currentIndex + 1} / ${attention.count}`) : null,
							),
							h("div", { className: "konfee-confirm-title" }, attention.count > 1 ? `有 ${attention.count} 个任务待确认` : "有任务需要你确认"),
							h("div", { className: "konfee-confirm-sub" }, attention.count > 1 ? `点击前往第 ${attention.currentIndex + 1} 个` : "点击前往处理"),
							h("button", {
								type: "button",
								className: "konfee-confirm-close",
								"aria-label": "关闭确认提醒气泡",
								"data-konfee": "confirm-close",
								title: "只关闭气泡（不处理审批）",
								onPointerDown: (event) => event.stopPropagation(),
								onPointerUp: (event) => event.stopPropagation(),
								onClick: (event) => {
									event.stopPropagation();
									dismissAttentionBatch();
								},
							}, "×"),
						),
					) : null,
					open ? h("div", {
						className: `konfee-panel is-${panelStyle}${panelBelow ? " is-below" : ""}`,
						"data-konfee": "panel",
						"data-mode": costMode ? "cost" : "balance",
						style: {
							left: `${Math.round(panelLeft)}px`,
							top: `${Math.round(panelBelow ? pos.y + size.height + 12 : pos.y - 10)}px`,
							transform: bubbleTransform(panelBelow),
							transformOrigin: bubbleOrigin(panelBelow),
						},
					},
						panelStyle === "cassette" ? h("img", { className: "konfee-logo", src: "/dsh-kon-fee-widget/ui/logo.png", alt: "" }) : null,
						h("div", { className: "konfee-body" },
							h("div", { className: "konfee-head" },
								costMode
									? h("span", { className: "konfee-tag is-cost" }, "本轮")
									: h("span", { className: `konfee-tag ${peak.peak ? "is-peak" : "is-valley"}` }, peak.peak ? "高峰" : "谷价"),
							),
							h("div", { className: "konfee-amount-row" },
								h("span", { className: "konfee-currency" }, costMode ? (cost.unpriced ? "" : "¥") : moneyParts[0]),
								h("b", { className: `konfee-amount tone-${costMode ? (cost.unpriced ? "unpriced" : "cost") : tone}` }, costMode ? (cost.unpriced ? "未计价" : Core.formatCost(cost.amount).replace("¥", "")) : moneyParts[1]),
							),
							h("div", { className: "konfee-today" }, `今天 ${Core.formatCost((today && today.amount) || 0)}`),
							h("div", { className: "konfee-meter" },
								h("div", { className: "konfee-track" },
									h("i", {
										className: peak.peak ? "is-peak" : "is-valley",
										style: { width: `${Math.round(peak.progress * 100)}%` },
									}),
								),
							),
							h("div", { className: "konfee-foot" },
								costMode ? h("span", { className: "konfee-model", title: cost.model || "" }, `${cost.model || "未知模型"} · ${formatTokenCount(cost.tokens)} tokens`) : null,
								h("span", { className: `konfee-status tone-${costMode ? "ok" : status.tone}` },
									costMode ? (cost.unpriced ? "该模型暂无价目，未计入今天" : `更新于 ${padClock(cost.at)}`) : status.text),
							),
						),
					) : null,
				);
			}

			// ---------------- 设置页 ----------------
			function FeeSwitch({ checked, onChange, label, disabled }) {
				return h("button", {
					type: "button",
					role: "switch",
					"aria-checked": checked,
					"aria-label": label,
					disabled,
					className: `konfee-switch${checked ? " is-on" : ""}`,
					onClick: onChange,
				}, h("i"));
			}

			function FeeNumber({ value, min, max, step = 1, label, onCommit }) {
				const inputRef = useRef(null);
				useEffect(() => {
					if (inputRef.current && document.activeElement !== inputRef.current) inputRef.current.value = String(value);
				}, [value]);
				const commit = (event) => {
					const raw = Number(event.target.value);
					if (!Number.isFinite(raw)) {
						event.target.value = String(value);
						return;
					}
					const next = Math.max(min, Math.min(max, Math.round(raw / step) * step));
					event.target.value = String(next);
					if (next !== Number(value)) onCommit(next);
				};
				return h("input", {
					ref: inputRef,
					type: "number",
					className: "konfee-num",
					defaultValue: String(value),
					min,
					max,
					step,
					"aria-label": label,
					onBlur: commit,
					onKeyDown: (event) => { if (event.key === "Enter") event.currentTarget.blur(); },
				});
			}

			function FeeSettings() {
				const config = useConfig();
				const packs = usePacks(SKIN_PACK_ENABLED);
				const numericOptions = (current, list) => [...new Set([...list, Number(current)].filter(Number.isFinite))].sort((a, b) => a - b);
				const [saveHint, setSaveHint] = useState("");
				const saveHintTimer = useRef(0);
				const saveSettings = async (patch) => {
					setSaveHint("保存中…");
					const ok = await updateConfig(patch);
					setSaveHint(ok ? "已保存" : "保存失败，请重试");
					window.clearTimeout(saveHintTimer.current);
					saveHintTimer.current = window.setTimeout(() => setSaveHint(""), 2000);
				};
				useEffect(() => () => window.clearTimeout(saveHintTimer.current), []);
				const toggleCharacter = (id) => saveSettings({ characters: { ...config.characters, [id]: !config.characters[id] } });
				const [editing, setEditing] = useState(false);
				const [draft, setDraft] = useState("");
				const [error, setError] = useState("");
				const [historyOpen, setHistoryOpen] = useState(false);
				const [historyDays, setHistoryDays] = useState(7);
				const [historyData, setHistoryData] = useState(null);
				const [historyLoading, setHistoryLoading] = useState(false);
				const loadHistory = async (days) => {
					setHistoryOpen(true);
					setHistoryDays(days);
					setHistoryLoading(true);
					try {
						const response = await fetch(`${ASSET_BASE}/history?days=${days}&ts=${Date.now()}`, { cache: "no-store" });
						const body = response.ok ? await response.json() : null;
						setHistoryData(body && body.ok ? body : null);
					} catch {
						setHistoryData(null);
					} finally {
						setHistoryLoading(false);
					}
				};
				const openEditor = () => {
					setDraft(JSON.stringify(config, null, 2));
					setError("");
					setEditing(true);
				};
				const saveEditor = () => {
					let parsed;
					try {
						parsed = JSON.parse(draft);
					} catch (parseError) {
						setError("JSON 格式不对：" + (parseError && parseError.message ? parseError.message : String(parseError)));
						return;
					}
					if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
						setError("最外层必须是 { } 包起来的对象");
						return;
					}
					saveSettings(parsed);
					setEditing(false);
				};
				const historyEntries = historyData && Array.isArray(historyData.entries)
					? historyData.entries.filter((entry) => entry.amount || entry.turns).slice().reverse()
					: [];
				return h("div", { className: "konfee-set" },
					styleElement(),
					h("h2", null, "轻音部费罐"),
					saveHint ? h("span", { className: "konfee-save-hint", "data-konfee": "save-hint" }, saveHint) : null,
					h("section", { className: "konfee-set-card" },
						h("div", { className: "konfee-set-row" },
							h("b", { className: "konfee-set-label" }, "坐上桌的人"),
							h("div", { className: "konfee-chars" },
								...Core.ROSTER.map((member) => h("button", {
									key: member.id,
									type: "button",
									className: `konfee-btn${config.characters[member.id] ? " is-on" : ""}`,
									"aria-pressed": Boolean(config.characters[member.id]),
									"aria-label": member.name,
									onClick: () => toggleCharacter(member.id),
								}, member.name)),
							),
						),
						h("div", { className: "konfee-set-row" },
							h("b", { className: "konfee-set-label" }, "显示与外观"),
							h("div", { className: "konfee-set-switches" },
								h("label", { className: "konfee-set-switch" },
									h("span", null, "显示"),
									h(FeeSwitch, {
										checked: config.visible !== false,
										label: "显示挂件",
										onChange: () => saveSettings({ visible: config.visible === false }),
									}),
								),
								h("label", { className: "konfee-set-switch" },
									h("span", null, "大小"),
									h("select", {
										className: "konfee-select is-compact",
										"aria-label": "茶桌大小",
										value: String(config.scale),
										onChange: (event) => saveSettings({ scale: Number(event.target.value) }),
									}, ...numericOptions(config.scale, [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.4, 1.6]).map((value) => h("option", { key: value, value: String(value) }, `${value}×`))),
								),
								h("label", { className: "konfee-set-switch" },
									h("span", null, "气泡比例"),
									h("select", {
										className: "konfee-select is-compact",
										"aria-label": "气泡面积比例",
										value: String(config.bubbleAreaRatio),
										onChange: (event) => saveSettings({ bubbleAreaRatio: Number(event.target.value) }),
									}, ...numericOptions(config.bubbleAreaRatio, [0.8, 1, 1.2, 1.3, 1.5, 1.8, 2, 2.5]).map((value) => h("option", { key: value, value: String(value) }, String(value)))),
								),
							),
						),
						h("div", { className: "konfee-set-row" },
							h("b", { className: "konfee-set-label" }, "余额"),
							h("div", { className: "konfee-set-switches" },
								h("label", { className: "konfee-set-switch" },
									h("span", null, "刷新"),
									h("select", {
										className: "konfee-select is-compact",
										"aria-label": "余额刷新间隔",
										value: String(config.refreshSeconds),
										onChange: (event) => saveSettings({ refreshSeconds: Number(event.target.value) }),
									}, ...numericOptions(config.refreshSeconds, [30, 60, 120, 300, 600]).map((value) => h("option", { key: value, value: String(value) }, `${value} 秒`))),
								),
								h("label", { className: "konfee-set-switch" },
									h("span", null, "低余额提醒"),
									h(FeeNumber, { value: Number(config.warnBelow) || 0, min: 0, max: 10000, label: "低余额提醒金额", onCommit: (value) => saveSettings({ warnBelow: value }) }),
								),
								h("label", { className: "konfee-set-switch" },
									h("span", null, "月度预算"),
									h(FeeNumber, { value: Number(config.monthlyBudget) || 0, min: 0, max: 100000, label: "月度预算金额", onCommit: (value) => saveSettings({ monthlyBudget: value }) }),
								),
								h("label", { className: "konfee-set-switch" },
									h("span", null, "峰谷切换提醒"),
									h(FeeSwitch, {
										checked: config.priceReminder !== false,
										label: "峰谷切换提醒",
										onChange: () => saveSettings({ priceReminder: config.priceReminder === false }),
									}),
								),
							),
						),
						h("div", { className: "konfee-set-row" },
							h("b", { className: "konfee-set-label" }, "账本"),
							h("div", { className: "konfee-set-switches" },
								h("label", { className: "konfee-set-switch" },
									h("span", null, "停留时长"),
									h("select", {
										className: "konfee-select is-compact",
										"aria-label": "账本停留时长",
										value: String(config.panelDurationMs),
										onChange: (event) => saveSettings({ panelDurationMs: Number(event.target.value) }),
									}, ...numericOptions(config.panelDurationMs, [3000, 5000, 8000, 12000, 30000, 60000]).map((value) => h("option", { key: value, value: String(value) }, `${Math.round(value / 1000)} 秒`))),
								),
							),
						),
						h("div", { className: "konfee-set-row" },
							h("b", { className: "konfee-set-label" }, "彩蛋"),
							h("div", { className: "konfee-set-switches" },
								h("label", { className: "konfee-set-switch" },
									h("span", null, "双击彩蛋"),
									h(FeeSwitch, {
										checked: config.easterEgg !== false,
										label: "双击彩蛋",
										onChange: () => saveSettings({ easterEgg: config.easterEgg === false }),
									}),
								),
								h("label", { className: "konfee-set-switch" },
									h("span", null, "语音"),
									h(FeeSwitch, {
										checked: config.voice !== false,
										label: "语音",
										onChange: () => saveSettings({ voice: config.voice === false }),
									}),
								),
								h("label", { className: "konfee-set-switch" },
									h("span", null, "台词语言"),
									h("select", {
										className: "konfee-select is-compact",
										"aria-label": "台词语言",
										value: config.lang === "ja" ? "ja" : "zh",
										onChange: (event) => saveSettings({ lang: event.target.value }),
									},
										h("option", { value: "zh" }, "中文"),
										h("option", { value: "ja" }, "日本語"),
									),
								),
							),
						),
						SKIN_PACK_ENABLED && packs.length > 1 ? h("div", { className: "konfee-set-row konfee-set-row--pack" },
							h("b", { className: "konfee-set-label" }, "图包"),
							h("select", {
								className: "konfee-select",
								"data-konfee": "pack",
								value: config.skinPack || "default",
								"aria-label": "图包",
								onChange: (event) => saveSettings({ skinPack: event.target.value }),
							},
								...packs.map((pack) => h("option", {
									key: pack.id,
									value: pack.id,
									disabled: pack.ready === false,
									"data-ready": pack.ready === false ? "0" : "1",
									title: pack.description || pack.name,
								}, pack.ready === false ? `${pack.name}（待素材）` : pack.name)),
							),
							packs.find((pack) => pack.id === (config.skinPack || "default")) && packs.find((pack) => pack.id === (config.skinPack || "default")).description
								? h("span", { className: "konfee-set-note" }, packs.find((pack) => pack.id === (config.skinPack || "default")).description)
								: null,
						) : null,
						h("div", { className: "konfee-set-row konfee-set-row--pack" },
							h("b", { className: "konfee-set-label" }, "气泡"),
							h("select", {
								className: "konfee-select",
								"data-konfee": "bubble",
								value: config.bubbleStyle || "cassette",
								"aria-label": "气泡样式",
								onChange: (event) => {
									saveSettings({ bubbleStyle: event.target.value });
									previewBubble();
								},
							},
								...BUBBLE_STYLES.map((style) => h("option", {
									key: style.id,
									value: style.id,
									title: style.note,
								}, style.name)),
							),
							h("button", {
								type: "button",
								className: "konfee-btn",
								"data-konfee": "bubble-preview",
								onClick: () => previewBubble(),
							}, "预览气泡"),
							h("span", { className: "konfee-set-note" }, (BUBBLE_STYLES.find((style) => style.id === (config.bubbleStyle || "cassette")) || BUBBLE_STYLES[0]).note),
						),
						h("div", { className: "konfee-set-row" },
							h("b", { className: "konfee-set-label" }, "提醒"),
							h("div", { className: "konfee-set-switches" },
								h(FeeSwitch, {
									checked: config.attentionEnabled !== false,
									label: "提醒",
									onChange: () => saveSettings({ attentionEnabled: config.attentionEnabled === false }),
								}),
								config.attentionEnabled !== false ? h("button", {
									type: "button",
									className: "konfee-btn",
									"data-konfee": "attention-test",
									title: "测试提醒：气泡 / 任务栏闪烁 / 系统通知",
									onClick: () => triggerAttentionTest(),
								}, "测试") : null,
							),
						),
						h("div", { className: "konfee-set-row" },
							h("b", { className: "konfee-set-label" }, "免打扰"),
							h("div", { className: "konfee-set-switches" },
								h(FeeSwitch, {
									checked: Boolean(config.attentionQuietHours),
									label: "免打扰",
									onChange: () => saveSettings({ attentionQuietHours: config.attentionQuietHours ? "" : DEFAULT_QUIET_HOURS }),
								}),
							),
						),
						h("div", { className: "konfee-set-row" },
							h("b", { className: "konfee-set-label" }, "数据"),
							h("button", {
								type: "button",
								className: "konfee-btn",
								"data-konfee": "history-open",
								onClick: () => loadHistory(7),
							}, "花费历史"),
						),
						h("div", { className: "konfee-set-row" },
							h("b", { className: "konfee-set-label" }, "配置"),
							h("button", { type: "button", className: "konfee-btn is-primary", onClick: openEditor }, "编辑配置"),
						),
					),
					editing ? h("div", {
						className: "konfee-modal",
						"data-konfee": "config-editor",
						onClick: (event) => { if (event.target === event.currentTarget) setEditing(false); },
					},
						h("div", { className: "konfee-modal-card" },
							h("div", { className: "konfee-modal-title" }, "编辑配置"),
							h("textarea", {
								className: "konfee-json",
								value: draft,
								spellCheck: false,
								"aria-label": "配置 JSON",
								onChange: (event) => setDraft(event.target.value),
							}),
							error ? h("div", { className: "konfee-modal-error" }, error) : null,
							h("div", { className: "konfee-modal-actions" },
								h("button", { type: "button", className: "konfee-btn", onClick: () => setDraft(JSON.stringify(DEFAULT_CONFIG, null, 2)) }, "恢复默认"),
								h("button", { type: "button", className: "konfee-btn", onClick: () => setEditing(false) }, "取消"),
								h("button", { type: "button", className: "konfee-btn is-primary", onClick: saveEditor }, "保存"),
							),
						),
					) : null,
					historyOpen ? h("div", {
						className: "konfee-modal",
						"data-konfee": "history",
						onClick: (event) => { if (event.target === event.currentTarget) setHistoryOpen(false); },
					},
						h("div", { className: "konfee-modal-card konfee-history-card" },
							h("div", { className: "konfee-modal-title" }, "花费历史"),
							h("div", { className: "konfee-history-tabs" },
								h("button", { type: "button", className: `konfee-btn${historyDays === 7 ? " is-on" : ""}`, onClick: () => loadHistory(7) }, "近 7 天"),
								h("button", { type: "button", className: `konfee-btn${historyDays === 30 ? " is-on" : ""}`, onClick: () => loadHistory(30) }, "近 30 天"),
								h("button", { type: "button", className: "konfee-btn", style: { marginLeft: "auto" }, onClick: () => setHistoryOpen(false) }, "关闭"),
							),
							historyLoading ? h("div", { className: "konfee-history-empty" }, "加载中…")
								: historyData ? h("div", { className: "konfee-history-body" },
									h("div", { className: "konfee-history-summary" }, `近 ${historyData.days} 天合计 ${Core.formatCost(historyData.totalAmount)} · ${formatTokenCount(historyData.totalTokens)} tokens · ${historyData.totalTurns} 轮`),
									h("div", { className: `konfee-history-budget${historyData.monthlyBudget > 0 && historyData.monthAmount > historyData.monthlyBudget ? " is-over" : ""}` },
										historyData.monthlyBudget > 0
											? `本月 ${Core.formatCost(historyData.monthAmount)} / 预算 ${Core.formatCost(historyData.monthlyBudget)}`
											: `本月 ${Core.formatCost(historyData.monthAmount)}（未设置预算，可在 JSON 里改 monthlyBudget）`),
									historyEntries.length ? h("div", { className: "konfee-history-list" },
										...historyEntries.map((entry) => h("div", { className: "konfee-history-row", key: entry.date },
											h("span", { className: "konfee-history-date" }, entry.date.slice(5)),
											h("span", { className: "konfee-history-amount" }, Core.formatCost(entry.amount)),
											h("span", { className: "konfee-history-meta" }, `${entry.turns} 轮 · ${formatTokenCount(entry.tokens)} tokens`),
										)),
									) : h("div", { className: "konfee-history-empty" }, "这段时间还没有消费记录"),
								) : h("div", { className: "konfee-history-empty" }, "历史数据读取失败"),
						),
					) : null,
				);
			}

			// ---------------- 插件注册 ----------------
			const name = "dsh-kon-fee-widget";
			const inject = ["slots"];

			function apply(ctx) {
				if (APPROVAL_ALERT_ENABLED) {
					attentionCtx = ctx;
					// 不写进静态 inject：宿主缺少 uiSession 或本地测试夹具时，插件仍能正常挂载
					if (typeof ctx.inject === "function") {
						ctx.inject(["uiSession"], (scope) => {
							const start = () => initApprovalAttention(ctx, scope.uiSession);
							if (typeof scope.effect === "function") {
								scope.effect(start, "dsh-kon-fee-widget: approval attention");
							} else {
								start();
							}
						});
					}
				}
				ctx.slots.inject("shell.overlay", function* () {
					yield ctx.slots.register({
						name: "shell.overlay",
						id: "dsh-kon-fee-widget",
						order: 880,
					}, FeeWidget);
				});
				ctx.slots.inject("settings.section", function* () {
					yield ctx.slots.register({
						name: "settings.section",
						id: "dsh-kon-fee-widget",
						label: () => "轻音部费罐",
						order: 55,
					}, FeeSettings);
				});
			}

			return { apply, inject, name };
		},
	});
})();
