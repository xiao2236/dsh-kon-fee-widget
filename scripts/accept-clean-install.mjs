#!/usr/bin/env node
/**
 * 干净 profile 安装验收（临时目录，不碰真实 profile）：
 *   1. 全新 package.json 只装本插件 release tgz
 *   2. 再装一个「其他插件」dummy 包 → 本插件仍是当前版本
 *   3. 卸载本插件 → 再重装 → 仍能读取版本 / 跑 check.mjs
 *
 * 用法：node scripts/accept-clean-install.mjs [--tgz <path>] [--keep]
 * 默认用 dist/dsh-kon-fee-widget-<version>.tgz；不存在则先 pack-dist。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const args = process.argv.slice(2);
const tgzArg = args.includes("--tgz") ? args[args.indexOf("--tgz") + 1] : "";
const keep = args.includes("--keep");
const tgz = tgzArg ? resolve(tgzArg) : join(root, "dist", `dsh-kon-fee-widget-${version}.tgz`);
const home = process.env.USERPROFILE || homedir();
const pnpmCjs = process.env.KON_FEE_PNPM_CJS || join(home, ".dsh", "dsh-runtimes", "dsh-primary-runtime", "dependencies", "pnpm", "bin", "pnpm.cjs");
const run = (cwd, ...pnpmArgs) => execFileSync(process.execPath, [pnpmCjs, ...pnpmArgs], { cwd, stdio: "inherit" });
const fail = (message) => { throw new Error(message); };

if (!existsSync(tgz)) {
	console.log("未找到 tgz，先打包…");
	execFileSync(process.execPath, [join(root, "scripts", "pack-dist.mjs")], { cwd: root, stdio: "inherit" });
}
if (!existsSync(tgz)) fail(`找不到安装包：${tgz}`);
if (!existsSync(pnpmCjs)) fail(`找不到 pnpm：${pnpmCjs}`);
if (version === "0.0.0") fail("package.json 版本异常");

const temp = mkdtempSync(join(tmpdir(), "kon-fee-clean-install-"));
const profile = join(temp, "profile");
const other = join(temp, "other-plugin");
mkdirSync(profile, { recursive: true });
mkdirSync(other, { recursive: true });
// 模拟「其他插件」的 dummy 包
writeFileSync(join(other, "package.json"), JSON.stringify({ name: "dsh-other-dummy", version: "1.0.0", main: "index.js" }, null, 2));
writeFileSync(join(other, "index.js"), "module.exports = { name: 'dsh-other-dummy' };\n");
writeFileSync(join(profile, "package.json"), JSON.stringify({ name: "kon-fee-clean-acceptance", private: true, dependencies: {} }, null, 2));

const pluginDir = join(profile, "node_modules", "dsh-kon-fee-widget");
const installedVersion = () => JSON.parse(readFileSync(join(pluginDir, "package.json"), "utf8")).version;
const assertVersion = (label) => {
	const got = installedVersion();
	if (got !== version) fail(`${label}：期望 ${version}，实际 ${got}`);
	const real = realpathSync(pluginDir);
	const store = realpathSync(join(profile, "node_modules", ".pnpm"));
	if (!real.toLowerCase().startsWith(store.toLowerCase())) fail(`${label}：安装位置不在临时 profile 的 pnpm store：${real}`);
	if (real.toLowerCase().startsWith(realpathSync(root).toLowerCase())) fail(`${label}：仍指向源仓库，不是 tgz 安装：${real}`);
	console.log(`  ✓ ${label}：版本 ${got}，来自 pnpm 虚拟 store（非仓库链接）`);
};

try {
	console.log(`临时 profile：${profile}`);
	console.log("步骤 1：从 release tgz 安装本插件");
	run(profile, "add", tgz, "--ignore-scripts");
	assertVersion("tgz 安装");

	console.log("步骤 2：再安装另一个插件（dummy）");
	run(profile, "add", other, "--ignore-scripts");
	assertVersion("再装其他插件后");

	console.log("步骤 3：卸载本插件");
	run(profile, "remove", "dsh-kon-fee-widget");
	if (existsSync(pluginDir)) fail("卸载后目录仍存在");
	console.log("  ✓ 已卸载");

	console.log("步骤 4：重新从 tgz 安装");
	run(profile, "add", tgz, "--ignore-scripts");
	assertVersion("重装");

	console.log("步骤 5：对安装副本跑自检");
	execFileSync(process.execPath, [join(pluginDir, "scripts", "check.mjs")], { cwd: profile, stdio: "inherit" });

	console.log("\n✓ 干净 profile 安装验收通过");
} finally {
	if (!keep) rmSync(temp, { recursive: true, force: true });
	else console.log(`--keep：临时目录保留在 ${temp}`);
}
