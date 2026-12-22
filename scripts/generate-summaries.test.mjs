import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import {
  AGY_PAGE_URL,
  buildReleaseUrl,
  generateBatch,
  extractJsonObject,
  normalizeDraft,
  parseAgyCliReleases,
  parseArgs,
  pickLatestRelease,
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

test("parseAgyCliReleases extracts CLI versions and ignores non-CLI sections", () => {
  const sample = [
    "### [v2.0.0](/releases?tab=ide&version=2.0.0 \"View release 2.0.0\")",
    "",
    "December 19, 2026",
    "",
    "IDE release body.",
    "",
    "---",
    "",
    "### [v1.5.30](/releases?tab=cli&version=1.5.30 \"View release 1.5.30\")",
    "",
    "Latest",
    "",
    "December 12, 2026",
    "",
    "### Bundled Python fallback",
    "",
    "CLI summary body.",
    "",
    "---",
    "",
    "### [v1.5.29](/releases?tab=cli&version=1.5.29 \"View release 1.5.29\")",
    "",
    "December 11, 2026",
    "",
    "Previous CLI release.",
  ].join("\n");
  const list = parseAgyCliReleases(sample);
  assert.equal(list.length, 2);
  assert.equal(list[0].version, "1.5.30");
  assert.equal(list[0].publishedAt, "2026-12-12T00:00:00Z");
  assert.equal(list[0].sourceUrl, AGY_PAGE_URL);
  assert.ok(list[0].body.includes("Bundled Python fallback"));
  const summary = normalizeDraft(
    { tldr: "MCP 插件自动回退内置 Python 运行时。", changes: [{ kind: "feat", text: "**内置回退** 无需手动配置系统 Python。" }], riskNote: "" },
    { tool: "agy", ...list[0] },
  );
  assert.equal(validateSummary(summary, "agy", "1.5.30"), true);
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
  assert.equal(cached("agy", "latest"), "new");

  // When existing tools hit cache (wrote === 0) and a newly released tool fails, batch must reject.
  await assert.rejects(
    generateBatch(
      { out },
      (tool) => (tool === "codex" ? source(tool, "1.2.4") : source(tool, "1.2.3")),
      () => {
        throw Error("HTTP 503 from https://example.com");
      },
    ),
    /Wrote: 0.*Cached: 4/,
  );
  assert.equal(cached("agy", "latest"), "new");
});
