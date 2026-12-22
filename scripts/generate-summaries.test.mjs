import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildRawNote,
  buildReleaseUrl,
  generateBatch,
  extractJsonObject,
  normalizeDraft,
  parseArgs,
  pickLatestRelease,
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
    changes: [
      { kind: "unknown", text: "ignored" },
      { kind: "feat", text: "new feature" },
      { kind: "fix", text: "  " },
    ],
    riskNote: "",
  };
  const summary = normalizeDraft(draft, meta);
  assert.equal(summary.tldr.length, 160);
  assert.deepEqual(summary.changes, [{ kind: "feat", text: "new feature" }]);
  assert.equal(validateSummary(summary, "opencode", "2.6.6"), true);
  assert.equal(validateSummary({ ...summary, changes: [] }, "opencode", "2.6.6"), false);
  assert.equal(validateSummary({ ...summary, sourceUrl: "https://evil.example" }, "opencode", "2.6.6"), false);
  assert.throws(
    () => normalizeDraft({ tldr: "ok", changes: [{ kind: "unknown", text: "bad" }] }, meta),
    /changes cannot be empty/,
  );
});

test("repo fixtures satisfy the generator contract", () => {
  const cases = [
    ["opencode", "2.6.6"],
    ["kimi", "2.10.1"],
  ];
  for (const [tool, version] of cases) {
    const raw = JSON.parse(readFileSync(resolve(`tests/fixtures/summaries/${tool}/${version}.json`), "utf8"));
    assert.equal(validateSummary(raw, tool, version), true);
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
    { tldr: "远程会话支持 /rewind 回退与并行工具加速。", changes: [{ kind: "feat", text: "**远程回退** 支持 `/rewind` 与双击 `Esc`。" }], riskNote: "" },
    { tool: "agy", ...picked },
  );
  assert.equal(validateSummary(summary, "agy", "1.6.2"), true);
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
  const okDraft = (tldr) => ({ tldr, changes: [{ kind: "fix", text: "**修复** 测试变更。" }] });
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
      if (tool === "kimi") return { tldr: "only tldr", changes: [] };
      return okDraft("new");
    },
  );
  assert.deepEqual(result.failed, [
    "codex (source: HTTP 429)",
    "claude (model: HTTP 502)",
    "kimi (validation: empty changes)",
  ]);
  assert.equal(result.wrote, 2);
  assert.equal(result.completed, 2);
  for (const tool of ["codex", "claude", "kimi"]) assert.equal(cached(tool), "original");
  assert.equal(cached("opencode"), "new");
  assert.equal(cached("agy"), "new");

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
    /Wrote: 0, RawWrote: 0.*Cached: 4/,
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
  const result = await generateBatch(
    { out, tool: "opencode" },
    () => ({
      version: "2.6.7",
      sourceUrl: buildReleaseUrl("opencode", "2.6.7"),
      body: "Added markdown export.",
    }),
    () => {
      attempts++;
      if (attempts === 1) throw new Error("No JSON object found in model output");
      return { tldr: "支持导出会话为 Markdown。", changes: [{ kind: "feat", text: "**会话导出** 新增 Markdown 导出。" }] };
    },
  );
  assert.equal(attempts, 2);
  assert.equal(result.wrote, 1);
  assert.equal(result.failed.length, 0);
});
