import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { apply } from "../lib/index.js";

const require = createRequire(import.meta.url);
const Pkg = require("../package.json");
const Defaults = require("../src/defaults.json");

// 所有 makeCtx 都会触发启动自检；把配置/健康日志目录固定到临时目录，避免写进用户 ~/.dsh
const sharedRoot = mkdtempSync(join(tmpdir(), "kon-fee-host-"));
process.env.KON_FEE_CONFIG = join(sharedRoot, "kon-fee-widget.json");
after(() => {
	try { rmSync(sharedRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

/** 造一个假的 ctx：记录 webServer 注册的 handler 与会话事件订阅。 */
function makeCtx({ credentials, account } = {}) {
	const ctx = {
		handlers: {},
		effect(fn) { return fn(); },
		on(event, listener) {
			ctx.handlers[event] = listener;
			return () => {};
		},
		get(name) {
			if (name === "credentials") return credentials || null;
			if (name === "deepseekAccount") return account || null;
			return null;
		},
		webServer: {
			register(options) {
				ctx.handler = options.handler;
				return () => {};
			},
		},
	};
	apply(ctx);
	return ctx;
}

/** 调一条路由，收集 JSON。 */
function callRoute(handler, path) {
	const captured = { status: 0, headers: null, body: "" };
	const res = {
		writeHead(status, headers) { captured.status = status; captured.headers = headers; },
		end(payload) { captured.body = payload ? payload.toString("utf8") : ""; },
	};
	const req = { method: "GET", url: path };
	return handler(req, res).then(() => ({ ...captured, json: captured.body ? JSON.parse(captured.body) : null }));
}

/** 造一个假的 res，收集 JSON 输出。 */
function callBalance(handler, query = "") {
	return callRoute(handler, `/dsh-kon-fee-widget/balance${query}`);
}

/** POST 一条 JSON 路由。 */
function callPost(handler, path, payload) {
	const body = Buffer.from(JSON.stringify(payload), "utf8");
	const req = {
		method: "POST",
		url: path,
		async *[Symbol.asyncIterator]() {
			yield body;
		},
	};
	const captured = { status: 0, headers: null, body: "" };
	const res = {
		writeHead(status, headers) { captured.status = status; captured.headers = headers; },
		end(data) { captured.body = data ? data.toString("utf8") : ""; },
	};
	return handler(req, res).then(() => ({ ...captured, json: captured.body ? JSON.parse(captured.body) : null }));
}

test("配置文件：默认值带注释写盘、POST 修改、手改后能重新读到", async () => {
	const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-config-"));
	const file = join(dir, "kon-fee-widget.json");
	const previous = process.env.KON_FEE_CONFIG;
	process.env.KON_FEE_CONFIG = file;
	try {
		const ctx = makeCtx({});
		const first = await callRoute(ctx.handler, "/dsh-kon-fee-widget/config");
		assert.equal(first.json.ok, true);
		assert.deepEqual(first.json.config.characters, { mio: true, ritsu: true, yui: true, tsumugi: true, azusa: true });
		assert.equal(first.json.config.scale, 1);
		assert.equal(first.json.config.bubbleStyle, "cassette", "默认卡带背景");
		assert.equal(first.json.path, file);

		const written = await readFile(file, "utf8");
		assert.ok(written.includes("// 五个人谁坐上桌"), "默认配置写盘时带中文注释");
		assert.ok(written.includes('"mio": true'));

		const posted = await callPost(ctx.handler, "/dsh-kon-fee-widget/config", { characters: { mio: false }, scale: 1.45, warnBelow: 2 });
		assert.equal(posted.json.config.characters.mio, false);
		assert.equal(posted.json.config.characters.ritsu, true, "没点名的角色保持显示");
		assert.equal(posted.json.config.scale, 1.45);
		assert.equal(posted.json.config.warnBelow, 2);
		const afterPost = await readFile(file, "utf8");
		assert.ok(afterPost.includes('"mio": false'), "POST 后写回文件");
		const bg = await callPost(ctx.handler, "/dsh-kon-fee-widget/config", { bubbleStyle: "mascot" });
		assert.equal(bg.json.config.bubbleStyle, "mascot");
		const bgFile = await readFile(file, "utf8");
		assert.ok(bgFile.includes('"bubbleStyle": "mascot"'), "背景选择写回文件");
		const bad = await callPost(ctx.handler, "/dsh-kon-fee-widget/config", { bubbleStyle: "nope" });
		assert.equal(bad.json.config.bubbleStyle, "cassette", "非法值回默认");

		// 图包：默认 default；POST 切换后写回；非法 id 被清洗
		assert.equal(first.json.config.skinPack, "default", "默认图包");
		const pack = await callPost(ctx.handler, "/dsh-kon-fee-widget/config", { skinPack: "stage" });
		assert.equal(pack.json.config.skinPack, "stage");
		const packFile = await readFile(file, "utf8");
		assert.ok(packFile.includes('"skinPack": "stage"'), "图包写回文件");
		const badPack = await callPost(ctx.handler, "/dsh-kon-fee-widget/config", { skinPack: "../evil" });
		assert.equal(badPack.json.config.skinPack, "default", "路径穿越型 id 被拒绝");

		// 手改文件（带注释、只写一部分）→ 下次 GET 能读到
		await writeFile(file, `{
  // 手改：只留空桌子
  "showCharacters": false,
  "scale": 0.8
}
`, "utf8");
		const reread = await callRoute(ctx.handler, "/dsh-kon-fee-widget/config");
		assert.equal(reread.json.config.characters.mio, false);
		assert.equal(reread.json.config.characters.azusa, false);
		assert.equal(reread.json.config.scale, 0.8);
		assert.equal(reread.json.config.turnBubble, true, "没写的键回默认");

		// 非法 JSON → 回默认并重写文件
		await writeFile(file, "{ 不是 json", "utf8");
		const broken = await callRoute(ctx.handler, "/dsh-kon-fee-widget/config");
		assert.equal(broken.json.config.characters.mio, true);
	} finally {
		if (previous === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previous;
		await rm(dir, { recursive: true, force: true });
	}
});

test("有 API key：走 /user/balance 并解析 total_balance", async (t) => {
	const originalFetch = globalThis.fetch;
	const originalKey = process.env.DEEPSEEK_API_KEY;
	delete process.env.DEEPSEEK_API_KEY;
	let calls = 0;
	globalThis.fetch = async (url, options) => {
		calls += 1;
		assert.match(url, /api\.deepseek\.com\/user\/balance/);
		assert.equal(options.headers.authorization, "Bearer sk-test");
		return { ok: true, status: 200, json: async () => ({ balance_infos: [{ total_balance: "8.88", currency: "CNY" }] }) };
	};
	try {
		const ctx = makeCtx({ credentials: { get: async () => "sk-test" } });
		const result = await callBalance(ctx.handler);
		assert.equal(result.status, 200);
		assert.equal(result.json.ok, true);
		assert.equal(result.json.amount, 8.88);
		assert.equal(result.json.currency, "CNY");
		assert.equal(result.json.source, "api");
		assert.equal(calls, 1);

		// 缓存：45 秒内再请求不应该再打上游
		const second = await callBalance(ctx.handler);
		assert.equal(second.json.amount, 8.88);
		assert.equal(calls, 1, "应该命中缓存");
	} finally {
		globalThis.fetch = originalFetch;
		if (originalKey !== undefined) process.env.DEEPSEEK_API_KEY = originalKey;
	}
});

test("没有 key 但有账号登录态：充值钱包 + 赠金相加", async (t) => {
	const originalFetch = globalThis.fetch;
	const originalKey = process.env.DEEPSEEK_API_KEY;
	delete process.env.DEEPSEEK_API_KEY;
	globalThis.fetch = async () => { throw new Error("不应该调用上游"); };
	try {
		const account = {
			getBalance: async (options) => {
				assert.equal(options.locale.length > 0, true);
				return { status: "ready", value: [{ balance: "3.5", currency: "CNY" }], bonusWallets: [{ balance: "1.25", currency: "CNY" }] };
			},
		};
		const ctx = makeCtx({ account });
		const result = await callBalance(ctx.handler, "?force=1");
		assert.equal(result.json.ok, true);
		assert.equal(result.json.amount, 4.75);
		assert.equal(result.json.source, "account");
	} finally {
		globalThis.fetch = originalFetch;
		if (originalKey !== undefined) process.env.DEEPSEEK_API_KEY = originalKey;
	}
});

test("都没有：返回 no-key，前端据此显示未配置", async (t) => {
	const originalKey = process.env.DEEPSEEK_API_KEY;
	delete process.env.DEEPSEEK_API_KEY;
	try {
		const ctx = makeCtx({});
		const result = await callBalance(ctx.handler, "?force=1");
		assert.equal(result.json.ok, false);
		assert.equal(result.json.error, "no-key");
	} finally {
		if (originalKey !== undefined) process.env.DEEPSEEK_API_KEY = originalKey;
	}
});

test("上游失败但没有账号：request-failed", async (t) => {
	const originalFetch = globalThis.fetch;
	const originalKey = process.env.DEEPSEEK_API_KEY;
	delete process.env.DEEPSEEK_API_KEY;
	globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
	try {
		const ctx = makeCtx({ credentials: { get: async () => "sk-bad" } });
		const result = await callBalance(ctx.handler, "?force=1");
		assert.equal(result.json.ok, false);
		assert.equal(result.json.error, "key-invalid");
	} finally {
		globalThis.fetch = originalFetch;
		if (originalKey !== undefined) process.env.DEEPSEEK_API_KEY = originalKey;
	}
});

test("每轮消耗：assistant/message 聚合 + turn/end 结算", async () => {
test("每轮消耗：assistant/message 聚合 + turn/end 结算 + 今天合计", async () => {
	const { mkdtemp, rm } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-turn-"));
	const previous = process.env.KON_FEE_CONFIG;
	process.env.KON_FEE_CONFIG = join(dir, "kon-fee-widget.json");
	try {
		const ctx = makeCtx({});
		assert.equal(typeof ctx.handlers["session/event"], "function", "订阅了会话事件流");
		const emit = (session, event) => ctx.handlers["session/event"](session, event);

		const empty = await callRoute(ctx.handler, "/dsh-kon-fee-widget/last-turn");
		assert.equal(empty.json.ok, true);
		assert.equal(empty.json.turn, null, "还没跑过对话时没有记录");
		assert.equal(empty.json.today.turns, 0, "今天还没花");

		// Flash：命中 2000、未命中 1000、输出 500
		emit({ id: "s1" }, {
			type: "assistant/message",
			data: { turn: 1, usage: { inputTokens: 1000, cacheReadTokens: 2000, outputTokens: 500 }, message: { source: { model: "deepseek-v4-flash" } } },
		});
		emit({ id: "s1" }, { type: "turn/end" });
		const firstBody = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/last-turn")).json;
		const first = firstBody.turn;
		assert.equal(first.tokens, 3500, "token 总数 = 命中 + 未命中 + 输出");
		assert.equal(first.model, "deepseek-v4-flash");
		const price = first.peak ? { hit: 0.04, miss: 2, out: 8 } : { hit: 0.02, miss: 1, out: 4 };
		const expected = (2000 / 1e6) * price.hit + (1000 / 1e6) * price.miss + (500 / 1e6) * price.out;
		assert.ok(Math.abs(first.amount - expected) < 1e-9, `金额按峰谷价算（${first.amount} ≈ ${expected}）`);
		assert.equal(firstBody.today.turns, 1, "今天记了 1 轮");
		assert.ok(Math.abs(firstBody.today.amount - first.amount) < 1e-9, "今天合计 = 第一轮");

		// 第二轮（Pro，100 万未命中）覆盖 lastTurn，并累加到今天
		emit({ id: "s1" }, {
			type: "assistant/message",
			data: { turn: 2, usage: { inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0 }, message: { source: { model: "deepseek-v4-pro" } } },
		});
		emit({ id: "s1" }, { type: "turn/end" });
		const secondBody = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/last-turn")).json;
		const second = secondBody.turn;
		assert.equal(second.tokens, 1_000_000);
		assert.equal(second.model, "deepseek-v4-pro");
		assert.ok(second.amount > first.amount, "Pro 更贵");
		assert.equal(secondBody.today.turns, 2);
		assert.ok(Math.abs(secondBody.today.amount - (first.amount + second.amount)) < 1e-6, "两轮金额累加");

		// 中途换轮：还没 turn/end 又来了新 turn，旧的一轮先结算
		emit({ id: "s1" }, {
			type: "assistant/message",
			data: { turn: 3, usage: { inputTokens: 100, cacheReadTokens: 0, outputTokens: 0 }, message: { source: { model: "deepseek-v4-flash" } } },
		});
		emit({ id: "s1" }, {
			type: "assistant/message",
			data: { turn: 4, usage: { inputTokens: 200, cacheReadTokens: 0, outputTokens: 0 }, message: { source: { model: "deepseek-v4-flash" } } },
		});
		const afterShift = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/last-turn")).json.turn;
		assert.ok(afterShift, "换轮时旧轮已结算");
		// 第三轮结算后应该是 turn 4 的 200
		emit({ id: "s1" }, { type: "turn/end" });
		const last = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/last-turn")).json;
		assert.equal(last.turn.tokens, 200);
		assert.ok(last.today.turns >= 4, "今天累计到 4 轮以上");
	} finally {
		if (previous === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previous;
		await rm(dir, { recursive: true, force: true });
	}
});
});

test("静态素材路由仍然可用，非本插件前缀返回 404", async () => {
	const { PassThrough } = await import("node:stream");
	const ctx = makeCtx({});
	const makeRes = () => {
		const res = new PassThrough();
		res.status = 0;
		res.writeHead = (status) => { res.status = status; };
		return res;
	};
	const res = makeRes();
	await ctx.handler({ method: "GET", url: "/dsh-kon-fee-widget/table/characters.json" }, res);
	await new Promise((done) => setTimeout(done, 200));
	assert.equal(res.status, 200);
	const missing = makeRes();
	await ctx.handler({ method: "GET", url: "/other/thing" }, missing);
	await new Promise((done) => setTimeout(done, 50));
	assert.equal(missing.status, 404);
});

test("图包：/packs 列表可用；?pack=stage 命中图包文件，其它文件回退原版", async () => {
	const { PassThrough } = await import("node:stream");
	const { stat } = await import("node:fs/promises");
	const { fileURLToPath } = await import("node:url");
	const { join } = await import("node:path");
	const assets = fileURLToPath(new URL("../assets", import.meta.url));
	const ctx = makeCtx({});

	const packs = await callRoute(ctx.handler, "/dsh-kon-fee-widget/packs");
	assert.equal(packs.json.ok, true);
	assert.ok(Array.isArray(packs.json.packs) && packs.json.packs.length >= 2, "至少原版 + 一个图包");
	const stage = packs.json.packs.find((pack) => pack.id === "stage");
	assert.ok(stage, "stage 图包在列表里");
	assert.ok(Array.isArray(stage.overrides) && stage.overrides.includes("table/mio.png"), "overrides 必须列出图包里的实际文件（漏导入 readdirSync 时这里会是空数组）");
	assert.equal(stage.ready, true, "有素材的图包 ready=true");
	// ready 必须和 overrides 保持一致：有素材才算可用（第二季 ED 已补素材，不能再写死 false）
	for (const pack of packs.json.packs) {
		assert.equal(pack.ready, pack.id === "default" || pack.overrides.length > 0, `${pack.id} 的 ready 与 overrides 不一致`);
	}
	const ed2 = packs.json.packs.find((pack) => pack.id === "ed2");
	assert.ok(ed2.overrides.includes("table/azusa.png"), "第二季 ED 覆盖了梓");

	const makeRes = () => {
		const res = new PassThrough();
		res.status = 0;
		res.headers = null;
		res.writeHead = (status, headers) => { res.status = status; res.headers = headers; };
		return res;
	};
	// 图包里的 ritsu.png（stage 覆盖版）
	const packRes = makeRes();
	await ctx.handler({ method: "GET", url: "/dsh-kon-fee-widget/table/ritsu.png?pack=stage" }, packRes);
	await new Promise((done) => setTimeout(done, 200));
	assert.equal(packRes.status, 200);
	const packSize = (await stat(join(assets, "packs", "stage", "table", "ritsu.png"))).size;
	assert.equal(Number(packRes.headers["content-length"]), packSize, "返回的是图包里的文件");

	// stage 里没有 desk00.png → 回退原版
	const fallbackRes = makeRes();
	await ctx.handler({ method: "GET", url: "/dsh-kon-fee-widget/table/desk00.png?pack=stage" }, fallbackRes);
	await new Promise((done) => setTimeout(done, 200));
	assert.equal(fallbackRes.status, 200, "图包缺文件时回退原版而不是 404");
	const baseSize = (await stat(join(assets, "table", "desk00.png"))).size;
	assert.equal(Number(fallbackRes.headers["content-length"]), baseSize);

	// 非法图包 id 不能越界读文件
	const evilRes = makeRes();
	await ctx.handler({ method: "GET", url: "/dsh-kon-fee-widget/table/../../../package.json?pack=stage" }, evilRes);
	await new Promise((done) => setTimeout(done, 100));
	assert.equal(evilRes.status, 404, "路径穿越被拒绝");
});

test("默认配置单一来源：宿主 /config 的默认值与 src/defaults.json 完全一致", async () => {
	const { mkdtemp, rm } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-defaults-"));
	const previous = process.env.KON_FEE_CONFIG;
	process.env.KON_FEE_CONFIG = join(dir, "kon-fee-widget.json");
	try {
		const ctx = makeCtx({});
		const res = await callRoute(ctx.handler, "/dsh-kon-fee-widget/config");
		assert.equal(res.json.ok, true);
		assert.deepEqual(res.json.config, Defaults, "宿主默认配置必须等于 src/defaults.json");
		assert.equal(res.json.config.skinPack, "default");
		assert.deepEqual(res.json.config.eggSequential, ["mio+ritsu"]);
	} finally {
		if (previous === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previous;
		await rm(dir, { recursive: true, force: true });
	}
});

test("/health：完整安装返回 ok、版本、节假日年份和空 warnings", async () => {
	const { mkdtemp, rm } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-health-"));
	const previous = process.env.KON_FEE_CONFIG;
	process.env.KON_FEE_CONFIG = join(dir, "kon-fee-widget.json");
	try {
		const ctx = makeCtx({});
		const res = await callRoute(ctx.handler, "/dsh-kon-fee-widget/health");
		assert.equal(res.status, 200);
		assert.equal(res.json.ok, true);
		assert.equal(res.json.version, Pkg.version);
		assert.deepEqual(res.json.missing, []);
		assert.deepEqual(res.json.warnings, []);
		assert.equal(res.json.skinPack, "default");
		assert.deepEqual(res.json.holidayYears, ["2026", "2027"]);
		assert.equal(res.json.packMissing, undefined);
	} finally {
		if (previous === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previous;
		await rm(dir, { recursive: true, force: true });
	}
});

test("/health：warnings 校验原始配置（组合键、配音、bubbleStyle、图包）且不改写配置", async () => {
	const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-warnings-"));
	const file = join(dir, "kon-fee-widget.json");
	const raw = {
		visible: true,
		bubbleStyle: "neon",
		eggSequential: ["mio+ritsu", "mio+ghost", "ritsu+ritsu", "+", 42],
		eggLines: {
			mio: [
				{ zh: "有配音", voice: "balcony/balcony-01-ritsu.wav" },
				{ zh: "缺配音", voice: "not-there.wav" },
				{ zh: "越界", voice: "../../package.json" },
			],
			"yui+ghost": ["坏键"],
		},
		skinPack: "nope-pack",
	};
	const originalText = JSON.stringify(raw);
	await writeFile(file, originalText, "utf8");
	const previous = process.env.KON_FEE_CONFIG;
	process.env.KON_FEE_CONFIG = file;
	try {
		const ctx = makeCtx({});
		const res = await callRoute(ctx.handler, "/dsh-kon-fee-widget/health");
		assert.equal(res.json.ok, true, "配置告警不影响 ok（安装素材仍完整）");
		const codes = res.json.warnings.map((warning) => warning.code);
		assert.equal(codes.filter((code) => code === "bubble-style-invalid").length, 1);
		assert.equal(codes.filter((code) => code === "egg-sequential-invalid").length, 4, "mio+ghost / ritsu+ritsu / + / 42 各一条");
		assert.equal(codes.filter((code) => code === "egg-lines-invalid-key").length, 1);
		assert.equal(codes.filter((code) => code === "egg-voice-missing").length, 2, "缺文件与越界各一条；存在的 balcony 配音不报警");
		assert.equal(codes.filter((code) => code === "skin-pack-missing").length, 1);
		assert.equal(res.json.warnings.length, 9);
		assert.equal(res.json.packMissing, "nope-pack");
		assert.ok(res.json.warnings.every((warning) => typeof warning.code === "string" && typeof warning.message === "string" && warning.message.length > 0));
		assert.equal(await readFile(file, "utf8"), originalText, "/health 只读，不改写用户配置");

		const config = await callRoute(ctx.handler, "/dsh-kon-fee-widget/config");
		assert.equal(config.json.config.bubbleStyle, "cassette", "运行配置仍按原规则回退");
	} finally {
		if (previous === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previous;
		await rm(dir, { recursive: true, force: true });
	}
});

test("/health：坏 JSON 配置按默认运行、给出 config-invalid 警告且不改写文件（启动自检也不改）", async () => {
	const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-badjson-"));
	const file = join(dir, "kon-fee-widget.json");
	const broken = "{ 这不是 json";
	const logFile = join(dir, "kon-fee-health.log");
	await writeFile(file, broken, "utf8");
	const previous = process.env.KON_FEE_CONFIG;
	process.env.KON_FEE_CONFIG = file;
	try {
		const ctx = makeCtx({});
		// 等启动自检把日志写出来（证明自检已跑完），配置必须保持原样
		let logged = false;
		for (let attempt = 0; attempt < 200 && !logged; attempt += 1) {
			try {
				const text = await readFile(logFile, "utf8");
				logged = text.includes('"event":"startup"') && text.includes('"config-invalid"');
			} catch {
				/* 还没写出来 */
			}
			if (!logged) await new Promise((done) => setTimeout(done, 25));
		}
		assert.equal(logged, true, "启动自检应在日志里记录 config-invalid");
		assert.equal(await readFile(file, "utf8"), broken, "启动自检不能改写坏配置");

		const res = await callRoute(ctx.handler, "/dsh-kon-fee-widget/health");
		assert.equal(res.json.ok, true);
		const warning = res.json.warnings.find((item) => item.code === "config-invalid");
		assert.ok(warning, "应报告 config-invalid");
		assert.match(warning.message, /JSON/);
		assert.equal(res.json.skinPack, "default", "按默认配置运行");
		assert.equal(await readFile(file, "utf8"), broken, "/health 也不能改写坏配置");
	} finally {
		if (previous === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previous;
		await rm(dir, { recursive: true, force: true });
	}
});

test("/health：非法 skinPack 与非对象顶层配置只告警、不改写文件", async () => {
	const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-badconfig-"));
	const file = join(dir, "kon-fee-widget.json");
	const previous = process.env.KON_FEE_CONFIG;
	process.env.KON_FEE_CONFIG = file;
	try {
		const ctx = makeCtx({});
		const rawPack = JSON.stringify({ skinPack: "../evil", bubbleStyle: "cassette" });
		await writeFile(file, rawPack, "utf8");
		const badPack = await callRoute(ctx.handler, "/dsh-kon-fee-widget/health");
		assert.ok(badPack.json.warnings.some((warning) => warning.code === "skin-pack-invalid"));
		assert.equal(badPack.json.warnings.some((warning) => warning.code === "skin-pack-missing"), false, "非法 id 回退 default 后不应再报目录缺失");
		assert.equal(badPack.json.skinPack, "default");
		assert.equal(await readFile(file, "utf8"), rawPack, "不改写非法 skinPack 配置");

		const rawArray = "[1, 2, 3]";
		await writeFile(file, rawArray, "utf8");
		const badTop = await callRoute(ctx.handler, "/dsh-kon-fee-widget/health");
		assert.ok(badTop.json.warnings.some((warning) => warning.code === "config-invalid" && /顶层/.test(warning.message)));
		assert.equal(badTop.json.skinPack, "default");
		assert.equal(await readFile(file, "utf8"), rawArray, "不改写非对象顶层配置");
	} finally {
		if (previous === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previous;
		await rm(dir, { recursive: true, force: true });
	}
});

test("启动自检：apply 时写 kon-fee-health.log（JSONL，含缺失/告警/节假日年份）", async () => {
	const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-startup-"));
	const file = join(dir, "kon-fee-widget.json");
	const logFile = join(dir, "kon-fee-health.log");
	await writeFile(file, JSON.stringify({ bubbleStyle: "bad-style", eggLines: { mio: [{ zh: "x", voice: "missing.wav" }] } }), "utf8");
	const previous = process.env.KON_FEE_CONFIG;
	process.env.KON_FEE_CONFIG = file;
	try {
		makeCtx({});
		let entry = null;
		for (let attempt = 0; attempt < 200 && !entry; attempt += 1) {
			try {
				const lines = (await readFile(logFile, "utf8")).trim().split("\n").filter(Boolean);
				if (lines.length) entry = JSON.parse(lines[0]);
			} catch {
				/* 还没写出来 */
			}
			if (!entry) await new Promise((done) => setTimeout(done, 25));
		}
		assert.ok(entry, "启动后应写出 kon-fee-health.log");
		assert.equal(entry.event, "startup");
		assert.equal(entry.version, Pkg.version);
		assert.equal(entry.ok, true);
		assert.deepEqual(entry.missing, []);
		assert.deepEqual(entry.holidayYears, ["2026", "2027"]);
		assert.deepEqual(entry.packs, ["default", "stage", "ed1", "ed2", "hd"]);
		const codes = entry.warnings.map((warning) => warning.code);
		assert.ok(codes.includes("bubble-style-invalid"));
		assert.ok(codes.includes("egg-voice-missing"));
	} finally {
		if (previous === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previous;
		await rm(dir, { recursive: true, force: true });
	}
});

test("每轮消耗：2027 节假日按谷价结算、节后工作日按高峰价结算（宿主复用 core 节假日表）", async () => {
	const { mkdtemp, rm } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-holiday-"));
	const previous = process.env.KON_FEE_CONFIG;
	const originalNow = Date.now;
	process.env.KON_FEE_CONFIG = join(dir, "kon-fee-widget.json");
	try {
		const ctx = makeCtx({});
		const emit = (session, event) => ctx.handlers["session/event"](session, event);
		const flashMillion = (turn) => ({
			type: "assistant/message",
			data: { turn, usage: { inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0 }, message: { source: { model: "deepseek-v4-flash" } } },
		});

		// 2027-01-01（周五）10:00 北京时间 = 02:00Z，元旦假期 → 谷价 1 元/百万
		Date.now = () => Date.UTC(2027, 0, 1, 2, 0);
		emit({ id: "h1" }, flashMillion(1));
		emit({ id: "h1" }, { type: "turn/end" });
		const holiday = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/last-turn")).json.turn;
		assert.equal(holiday.peak, false);
		assert.equal(holiday.amount, 1);

		// 2027-01-04（周一）10:00 北京时间 = 02:00Z，节后上班 → 高峰价 2 元/百万
		Date.now = () => Date.UTC(2027, 0, 4, 2, 0);
		emit({ id: "h2" }, flashMillion(1));
		emit({ id: "h2" }, { type: "turn/end" });
		const workday = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/last-turn")).json.turn;
		assert.equal(workday.peak, true);
		assert.equal(workday.amount, 2);
	} finally {
		Date.now = originalNow;
		if (previous === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previous;
		await rm(dir, { recursive: true, force: true });
	}
});

test("/attention：白名单动作校验、次数钳制与 dry-run 隔离", async () => {
	const { mkdtemp, rm } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-attention-"));
	const previousConfig = process.env.KON_FEE_CONFIG;
	const previousDry = process.env.KON_FEE_ATTENTION_DRY;
	process.env.KON_FEE_CONFIG = join(dir, "kon-fee-widget.json");
	process.env.KON_FEE_ATTENTION_DRY = "1";
	try {
		const ctx = makeCtx({});
		const flash = await callPost(ctx.handler, "/dsh-kon-fee-widget/attention", { action: "flash", count: 8 });
		assert.equal(flash.status, 200);
		assert.deepEqual(flash.json, { ok: true, dry: true, action: "flash", count: 8 });

		const defCount = await callPost(ctx.handler, "/dsh-kon-fee-widget/attention", { action: "flash" });
		assert.equal(defCount.json.count, 6, "不传 count 默认闪 6 次");
		const clampHigh = await callPost(ctx.handler, "/dsh-kon-fee-widget/attention", { action: "flash", count: 999 });
		assert.equal(clampHigh.json.count, 30, "count 上限 30");
		const clampLow = await callPost(ctx.handler, "/dsh-kon-fee-widget/attention", { action: "flash", count: 0 });
		assert.equal(clampLow.json.count, 1, "count 下限 1");

		const focus = await callPost(ctx.handler, "/dsh-kon-fee-widget/attention", { action: "focus" });
		assert.equal(focus.json.ok, true);
		assert.equal(focus.json.action, "focus");
		const stop = await callPost(ctx.handler, "/dsh-kon-fee-widget/attention", { action: "stop" });
		assert.equal(stop.json.action, "stop");
		const toast = await callPost(ctx.handler, "/dsh-kon-fee-widget/attention", { action: "toast" });
		assert.equal(toast.json.ok, true);
		assert.equal(toast.json.action, "toast");

		// 非白名单动作一律 400，不执行任何动作
		for (const bad of [{ action: "shell" }, { action: "" }, {}, [1], { action: 123 }, { action: "flash", count: "abc" }]) {
			const badRes = await callPost(ctx.handler, "/dsh-kon-fee-widget/attention", bad);
			assert.equal(badRes.status, 400, `非法参数 ${JSON.stringify(bad)} 应返回 400`);
			assert.equal(badRes.json.ok, false);
		}

		// GET / 其他方法返回 405，不会进入读取 body 分支
		let getStatus = 0;
		await ctx.handler({ method: "GET", url: "/dsh-kon-fee-widget/attention" }, {
			writeHead(status) { getStatus = status; },
			end() {},
		});
		assert.equal(getStatus, 405);

		// 超大 body：读完流不挂起、返回 400 body-too-large
		const huge = Buffer.alloc(20000, "a");
		const bigCap = { status: 0, body: "" };
		await ctx.handler({
			method: "POST",
			url: "/dsh-kon-fee-widget/attention",
			async *[Symbol.asyncIterator]() { yield huge.subarray(0, 10000); yield huge.subarray(10000); },
		}, {
			writeHead(status) { bigCap.status = status; },
			end(data) { bigCap.body = data ? data.toString("utf8") : ""; },
		});
		assert.equal(bigCap.status, 400);
		assert.equal(JSON.parse(bigCap.body).error, "body-too-large");
	} finally {
		if (previousConfig === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previousConfig;
		if (previousDry === undefined) delete process.env.KON_FEE_ATTENTION_DRY;
		else process.env.KON_FEE_ATTENTION_DRY = previousDry;
		await rm(dir, { recursive: true, force: true });
	}
});

test("每轮消耗：按模型白名单计价，非 DeepSeek/未知模型标未计价且不套 Flash 价", async () => {
	const { mkdtemp, rm } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-price-"));
	const previous = process.env.KON_FEE_CONFIG;
	const originalNow = Date.now;
	process.env.KON_FEE_CONFIG = join(dir, "kon-fee-widget.json");
	// 2027-01-01（元旦）10:00 北京时间 → 谷价
	Date.now = () => Date.UTC(2027, 0, 1, 2, 0);
	try {
		const ctx = makeCtx({});
		const emit = (session, event) => ctx.handlers["session/event"](session, event);
		const run = async (id, model, provider = "dsh-opencode-go") => {
			emit({ id }, {
				type: "assistant/message",
				data: {
					turn: 1,
					usage: { inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0 },
					message: { source: { provider, model } },
				},
			});
			emit({ id }, { type: "turn/end" });
			await new Promise((done) => setTimeout(done, 10));
			return (await callRoute(ctx.handler, "/dsh-kon-fee-widget/last-turn")).json.turn;
		};

		const v41 = await run("price-1", "deepseek-v4.1-flash");
		assert.equal(v41.unpriced, false);
		assert.equal(v41.amount, 1, "V4.1 Flash 按 Flash 谷价 1 元/百万");
		assert.equal(v41.provider, "dsh-opencode-go");
		assert.equal((await run("price-2", "deepseek-flash")).amount, 1, "官方当前模型名 deepseek-flash");
		assert.equal((await run("price-3", "deepseek-v4-flash-vision-exp")).amount, 1, "旧视觉模型名仍按 Flash 价");
		const pro = await run("price-4", "deepseek-v4-pro");
		assert.equal(pro.unpriced, false);
		assert.equal(pro.amount, 4.5, "Pro 未命中输入 4.5 元/百万");

		const kimi = await run("price-5", "kimi-k3.2-flash");
		assert.equal(kimi.unpriced, true, "非 DeepSeek 模型不套 DeepSeek 价目");
		assert.equal(kimi.amount, 0);
		assert.equal(kimi.tokens, 1_000_000, "token 数仍照常统计");
		const free = await run("price-6", "hy4flash-free");
		assert.equal(free.unpriced, true);
		assert.equal(free.amount, 0);
		const unknownPro = await run("price-7", "some-unknown-pro");
		assert.equal(unknownPro.unpriced, true, "不能只凭名字含 pro 就猜价");
		assert.equal(unknownPro.amount, 0);

		const body = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/last-turn")).json;
		assert.ok(Math.abs(body.today.amount - (1 + 1 + 1 + 4.5)) < 1e-6, `今天花费只累计有价目的模型（${body.today.amount}）`);
	} finally {
		Date.now = originalNow;
		if (previous === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previous;
		await rm(dir, { recursive: true, force: true });
	}
});

test("历史花费：按天累计、跨天归档、/history 7/30 天与月度预算", async () => {
	const { mkdtemp, rm } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "kon-fee-history-"));
	const previous = process.env.KON_FEE_CONFIG;
	const originalNow = Date.now;
	process.env.KON_FEE_CONFIG = join(dir, "kon-fee-widget.json");
	const day1 = Date.UTC(2028, 0, 1, 2, 0); // 2028-01-01 周六 10:00 北京 → 谷价
	const day2 = Date.UTC(2028, 0, 2, 2, 0); // 2028-01-02 周日 10:00 北京 → 谷价
	Date.now = () => day1;
	try {
		const ctx = makeCtx({});
		const emit = (session, event) => ctx.handlers["session/event"](session, event);
		const turn = (id) => {
			emit({ id }, {
				type: "assistant/message",
				data: {
					turn: 1,
					usage: { inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0 },
					message: { source: { provider: "test", model: "deepseek-v4-flash" } },
				},
			});
			emit({ id }, { type: "turn/end" });
		};
		turn("hist-1");
		await new Promise((done) => setTimeout(done, 20));
		const h1 = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/history?days=7")).json;
		assert.equal(h1.ok, true);
		assert.equal(h1.entries.length, 7);
		assert.equal(h1.entries[6].date, "2028-01-01");
		assert.equal(h1.entries[6].amount, 1);
		assert.equal(h1.totalAmount, 1);

		// 跨天：前一天的累计应归档到历史，再累计新一天
		Date.now = () => day2;
		turn("hist-2");
		await new Promise((done) => setTimeout(done, 20));
		const h2 = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/history?days=7")).json;
		assert.equal(h2.entries[5].date, "2028-01-01");
		assert.equal(h2.entries[5].amount, 1, "跨天后前一天金额保留在历史");
		assert.equal(h2.entries[6].date, "2028-01-02");
		assert.equal(h2.entries[6].amount, 1);
		assert.equal(h2.totalAmount, 2);

		const h30 = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/history?days=30")).json;
		assert.equal(h30.entries.length, 30);
		assert.equal(h30.totalTurns, 2);

		// 月度预算
		await callPost(ctx.handler, "/dsh-kon-fee-widget/config", { monthlyBudget: 10 });
		const h3 = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/history?days=7")).json;
		assert.equal(h3.month, "2028-01");
		assert.equal(h3.monthAmount, 2);
		assert.equal(h3.monthlyBudget, 10);

		// 非法 days 回退到 7 天
		const hbad = (await callRoute(ctx.handler, "/dsh-kon-fee-widget/history?days=99")).json;
		assert.equal(hbad.days, 7);
	} finally {
		Date.now = originalNow;
		if (previous === undefined) delete process.env.KON_FEE_CONFIG;
		else process.env.KON_FEE_CONFIG = previous;
		await rm(dir, { recursive: true, force: true });
	}
});
