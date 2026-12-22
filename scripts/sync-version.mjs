import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const TAG_RE = /^v(\d+\.\d+\.\d+)$/;

export function parseTagVersion(tagArg) {
  const m = TAG_RE.exec(tagArg);
  if (!m) {
    throw new Error(`无效标签格式：${tagArg}（需要 vMAJOR.MINOR.PATCH，例如 v0.1.0）`);
  }
  return m[1];
}

export function extractCargoPackageVersion(raw, rel = "src-tauri/Cargo.toml") {
  const pkgIdx = raw.search(/^\[package\]\s*$/m);
  if (pkgIdx < 0) throw new Error(`${rel} 中找不到 [package] 区块`);
  const afterPkg = raw.slice(pkgIdx);
  const nextSection = afterPkg.slice("[package]".length).search(/^\[/m);
  const section = nextSection < 0 ? afterPkg : afterPkg.slice(0, "[package]".length + nextSection);
  const match = section.match(/^version = "([^"]*)"/m);
  if (!match) throw new Error(`${rel} 中找不到 [package] version`);
  return {
    current: match[1],
    replace: (version) => {
      const updatedSection = section.replace(/^version = "[^"]*"/m, `version = "${version}"`);
      return raw.slice(0, pkgIdx) + updatedSection + raw.slice(pkgIdx + section.length);
    },
  };
}

export function extractCargoLockPackageVersion(raw, pkgName = "cli-library") {
  const re = new RegExp(`\\[\\[package\\]\\]\\r?\\nname = "${pkgName}"\\r?\\nversion = "([^"]*)"`);
  const match = raw.match(re);
  if (!match) throw new Error(`src-tauri/Cargo.lock 中找不到 ${pkgName} version`);
  return match[1];
}

export function collectTargets(root, version) {
  const targets = [];

  const jsonTarget = (rel) => {
    const path = join(root, rel);
    const data = JSON.parse(readFileSync(path, "utf8"));
    return {
      rel,
      current: data.version,
      writable: true,
      apply: () => {
        data.version = version;
        writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
      },
    };
  };

  targets.push(jsonTarget("package.json"));

  const lockPath = join(root, "package-lock.json");
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    const rootPkgVer = lock.packages?.[""]?.version;
    const current =
      lock.version === rootPkgVer ? lock.version : `${lock.version} / packages[""]=${rootPkgVer}`;
    targets.push({
      rel: "package-lock.json",
      current,
      writable: true,
      apply: () => {
        lock.version = version;
        if (lock.packages?.[""]) lock.packages[""].version = version;
        writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
      },
    });
  }

  targets.push(jsonTarget("src-tauri/tauri.conf.json"));

  const cargoPath = join(root, "src-tauri/Cargo.toml");
  const cargoRaw = readFileSync(cargoPath, "utf8");
  const cargoPkg = extractCargoPackageVersion(cargoRaw);
  targets.push({
    rel: "src-tauri/Cargo.toml",
    current: cargoPkg.current,
    writable: true,
    apply: () => {
      writeFileSync(cargoPath, cargoPkg.replace(version), "utf8");
    },
  });

  const cargoLockPath = join(root, "src-tauri/Cargo.lock");
  if (existsSync(cargoLockPath)) {
    const cargoLockRaw = readFileSync(cargoLockPath, "utf8");
    targets.push({
      rel: "src-tauri/Cargo.lock",
      current: extractCargoLockPackageVersion(cargoLockRaw),
      writable: false,
      apply: () => {},
    });
  }

  const settingsPath = join(root, "src/SettingsPage.tsx");
  const settingsRaw = readFileSync(settingsPath, "utf8");
  const appVerRe = /^const APP_VERSION = "([^"]*)";/m;
  const appVerMatch = settingsRaw.match(appVerRe);
  if (!appVerMatch) throw new Error("src/SettingsPage.tsx 中找不到 APP_VERSION");
  targets.push({
    rel: "src/SettingsPage.tsx (APP_VERSION)",
    current: appVerMatch[1],
    writable: true,
    apply: () => {
      const latest = readFileSync(settingsPath, "utf8");
      writeFileSync(settingsPath, latest.replace(appVerRe, `const APP_VERSION = "${version}";`), "utf8");
    },
  });

  const changelogPath = join(root, "src/changelog.ts");
  const changelogRaw = readFileSync(changelogPath, "utf8");
  const changelogRe = /(export const ORBIT_CHANGELOG[^=]*=\s*\[\s*\{\s*version:\s*")v(\d+\.\d+\.\d+)([^"]*")/;
  const changelogMatch = changelogRaw.match(changelogRe);
  if (!changelogMatch) throw new Error("src/changelog.ts 中找不到 ORBIT_CHANGELOG[0].version");
  targets.push({
    rel: "src/changelog.ts (ORBIT_CHANGELOG[0].version)",
    current: changelogMatch[2],
    writable: true,
    apply: () => {
      const latest = readFileSync(changelogPath, "utf8");
      writeFileSync(changelogPath, latest.replace(changelogRe, `$1v${version}$3`), "utf8");
    },
  });

  return targets;
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");

  let tagArg = null;
  let requested = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--check") continue;
    if (arg === "--tag") {
      tagArg = args[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (arg.startsWith("--tag=")) {
      tagArg = arg.slice("--tag=".length);
      continue;
    }
    if (!arg.startsWith("--") && !requested) {
      requested = arg;
    }
  }

  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  let tagVersion = null;
  if (tagArg !== null) {
    try {
      tagVersion = parseTagVersion(tagArg);
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
  }

  const version = requested ?? tagVersion ?? pkg.version;
  if (!SEMVER_RE.test(version)) {
    console.error(`无效版本号：${version}（需要 MAJOR.MINOR.PATCH，例如 0.1.0）`);
    process.exit(1);
  }

  const targets = collectTargets(root, version);
  const mismatched = targets.filter((t) => t.current !== version);

  if (checkOnly) {
    if (mismatched.length === 0) {
      console.log(`版本一致：${version}${tagArg ? `（匹配标签 ${tagArg}）` : ""}`);
      process.exit(0);
    }
    console.error(`版本不一致（目标 ${version}${tagArg ? `，来自标签 ${tagArg}` : ""}）：`);
    for (const target of mismatched) {
      console.error(`  ${target.rel}: ${target.current} -> ${version}`);
    }
    console.error("运行 npm run version:sync <版本号> 统一版本。");
    process.exit(1);
  }

  let needCargoRefresh = false;
  for (const target of mismatched) {
    if (!target.writable) {
      needCargoRefresh = true;
      continue;
    }
    target.apply();
    console.log(`  ${target.rel}: ${target.current} -> ${version}`);
  }

  if (mismatched.length === 0) {
    console.log(`版本已一致：${version}`);
  } else if (needCargoRefresh) {
    console.log("版本已同步；请运行 cargo check --manifest-path src-tauri/Cargo.toml 刷新 Cargo.lock。");
  } else {
    console.log(`版本已同步至：${version}`);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) main();
