/**
 * dsh-kon-fee-widget — 宿主半侧。
 *
 * 做两件事：
 *   1. 把仓库里的 assets/ 挂到 Web 服务器的 /dsh-kon-fee-widget/* 下；
 *   2. 提供 /dsh-kon-fee-widget/balance：宿主侧读凭据 → 调 DeepSeek 余额接口，
 *      浏览器只拿到数字，API key 不会下发到前端。
 *
 * 路由只暴露白名单路径；POST 仅支持配置保存与窗口提醒（/attention），参数严格白名单校验，不执行用户传入的命令。
 */
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const name = "dsh-kon-fee-widget";
const inject = ["webServer"];
const PREFIX = "/dsh-kon-fee-widget";
const ASSETS = fileURLToPath(new URL("../assets", import.meta.url));
const BALANCE_URL = "https://api.deepseek.com/user/balance";
const CACHE_MS = 45_000;
const TIMEOUT_MS = 8000;
const configDir = () => process.env.DSH_HOME || join(homedir(), ".dsh");
const configFile = () => process.env.KON_FEE_CONFIG || join(configDir(), "kon-fee-widget.json");

// ---------------- 配置文件（带注释的 JSON） ----------------
// 设置页负责「谁坐上桌」；其余旋钮都在这个文件里，默认值见 DEFAULT_CONFIG。
const CHARACTER_IDS = ["mio", "ritsu", "yui", "tsumugi", "azusa"];
const PACKAGE_VERSION = createRequire(import.meta.url)("../package.json").version;
// 纯逻辑核心：宿主复用其中的峰谷/节假日判定，避免再维护一份副本
const Core = createRequire(import.meta.url)("../src/core.cjs");
// 默认配置单一来源（客户端构建时也从这里注入，见 scripts/build-client.mjs）
const DEFAULT_CONFIG = JSON.parse(readFileSync(new URL("../src/defaults.json", import.meta.url), "utf8"));
const BUBBLE_STYLES = ["cassette", "cassette-full", "mascot", "plain"];

// ---------------- 图包 ----------------
const PACKS_FILE = join(ASSETS, "packs.json");
const PACK_ROOT = join(ASSETS, "packs");
const DEFAULT_PACK = "default";
// 内置兜底：packs.json 丢了也能切「原版」
const FALLBACK_PACKS = [{ id: DEFAULT_PACK, name: "校服（原版）", description: "原版茶桌场景与五人校服立绘。" }];

let packsCache = { at: 0, list: null };

async function loadPacks() {
	try {
		const info = await stat(PACKS_FILE);
		if (packsCache.list && packsCache.at === info.mtimeMs) return packsCache.list;
		const raw = JSON.parse(await readFile(PACKS_FILE, "utf8"));
		const list = (Array.isArray(raw && raw.packs) ? raw.packs : [])
			.filter((item) => item && typeof item.id === "string" && item.id.trim())
			.map((item) => {
				const scale = Number(item.scale);
				const fps = Number(item.fps);
				return {
					id: item.id.trim(),
					name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.id.trim(),
					description: typeof item.description === "string" ? item.description : "",
					// 高清图包：素材像素 = 逻辑像素 × scale；animations 可自定义帧序（不再被原版 3/5 帧限制）
					scale: Number.isFinite(scale) && scale >= 1 && scale <= 8 ? Math.round(scale) : 1,
					animations: item.animations && typeof item.animations === "object" && !Array.isArray(item.animations) ? item.animations : null,
					smooth: item.smooth === true,
					// compose：只给了静态图时，用「图包身体 + 原版动作帧」合成出动画（手臂会动）
					compose: item.compose === true,
					fps: Number.isFinite(fps) ? Math.max(1, Math.min(24, Math.round(fps))) : null,
				};
			})
			.slice(0, 16);
		if (!list.some((item) => item.id === DEFAULT_PACK)) list.unshift(FALLBACK_PACKS[0]);
		packsCache = { at: info.mtimeMs, list };
		return list;
	} catch {
		return FALLBACK_PACKS.slice();
	}
}

/** 图包目录是否存在（default 没有独立目录）。 */
function packDirExists(id) {
	if (!id || id === DEFAULT_PACK) return false;
	try {
		return existsSync(join(PACK_ROOT, id));
	} catch {
		return false;
	}
}

/** 列出图包覆盖了哪些素材（相对 assets 的路径，统一用 / 分隔）。 */
function listPackFiles(id) {
	const out = [];
	if (!id || id === DEFAULT_PACK) return out;
	const root = join(PACK_ROOT, id);
	try {
		const walk = (dir, prefix) => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
				if (entry.isDirectory()) walk(join(dir, entry.name), rel);
				else if (/\.(png|jpe?g|webp)$/i.test(entry.name)) out.push(rel);
			}
		};
		walk(root, "");
	} catch {
		/* 目录不存在就当没覆盖 */
	}
	return out.sort();
}

/** 按图包解析素材路径：先查 packs/<id>/<relative>，再回退 assets/<relative>。 */
function resolveAsset(relative, pack) {
	const id = typeof pack === "string" ? pack.trim() : "";
	if (id && id !== DEFAULT_PACK && /^[a-zA-Z0-9_-]{1,32}$/.test(id)) {
		const candidate = resolve(PACK_ROOT, id, "." + relative);
		if (candidate.startsWith(join(PACK_ROOT, id) + sep) && existsSync(candidate)) return candidate;
	}
	return resolve(ASSETS, "." + relative);
}

function renderConfig(config) {
	const characters = CHARACTER_IDS.map((id) => `"${id}": ${config.characters[id] !== false}`).join(", ");
	const indent = (value) => JSON.stringify(value, null, 2).replace(/\n/g, "\n  ");
	// 写成带注释的 JSONC：方便手改；读的时候会把注释剥掉
	return `{
  // ── 总开关 ────────────────────────────────────────────────
  // 整个挂件是否显示。false = 茶桌、气泡全部消失（相当于临时关掉挂件）
  "visible": ${config.visible},

  // ── 桌上的人 ──────────────────────────────────────────────
  // 五个人谁坐上桌；false 的人连同他/她那一段桌子一起收起。
  // 可选 id：mio（澪）ritsu（律）yui（唯）tsumugi（䌷）azusa（梓）
  // 五个人全是 false 时，整张桌子都不显示。
  "characters": { ${characters} },
  // 整张茶桌缩放，0.5 ~ 1.6；1 = 原尺寸（288×160 逻辑像素）
  "scale": ${config.scale},
  // 拖到屏幕边缘松手后是否自动贴边（吸附距离 24px）
  "snap": ${config.snap},

  // ── 余额 ──────────────────────────────────────────────────
  // 余额自动刷新间隔（秒，15 ~ 600）。点一下茶桌也会立即刷新。
  "refreshSeconds": ${config.refreshSeconds},
  // 余额低于这个金额（元）时：账本数字变红、台词换成"省钱"版。
  "warnBelow": ${config.warnBelow},
  // 月度预算（元）；0 = 不设置。设置后在「花费历史」里显示本月用量/预算。
  "monthlyBudget": ${config.monthlyBudget},
  // 是否在进入/离开高峰时段时弹出小提示（峰谷切换提醒）
  "priceReminder": ${config.priceReminder},

  // ── 每轮消耗 ──────────────────────────────────────────────
  // 每轮对话结束后是否弹「本轮 ¥x.xxx」小气泡（宿主按 DSH 会话事件结算）。
  "turnBubble": ${config.turnBubble},

  // ── 账本气泡 ──────────────────────────────────────────────
  // 账本气泡停留时长（毫秒，2000 ~ 60000）；点茶桌 / 点空白也会立刻收起。
  "panelDurationMs": ${config.panelDurationMs},
  // 气泡背景：
  //   "cassette"      = 卡带（裁到卡带本体，默认）
  //   "cassette-full" = 整张卡带原图（含灰底和右下角 Logo）
  //   "mascot"        = 动物玩偶图（整张）
  //   "plain"         = 无背景的奶油色卡片
  "bubbleStyle": "${config.bubbleStyle}",
  // 气泡面积 =（桌子 + 人物）面积 × 这个比例，默认 1.3（130%），范围 0.5 ~ 3。
  // 人少时桌子会变短，气泡也跟着变小。
  "bubbleAreaRatio": ${config.bubbleAreaRatio},

  // ── 图包 ──────────────────────────────────────────────────
  // 齿轮/设置页里可切换；这里是当前选中的图包 id（见 assets/packs.json）。
  // 留 "default" 用原版；其它值走 assets/packs/<id>/ 下的同名文件，缺的回退原版。
  "skinPack": "${config.skinPack}",

  // ── 双击彩蛋 ──────────────────────────────────────────────
  // 双击茶桌是否弹一句台词。
  "easterEgg": ${config.easterEgg},
  // 按「在场的人」分配台词：
  //   "角色id": [ ... ]          单人台词（只有这个人在场时用）
  //   "角色id+角色id": [ ... ]   组合台词（两人都在场时按概率触发，顺序无关）
  // 每条可以写成：
  //   "一句中文"                                            （中日共用）
  //   { "zh": "中文", "ja": "日本語", "voice": "mio_01.mp3" }（中日各一份，可带配音）
  // 例子：
  //   "mio": [ { "zh": "澪：今天先到这里吧…", "ja": "澪：今、今日はこのへんで…", "voice": "mio_01.mp3" } ],
  //   "azusa+yui": [ { "zh": "唯：梓喵，一起练琴吧！", "ja": "唯：あずにゃん、一緒に練習しよう！" } ]
  // 每个池子最多 20 条，每条 60 字以内。
  "eggLines": ${indent(config.eggLines)},
  // 组合台词触发概率 0 ~ 1（默认 0.5 = 一半几率）。
  // 没命中时退回「在场某一个人的单人台词」；单人在场时永远只出本人台词。
  "eggComboChance": ${config.eggComboChance},
  // 按剧本顺序播放的组合（点一次播一句，不随机）；键写 "id+id"
  "eggSequential": ${JSON.stringify(config.eggSequential)},
  // 台词语言："zh" 中文 / "ja" 日文。只写一种语言的条目会两边都出。
  "lang": "${config.lang}",
  // 有配音文件时是否播放；语音文件放到插件目录 assets/voices/ 下（mp3/ogg/wav/m4a）。
  "voice": ${config.voice},
  // 兜底台词：eggLines 里找不到时从这里随机挑。留空数组 = 用内置的十句。
  "easterEggLines": ${JSON.stringify(config.easterEggLines)},

  // ── 审批 / 确认提醒 ────────────────────────────────────────
  // 是否显示小人头顶确认气泡、闪任务栏和发系统通知
  "attentionEnabled": ${config.attentionEnabled},
  // 不在 DSH 窗口时是否发送 Windows 系统通知（DSH 藏托盘时也能收到）
  "attentionToast": ${config.attentionToast},
  // 点击确认气泡时是否自动跳到待确认会话；false = 只唤回窗口不切会话
  "attentionJump": ${config.attentionJump},
  // 提醒类型："approval"（权限确认）/ "question"（提问）/ "plan-review"（计划待审）；默认全开
  "attentionKinds": ${JSON.stringify(config.attentionKinds)},
  // 免打扰时间段（本地时间），格式 "HH:MM-HH:MM"，例如 "23:00-08:00"；留空 = 不启用
  "attentionQuietHours": ${JSON.stringify(config.attentionQuietHours)}
}
`;
}

/** 剥掉 JSONC 里的 // 与 /* *​/ 注释（字符串里的不算）。 */
function stripComments(source) {
	let out = "";
	let index = 0;
	let inString = false;
	let inLine = false;
	let inBlock = false;
	while (index < source.length) {
		const char = source[index];
		const next = source[index + 1];
		if (inLine) {
			if (char === "\n") {
				inLine = false;
				out += char;
			}
			index += 1;
			continue;
		}
		if (inBlock) {
			if (char === "*" && next === "/") {
				inBlock = false;
				index += 2;
				continue;
			}
			if (char === "\n") out += char;
			index += 1;
			continue;
		}
		if (inString) {
			out += char;
			if (char === "\\") {
				out += next ?? "";
				index += 2;
				continue;
			}
			if (char === '"') inString = false;
			index += 1;
			continue;
		}
		if (char === '"') {
			inString = true;
			out += char;
			index += 1;
			continue;
		}
		if (char === "/" && next === "/") {
			inLine = true;
			index += 2;
			continue;
		}
		if (char === "/" && next === "*") {
			inBlock = true;
			index += 2;
			continue;
		}
		out += char;
		index += 1;
	}
	return out;
}

function sanitizeConfig(raw) {
	const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
	const scale = Number(source.scale);
	const refresh = Number(source.refreshSeconds);
	const warn = Number(source.warnBelow);
	const monthlyBudget = Number(source.monthlyBudget);
	const panel = Number(source.panelDurationMs);
	const rawCharacters = source.characters && typeof source.characters === "object" && !Array.isArray(source.characters) ? source.characters : {};
	const characters = {};
	for (const id of CHARACTER_IDS) characters[id] = rawCharacters[id] !== false && source.showCharacters !== false;
	return {
		visible: source.visible !== false,
		characters,
		scale: Number.isFinite(scale) ? Math.max(0.5, Math.min(1.6, Math.round(scale * 100) / 100)) : DEFAULT_CONFIG.scale,
		snap: source.snap !== false,
		refreshSeconds: Number.isFinite(refresh) ? Math.max(15, Math.min(600, Math.round(refresh))) : DEFAULT_CONFIG.refreshSeconds,
		warnBelow: Number.isFinite(warn) ? Math.max(0, Math.min(10000, warn)) : DEFAULT_CONFIG.warnBelow,
		monthlyBudget: Number.isFinite(monthlyBudget) ? Math.max(0, Math.min(100000, monthlyBudget)) : DEFAULT_CONFIG.monthlyBudget,
		priceReminder: source.priceReminder !== false,
		turnBubble: source.turnBubble !== false,
		panelDurationMs: Number.isFinite(panel) ? Math.max(2000, Math.min(60000, Math.round(panel))) : DEFAULT_CONFIG.panelDurationMs,
		bubbleStyle: BUBBLE_STYLES.includes(source.bubbleStyle) ? source.bubbleStyle : DEFAULT_CONFIG.bubbleStyle,
		easterEgg: source.easterEgg !== false,
		easterEggLines: (Array.isArray(source.easterEggLines) ? source.easterEggLines : [])
			.filter((line) => typeof line === "string" && line.trim())
			.slice(0, 20)
			.map((line) => line.trim().slice(0, 60)),
		eggLines: sanitizeEggLines(source.eggLines),
		eggComboChance: Number.isFinite(Number(source.eggComboChance)) ? Math.max(0, Math.min(1, Number(source.eggComboChance)))
			: DEFAULT_CONFIG.eggComboChance,
		eggSequential: Array.isArray(source.eggSequential)
			? source.eggSequential.filter((key) => typeof key === "string" && key.trim()).map((key) => key.trim()).slice(0, 8)
			: DEFAULT_CONFIG.eggSequential,
		lang: source.lang === "ja" ? "ja" : "zh",
		voice: source.voice !== false,
		bubbleAreaRatio: Number.isFinite(Number(source.bubbleAreaRatio)) ? Math.max(0.5, Math.min(3, Number(source.bubbleAreaRatio))) : DEFAULT_CONFIG.bubbleAreaRatio,
		skinPack: typeof source.skinPack === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(source.skinPack.trim())
			? source.skinPack.trim()
			: DEFAULT_CONFIG.skinPack,
		attentionEnabled: source.attentionEnabled !== false,
		attentionToast: source.attentionToast !== false,
		attentionJump: source.attentionJump !== false,
		attentionKinds: Array.isArray(source.attentionKinds)
			? [...new Set(source.attentionKinds.filter((kind) => ["approval", "question", "plan-review"].includes(kind)))]
			: DEFAULT_CONFIG.attentionKinds,
		attentionQuietHours: typeof source.attentionQuietHours === "string" && /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(source.attentionQuietHours.trim())
			? source.attentionQuietHours.trim()
			: DEFAULT_CONFIG.attentionQuietHours,
	};
}

/** 组合彩蛋：键只能是 "id" 或 "id+id"（每个 id 都在角色表里），值是非空字符串数组。 */
function sanitizeEggLines(raw) {
	const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
	const out = {};
	for (const [key, value] of Object.entries(source)) {
		const parts = String(key).split("+").map((part) => part.trim().toLowerCase()).filter(Boolean);
		if (!parts.length || parts.some((part) => !CHARACTER_IDS.includes(part))) continue;
		const lines = (Array.isArray(value) ? value : [])
			.map(normalizeEggEntry)
			.filter(Boolean)
			.slice(0, 30);
		if (lines.length) out[[...new Set(parts)].sort().join("+")] = lines;
	}
	return out;
}

/** 台词的两种写法：纯字符串（中文）或 { zh, ja, voice }。 */
function normalizeEggEntry(value) {
	const clip = (text) => (typeof text === "string" ? text.trim().slice(0, 120) : "");
	if (typeof value === "string") {
		const zh = clip(value);
		return zh ? { zh, ja: "", voice: "" } : null;
	}
	if (value && typeof value === "object" && !Array.isArray(value)) {
		const zh = clip(value.zh);
		const ja = clip(value.ja);
		const voice = typeof value.voice === "string" ? value.voice.trim().slice(0, 120) : "";
		if (!zh && !ja) return null;
		return { zh: zh || ja, ja: ja || zh, voice };
	}
	return null;
}

/** 原样读取并解析配置（不清洗、不重写），供 /health 发现会被 sanitize 悄悄回退的坏值。 */
async function readRawConfig() {
	try {
		const raw = await readFile(configFile(), "utf8");
		return { ok: true, value: JSON.parse(stripComments(raw)) };
	} catch (error) {
		return { ok: false, error: error && error.code ? error.code : "parse-error" };
	}
}

async function loadConfig() {
	const raw = await readRawConfig();
	if (raw.ok) return sanitizeConfig(raw.value);
	// 文件不存在 / 解析失败：写一份带注释的默认配置，避免用户无从下手
	const fallback = { ...DEFAULT_CONFIG };
	try {
		await mkdir(dirname(configFile()), { recursive: true });
		await writeFile(configFile(), renderConfig(fallback), "utf8");
	} catch {
		/* 写不了就只用内存默认值 */
	}
	return fallback;
}

async function saveConfig(patch) {
	const current = await loadConfig();
	const next = sanitizeConfig({ ...current, ...(patch && typeof patch === "object" ? patch : {}) });
	try {
		await mkdir(dirname(configFile()), { recursive: true });
		await writeFile(configFile(), renderConfig(next), "utf8");
	} catch {
		/* 写失败时内存里已经生效，下次重启回退到文件值 */
	}
	return next;
}

// ---------------- 健康检查（/health 与启动自检共用） ----------------

const VOICE_ROOT = join(ASSETS, "voices");

/** 告警里展示配置值：截断，避免超长内容刷屏。 */
function previewValue(value) {
	if (typeof value === "string") return JSON.stringify(value.length > 60 ? `${value.slice(0, 60)}…` : value);
	try {
		const text = JSON.stringify(value);
		return text && text.length > 60 ? `${text.slice(0, 60)}…` : String(text ?? value);
	} catch {
		return String(value);
	}
}

/** 配置里的配音文件是否存在（限制在 assets/voices/ 内，防路径穿越）。 */
function voiceFileExists(voice) {
	const candidate = resolve(VOICE_ROOT, voice);
	if (candidate === VOICE_ROOT || !candidate.startsWith(VOICE_ROOT + sep)) return false;
	try {
		return statSync(candidate).isFile();
	} catch {
		return false;
	}
}

/**
 * 配置校验（只告警、不改配置）。
 * raw 是剥掉注释后的原始配置：sanitizeConfig 会悄悄回退/忽略的坏值要在这里报出来。
 */
function validateConfigWarnings(raw) {
	const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
	const warnings = [];
	const add = (code, message) => warnings.push({ code, message });

	if (source.bubbleStyle !== undefined && !BUBBLE_STYLES.includes(source.bubbleStyle)) {
		add("bubble-style-invalid", `bubbleStyle 的值 ${previewValue(source.bubbleStyle)} 不合法，已回退为 "${DEFAULT_CONFIG.bubbleStyle}"；可选：${BUBBLE_STYLES.join(" / ")}`);
	}

	if (source.skinPack !== undefined) {
		const valid = typeof source.skinPack === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(source.skinPack.trim());
		if (!valid) add("skin-pack-invalid", `skinPack 的值 ${previewValue(source.skinPack)} 不合法，已回退为 "${DEFAULT_CONFIG.skinPack}"；只允许字母、数字、_、-，长度 1~32`);
	}

	if (source.eggSequential !== undefined) {
		if (!Array.isArray(source.eggSequential)) {
			add("egg-sequential-invalid", `eggSequential 应为数组，已回退为 ${JSON.stringify(DEFAULT_CONFIG.eggSequential)}`);
		} else {
			if (source.eggSequential.length > 8) add("egg-sequential-truncated", `eggSequential 有 ${source.eggSequential.length} 项，超过上限 8 项，多出的不会生效`);
			source.eggSequential.forEach((key, index) => {
				if (typeof key !== "string" || !key.trim()) {
					add("egg-sequential-invalid", `eggSequential 第 ${index + 1} 项不是有效组合键，会被忽略：${previewValue(key)}`);
					return;
				}
				const parts = key.split("+").map((part) => part.trim().toLowerCase()).filter(Boolean);
				const unknown = [...new Set(parts.filter((part) => !CHARACTER_IDS.includes(part)))];
				if (!parts.length || unknown.length) {
					const hint = unknown.length ? `含未知角色 ${unknown.join("、")}` : "没有角色";
					add("egg-sequential-invalid", `eggSequential 第 ${index + 1} 项 ${previewValue(key)} ${hint}，永远不会命中；角色：${CHARACTER_IDS.join(" / ")}`);
				} else if (new Set(parts).size !== parts.length) {
					add("egg-sequential-invalid", `eggSequential 第 ${index + 1} 项 ${previewValue(key)} 重复写了同一角色`);
				}
			});
		}
	}

	if (source.eggLines !== undefined && source.eggLines !== null) {
		if (typeof source.eggLines !== "object" || Array.isArray(source.eggLines)) {
			add("egg-lines-invalid", "eggLines 应为对象（键是角色 id 或 id+id 组合），已忽略");
		} else {
			const reportedVoices = new Set();
			for (const [key, entries] of Object.entries(source.eggLines)) {
				const parts = String(key).split("+").map((part) => part.trim().toLowerCase()).filter(Boolean);
				const unknown = [...new Set(parts.filter((part) => !CHARACTER_IDS.includes(part)))];
				if (!parts.length || unknown.length) {
					const hint = unknown.length ? `含未知角色 ${unknown.join("、")}` : "没有角色";
					add("egg-lines-invalid-key", `eggLines 的键 ${previewValue(key)} ${hint}，该组台词会被忽略；角色：${CHARACTER_IDS.join(" / ")}`);
				}
				if (!Array.isArray(entries)) continue;
				for (const entry of entries) {
					if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
					const voice = typeof entry.voice === "string" ? entry.voice.trim() : "";
					if (!voice || reportedVoices.has(voice)) continue;
					reportedVoices.add(voice);
					if (!voiceFileExists(voice)) {
						const shown = voice.length > 120 ? `${voice.slice(0, 120)}…` : voice;
						add("egg-voice-missing", `eggLines[${JSON.stringify(key)}] 的配音不存在或路径不合法：assets/voices/${shown}`);
					}
				}
			}
		}
	}
	return warnings;
}

/**
 * 安装完整性 + 配置告警。ok 只表示素材齐全；配置问题在 warnings 里。
 * 只读：这里绝不写盘，避免启动自检/健康检查把用户手改坏的配置静默覆盖成默认值。
 */
async function collectHealth() {
	const required = [
		"table/desk00.png", "table/desk01.png", "table/characters.json",
		...CHARACTER_IDS.map((id) => `table/${id}.png`),
		...CHARACTER_IDS.map((id) => `table/${id}-frames.png`),
		"ui/cassette.png", "ui/cassette-full.png", "ui/logo.png", "ui/mascot.png",
	];
	const missing = required.filter((rel) => !existsSync(join(ASSETS, rel)));
	const raw = await readRawConfig();
	const config = raw.ok ? sanitizeConfig(raw.value) : { ...DEFAULT_CONFIG };
	const packs = await loadPacks();
	const packOk = config.skinPack === DEFAULT_PACK || packDirExists(config.skinPack);
	const warnings = validateConfigWarnings(raw.ok ? raw.value : {});
	if (raw.ok && (!raw.value || typeof raw.value !== "object" || Array.isArray(raw.value))) {
		warnings.unshift({ code: "config-invalid", message: "配置文件顶层应为 { } 对象，当前按默认配置运行（未改写文件）" });
	} else if (!raw.ok && raw.error === "parse-error") {
		warnings.unshift({ code: "config-invalid", message: "配置文件不是合法的 JSON(C)，当前按默认配置运行（未改写文件）；请检查手改内容" });
	} else if (!raw.ok && raw.error !== "ENOENT") {
		warnings.unshift({ code: "config-unreadable", message: `读取配置文件失败（${raw.error}），当前按默认配置运行` });
	}
	if (!packOk) warnings.push({ code: "skin-pack-missing", message: `skinPack "${config.skinPack}" 的目录 assets/packs/${config.skinPack}/ 不存在，会回退原版素材` });
	const holidayYears = [...new Set(Object.keys(Core.HOLIDAY_VALLEY).map((key) => key.slice(0, 4)))].sort();
	const currentYear = beijingDate().slice(0, 4);
	if (!holidayYears.includes(currentYear)) warnings.push({ code: "holiday-year-missing", message: `法定节假日表未覆盖 ${currentYear} 年，法定节假日将按工作日峰谷计价` });
	return {
		ok: missing.length === 0,
		version: PACKAGE_VERSION,
		assets: ASSETS,
		missing,
		warnings,
		skinPack: config.skinPack,
		packs: packs.map((pack) => pack.id),
		holidayYears,
		...(packOk ? {} : { packMissing: config.skinPack }),
	};
}

/** 启动自检日志写到这里（和配置文件同目录，KON_FEE_CONFIG 可隔离测试路径）。 */
const healthLogFile = () => join(dirname(configFile()), "kon-fee-health.log");

/** 追加一行 JSONL；任何失败都静默，不能影响插件启动。 */
async function writeStartupHealthLog() {
	// 在第一个 await 之前确定路径，避免异步检查期间环境变化写错文件（测试里会切换 KON_FEE_CONFIG）
	const file = healthLogFile();
	try {
		const report = await collectHealth();
		const entry = {
			at: new Date().toISOString(),
			event: "startup",
			pid: process.pid,
			version: PACKAGE_VERSION,
			ok: report.ok === true,
			missing: report.missing,
			warnings: report.warnings,
			skinPack: report.skinPack,
			packs: report.packs,
			holidayYears: report.holidayYears,
			...(report.packMissing ? { packMissing: report.packMissing } : {}),
		};
		await mkdir(dirname(file), { recursive: true });
		await appendFile(file, JSON.stringify(entry) + "\n", "utf8");
	} catch {
		/* 日志只是诊断辅助，失败不影响挂件 */
	}
}

// ---------------- 审批/确认提醒：Windows 任务栏闪烁与窗口唤回（方案 A） ----------------
// 只接受白名单 action（flash / stop / focus），动作与参数通过环境变量传给固定脚本，
// 绝不把用户输入拼进命令行；目标窗口按 Host 父进程 PID（即 Electron 主进程）精确定位。

const ATTENTION_ACTIONS = ["flash", "stop", "focus", "toast"];
const ATTENTION_PS1 = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class KonFeeWin32 {
    [StructLayout(LayoutKind.Sequential)]
    public struct FLASHWINFO {
        public uint cbSize;
        public IntPtr hwnd;
        public uint dwFlags;
        public uint uCount;
        public uint dwTimeout;
    }
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool FlashWindowEx(ref FLASHWINFO pwfi);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder lpClassName, int nMaxCount);

    public static IntPtr FindMainWindow(uint pid) {
        IntPtr best = IntPtr.Zero;
        IntPtr titledVisible = IntPtr.Zero;
        IntPtr titled = IntPtr.Zero;
        IntPtr fallback = IntPtr.Zero;
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
            uint wpid;
            GetWindowThreadProcessId(hWnd, out wpid);
            if (wpid != pid) return true;
            if (fallback == IntPtr.Zero) fallback = hWnd;
            bool visible = IsWindowVisible(hWnd);
            bool hasTitle = GetWindowTextLength(hWnd) > 0;
            var cls = new System.Text.StringBuilder(256);
            GetClassName(hWnd, cls, 256);
            bool chrome = cls.ToString() == "Chrome_WidgetWin_1";
            if (chrome && visible && hasTitle && best == IntPtr.Zero) best = hWnd;
            if (hasTitle && visible && titledVisible == IntPtr.Zero) titledVisible = hWnd;
            if (hasTitle && titled == IntPtr.Zero) titled = hWnd;
            return true;
        }, IntPtr.Zero);
        if (best != IntPtr.Zero) return best;
        if (titledVisible != IntPtr.Zero) return titledVisible;
        if (titled != IntPtr.Zero) return titled;
        return fallback;
    }
}
"@
$targetPid = [uint32]($env:KON_FEE_TARGET_PID)
$action = $env:KON_FEE_ATTENTION_ACTION
$count = [uint32]6
if ($env:KON_FEE_FLASH_COUNT) { $count = [uint32]($env:KON_FEE_FLASH_COUNT) }
if ($action -eq 'toast') {
    $result = [ordered]@{ ok = $true; action = 'toast' }
    try {
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        $notify = New-Object System.Windows.Forms.NotifyIcon
        $notify.Icon = [System.Drawing.SystemIcons]::Information
        $notify.Text = 'DeepSeek Harness'
        $notify.BalloonTipTitle = 'DeepSeek Harness'
        $notify.BalloonTipText = '有任务需要你确认，点击小人提醒前往处理'
        $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
        $notify.Visible = $true
        $notify.ShowBalloonTip(5000)
        $result.notified = $true
        Start-Sleep -Milliseconds 5200
        $notify.Visible = $false
        $notify.Dispose()
    } catch {
        $result.ok = $false
        $result.error = 'toast-failed'
    }
    ($result | ConvertTo-Json -Compress)
    exit 0
}
$hwnd = [KonFeeWin32]::FindMainWindow($targetPid)
if ($hwnd -eq [IntPtr]::Zero) {
    $proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
    if ($proc) { $hwnd = $proc.MainWindowHandle }
}
$result = [ordered]@{ ok = $true; action = $action; hwnd = [int64]$hwnd }
if ($hwnd -eq [IntPtr]::Zero) {
    $result.ok = $false
    $result.error = 'window-not-found'
    ($result | ConvertTo-Json -Compress)
    exit 0
}
$fi = New-Object KonFeeWin32+FLASHWINFO
$fi.cbSize = [uint32][System.Runtime.InteropServices.Marshal]::SizeOf($fi)
$fi.hwnd = $hwnd
$fi.dwFlags = 0
$fi.uCount = 0
$fi.dwTimeout = 0
if ($action -eq 'flash') {
    $fi.dwFlags = 3
    $fi.uCount = $count
    $result.flashed = [bool][KonFeeWin32]::FlashWindowEx([ref]$fi)
    $result.visible = [bool][KonFeeWin32]::IsWindowVisible($hwnd)
} elseif ($action -eq 'stop') {
    $result.stopped = [bool][KonFeeWin32]::FlashWindowEx([ref]$fi)
} elseif ($action -eq 'focus') {
    [void][KonFeeWin32]::FlashWindowEx([ref]$fi)
    $wasZoomed = [bool][KonFeeWin32]::IsZoomed($hwnd)
    if ([KonFeeWin32]::IsIconic($hwnd)) {
        [void][KonFeeWin32]::ShowWindow($hwnd, 9)
    } elseif (-not [KonFeeWin32]::IsWindowVisible($hwnd)) {
        if ($wasZoomed) { [void][KonFeeWin32]::ShowWindow($hwnd, 3) } else { [void][KonFeeWin32]::ShowWindow($hwnd, 5) }
    }
    if ($wasZoomed -and -not [KonFeeWin32]::IsZoomed($hwnd)) { [void][KonFeeWin32]::ShowWindow($hwnd, 3) }
    [void][KonFeeWin32]::BringWindowToTop($hwnd)
    [void][KonFeeWin32]::SetForegroundWindow($hwnd)
    Start-Sleep -Milliseconds 120
    if ([KonFeeWin32]::GetForegroundWindow() -ne $hwnd) {
        [void][KonFeeWin32]::SetForegroundWindow($hwnd)
        Start-Sleep -Milliseconds 80
    }
    $result.foreground = [bool]([KonFeeWin32]::GetForegroundWindow() -eq $hwnd)
    $result.visible = [bool][KonFeeWin32]::IsWindowVisible($hwnd)
    $result.zoomed = [bool][KonFeeWin32]::IsZoomed($hwnd)
}
($result | ConvertTo-Json -Compress)
`;

let flashTask = null;

/** 执行一次窗口提醒；任何失败都返回结构化结果，绝不抛出影响路由或插件。 */
function runWindowAttention(action, count = 6) {
	if (process.env.KON_FEE_ATTENTION_DRY === "1") {
		return Promise.resolve({ ok: true, dry: true, action, count });
	}
	if (process.platform !== "win32") {
		return Promise.resolve({ ok: true, skipped: true, platform: process.platform });
	}
	// 并发去抖：正在闪的任务还没结束时，不重复拉起新的 PowerShell
	if (action === "flash" && flashTask) {
		return Promise.resolve({ ok: true, coalesced: true, action: "flash" });
	}
	const targetPid = Number(process.ppid) > 0 ? Number(process.ppid) : 0;
	const runCount = Number.isFinite(count) ? Math.max(1, Math.min(30, Math.round(count))) : 6;
	const task = new Promise((done) => {
		let child = null;
		let timer = null;
		let finished = false;
		const finish = (value) => {
			if (finished) return;
			finished = true;
			if (timer) clearTimeout(timer);
			done(value);
		};
		try {
			const encoded = Buffer.from(ATTENTION_PS1, "utf16le").toString("base64");
			child = spawn("powershell.exe", [
				"-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded,
			], {
				windowsHide: true,
				stdio: ["ignore", "pipe", "pipe"],
				env: {
					...process.env,
					KON_FEE_ATTENTION_ACTION: action,
					KON_FEE_TARGET_PID: String(targetPid),
					KON_FEE_FLASH_COUNT: String(runCount),
				},
			});
		} catch {
			finish({ ok: false, action, error: "spawn-failed" });
			return;
		}
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => { stdout = (stdout + chunk.toString("utf8")).slice(-8192); });
		child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-2048); });
		// FlashWindowEx 按 uCount 同步闪烁，次数大时会阻塞脚本十几秒，超时随 count 放大
		const timeoutMs = action === "toast" ? 12000 : Math.max(8000, runCount * 800 + 5000);
		timer = setTimeout(() => {
			try { child.kill(); } catch { /* 忽略 */ }
			finish({ ok: false, action, error: "timeout" });
		}, timeoutMs);
		child.on("error", () => finish({ ok: false, action, error: "spawn-error" }));
		child.on("close", (code) => {
			const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
			for (let index = lines.length - 1; index >= 0; index -= 1) {
				try {
					const parsed = JSON.parse(lines[index]);
					if (parsed && typeof parsed === "object") { finish(parsed); return; }
				} catch {
					/* 继续往前找 JSON 行 */
				}
			}
			finish({ ok: false, action, error: code === 0 ? "parse-failed" : "powershell-failed", code: Number(code) || 0 });
		});
	});
	if (action === "flash") {
		flashTask = task.finally(() => { flashTask = null; });
	}
	return task;
}


const MIME = {
	".png": "image/png",
	".webp": "image/webp",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".svg": "image/svg+xml",
	".json": "application/json; charset=utf-8",
};

let cache = { at: 0, payload: null };
let inflight = null;

function json(res, status, body) {
	const payload = Buffer.from(JSON.stringify(body), "utf8");
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": payload.length,
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
	});
	res.end(payload);
}

function text(res, status, body) {
	const payload = Buffer.from(body + "\n", "utf8");
	res.writeHead(status, {
		"content-type": "text/plain; charset=utf-8",
		"content-length": payload.length,
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
	});
	res.end(payload);
}

function sendFile(req, res, file, contentType, size) {
	const headers = {
		"content-type": contentType,
		"content-length": size,
		"cache-control": contentType.startsWith("application/json")
			? "no-cache"
			: "public, max-age=86400",
		"x-content-type-options": "nosniff",
	};
	if (req.method === "HEAD") {
		res.writeHead(200, headers);
		res.end();
		return;
	}
	const stream = createReadStream(file);
	stream.once("open", () => {
		if (res.destroyed || res.writableEnded) {
			stream.destroy();
			return;
		}
		res.writeHead(200, headers);
		stream.pipe(res);
	});
	stream.on("error", () => {
		if (!res.headersSent) text(res, 404, "dsh-kon-fee-widget: asset not found");
		else res.destroy();
	});
	res.on("close", () => stream.destroy());
}

/** DSH 凭据里的 DEEPSEEK_API_KEY（没有 credentials 服务时回退环境变量）。 */
async function readApiKey(ctx) {
	try {
		const credentials = ctx.credentials || (typeof ctx.get === "function" ? ctx.get("credentials") : null);
		if (credentials && typeof credentials.get === "function") {
			const value = await credentials.get("DEEPSEEK_API_KEY");
			if (typeof value === "string" && value.trim()) return value.trim();
			if (value && typeof value.value === "string" && value.value.trim()) return value.value.trim();
		}
	} catch {
		/* 老宿主没有 credentials 服务，继续回退 */
	}
	const env = process.env.DEEPSEEK_API_KEY;
	return typeof env === "string" && env.trim() ? env.trim() : "";
}

/**
 * 可选服务：DSH 账号登录态的余额。
 * 形状对齐 DSH 自己的「账号与余额」卡片：getBalance({version, locale, timezoneOffsetSeconds}) →
 * { status: "ready", value: [{balance, currency}], bonusWallets: [{balance, currency}] }，
 * 总额 = 充值钱包 + 赠金（和 API key 的 total_balance 同口径）。
 */
async function readAccountBalance(ctx) {
	try {
		const account = typeof ctx.get === "function" ? ctx.get("deepseekAccount") : null;
		if (!account || typeof account.getBalance !== "function") return null;
		const result = await Promise.race([
			account.getBalance({
				version: String(process.env.DSH_CLIENT_VERSION || process.env.DSH_VERSION || "") || "unknown",
				locale: String(process.env.DSH_LOCALE || "") || "zh_CN",
				timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
			}),
			new Promise((done) => setTimeout(() => done(null), TIMEOUT_MS)),
		]);
		if (!result || result.status !== "ready") return null;
		const num = (value) => {
			const parsed = Number(value);
			return Number.isFinite(parsed) ? parsed : null;
		};
		const normal = (Array.isArray(result.value) ? result.value : []).filter((wallet) => wallet && num(wallet.balance) !== null);
		const bonus = (Array.isArray(result.bonusWallets) ? result.bonusWallets : []).filter((wallet) => wallet && num(wallet.balance) !== null);
		const wallets = normal.concat(bonus);
		if (!wallets.length) return null;
		const currencyOf = (wallet) => String((wallet && wallet.currency) || "CNY").toUpperCase();
		const picked = wallets.find((wallet) => currencyOf(wallet) === "CNY") || wallets[0];
		const currency = currencyOf(picked);
		const total = wallets
			.filter((wallet) => currencyOf(wallet) === currency)
			.reduce((sum, wallet) => sum + Number(wallet.balance), 0);
		return { amount: Number(total.toFixed(6)), currency };
	} catch {
		/* 账号服务不可用或未登录 */
	}
	return null;
}

async function fetchApiBalance(key) {
	const response = await fetch(BALANCE_URL, {
		headers: { authorization: `Bearer ${key}`, accept: "application/json" },
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!response.ok) {
		const error = new Error(`HTTP ${response.status}`);
		error.status = response.status;
		throw error;
	}
	const body = await response.json();
	const list = Array.isArray(body.balance_infos) ? body.balance_infos.filter(Boolean) : [];
	const info = list.find((item) => item.total_balance !== undefined && item.total_balance !== null) || list[0] || {};
	const amount = Number(info.total_balance !== undefined ? info.total_balance : body.total_balance);
	if (!Number.isFinite(amount)) throw new Error("余额字段缺失");
	return { amount, currency: typeof info.currency === "string" ? info.currency : "" };
}

async function loadBalance(ctx, force) {
	const now = Date.now();
	if (!force && cache.payload && now - cache.at < CACHE_MS) return { ...cache.payload, cached: true };
	if (inflight) return { ...inflight, cached: true };

	const task = (async () => {
		const key = await readApiKey(ctx);
		if (key) {
			try {
				const balance = await fetchApiBalance(key);
				return { ok: true, amount: balance.amount, currency: balance.currency, source: "api", at: Date.now() };
			} catch (error) {
				const account = await readAccountBalance(ctx);
				if (account) return { ok: true, amount: account.amount, currency: account.currency, source: "account", at: Date.now() };
				return { ok: false, error: error && error.status === 401 ? "key-invalid" : "request-failed", at: Date.now() };
			}
		}
		const account = await readAccountBalance(ctx);
		if (account) return { ok: true, amount: account.amount, currency: account.currency, source: "account", at: Date.now() };
		return { ok: false, error: "no-key", at: Date.now() };
	})();

	inflight = task;
	try {
		const payload = await task;
		inflight = null;
		if (payload.ok) {
			cache = { at: payload.at, payload };
		}
		// 失败时沿用上次成功的余额，但要标明 stale
		if (!payload.ok && cache.payload) return { ...cache.payload, ok: false, stale: true, error: payload.error, at: payload.at };
		return payload;
	} finally {
		inflight = null;
	}
}

function createHandler(ctx) {
	return async function handler(req, res) {
	let pathname;
	try {
		pathname = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
	} catch {
		text(res, 400, "dsh-kon-fee-widget: bad request");
		return;
	}
	const isConfig = pathname === `${PREFIX}/config`;
	const isAttention = pathname === `${PREFIX}/attention`;
	if (req.method !== "GET" && req.method !== "HEAD" && !((isConfig || isAttention) && req.method === "POST")) {
		text(res, 405, "dsh-kon-fee-widget: method not allowed");
		return;
	}
	if (isAttention) {
		if (req.method !== "POST") {
			text(res, 405, "dsh-kon-fee-widget: method not allowed");
			return;
		}
		const chunks = [];
		let size = 0;
		let tooLarge = false;
		for await (const chunk of req) {
			size += chunk.length;
			// 超限后不缓存但继续读完流（直接 break 会销毁请求 socket，导致 400 发不出去）
			if (size > 8192) { tooLarge = true; chunks.length = 0; continue; }
			chunks.push(chunk);
		}
		if (tooLarge) {
			json(res, 400, { ok: false, error: "body-too-large" });
			return;
		}
		let body = null;
		try {
			body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		} catch {
			body = null;
		}
		if (!body || typeof body !== "object" || Array.isArray(body) || !ATTENTION_ACTIONS.includes(body.action)) {
			json(res, 400, { ok: false, error: "bad-action" });
			return;
		}
		let count = 6;
		if (body.count !== undefined) {
			count = Number(body.count);
			if (!Number.isFinite(count)) {
				json(res, 400, { ok: false, error: "bad-count" });
				return;
			}
			count = Math.max(1, Math.min(30, Math.round(count)));
		}
		json(res, 200, await runWindowAttention(body.action, count));
		return;
	}
	if (isConfig) {
		if (req.method === "POST") {
			const chunks = [];
			for await (const chunk of req) chunks.push(chunk);
			let patch = null;
			try {
				patch = JSON.parse(Buffer.concat(chunks).toString("utf8"));
			} catch {
				patch = null;
			}
			if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
				json(res, 400, { ok: false, error: "bad-json" });
				return;
			}
			const config = await saveConfig(patch);
			json(res, 200, { ok: true, config, path: configFile() });
			return;
		}
		const config = await loadConfig();
		json(res, 200, { ok: true, config, path: configFile() });
		return;
	}
	if (pathname === `${PREFIX}/balance`) {
		const force = new URL(req.url ?? "/", "http://localhost").searchParams.get("force") === "1";
		try {
			const payload = await loadBalance(ctx, force);
			json(res, 200, payload);
		} catch {
			json(res, 500, { ok: false, error: "internal" });
		}
		return;
	}
	if (pathname === `${PREFIX}/last-turn`) {
		const today = await loadDaily();
		json(res, 200, { ok: true, turn: lastTurn, today });
		return;
	}
	if (pathname === `${PREFIX}/history`) {
		const requested = Number(new URL(req.url ?? "/", "http://localhost").searchParams.get("days") || 7);
		const days = requested === 30 ? 30 : 7;
		const history = await loadHistory();
		const today = await loadDaily();
		history[today.date] = { amount: today.amount, tokens: today.tokens, turns: today.turns };
		const entries = [];
		let totalAmount = 0;
		let totalTokens = 0;
		let totalTurns = 0;
		for (let i = days - 1; i >= 0; i -= 1) {
			const date = beijingDate(Date.now() - i * 86400000);
			const row = history[date] || { amount: 0, tokens: 0, turns: 0 };
			const entry = { date, amount: Number(row.amount) || 0, tokens: Number(row.tokens) || 0, turns: Number(row.turns) || 0 };
			entries.push(entry);
			totalAmount += entry.amount;
			totalTokens += entry.tokens;
			totalTurns += entry.turns;
		}
		const month = beijingDate().slice(0, 7);
		let monthAmount = 0;
		for (const [date, row] of Object.entries(history)) {
			if (date.startsWith(month)) monthAmount += Number(row.amount) || 0;
		}
		const config = await loadConfig();
		json(res, 200, {
			ok: true,
			days,
			entries,
			totalAmount: Number(totalAmount.toFixed(6)),
			totalTokens,
			totalTurns,
			month,
			monthAmount: Number(monthAmount.toFixed(6)),
			monthlyBudget: Number(config.monthlyBudget) || 0,
		});
		return;
	}
	// 图包列表：设置页「图包」下拉用，同时把当前选中的回过去。
	// overrides 列出该包真正覆盖了哪些素材（客户端据此决定「用帧表 / 退回静态图 / 用原版」）。
	if (pathname === `${PREFIX}/packs`) {
		const packs = await loadPacks();
		const config = await loadConfig();
		json(res, 200, {
			ok: true,
			packs: packs.map((pack) => {
				const overrides = listPackFiles(pack.id);
				return { ...pack, overrides, ready: pack.id === DEFAULT_PACK || overrides.length > 0 };
			}),
			active: config.skinPack,
			dirs: packs.map((pack) => ({ id: pack.id, hasDir: packDirExists(pack.id) })),
		});
		return;
	}
	// 安装完整性自检：素材缺一个，客户端画布就会全空（看起来像「挂件不见了」）。
	if (pathname === `${PREFIX}/health`) {
		json(res, 200, await collectHealth());
		return;
	}
	if (!pathname.startsWith(PREFIX + "/")) {
		text(res, 404, "dsh-kon-fee-widget: asset not found");
		return;
	}
	const relative = pathname.slice(PREFIX.length);
	if (relative.includes("\0")) {
		text(res, 400, "dsh-kon-fee-widget: bad request");
		return;
	}
	// 图包：?pack=<id> 优先（客户端切图包时带），否则用配置里的 skinPack
	const queryPack = new URL(req.url ?? "/", "http://localhost").searchParams.get("pack");
	const config = await loadConfig();
	const pack = queryPack || config.skinPack;
	const file = resolveAsset(relative, pack);
	if (file !== ASSETS && !file.startsWith(ASSETS + sep) && !file.startsWith(PACK_ROOT + sep)) {
		text(res, 404, "dsh-kon-fee-widget: asset not found");
		return;
	}
	let info;
	try {
		info = await stat(file);
	} catch {
		text(res, 404, "dsh-kon-fee-widget: asset not found");
		return;
	}
	if (!info.isFile()) {
		text(res, 404, "dsh-kon-fee-widget: asset not found");
		return;
	}
	const contentType = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
	sendFile(req, res, file, contentType, info.size);
	};
}

// ---- 每轮消耗记账 ----
// 价目表：CNY / 百万 token，[空闲时段价, 高峰时段价]。
// 来源：官方定价页 https://api-docs.deepseek.com/zh-cn/quick_start/pricing
// 2026-12 官方模型：deepseek-flash（DeepSeek-V4.1-Flash）和 deepseek-v4-pro；旧名
// deepseek-v4-flash / deepseek-v4-flash-vision-exp 仍按 Flash 价计费。
const PRICING = {
	flash: { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] },
	pro: { hit: [0.15, 0.3], miss: [4.5, 9], out: [13.5, 27] },
};

// 只对明确知道价目的模型计费；非 DeepSeek 模型（kimi/hy 等）和未知模型不套 Flash 价。
// deepseek-v4.1-flash 是 DSH 里实际出现的 V4.1 Flash 别名。
const PRICING_MODELS = {
	flash: new Set(["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "deepseek-v4.1-flash"]),
	pro: new Set(["deepseek-v4-pro"]),
};

function priceFor(model) {
	const id = String(model || "").trim().toLowerCase().split("/").pop();
	for (const [tier, ids] of Object.entries(PRICING_MODELS)) {
		if (ids.has(id)) return PRICING[tier];
	}
	return null;
}

/** 现在是不是高峰（北京时间，工作日 9–12 / 14–18；周末与法定节假日全天谷价）。节假日表只在 src/core.cjs 维护。 */
function isPeakNow(now = Date.now()) {
	return Core.priceWindow(new Date(now)).peak;
}

const turns = new Map();
let lastTurn = null;

// ---- 今天花了多少（按北京时间日期汇总，写盘以便重启后还在） ----
const dailyFile = () => join(dirname(configFile()), "kon-fee-today.json");
const historyFile = () => join(dirname(configFile()), "kon-fee-history.json");

function beijingDate(now = Date.now()) {
	return new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

let dailyCache = null;

async function loadHistory() {
	try {
		const parsed = JSON.parse(await readFile(historyFile(), "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
	} catch {
		/* 没有历史文件或坏文件：从空历史开始 */
	}
	return {};
}

async function saveHistory(history) {
	try {
		await mkdir(dirname(historyFile()), { recursive: true });
		await writeFile(historyFile(), JSON.stringify(history), "utf8");
	} catch {
		/* 写不了就只留在内存/忽略 */
	}
}

/** 把某一天的累计写入历史（按日期覆盖）。 */
async function archiveDaily(entry) {
	if (!entry || typeof entry.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) return;
	const amount = Number(entry.amount) || 0;
	const tokens = Number(entry.tokens) || 0;
	const turns = Number(entry.turns) || 0;
	if (!amount && !tokens && !turns) return;
	const history = await loadHistory();
	history[entry.date] = { amount, tokens, turns };
	// 只保留约 120 天，避免文件无限增长
	const cutoff = beijingDate(Date.now() - 120 * 86400000);
	for (const key of Object.keys(history)) if (key < cutoff) delete history[key];
	await saveHistory(history);
}

async function loadDaily() {
	if (dailyCache && dailyCache.date === beijingDate()) return dailyCache;
	try {
		const raw = await readFile(dailyFile(), "utf8");
		const parsed = JSON.parse(raw);
		if (parsed && typeof parsed === "object") {
			if (parsed.date === beijingDate()) {
				dailyCache = { date: parsed.date, amount: Number(parsed.amount) || 0, tokens: Number(parsed.tokens) || 0, turns: Number(parsed.turns) || 0 };
				return dailyCache;
			}
			// 跨天了：先把昨天最后一次累计写进历史
			if (typeof parsed.date === "string") await archiveDaily(parsed);
		}
	} catch {
		/* 没有文件或坏文件：直接从今天重新累计 */
	}
	dailyCache = { date: beijingDate(), amount: 0, tokens: 0, turns: 0 };
	return dailyCache;
}

async function addDaily(amount, tokens) {
	const daily = await loadDaily();
	if (daily.date !== beijingDate()) {
		daily.date = beijingDate();
		daily.amount = 0;
		daily.tokens = 0;
		daily.turns = 0;
	}
	daily.amount = Number((daily.amount + (Number(amount) || 0)).toFixed(6));
	daily.tokens += Number(tokens) || 0;
	daily.turns += 1;
	try {
		await mkdir(dirname(dailyFile()), { recursive: true });
		await writeFile(dailyFile(), JSON.stringify(daily), "utf8");
	} catch {
		/* 写不了就只记在内存里 */
	}
	await archiveDaily(daily);
	return daily;
}

function settleTurn(sessionId) {
	const agg = turns.get(sessionId);
	if (!agg) return;
	turns.delete(sessionId);
	if (!agg.amount && !agg.tokens) return;
	lastTurn = {
		at: Date.now(),
		amount: Number(agg.amount.toFixed(6)),
		tokens: agg.tokens,
		model: agg.model || "",
		provider: agg.provider || "",
		peak: agg.peak,
		unpriced: Boolean(agg.unpriced),
	};
	addDaily(lastTurn.amount, lastTurn.tokens).catch(() => {});
}

function onSessionEvent(session, event) {
	if (!event || typeof event !== "object") return;
	const id = session && session.id ? String(session.id) : "unknown";
	if (event.type === "session/disposed") {
		turns.delete(id);
		return;
	}
	if (event.type === "turn/end") {
		settleTurn(id);
		return;
	}
	if (event.type !== "assistant/message") return;
	const data = event.data;
	if (!data || typeof data !== "object") return;
	const usage = data.usage;
	if (!usage || typeof usage !== "object") return;
	const turn = Number(data.turn);
	const source = data.message && data.message.source ? data.message.source : {};
	const model = source.model || "";
	const provider = source.provider || "";
	let agg = turns.get(id);
	if (!agg || (Number.isFinite(turn) && agg.turn !== turn)) {
		if (agg) settleTurn(id);
		agg = { turn: Number.isFinite(turn) ? turn : 0, amount: 0, tokens: 0, model, provider, peak: isPeakNow(), unpriced: false };
		turns.set(id, agg);
	}
	const input = Number(usage.inputTokens) || 0;
	const cache = Number(usage.cacheReadTokens) || 0;
	// dsh 保证 reasoningTokens ⊆ outputTokens，所以 output 不再另加 reasoning，避免重复计费
	const output = Number(usage.outputTokens) || 0;
	const price = priceFor(model);
	const peak = agg.peak ? 1 : 0;
	if (price) {
		agg.amount += (cache / 1e6) * price.hit[peak] + (input / 1e6) * price.miss[peak] + (output / 1e6) * price.out[peak];
	} else {
		agg.unpriced = true;
	}
	agg.tokens += input + cache + output;
	if (model) agg.model = model;
	if (provider) agg.provider = provider;
}

function apply(ctx) {
	const handler = createHandler(ctx);
	ctx.effect(
		() => ctx.webServer.register({
			kind: "prefix",
			path: PREFIX,
			handler,
		}),
		"dsh-kon-fee-widget: assets + balance",
	);
	// 会话事件流：assistant/message 带每步真实 usage，turn/end 时结算本轮
	if (typeof ctx.on === "function") {
		ctx.effect(
			() => ctx.on("session/event", (session, event) => {
				try { onSessionEvent(session, event); } catch { /* 记账失败不能影响会话 */ }
			}),
			"dsh-kon-fee-widget: turn cost",
		);
	}
	// 启动自检：素材是否齐全 + 配置告警，追加一行到 kon-fee-health.log（失败静默）
	writeStartupHealthLog().catch(() => {});
}

export { apply, inject, name };
