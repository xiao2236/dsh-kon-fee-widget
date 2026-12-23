#!/usr/bin/env node
/**
 * 把 desktop profile 里 dsh-kon-fee-widget 的依赖改为 link:<本仓库>，并更新 lockfile / node_modules。
 *
 * 必须在 DSH 完全退出后运行（托盘右键 → 退出）。脚本会检测正在运行的 DSH 并拒绝执行。
 * 用法：
 *   node scripts/switch-profile-link.mjs --dry      只打印将要做什么，不改文件
 *   node scripts/switch-profile-link.mjs            正式切换（需要 DSH 已退出）
 *   node scripts/switch-profile-link.mjs --profile <dir>
 *
 * 失败时会恢复备份的 package.json / pnpm-lock.yaml 并尝试重新 pnpm install。
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const dry = args.includes("--dry");
const force = args.includes("--force");
const noInstall = args.includes("--no-install");
const option = (name, fallback) => {
	const index = args.indexOf(name);
	return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const home = process.env.USERPROFILE || homedir();
const defaultProfile = join(home, ".dsh", "profiles", "desktop");
const profileDir = resolve(option("--profile", process.env.DSH_PROFILE_DIR || defaultProfile));
const pkgFile = join(profileDir, "package.json");
const lockFile = join(profileDir, "pnpm-lock.yaml");
const installedDir = join(profileDir, "node_modules", "dsh-kon-fee-widget");
const linkSpec = `link:${repoRoot.replace(/\\/g, "/")}`;

function dshRunning() {
	if (process.platform !== "win32") {
		try { execFileSync("pgrep", ["-f", "DeepSeek Harness"], { stdio: "ignore" }); return true; } catch { return false; }
	}
	try {
		const out = execFileSync("tasklist", ["/FI", "IMAGENAME eq DeepSeek Harness.exe", "/NH"], { encoding: "utf8", windowsHide: true });
		return /DeepSeek Harness\.exe/i.test(out);
	} catch {
		return false;
	}
}

function runPnpm() {
	const pnpmCjs = process.env.KON_FEE_PNPM_CJS || join(home, ".dsh", "dsh-runtimes", "dsh-primary-runtime", "dependencies", "pnpm", "bin", "pnpm.cjs");
	if (!existsSync(pnpmCjs)) throw new Error(`找不到 pnpm：${pnpmCjs}`);
	console.log(`\n运行 pnpm install（${profileDir}）…`);
	execFileSync(process.execPath, [pnpmCjs, "install", "--ignore-scripts"], { cwd: profileDir, stdio: "inherit" });
}

function verify() {
	const linkStat = lstatSync(installedDir);
	if (!linkStat.isSymbolicLink()) throw new Error(`node_modules/dsh-kon-fee-widget 不是链接（可能是普通目录）：${installedDir}`);
	const repoPkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
	const installed = JSON.parse(readFileSync(join(installedDir, "package.json"), "utf8"));
	if (installed.version !== repoPkg.version) throw new Error(`安装版本 ${installed.version} 与仓库 ${repoPkg.version} 不一致`);
	const realInstalled = realpathSync(installedDir).toLowerCase();
	const realRepo = realpathSync(repoRoot).toLowerCase();
	if (realInstalled !== realRepo) throw new Error(`链接指向 ${realInstalled}，不是仓库 ${realRepo}`);
	const lockText = existsSync(lockFile) ? readFileSync(lockFile, "utf8") : "";
	if (!lockText.includes("dsh-kon-fee-widget") || !lockText.includes(linkSpec)) throw new Error("lockfile 未看到 dsh-kon-fee-widget 的 link 条目");
	execFileSync(process.execPath, [join(repoRoot, "scripts", "verify-install.mjs"), installedDir], { stdio: "inherit" });
	console.log("✓ profile 链路校验通过：node_modules/dsh-kon-fee-widget 是指向仓库的链接");
}

function main() {
	if (!existsSync(pkgFile)) {
		console.error(`✗ 找不到 profile package.json：${pkgFile}`);
		process.exit(2);
	}
	const originalPkg = readFileSync(pkgFile, "utf8");
	const originalLock = existsSync(lockFile) ? readFileSync(lockFile, "utf8") : null;

	if (dshRunning() && !dry && !force) {
		console.error("✗ 检测到 DeepSeek Harness 仍在运行。");
		console.error("  请先从系统托盘右键 DSH → 退出，确认进程消失后再运行本脚本。");
		process.exit(2);
	}

	const pkg = JSON.parse(originalPkg);
	if (!pkg.dependencies || typeof pkg.dependencies !== "object") {
		console.error("✗ profile package.json 缺少 dependencies");
		process.exit(1);
	}
	const oldSpec = pkg.dependencies["dsh-kon-fee-widget"];
	pkg.dependencies["dsh-kon-fee-widget"] = linkSpec;
	console.log(`profile：${profileDir}`);
	console.log(`依赖：${oldSpec || "(无)"}  →  ${linkSpec}`);
	if (dry) {
		console.log("--dry：只展示，不写文件、不跑 pnpm");
		return;
	}

	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const backupDir = join(profileDir, `.kon-fee-link-backup-${stamp}`);
	mkdirSync(backupDir, { recursive: true });
	cpSync(pkgFile, join(backupDir, "package.json"));
	if (existsSync(lockFile)) cpSync(lockFile, join(backupDir, "pnpm-lock.yaml"));
	console.log(`✓ 已备份到：${backupDir}`);
	writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + "\n", "utf8");

	try {
		if (noInstall) {
			console.log("--no-install：已改 package.json，跳过 pnpm install");
			return;
		}
		runPnpm();
		verify();
		console.log("");
		console.log("✓ 切换完成。重新打开 DSH 即可；以后改代码只需 node scripts/build-client.mjs（无需 deploy）。");
	} catch (error) {
		console.error(`✗ 切换失败：${error && error.message ? error.message : error}`);
		console.error("  正在恢复备份并重新 pnpm install…");
		try {
			writeFileSync(pkgFile, originalPkg, "utf8");
			if (originalLock !== null) writeFileSync(lockFile, originalLock, "utf8");
			try { runPnpm(); } catch (reinstallError) { console.error(`  恢复后 pnpm install 也失败：${reinstallError.message}`); }
			console.error(`  备份仍在：${backupDir}`);
		} catch (restoreError) {
			console.error(`  恢复失败：${restoreError.message}；请手动从 ${backupDir} 恢复`);
		}
		process.exit(1);
	}
}

main();
