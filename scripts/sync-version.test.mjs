import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  collectTargets,
  extractCargoLockPackageVersion,
  extractCargoPackageVersion,
  parseTagVersion,
} from "./sync-version.mjs";

test("parseTagVersion requires leading v prefix and semver", () => {
  assert.equal(parseTagVersion("v0.2.0"), "0.2.0");
  assert.throws(() => parseTagVersion("0.2.0"), /无效标签格式/);
  assert.throws(() => parseTagVersion("v0.2"), /无效标签格式/);
});

test("extractCargoPackageVersion only matches version inside [package]", () => {
  const sample = [
    "[workspace]",
    'version = "9.9.9"',
    "",
    "[package]",
    'name = "cli-library"',
    'version = "0.1.1"',
    "",
    "[dependencies]",
    'serde = { version = "1" }',
  ].join("\n");
  const pkg = extractCargoPackageVersion(sample);
  assert.equal(pkg.current, "0.1.1");
  const next = pkg.replace("0.2.0");
  assert.ok(next.includes('[workspace]\nversion = "9.9.9"'));
  assert.ok(next.includes('[package]\nname = "cli-library"\nversion = "0.2.0"'));
});

test("extractCargoLockPackageVersion reads root crate version", () => {
  const lock = '[[package]]\nname = "other"\nversion = "1.0.0"\n\n[[package]]\nname = "cli-library"\nversion = "0.1.1"\n';
  assert.equal(extractCargoLockPackageVersion(lock), "0.1.1");
});

test("collectTargets detects and syncs all version targets including package-lock and changelog", (t) => {
  const root = resolve(".tmp/sync-version-test");
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "repo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  mkdirSync(join(dir, "src-tauri"), { recursive: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "cli-library", version: "0.1.1" }, null, 2));
  writeFileSync(
    join(dir, "package-lock.json"),
    JSON.stringify({ name: "cli-library", version: "0.1.1", packages: { "": { version: "0.1.1" } } }, null, 2),
  );
  writeFileSync(join(dir, "src-tauri/tauri.conf.json"), JSON.stringify({ version: "0.1.1" }, null, 2));
  writeFileSync(join(dir, "src-tauri/Cargo.toml"), '[package]\nname = "cli-library"\nversion = "0.1.1"\n');
  writeFileSync(join(dir, "src-tauri/Cargo.lock"), '[[package]]\nname = "cli-library"\nversion = "0.1.1"\n');
  writeFileSync(
    join(dir, "src/SettingsPage.tsx"),
    'const APP_VERSION = "0.1.1";\n',
  );
  writeFileSync(
    join(dir, "src/changelog.ts"),
    'export const ORBIT_CHANGELOG = [{\n  version: "v0.1.1 · 2026.12",\n}, { version: "v0.1.0", lead: "首发" }];\n',
  );

  const targets = collectTargets(dir, "0.2.0");
  assert.equal(targets.length, 7);
  for (const target of targets) {
    assert.equal(target.current, "0.1.1");
    if (target.writable) target.apply();
  }

  const after = collectTargets(dir, "0.2.0");
  const remaining = after.filter((x) => x.current !== "0.2.0");
  assert.deepEqual(
    remaining.map((x) => x.rel),
    ["src-tauri/Cargo.lock"],
  );
  const lockJson = JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"));
  assert.equal(lockJson.version, "0.2.0");
  assert.equal(lockJson.packages[""].version, "0.2.0");
  const settings = readFileSync(join(dir, "src/SettingsPage.tsx"), "utf8");
  assert.ok(settings.includes('const APP_VERSION = "0.2.0";'));
  const changelog = readFileSync(join(dir, "src/changelog.ts"), "utf8");
  assert.ok(changelog.endsWith('{ version: "v0.1.0", lead: "首发" }];\n'));
  assert.ok(changelog.includes('version: "v0.2.0 · 2026.12"'));
  writeFileSync(join(dir, "src/changelog.ts"), changelog.replace("v0.2.0", "broken"));
  assert.throws(() => collectTargets(dir, "0.2.0"), /ORBIT_CHANGELOG\[0\]/);
});
