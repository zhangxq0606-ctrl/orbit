import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  clearNotesCache,
  countNotesCache,
  extractScore,
  getCachedSummary,
  isFresh,
  isSummaryFresh,
  noteKey,
  observeNotes,
  requestScope,
  scoreLabel,
  scoreTier,
  summaryKey,
  summaryLifetime,
  unscoredSummaryLifetime,
  type Summary,
} from "./notesCache";

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  clearNotesCache(["kimi", "agy"]);
});
afterEach(() => vi.unstubAllGlobals());

test("clearing invalidates outstanding summary and original requests immediately", () => {
  const old = requestScope();
  const notify = vi.fn();
  const unsubscribe = observeNotes(notify);
  expect(old.save(summaryKey("kimi"), [{}])).toBe(true);
  expect(clearNotesCache(["kimi"])).toBe(true);
  expect(old.save(summaryKey("kimi"), [{}])).toBe(false);
  expect(old.save(noteKey("kimi"), [{}])).toBe(false);
  expect(countNotesCache(["kimi"])).toBe(0);
  expect(notify).toHaveBeenCalledTimes(2);
  unsubscribe();
  const next = requestScope();
  expect(next.save(noteKey("kimi"), [{}])).toBe(true);
  next.close();
  expect(next.save(noteKey("kimi"), [{}, {}])).toBe(false);
  expect(countNotesCache(["kimi"])).toBe(1);
});

test("same-version summary expires and legacy or future timestamps revalidate", () => {
  const now = Date.now();
  expect(isFresh(now)).toBe(true);
  expect(isFresh(now - summaryLifetime)).toBe(false);
  expect(isFresh()).toBe(false);
  expect(isFresh(now + summaryLifetime)).toBe(false);
});

test("extractScore, scoreTier, and unscored summary freshness behave consistently", () => {
  const base: Summary = {
    schema: 1,
    tool: "agy",
    version: "1.6.6",
    sourceUrl: "https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.6",
    sourcePublishedAt: "2026-12-30T05:03:22Z",
    tldr: "修复若干边界问题",
    changes: [{ kind: "fix", text: "**修复** 示例" }],
    riskNote: "",
    generatedAt: "2026-12-30T05:16:16Z",
    checkedAt: Date.now() - unscoredSummaryLifetime - 1000,
  };
  expect(extractScore(base)).toBeNull();
  expect(isSummaryFresh(base)).toBe(false);

  const scored: Summary = {
    ...base,
    updateScore: 2,
    scoreReason: "仅边界修复与交互微调",
  };
  expect(extractScore(scored)).toEqual({ score: 2, reason: "仅边界修复与交互微调" });
  expect(isSummaryFresh(scored)).toBe(true);
  expect(scoreTier(5)).toBe("high");
  expect(scoreTier(4)).toBe("high");
  expect(scoreTier(3)).toBe("mid");
  expect(scoreTier(2)).toBe("low");
  expect(scoreTier(1)).toBe("low");
  expect(scoreLabel(5)).toBe("必更");
  expect(scoreLabel(4)).toBe("值得更");
  expect(scoreLabel(3)).toBe("常规");
  expect(scoreLabel(2)).toBe("小补丁");
  expect(scoreLabel(1)).toBe("可略过");
  expect(scoreLabel(0)).toBe("");
  expect(extractScore({ ...base, updateScore: 6, scoreReason: "bad" })).toBeNull();

  const scope = requestScope();
  expect(scope.save(summaryKey("agy"), [scored])).toBe(true);
  expect(getCachedSummary("agy", "1.6.6")?.updateScore).toBe(2);
});

test("storage errors do not report a successful clear", () => {
  const before = requestScope();
  localStorage.removeItem = () => { throw Error("storage unavailable"); };
  expect(clearNotesCache(["kimi"])).toBe(false);
  expect(before.valid()).toBe(false);
});
