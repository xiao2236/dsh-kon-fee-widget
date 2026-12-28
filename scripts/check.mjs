#!/usr/bin/env node
/**
 * 轻量自检：不启动 DSH，只检查插件清单、素材与两侧常量是否自洽。
 * 运行：node scripts/check.mjs
 */
import { readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderClient } from "./build-client.mjs";

const require = createRequire(import.meta.url);
const Core = require("../src/core.cjs");

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];
const notes = [];

// 轻量 semver 比较：只用于检查 dsh.compatibility 里标记的版本是否被 peer 范围接受
function compareDshVersion(a, b) {
	const parse = (value) => {
		const [core, ...pre] = String(value).trim().split("-");
		return { nums: core.split(".").map(Number), pre: pre.length ? pre.join("-").split(".") : [] };
	};
	const pa = parse(a);
	const pb = parse(b);
	for (let i = 0; i < 3; i += 1) {
		const x = pa.nums[i] || 0;
		const y = pb.nums[i] || 0;
		if (x !== y) return x < y ? -1 : 1;
	}
	if (!pa.pre.length && !pb.pre.length) return 0;
	if (!pa.pre.length) return 1;
	if (!pb.pre.length) return -1;
	const len = Math.max(pa.pre.length, pb.pre.length);
	for (let i = 0; i < len; i += 1) {
		const x = pa.pre[i];
		const y = pb.pre[i];
		if (x === undefined) return -1;
		if (y === undefined) return 1;
		const xn = /^\d+$/.test(x);
		const yn = /^\d+$/.test(y);
		if (xn && yn) {
			const nx = Number(x);
			const ny = Number(y);
			if (nx !== ny) return nx < ny ? -1 : 1;
		} else if (xn !== yn) return xn ? -1 : 1;
		else if (x !== y) return x < y ? -1 : 1;
	}
	return 0;
}

function satisfiesDshRange(version, range) {
	return String(range).split("||").some((clause) => {
		const tokens = clause.trim().split(/\s+/).filter(Boolean);
		if (!tokens.length) return false;
		return tokens.every((token) => {
			const match = /^(>=|<=|>|<|=)?(.+)$/.exec(token);
			if (!match) return false;
			const cmp = compareDshVersion(version, match[2]);
			const op = match[1] || "=";
			return op === ">=" ? cmp >= 0 : op === ">" ? cmp > 0 : op === "<=" ? cmp <= 0 : op === "<" ? cmp < 0 : cmp === 0;
		});
	});
}

async function mustExist(rel) {
	try {
		const info = await stat(join(root, rel));
		if (!info.isFile()) problems.push(`不是文件：${rel}`);
		return info;
	} catch {
		problems.push(`缺少文件：${rel}`);
		return null;
	}
}

/** 读 PNG 头里的宽高（够用，不需要完整解码）。 */
function pngSize(path) {
	try {
		const buffer = readFileSync(path);
		if (buffer.length < 24) return null;
		if (buffer.readUInt32BE(0) !== 0x89504e47) return null;
		return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
	} catch {
		return null;
	}
}
const imageSize = async (path) => pngSize(path);

const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const patch = await readFile(join(root, "cordis.patch.yml"), "utf8");
const client = await readFile(join(root, "lib/client.js"), "utf8");
const host = await readFile(join(root, "lib/index.js"), "utf8");

if (pkg.name !== "dsh-kon-fee-widget") problems.push(`包名应为 dsh-kon-fee-widget，实际 ${pkg.name}`);
if (!/^\s+- id: dsh-kon-fee-widget\s*$/m.test(patch)) problems.push("cordis.patch.yml 缺少 id: dsh-kon-fee-widget");
if (!patch.includes("name: 'dsh-kon-fee-widget'")) problems.push("cordis.patch.yml 缺少 name: 'dsh-kon-fee-widget'");
if (!pkg.dsh?.bundle?.patch) problems.push("package.json 缺少 dsh.bundle.patch");
if (!pkg.dsh?.client?.platform) problems.push("package.json 缺少 dsh.client.platform");
if (!pkg.dsh?.compatibility?.dshReleases) problems.push("package.json 缺少 dsh.compatibility.dshReleases");
if (!pkg.icon) problems.push("package.json 缺少 icon");
if (!Array.isArray(pkg.files) || !pkg.files.includes("src")) problems.push("package.json files 缺少 src（发布包需要源码）");

const expectedClient = await renderClient();
if (client !== expectedClient) problems.push("lib/client.js 与 src/ 不同步，请运行 node scripts/build-client.mjs");

for (const rel of [
	"icon.png",
	"src/core.cjs",
	"src/client.js",
	"src/defaults.json",
	"lib/index.js",
	"lib/client.js",
	"assets/ui/cassette.png",
	"assets/ui/logo.png",
	"assets/table/characters.json",
	"assets/table/desk00.png",
	"assets/table/desk01.png",
	"assets/packs.json",
	...Core.TABLE.seats.map((seat) => (Core.ANIM[seat.id] ? `assets/table/${seat.id}-frames.png` : `assets/table/${seat.id}.png`)),
	"cordis.patch.yml",
	"README.md",
	"LICENSE",
	"NOTICE",
	"THIRD_PARTY_NOTICES.md",
	// test/ 不进发布包；在仓库里（有 test 目录）才检查测试文件
	...(existsSync(join(root, "test")) ? ["test/core.test.mjs", "test/host.test.mjs"] : []),
]) {
	await mustExist(rel);
}

try {
	const defaults = JSON.parse(await readFile(join(root, "src/defaults.json"), "utf8"));
	if (!defaults || typeof defaults !== "object" || Array.isArray(defaults)) problems.push("src/defaults.json 顶层应为对象");
	else {
		// 默认配置只能有这一份：客户端构建物里必须注入同一份（lib/client.js 比对已经覆盖），这里再核对必备字段
		for (const key of ["visible", "characters", "scale", "snap", "refreshSeconds", "warnBelow", "monthlyBudget", "priceReminder", "turnBubble", "panelDurationMs", "bubbleStyle", "easterEgg", "easterEggLines", "eggLines", "eggComboChance", "eggSequential", "lang", "voice", "bubbleAreaRatio", "skinPack", "attentionEnabled", "attentionToast", "attentionJump", "attentionKinds", "attentionQuietHours"]) {
			if (!(key in defaults)) problems.push(`src/defaults.json 缺少字段 ${key}`);
		}
		for (const id of Core.TABLE.seats.map((seat) => seat.id)) {
			if (defaults.characters?.[id] !== true) problems.push(`src/defaults.json 的 characters.${id} 应为 true`);
		}
		notes.push("默认配置：src/defaults.json（宿主与客户端共用）");
	}
} catch (error) {
	problems.push(`src/defaults.json 读取失败：${error.message}`);
}

const holidayYears = [...new Set(Object.keys(Core.HOLIDAY_VALLEY || {}).map((key) => key.slice(0, 4)))].sort();
notes.push(`法定节假日覆盖：${holidayYears.join("/") || "无"}`);

const hostPrefix = host.match(/const PREFIX = "([^"]+)"/)?.[1];
const clientBase = client.match(/const ASSET_BASE = "([^"]+)"/)?.[1];
if (!hostPrefix || !clientBase || hostPrefix !== clientBase) {
	problems.push(`素材路径不一致：host=${hostPrefix} client=${clientBase}`);
}

try {
	const layout = JSON.parse(await readFile(join(root, "assets/table/characters.json"), "utf8"));
	const anims = Object.keys(layout.animations || {});
	const known = new Set(Core.TABLE.seats.map((seat) => seat.id));
	for (const id of anims) {
		if (!known.has(id)) problems.push(`characters.json 的动画 ${id} 不在茶桌座位里`);
		if (!Core.ANIM[id]) problems.push(`characters.json 有 ${id} 的动画，但 core.ANIM 没同步`);
	}
	for (const id of Object.keys(Core.ANIM)) {
		if (!anims.includes(id)) problems.push(`core.ANIM 有 ${id}，但 characters.json 没声明`);
	}
	for (const [id, width] of Object.entries(layout.frame?.widths || {})) {
		if ((Core.TABLE.widths[id] || Core.TABLE.charWidth) !== width) problems.push(`characters.json 里 ${id} 的帧宽 ${width} 与 core.TABLE 不一致`);
	}
	if (layout.frame?.height !== Core.TABLE.charHeight) problems.push("characters.json 帧高与 core.TABLE.charHeight 不一致");
	notes.push(`茶桌 ${Core.TABLE.width}×${Core.TABLE.height}，${Core.TABLE.seats.length} 个座位，动画 ${anims.join("/")}`);
} catch (error) {
	problems.push(`characters.json 读取失败：${error.message}`);
}

// 图包：清单格式、id 合法、目录里的文件尺寸必须和原版一致（否则会画歪）
try {
	const manifest = JSON.parse(await readFile(join(root, "assets/packs.json"), "utf8"));
	const packs = Array.isArray(manifest.packs) ? manifest.packs : [];
	if (!packs.some((pack) => pack && pack.id === "default")) problems.push("packs.json 里必须有 default 图包");
	const ids = new Set();
	for (const pack of packs) {
		if (!pack || typeof pack.id !== "string" || !/^[a-zA-Z0-9_-]{1,32}$/.test(pack.id)) {
			problems.push(`packs.json 里图包 id 非法：${JSON.stringify(pack && pack.id)}`);
			continue;
		}
		if (ids.has(pack.id)) problems.push(`packs.json 里图包 id 重复：${pack.id}`);
		ids.add(pack.id);
		if (pack.id === "default") continue;
		const dir = join(root, "assets/packs", pack.id);
		if (!existsSync(dir)) {
			problems.push(`图包 ${pack.id} 在 packs.json 里声明了，但 assets/packs/${pack.id}/ 不存在`);
			continue;
		}
		// 覆盖的文件必须在尺寸上与原版逐一对齐（高清图包按声明的 scale 放大）
		const scale = Math.max(1, Math.min(8, Math.round(Number(pack.scale) || 1)));
		for (const seat of Core.TABLE.seats) {
			const animated = Core.ANIM[seat.id] ? true : false;
			for (const [fileName, expect] of [
				[`${seat.id}.png`, { width: (Core.TABLE.widths[seat.id] || Core.TABLE.charWidth) * scale, height: Core.TABLE.charHeight * scale }],
				[`${seat.id}-frames.png`, { width: (Core.TABLE.widths[seat.id] || Core.TABLE.charWidth) * scale * 4, height: Core.TABLE.charHeight * scale * 2 }],
			]) {
				const override = join(dir, "table", fileName);
				if (!existsSync(override)) continue;
				const real = pngSize(override);
				if (!real) continue;
				if (real.width !== expect.width || real.height !== expect.height) {
					problems.push(`图包 ${pack.id} 的 table/${fileName} 尺寸 ${real.width}×${real.height}，按 scale=${scale} 应为 ${expect.width}×${expect.height}`);
				}
				// 高清图包：素材宽度必须 ≥ 原版（否则不是放大而是缩水）
				if (scale > 1 && animated && fileName.endsWith("-frames.png") && real.width < expect.width) {
					problems.push(`图包 ${pack.id} 的 ${fileName} 比声明的 scale=${scale} 还小`);
				}
			}
		}
		if (pack.scale && scale > 1) notes.push(`图包 ${pack.id} 是高清图包（scale=${scale}）`);
	}
	notes.push(`图包 ${[...ids].join("/")}（${packs.length} 个）`);
} catch (error) {
	problems.push(`packs.json 读取失败：${error.message}`);
}

// DSH 升级兼容性守卫：dsh.compatibility 标记为 compatible 的每个版本，都要被所有 @deepseek-ai/dsh-* peer 范围接受
try {
	const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
	const declared = manifest?.dsh?.compatibility?.dshReleases;
	const peers = Object.entries(manifest.peerDependencies || {}).filter(([name]) => name.startsWith("@deepseek-ai/dsh"));
	if (!declared || typeof declared !== "object") {
		problems.push("package.json 缺少 dsh.compatibility.dshReleases");
	} else {
		const compatible = Object.entries(declared).filter(([, value]) => value === "compatible").map(([version]) => version);
		if (!compatible.length) problems.push("dsh.compatibility.dshReleases 没有标记为 compatible 的版本");
		for (const [name, range] of peers) {
			for (const version of compatible) {
				if (!satisfiesDshRange(version, range)) {
					problems.push(`DSH 兼容性：dsh.compatibility 标记 ${version} 兼容，但 ${name} 的 peer 范围不接受它：${range}`);
				}
			}
		}
		notes.push(`DSH 兼容声明：${compatible.join(" / ")}`);
	}
} catch (error) {
	problems.push(`DSH 兼容性检查失败：${error.message}`);
}

if (problems.length) {
	console.error("✗ dsh-kon-fee-widget 自检失败：");
	for (const problem of problems) console.error(`  - ${problem}`);
	process.exit(1);
}
console.log("✓ dsh-kon-fee-widget 自检通过");
for (const note of notes) console.log(`  ${note}`);
