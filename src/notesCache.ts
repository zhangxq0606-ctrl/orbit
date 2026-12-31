import { invoke } from "@tauri-apps/api/core";
import type { Id } from "./library";

export type ChangeKind = "feat" | "fix" | "perf" | "breaking" | "change";
export type ChangeEntry = { kind: ChangeKind; text: string };
export type Summary = {
  checkedAt?: number;
  schema: number;
  tool: Id;
  version: string;
  sourceUrl: string;
  sourcePublishedAt: string;
  tldr: string;
  updateScore?: number;
  scoreReason?: string;
  changes: ChangeEntry[];
  riskNote: string;
  generatedAt: string;
};
export type UpdateScoreInfo = {
  score: 1 | 2 | 3 | 4 | 5;
  reason: string;
};
export type ScoreTier = "high" | "mid" | "low";

export const SCORE_LABELS = ["", "可略过", "小补丁", "常规", "值得更", "必更"] as const;

export function scoreLabel(score: number): string {
  return SCORE_LABELS[score] ?? "";
}

export const noteKey = (tool: Id) => "notes:" + tool;
export const summaryKey = (tool: Id) => "summaries:" + tool;
export const summaryLifetime = 2 * 60 * 60 * 1000;
export const unscoredSummaryLifetime = 10 * 60 * 1000;
export const retryDelay = 60 * 1000;

let generation = 0;
let revision = 0;
const listeners = new Set<() => void>();
const memorySummaries = new Map<Id, Summary[]>();
const sharedRetryAt = new Map<string, number>();
const sharedInflight = new Map<string, Promise<Summary | null>>();

function notifyAll() {
  revision++;
  listeners.forEach((notify) => notify());
}

export function observeNotes(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getNotesRevision() {
  return revision;
}

export function isFresh(checkedAt?: number) {
  const age = Date.now() - (checkedAt ?? 0);
  return !!checkedAt && age >= 0 && age < summaryLifetime;
}

export function extractScore(summary?: Summary | null): UpdateScoreInfo | null {
  const n = summary?.updateScore;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 5) {
    return null;
  }
  return {
    score: n as 1 | 2 | 3 | 4 | 5,
    reason: typeof summary?.scoreReason === "string" ? summary.scoreReason.trim() : "",
  };
}

export function scoreTier(score: number): ScoreTier {
  if (score >= 4) return "high";
  if (score === 3) return "mid";
  return "low";
}

export function isSummaryFresh(summary?: Summary | null) {
  if (!summary || !isFresh(summary.checkedAt)) return false;
  if (!extractScore(summary)) {
    const age = Date.now() - (summary.checkedAt ?? 0);
    return age >= 0 && age < unscoredSummaryLifetime;
  }
  return true;
}

function isValidSummaryRecord(s: unknown, tool: Id): s is Summary {
  if (!s || typeof s !== "object") return false;
  const r = s as Record<string, unknown>;
  return (
    r.schema === 1 &&
    r.tool === tool &&
    typeof r.tldr === "string" &&
    typeof r.version === "string" &&
    /^\d+\.\d+\.\d+$/.test(r.version) &&
    Array.isArray(r.changes)
  );
}

export function readSummaries(tool: Id): Summary[] {
  const cached = memorySummaries.get(tool);
  if (cached) return cached;
  try {
    const parsed = JSON.parse(localStorage.getItem(summaryKey(tool)) || "[]");
    const list = Array.isArray(parsed)
      ? parsed.filter((s) => isValidSummaryRecord(s, tool))
      : [];
    memorySummaries.set(tool, list);
    return list;
  } catch {
    return [];
  }
}

export function getCachedSummary(tool: Id, version?: string): Summary | undefined {
  if (!version) return undefined;
  return readSummaries(tool).find((s) => s.version === version);
}

export function clearSummaryRetry(tool: Id, version?: string, proxy?: string) {
  if (version && proxy !== undefined) {
    sharedRetryAt.delete(`${tool}:${version}:${proxy}`);
    return;
  }
  for (const key of sharedRetryAt.keys()) {
    if (key.startsWith(`${tool}:`)) sharedRetryAt.delete(key);
  }
}

// A clear invalidates outstanding requests immediately, before React renders.
export function requestScope() {
  const started = generation;
  let open = true;
  const valid = () => open && started === generation;
  return {
    valid,
    close: () => {
      open = false;
    },
    save(key: string, records: unknown[]) {
      if (!valid()) return false;
      try {
        localStorage.setItem(key, JSON.stringify(records));
      } catch {
        return false;
      }
      if (key.startsWith("summaries:")) {
        const tool = key.slice("summaries:".length) as Id;
        memorySummaries.set(
          tool,
          records.filter((s) => isValidSummaryRecord(s, tool)),
        );
      }
      notifyAll();
      return true;
    },
  };
}

export async function fetchSummaryRecord({
  tool,
  version,
  proxy,
  keepVersions = [],
  onSaveError,
}: {
  tool: Id;
  version: string;
  proxy: string;
  keepVersions?: (string | undefined)[];
  onSaveError?: () => void;
}): Promise<Summary | null> {
  const currentRows = readSummaries(tool);
  const cached = currentRows.find((s) => s.version === version);
  if (isSummaryFresh(cached)) return cached ?? null;

  const reqKey = `${tool}:${version}:${proxy}`;
  const existing = sharedInflight.get(reqKey);
  if (existing) return await existing;

  if ((sharedRetryAt.get(reqKey) ?? 0) > Date.now()) return cached ?? null;

  const keepSet = new Set([version, ...keepVersions.filter((v): v is string => Boolean(v))]);
  const owner = requestScope();
  const req = (async () => {
    try {
      const found = await invoke<Summary | null>("summary", { tool, version, proxy });
      if (found && found.version === version && found.tool === tool) {
        const updated: Summary = { ...found, checkedAt: Date.now() };
        if (owner.valid()) {
          const next = [
            updated,
            ...readSummaries(tool).filter((s) => s.version !== version && keepSet.has(s.version)),
          ];
          if (!owner.save(summaryKey(tool), next)) onSaveError?.();
        }
        return updated;
      }
    } catch {
      // Offline: retain the last good summary or fall back to official notes.
    }
    sharedRetryAt.set(reqKey, Date.now() + retryDelay);
    return cached ?? null;
  })();

  sharedInflight.set(reqKey, req);
  try {
    return await req;
  } finally {
    if (sharedInflight.get(reqKey) === req) sharedInflight.delete(reqKey);
  }
}

function keys(ids: readonly Id[]) {
  return ids.flatMap((id) => [noteKey(id), summaryKey(id)]);
}

export function clearNotesCache(ids: readonly Id[]) {
  generation++;
  memorySummaries.clear();
  sharedRetryAt.clear();
  let success = true;
  for (const key of keys(ids)) {
    try {
      localStorage.removeItem(key);
    } catch {
      success = false;
    }
  }
  notifyAll();
  return success;
}

export function countNotesCache(ids: readonly Id[]) {
  let count = 0;
  for (const key of keys(ids)) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      count += Array.isArray(parsed) ? parsed.length : 1;
    } catch {
      // A malformed entry should still be removable from Settings.
      count++;
    }
  }
  return count;
}
