import test from "node:test";
import assert from "node:assert/strict";
import { parseLatestFromAtom, parseLatestFromLocation, runCheck } from "./index.js";

test("parseLatestFromLocation validates host, repo, prefix, and stable semver", () => {
  assert.equal(
    parseLatestFromLocation(
      "https://github.com/openai/codex/releases/tag/rust-v0.180.0",
      "openai/codex",
      "rust-v",
    ),
    "0.180.0",
  );
  assert.equal(
    parseLatestFromLocation(
      "https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.3",
      "google-antigravity/antigravity-cli",
      "",
    ),
    "1.6.3",
  );
  assert.equal(
    parseLatestFromLocation(
      "https://github.com/openai/codex/releases/tag/rust-v0.181.0-alpha.8",
      "openai/codex",
      "rust-v",
    ),
    null,
  );
  assert.equal(
    parseLatestFromLocation(
      "https://evil.example/openai/codex/releases/tag/rust-v0.180.0",
      "openai/codex",
      "rust-v",
    ),
    null,
  );
});

test("parseLatestFromAtom ignores desktop tags, prereleases, and body prose links", () => {
  const xml = `
    <feed>
      <entry>
        <link rel="alternate" type="text/html" href="https://github.com/MoonshotAI/kimi-code/releases/tag/kimi-code-desktop%409.9.9"/>
      </entry>
      <entry>
        <link rel="alternate" type="text/html" href="https://github.com/MoonshotAI/kimi-code/releases/tag/%40moonshot-ai%2Fkimi-code%402.12.0-beta.1"/>
      </entry>
      <entry>
        <link rel="alternate" type="text/html" href="https://github.com/MoonshotAI/kimi-code/releases/tag/%40moonshot-ai%2Fkimi-code%402.10.2"/>
      </entry>
      <entry>
        <link rel="alternate" type="text/html" href="https://github.com/MoonshotAI/kimi-code/releases/tag/%40moonshot-ai%2Fkimi-code%402.11.0"/>
      </entry>
    </feed>
  `;
  assert.equal(parseLatestFromAtom(xml, "MoonshotAI/kimi-code", "@moonshot-ai/kimi-code@"), "2.11.0");
});

test("runCheck skips dispatch when all summaries exist and dispatches once when any is 404", async () => {
  let dispatched = 0;
  const makeFetch = (kimiExists) => async (url, init = {}) => {
    const s = String(url);
    if (s.includes("/releases/latest")) {
      const map = {
        "openai/codex": "rust-v0.180.0",
        "anthropics/claude-code": "v2.1.357",
        "anomalyco/opencode": "v2.6.7",
        "google-antigravity/antigravity-cli": "1.6.3",
        "earendil-works/pi": "v1.11.0",
        "github/copilot-cli": "v1.0.129",
        "google-gemini/gemini-cli": "v0.74.1",
        "MiniMax-AI/minimax-code": "v0.8.5",
        "QoderAI/changelog-CLI": "1.2.5",
        "openclaw/openclaw": "v2026.12.20",
        "NousResearch/hermes-agent": "v1.1.1",
      };
      for (const [repo, tag] of Object.entries(map)) {
        if (s.includes(repo)) {
          return new Response(null, { status: 302, headers: { location: `https://github.com/${repo}/releases/tag/${tag}` } });
        }
      }
    }
    if (s.includes("MoonshotAI/kimi-code/releases.atom")) {
      return new Response(
        '<link rel="alternate" href="https://github.com/MoonshotAI/kimi-code/releases/tag/@moonshot-ai/kimi-code@2.11.0"/>',
        { status: 200 },
      );
    }
    if (s.includes("QwenLM/qwen-code/releases.atom")) {
      return new Response(
        '<link rel="alternate" href="https://github.com/QwenLM/qwen-code/releases/tag/sdk-typescript-v0.1.61"/><link rel="alternate" href="https://github.com/QwenLM/qwen-code/releases/tag/v0.31.1"/>',
        { status: 200 },
      );
    }
    if (s.startsWith("https://orbit-data.captainxq.me/")) {
      if (!kimiExists && s.endsWith("/kimi/2.11.0.json")) return new Response(null, { status: 404 });
      return new Response(null, { status: 200 });
    }
    if (s.includes("/actions/workflows/generate-summaries.yml/runs")) {
      return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
    }
    if (s.includes("/dispatches") && init.method === "POST") {
      dispatched++;
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  };

  const env = { GITHUB_DISPATCH_TOKEN: "test-token" };
  const ok = await runCheck(env, makeFetch(true));
  assert.equal(ok.action, "noop");
  assert.equal(dispatched, 0);

  const triggered = await runCheck(env, makeFetch(false));
  assert.equal(triggered.action, "dispatched");
  assert.equal(triggered.missing.length, 1);
  assert.equal(triggered.missing[0].tool, "kimi");
  assert.equal(dispatched, 1);
});

test("runCheck avoids duplicate dispatch when workflow is already running", async () => {
  let dispatched = 0;
  const fakeFetch = async (url, init = {}) => {
    const s = String(url);
    if (s.includes("/releases/latest")) {
      return new Response(null, { status: 302, headers: { location: "https://github.com/openai/codex/releases/tag/rust-v0.180.0" } });
    }
    if (s.includes("releases.atom")) return new Response("", { status: 200 });
    if (s.startsWith("https://orbit-data.captainxq.me/")) return new Response(null, { status: 404 });
    if (s.includes("/runs")) {
      return new Response(JSON.stringify({ workflow_runs: [{ status: "in_progress" }] }), { status: 200 });
    }
    if (s.includes("/dispatches") && init.method === "POST") {
      dispatched++;
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  };
  const res = await runCheck({ GITHUB_DISPATCH_TOKEN: "test-token" }, fakeFetch);
  assert.equal(res.action, "already-running");
  assert.equal(dispatched, 0);
});

test("runCheck dispatches when raw note is 404, ignores transient 503, and defers when runs API fails", async () => {
  let dispatched = 0;
  const makeFetch = ({ rawStatus = 200, summaryStatus = 200, runsStatus = 200 }) => async (url, init = {}) => {
    const s = String(url);
    if (s.includes("/releases/latest")) {
      return new Response(null, { status: 302, headers: { location: "https://github.com/openai/codex/releases/tag/rust-v0.180.0" } });
    }
    if (s.includes("releases.atom")) return new Response("", { status: 200 });
    if (s.startsWith("https://orbit-data.captainxq.me/raw/")) return new Response(null, { status: rawStatus });
    if (s.startsWith("https://orbit-data.captainxq.me/")) return new Response(null, { status: summaryStatus });
    if (s.includes("/runs")) {
      return new Response(JSON.stringify({ workflow_runs: [] }), { status: runsStatus });
    }
    if (s.includes("/dispatches") && init.method === "POST") {
      dispatched++;
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  };

  const env = { GITHUB_DISPATCH_TOKEN: "test-token" };
  // Missing raw note alone triggers dispatch
  const missRaw = await runCheck(env, makeFetch({ rawStatus: 404 }));
  assert.equal(missRaw.action, "dispatched");
  assert.equal(dispatched, 1);

  // Transient CDN 503 does not falsely trigger dispatch
  const cdnErr = await runCheck(env, makeFetch({ summaryStatus: 503 }));
  assert.equal(cdnErr.action, "noop");
  assert.equal(dispatched, 1);

  // When workflow runs API fails, defer dispatch conservatively
  const runsErr = await runCheck(env, makeFetch({ summaryStatus: 404, runsStatus: 500 }));
  assert.equal(runsErr.action, "already-running");
  assert.equal(dispatched, 1);
});
