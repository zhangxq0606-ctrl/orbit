import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildReleaseUrl,
  extractJsonObject,
  normalizeDraft,
  pickLatestRelease,
  validateSummary,
} from "./generate-summaries.mjs";

test("pickLatestRelease skips drafts, prereleases, and unrelated tags", () => {
  const releases = [
    { tag_name: "kimi-code-desktop@9.9.9", body: "desktop", draft: false, prerelease: false },
    { tag_name: "@moonshot-ai/kimi-code@2.11.0-beta.1", body: "beta", draft: false, prerelease: true },
    { tag_name: "@moonshot-ai/kimi-code@2.10.2", body: "  ", draft: false, prerelease: false },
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

test("extractJsonObject parses fenced JSON output", () => {
  const parsed = extractJsonObject('```json\n{"tldr":"ok","changes":[]}\n```');
  assert.equal(parsed.tldr, "ok");
});

test("normalizeDraft filters unknown kinds and enforces bounds", () => {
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
  assert.equal(validateSummary({ ...summary, sourceUrl: "https://evil.example" }, "opencode", "2.6.6"), false);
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
