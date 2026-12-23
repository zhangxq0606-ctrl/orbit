import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { extractReleaseEntry, renderReleaseNotes } from "./render-release-notes.mjs";

const changelog = readFileSync(resolve("src/changelog.ts"), "utf8");

test("extractReleaseEntry parses real v0.3.2 entry from src/changelog.ts", () => {
  const entry = extractReleaseEntry(changelog, "v0.3.2");
  assert.equal(entry.version, "v0.3.2");
  assert.ok(entry.lead.length > 0);
  assert.ok(entry.entries.length >= 3);
  const md = renderReleaseNotes(entry);
  assert.match(md, /^Orbit v0\.3\.2（Windows 10\/11 x64 \+ macOS Apple Silicon）/m);
  assert.match(md, /### 更新内容/);
  assert.match(md, /### 下载与安装/);
  assert.doesNotMatch(md, /内测版/);
  assert.match(md, /xattr -dr com\.apple\.quarantine/);
});

test("extractReleaseEntry parses older versions and rejects missing tags", () => {
  const prev = extractReleaseEntry(changelog, "v0.3.1");
  assert.equal(prev.version, "v0.3.1");
  assert.ok(prev.entries.length >= 2);
  assert.throws(() => extractReleaseEntry(changelog, "v9.9.9"), /找不到版本/);
  assert.throws(() => extractReleaseEntry(changelog, "0.3.2"), /无效标签格式/);
});
