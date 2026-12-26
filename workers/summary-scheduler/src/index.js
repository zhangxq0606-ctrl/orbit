export const REPOS = [
  { tool: "codex", repo: "openai/codex", prefix: "rust-v", mode: "latest-redirect" },
  { tool: "claude", repo: "anthropics/claude-code", prefix: "v", mode: "latest-redirect" },
  { tool: "opencode", repo: "anomalyco/opencode", prefix: "v", mode: "latest-redirect" },
  { tool: "kimi", repo: "MoonshotAI/kimi-code", prefix: "@moonshot-ai/kimi-code@", mode: "atom" },
  { tool: "agy", repo: "google-antigravity/antigravity-cli", prefix: "", mode: "latest-redirect" },
  { tool: "pi", repo: "earendil-works/pi", prefix: "v", mode: "latest-redirect" },
  { tool: "copilot", repo: "github/copilot-cli", prefix: "v", mode: "latest-redirect" },
  { tool: "gemini", repo: "google-gemini/gemini-cli", prefix: "v", mode: "latest-redirect" },
  { tool: "qwen", repo: "QwenLM/qwen-code", prefix: "v", mode: "atom" },
  { tool: "minimax", repo: "MiniMax-AI/minimax-code", prefix: "v", mode: "latest-redirect" },
  { tool: "qoder", repo: "QoderAI/changelog-CLI", prefix: "", mode: "latest-redirect" },
  { tool: "openclaw", repo: "openclaw/openclaw", prefix: "v", mode: "latest-redirect" },
  { tool: "hermes", repo: "NousResearch/hermes-agent", prefix: "v", mode: "latest-redirect" },
];

const STABLE_RE = /^\d+\.\d+\.\d+$/;
const REQUEST_TIMEOUT_MS = 10_000;

function compareSemver(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function extractStableVersion(tag, prefix) {
  if (typeof tag !== "string" || !tag.startsWith(prefix)) return null;
  const ver = tag.slice(prefix.length);
  return STABLE_RE.test(ver) ? ver : null;
}

/**
 * Parses the release tag from a GitHub `/releases/latest` redirect Location header.
 */
export function parseLatestFromLocation(location, repo, prefix) {
  if (typeof location !== "string" || !location) return null;
  let parsed;
  try {
    parsed = new URL(location, "https://github.com");
  } catch {
    return null;
  }
  if (parsed.hostname !== "github.com") return null;
  const marker = `/${repo}/releases/tag/`;
  if (!parsed.pathname.startsWith(marker)) return null;
  let tag;
  try {
    tag = decodeURIComponent(parsed.pathname.slice(marker.length));
  } catch {
    return null;
  }
  return extractStableVersion(tag, prefix);
}

/**
 * Parses the highest stable matching CLI version from GitHub `releases.atom` entry links only.
 * Ignoring body HTML avoids false matches against embedded links or desktop companion releases.
 */
export function parseLatestFromAtom(xml, repo, prefix) {
  if (typeof xml !== "string" || !xml) return null;
  const escapedRepo = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const linkRe = new RegExp(
    `<link[^>]*href="https://github\\.com/${escapedRepo}/releases/tag/([^"]+)"`,
    "gi",
  );
  let best = null;
  for (const match of xml.matchAll(linkRe)) {
    let tag;
    try {
      tag = decodeURIComponent(match[1].replace(/&amp;/g, "&"));
    } catch {
      continue;
    }
    const ver = extractStableVersion(tag, prefix);
    if (ver && (!best || compareSemver(ver, best) > 0)) {
      best = ver;
    }
  }
  return best;
}

async function fetchLatestVersion(cfg, fetchImpl) {
  if (cfg.mode === "latest-redirect") {
    const res = await fetchImpl(`https://github.com/${cfg.repo}/releases/latest`, {
      method: "HEAD",
      redirect: "manual",
      headers: { "User-Agent": "orbit-summary-scheduler/1.0" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status < 300 || res.status >= 400) return null;
    return parseLatestFromLocation(res.headers.get("location"), cfg.repo, cfg.prefix);
  }
  const res = await fetchImpl(`https://github.com/${cfg.repo}/releases.atom`, {
    headers: { "User-Agent": "orbit-summary-scheduler/1.0" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const xml = await res.text();
  return parseLatestFromAtom(xml, cfg.repo, cfg.prefix);
}

/**
 * Checks each CLI's latest stable release against the published static summary endpoint.
 * Returns tools whose summary JSON is missing or unreachable.
 */
export async function findMissingSummaries({ summaryBaseUrl, fetchImpl = fetch, repos = REPOS }) {
  const base = summaryBaseUrl.replace(/\/+$/, "");
  const missing = [];
  const checked = [];

  await Promise.all(
    repos.map(async (cfg) => {
      try {
        const version = await fetchLatestVersion(cfg, fetchImpl);
        if (!version) {
          checked.push({ tool: cfg.tool, version: null, status: "source-skip" });
          return;
        }
        const [summaryRes, rawRes] = await Promise.all([
          fetchImpl(`${base}/${cfg.tool}/${version}.json`, {
            method: "HEAD",
            headers: { "User-Agent": "orbit-summary-scheduler/1.0" },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          }),
          fetchImpl(`${base}/raw/${cfg.tool}/${version}.json`, {
            method: "HEAD",
            headers: { "User-Agent": "orbit-summary-scheduler/1.0" },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          }),
        ]);
        if (summaryRes.ok && rawRes.ok) {
          checked.push({ tool: cfg.tool, version, status: "ok" });
        } else if (summaryRes.status === 404 || rawRes.status === 404) {
          const missKind = summaryRes.status === 404 ? "summary-404" : "raw-404";
          checked.push({ tool: cfg.tool, version, status: missKind });
          missing.push({
            tool: cfg.tool,
            version,
            status: summaryRes.status === 404 ? summaryRes.status : rawRes.status,
          });
        } else {
          // Treat transient 5xx / 429 from static CDN as non-missing to avoid redundant dispatches.
          const code = !summaryRes.ok ? summaryRes.status : rawRes.status;
          checked.push({ tool: cfg.tool, version, status: `transient-${code}` });
        }
      } catch {
        checked.push({ tool: cfg.tool, version: null, status: "probe-error" });
      }
    }),
  );

  return { checked, missing };
}

async function hasActiveWorkflowRun({ repo, workflowFile, token, fetchImpl }) {
  const res = await fetchImpl(
    `https://api.github.com/repos/${repo}/actions/workflows/${workflowFile}/runs?per_page=5`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "User-Agent": "orbit-summary-scheduler/1.0",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (!res.ok) return true;
  const data = await res.json();
  const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
  return runs.some((r) => r.status === "queued" || r.status === "in_progress");
}

export async function runCheck(env, fetchImpl = fetch) {
  const summaryBaseUrl = env.SUMMARY_BASE_URL || "https://orbit-data.captainxq.me";
  const repo = env.GITHUB_REPO || "zhangxq0606-ctrl/orbit";
  const workflowFile = env.WORKFLOW_FILE || "generate-summaries.yml";
  const ref = env.WORKFLOW_REF || "main";
  const token = env.GITHUB_DISPATCH_TOKEN || "";

  const { checked, missing } = await findMissingSummaries({ summaryBaseUrl, fetchImpl });
  if (missing.length === 0) {
    return { action: "noop", checked, missing };
  }
  if (!token) {
    return { action: "missing-token", checked, missing };
  }
  if (await hasActiveWorkflowRun({ repo, workflowFile, token, fetchImpl })) {
    return { action: "already-running", checked, missing };
  }

  const dispatchRes = await fetchImpl(
    `https://api.github.com/repos/${repo}/actions/workflows/${workflowFile}/dispatches`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "orbit-summary-scheduler/1.0",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ ref }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (!dispatchRes.ok) {
    throw new Error(`GitHub dispatch failed with HTTP ${dispatchRes.status}`);
  }
  return { action: "dispatched", checked, missing };
}

export default {
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      runCheck(env)
        .then((result) => console.log(JSON.stringify(result)))
        .catch((err) => console.error(err instanceof Error ? err.message : String(err))),
    );
  },
  async fetch() {
    // Public HTTP access is intentionally minimal; scheduling runs via Cron Trigger only.
    return new Response("orbit-summary-scheduler ok\n", {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  },
};
