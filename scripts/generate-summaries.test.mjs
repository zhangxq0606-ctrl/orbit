import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import {
  REPOS,
  buildRawNote,
  buildReleaseUrl,
  buildRetryPlan,
  generateBatch,
  extractJsonObject,
  normalizeDraft,
  parseArgs,
  pickLatestRelease,
  preparePromptBody,
  resolveMaxTokens,
  shouldDisableThinking,
  validateRawNote,
  validateSummary,
} from "./generate-summaries.mjs";

test("pickLatestRelease skips drafts, prereleases, unrelated tags, and picks highest semver", () => {
  const releases = [
    { tag_name: "kimi-code-desktop@9.9.9", body: "desktop", draft: false, prerelease: false },
    { tag_name: "@moonshot-ai/kimi-code@2.11.0-beta.1", body: "beta", draft: false, prerelease: true },
    { tag_name: "@moonshot-ai/kimi-code@2.10.2", body: "  ", draft: false, prerelease: false },
    {
      tag_name: "@moonshot-ai/kimi-code@1.9.5",
      body: "Backport patch on maintenance branch.",
      published_at: "2026-12-21T01:00:00Z",
      draft: false,
      prerelease: false,
    },
    {
      tag_name: "@moonshot-ai/kimi-code@2.10.1",
      body: "Fix input handling.",
      published_at: "2026-12-20T01:00:00Z",
      draft: false,
      prerelease: false,
    },
  ];
  const picked = pickLatestRelease("kimi", releases);
  assert.equal(picked.version, "2.10.1");
  assert.equal(
    picked.sourceUrl,
    "https://github.com/MoonshotAI/kimi-code/releases/tag/@moonshot-ai/kimi-code@2.10.1",
  );

  const qwenPicked = pickLatestRelease("qwen", [
    { tag_name: "sdk-typescript-v0.1.61", body: "sdk", draft: false, prerelease: false },
    { tag_name: "v0.31.1", body: "cli release", draft: false, prerelease: false },
  ]);
  assert.equal(qwenPicked.version, "0.31.1");
  assert.equal(qwenPicked.sourceUrl, "https://github.com/QwenLM/qwen-code/releases/tag/v0.31.1");

  const qoderPicked = pickLatestRelease("qoder", [
    { tag_name: "1.2.5", body: "qoder cli", draft: false, prerelease: false },
  ]);
  assert.equal(qoderPicked.version, "1.2.5");
  assert.equal(qoderPicked.sourceUrl, "https://github.com/QoderAI/changelog-CLI/releases/tag/1.2.5");

  const openclawPicked = pickLatestRelease("openclaw", [
    { tag_name: "v2026.12.20", body: "agent update", draft: false, prerelease: false },
  ]);
  assert.equal(openclawPicked.version, "2026.12.20");
});

test("extractJsonObject parses fenced JSON and ignores trailing prose with braces", () => {
  const parsed = extractJsonObject('```json\n{"tldr":"ok","changes":[{"kind":"fix","text":"a"}]}\n```');
  assert.equal(parsed.tldr, "ok");
  const withTrailing = extractJsonObject('Here is JSON: {"tldr":"ok","changes":[]} Note: ignore {extra}.');
  assert.equal(withTrailing.tldr, "ok");
});

test("normalizeDraft filters unknown kinds, enforces bounds, and rejects empty changes", () => {
  const meta = {
    tool: "opencode",
    version: "2.6.6",
    sourceUrl: buildReleaseUrl("opencode", "2.6.6"),
    publishedAt: "2026-12-20T00:00:00Z",
    generatedAt: "2026-12-20T01:00:00Z",
  };
  const draft = {
    tldr: "a".repeat(200),
    updateScore: "4",
    scoreReason: "新增核心工作流能力。",
    changes: [
      { kind: "unknown", text: "ignored" },
      { kind: "feat", text: "new feature" },
      { kind: "fix", text: "  " },
    ],
    riskNote: "",
  };
  const summary = normalizeDraft(draft, meta);
  assert.equal(summary.tldr.length, 160);
  assert.equal(summary.updateScore, 4);
  assert.equal(summary.scoreReason, "新增核心工作流能力");
  assert.deepEqual(summary.changes, [{ kind: "feat", text: "new feature" }]);
  assert.equal(validateSummary(summary, "opencode", "2.6.6", { requireScore: true }), true);
  assert.equal(validateSummary({ ...summary, changes: [] }, "opencode", "2.6.6"), false);
  assert.equal(validateSummary({ ...summary, sourceUrl: "https://evil.example" }, "opencode", "2.6.6"), false);
  assert.equal(validateSummary({ ...summary, updateScore: 6 }, "opencode", "2.6.6"), false);
  assert.equal(validateSummary({ ...summary, scoreReason: "" }, "opencode", "2.6.6"), false);
  const legacy = { ...summary };
  delete legacy.updateScore;
  delete legacy.scoreReason;
  assert.equal(validateSummary(legacy, "opencode", "2.6.6"), true);
  assert.equal(validateSummary(legacy, "opencode", "2.6.6", { requireScore: true }), false);
  assert.throws(
    () => normalizeDraft({ tldr: "ok", updateScore: 3, scoreReason: "常规修复", changes: [{ kind: "unknown", text: "bad" }] }, meta),
    /changes cannot be empty/,
  );
  assert.throws(
    () => normalizeDraft({ tldr: "ok", updateScore: 0, scoreReason: "无效分值", changes: [{ kind: "fix", text: "a" }] }, meta),
    /updateScore must be an integer 1-5/,
  );
  assert.throws(
    () => normalizeDraft({ tldr: "ok", updateScore: 2, scoreReason: "  ", changes: [{ kind: "fix", text: "a" }] }, meta),
    /scoreReason cannot be empty/,
  );
});

test("repo fixtures satisfy the generator contract", () => {
  const cases = [
    ["opencode", "2.6.6"],
    ["kimi", "2.10.1"],
  ];
  for (const [tool, version] of cases) {
    const raw = JSON.parse(readFileSync(resolve(`tests/fixtures/summaries/${tool}/${version}.json`), "utf8"));
    assert.equal(validateSummary(raw, tool, version, { requireScore: true }), true);
  }
});

test("parseArgs supports --force and --dry-run flags", () => {
  const parsed = parseArgs(["--dry-run", "--force", "--tool", "codex", "--out", "custom"]);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.force, true);
  assert.equal(parsed.tool, "codex");
  assert.equal(parsed.out, "custom");
});

test("pickLatestRelease handles Antigravity bare semver tags", () => {
  const releases = [
    { tag_name: "1.6.3-rc.1", body: "rc", draft: false, prerelease: true },
    {
      tag_name: "1.6.1",
      body: "Previous release.",
      published_at: "2026-12-22T00:52:18Z",
      draft: false,
      prerelease: false,
    },
    {
      tag_name: "1.6.2",
      body: "- Added `/rewind` support.",
      published_at: "2026-12-22T07:01:54Z",
      draft: false,
      prerelease: false,
    },
  ];
  const picked = pickLatestRelease("agy", releases);
  assert.equal(picked.version, "1.6.2");
  assert.equal(
    picked.sourceUrl,
    "https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.2",
  );
  const summary = normalizeDraft(
    {
      tldr: "远程会话支持 /rewind 回退与并行工具加速。",
      updateScore: 4,
      scoreReason: "新增远程回退与并行加速",
      changes: [{ kind: "feat", text: "**远程回退** 支持 `/rewind` 与双击 `Esc`。" }],
      riskNote: "",
    },
    { tool: "agy", ...picked },
  );
  assert.equal(validateSummary(summary, "agy", "1.6.2", { requireScore: true }), true);
});

test("source and model failures preserve valid files, report error classes, and prevent cache-masked false greens", async (t) => {
  const root = resolve(".tmp/r3/generator");
  mkdirSync(root, { recursive: true });
  const out = mkdtempSync(resolve(root, "batch-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const source = (tool, version = "1.2.3") => ({
    version,
    sourceUrl: buildReleaseUrl(tool, version),
    body: "test",
  });
  const okDraft = (tldr) => ({
    tldr,
    updateScore: 3,
    scoreReason: "常规稳定性修复",
    changes: [{ kind: "fix", text: "**修复** 测试变更。" }],
  });
  const cached = (tool, name = "1.2.3") =>
    JSON.parse(readFileSync(resolve(out, tool, name + ".json"), "utf8")).tldr;
  await generateBatch({ out }, (tool) => source(tool), () => okDraft("original"));
  const result = await generateBatch(
    { out, force: true },
    (tool) => {
      if (tool === "codex") throw Error("HTTP 429 from https://api.github.com");
      return source(tool);
    },
    (tool) => {
      if (tool === "claude") throw Error("HTTP 502 from https://example.com");
      if (tool === "kimi") return { tldr: "only tldr", updateScore: 2, scoreReason: "常规微调", changes: [] };
      return okDraft("new");
    },
  );
  assert.deepEqual(result.failed, [
    "codex (source: HTTP 429)",
    "claude (model: HTTP 502)",
    "kimi (validation: empty-changes)",
  ]);
  const totalTools = Object.keys(REPOS).length;
  assert.equal(result.wrote, totalTools - 3);
  assert.equal(result.completed, totalTools - 3);
  for (const tool of ["codex", "claude", "kimi"]) assert.equal(cached(tool), "original");
  assert.equal(cached("opencode"), "new");
  assert.equal(cached("agy"), "new");
  assert.equal(cached("pi"), "new");
  assert.equal(cached("hermes"), "new");

  // When existing tools hit cache and a newly released tool fails the model step,
  // raw Markdown is still published so clients have clean notes while the next run retries summary.
  const partial = await generateBatch(
    { out },
    (tool) => (tool === "codex" ? source(tool, "1.2.4") : source(tool, "1.2.3")),
    () => {
      throw Error("HTTP 503 from https://example.com");
    },
  );
  assert.equal(partial.rawWrote, 1);
  assert.equal(partial.wrote, 0);
  assert.deepEqual(partial.failed, ["codex (model: HTTP 503)"]);
  const rawCodex = JSON.parse(readFileSync(resolve(out, "raw/codex/1.2.4.json"), "utf8"));
  assert.equal(validateRawNote(rawCodex, "codex", "1.2.4"), true);
  assert.equal(rawCodex.body, "test");

  // Once raw is also cached and model still fails (wrote === 0 && rawWrote === 0), batch must reject.
  await assert.rejects(
    generateBatch(
      { out },
      (tool) => (tool === "codex" ? source(tool, "1.2.4") : source(tool, "1.2.3")),
      () => {
        throw Error("HTTP 503 from https://example.com");
      },
    ),
    new RegExp(`Wrote: 0, RawWrote: 0.*Cached: ${totalTools - 1}`),
  );
  assert.equal(cached("agy"), "new");
});

test("buildRawNote validates sourceUrl and clips oversized multi-byte markdown safely", () => {
  const meta = {
    tool: "opencode",
    version: "2.6.7",
    sourceUrl: buildReleaseUrl("opencode", "2.6.7"),
    publishedAt: "2026-12-22T10:06:34Z",
    body: "Export → JSON\n".repeat(20000),
  };
  const raw = buildRawNote(meta);
  assert.equal(validateRawNote(raw, "opencode", "2.6.7"), true);
  assert.equal(validateRawNote({ ...raw, sourceUrl: "https://evil.example" }, "opencode", "2.6.7"), false);
  assert.ok(raw.body.endsWith("Export → JSON") || !raw.body.includes("\uFFFD"));
});

test("generateBatch retries once on transient invalid JSON from model", async (t) => {
  const root = resolve(".tmp/r3/generator");
  mkdirSync(root, { recursive: true });
  const out = mkdtempSync(resolve(root, "retry-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  let attempts = 0;
  const seenPlans = [];
  const result = await generateBatch(
    { out, tool: "opencode" },
    () => ({
      version: "2.6.7",
      sourceUrl: buildReleaseUrl("opencode", "2.6.7"),
      body: "Added markdown export.",
    }),
    (_tool, _release, plan) => {
      attempts++;
      seenPlans.push(plan);
      if (attempts === 1) throw new Error("No JSON object found in model output");
      return {
        tldr: "支持导出会话为 Markdown。",
        updateScore: 3,
        scoreReason: "新增会话导出能力",
        changes: [{ kind: "feat", text: "**会话导出** 新增 Markdown 导出。" }],
      };
    },
  );
  assert.equal(attempts, 2);
  assert.equal(seenPlans[0].jsonMode, true);
  assert.equal(seenPlans[1].jsonMode, false);
  assert.equal(seenPlans[1].mode, "plain-json");
  assert.equal(result.wrote, 1);
  assert.equal(result.failed.length, 0);
});

test("preparePromptBody drops noise sections and nested children while preserving CLI notes", () => {
  const codexBody = [
    "## New Features",
    "- Added `--effort` in `codex exec` (#123).",
    "## Bug Fixes",
    "- Fixed retry loop in sandbox.",
    "## Documentation",
    "- Updated README wording.",
    "## Chores",
    "- Bumped actions/checkout.",
    "## Changelog",
    "- 123456 feat: huge raw dump https://github.com/openai/codex/pull/999",
  ].join("\n");
  const codexPrompt = preparePromptBody("codex", codexBody, 8000);
  assert.match(codexPrompt, /New Features/);
  assert.match(codexPrompt, /Bug Fixes/);
  assert.doesNotMatch(codexPrompt, /Documentation/);
  assert.doesNotMatch(codexPrompt, /Chores/);
  assert.doesNotMatch(codexPrompt, /huge raw dump/);

  const opencodeBody = [
    "### Highlights",
    "- Added export.",
    "### Core",
    "#### Improvements",
    "- Faster startup.",
    "### TUI",
    "#### Bug fixes",
    "- Fixed cursor wrap.",
    "### Desktop",
    "#### Improvements",
    "- Electron tray icon tweak.",
    "#### Bug fixes",
    "- Window shadow fix.",
  ].join("\n");
  const ocPrompt = preparePromptBody("opencode", opencodeBody, 8000);
  assert.match(ocPrompt, /Highlights/);
  assert.match(ocPrompt, /Faster startup/);
  assert.match(ocPrompt, /Fixed cursor wrap/);
  assert.doesNotMatch(ocPrompt, /Electron tray icon/);
  assert.doesNotMatch(ocPrompt, /Window shadow fix/);

  // Fallback keeps content when the entire release only lives under "## Changelog".
  const changelogOnly = "## Changelog\n- Added `--fast` mode for local runs and improved error reporting.";
  assert.match(preparePromptBody("codex", changelogOnly, 8000), /--fast/);

  // Kimi's "### Patch Changes" must never be filtered out.
  const kimiBody = "### Patch Changes\n- Fixed token refresh crash.";
  assert.match(preparePromptBody("kimi", kimiBody, 8000), /Fixed token refresh crash/);
});

test("extractJsonObject prefers fenced JSON and skips prose braces", () => {
  const mixed = 'Note: {command} was changed.\n```json\n{"tldr":"OK","changes":[{"kind":"fix","text":"**修复** 示例。"}]}\n```';
  assert.equal(extractJsonObject(mixed).tldr, "OK");

  const inlineWithProseBrace = 'Ignore {placeholder} and use {"tldr":"Valid","changes":[{"kind":"feat","text":"**新增** 示例。"}]}';
  assert.equal(extractJsonObject(inlineWithProseBrace).tldr, "Valid");

  assert.throws(() => extractJsonObject("   "), /Empty model content/);
  assert.throws(() => extractJsonObject("plain text without object"), /No JSON object/);
  assert.throws(() => extractJsonObject('{"tldr":"broken"'), SyntaxError);
});

test("retry escalation, token limits, and thinking defaults match failure classes", () => {
  assert.equal(resolveMaxTokens(undefined), 4096);
  assert.equal(resolveMaxTokens("500"), 1024);
  assert.equal(resolveMaxTokens("99999"), 16384);
  assert.equal(shouldDisableThinking("https://dashscope.aliyuncs.com/compatible-mode/v1", ""), true);
  assert.equal(shouldDisableThinking("https://dashscope.aliyuncs.com/compatible-mode/v1", "true"), false);
  assert.equal(shouldDisableThinking("https://api.openai.com/v1", ""), false);
  assert.equal(shouldDisableThinking("https://api.openai.com/v1", "false"), true);

  const truncated = buildRetryPlan(1, "truncated", 4096);
  assert.equal(truncated.mode, "compact");
  assert.equal(truncated.maxChars, 4000);
  assert.equal(truncated.maxTokens, 8192);

  const badJson = buildRetryPlan(1, "bad-json", 4096);
  assert.equal(badJson.mode, "plain-json");
  assert.equal(badJson.jsonMode, false);
  assert.equal(badJson.maxTokens, 8192);

  const finalTry = buildRetryPlan(2, "no-json", 4096);
  assert.equal(finalTry.mode, "fallback-compact");
  assert.equal(finalTry.maxChars, 3500);
  assert.equal(finalTry.temperature, 0);
});

test("generateBatch escalates through 3 attempts and emits sanitized diagnostics on failure", async (t) => {
  const root = resolve(".tmp/r3/generator");
  mkdirSync(root, { recursive: true });
  const out = mkdtempSync(resolve(root, "escalate-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const modes = [];
  const result = await generateBatch(
    { out, tool: "codex" },
    () => ({
      version: "0.180.0",
      sourceUrl: buildReleaseUrl("codex", "0.180.0"),
      body: "## New Features\n- Added `--effort`.",
    }),
    (_tool, _release, plan) => {
      modes.push(plan.mode);
      const err = new Error("Model output truncated (length)");
      err.diag = { finish: "length", contentLen: 0, reasoningLen: 4096, promptChars: 35, jsonMode: plan.jsonMode, thinkingDisabled: false };
      throw err;
    },
  );
  assert.deepEqual(modes, ["default", "compact", "fallback-compact"]);
  assert.equal(result.rawWrote, 1);
  assert.equal(result.wrote, 0);
  assert.match(
    result.failed[0],
    /codex \(model: truncated \[finish=length, content=0, reasoning=4096, prompt=35, json=off, think=auto\]\)/,
  );
});

test("generateBatch upgrades legacy unscored cache and retries missing updateScore", async (t) => {
  const root = resolve(".tmp/r3/generator");
  mkdirSync(root, { recursive: true });
  const out = mkdtempSync(resolve(root, "score-upgrade-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const { writeFileSync } = await import("node:fs");
  const dir = resolve(out, "agy");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(dir, "1.6.6.json"),
    JSON.stringify({
      schema: 1,
      tool: "agy",
      version: "1.6.6",
      sourceUrl: buildReleaseUrl("agy", "1.6.6"),
      sourcePublishedAt: "2026-12-30T05:03:22Z",
      tldr: "旧版无评分缓存",
      changes: [{ kind: "fix", text: "**修复** 示例。" }],
      riskNote: "",
      generatedAt: "2026-12-30T05:16:16Z",
    }),
    "utf8",
  );
  let calls = 0;
  const result = await generateBatch(
    { out, tool: "agy" },
    () => ({
      version: "1.6.6",
      sourceUrl: buildReleaseUrl("agy", "1.6.6"),
      body: "Fixed Vim mode and symlink handling.",
    }),
    (_tool, _release, plan) => {
      calls++;
      if (calls === 1) {
        return { tldr: "修复 Vim 与符号链接问题", changes: [{ kind: "fix", text: "**修复** 示例。" }] };
      }
      assert.equal(plan.mode, "schema-repair");
      return {
        tldr: "修复 Vim 与符号链接问题",
        updateScore: 2,
        scoreReason: "仅边界修复与交互微调",
        changes: [{ kind: "fix", text: "**修复** 示例。" }],
      };
    },
  );
  assert.equal(calls, 2);
  assert.equal(result.wrote, 1);
  assert.equal(result.cached, 0);
  const upgraded = JSON.parse(readFileSync(resolve(dir, "1.6.6.json"), "utf8"));
  assert.equal(upgraded.updateScore, 2);
  assert.equal(upgraded.scoreReason, "仅边界修复与交互微调");
});
