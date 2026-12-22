import { expect, test, vi } from "vitest";
import { loadHistory, loadOrder, storageSet } from "./storage";
import type { ToolId } from "./tools";

test("loadOrder preserves saved order and appends newly introduced tools", () => {
  const store = new Map<string, string>([["order", "kimi,claude,unknown"]]);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
  const all: ToolId[] = ["codex", "claude", "agy", "opencode", "kimi"];
  expect(loadOrder(all)).toEqual(["kimi", "claude", "codex", "agy", "opencode"]);
});

test("loadHistory filters malformed entries without throwing", () => {
  const store = new Map<string, string>([
    [
      "history:opencode",
      JSON.stringify([
        { time: 1000, from: "2.6.5", target: "2.6.6", result: "更新成功", ok: true },
        { time: "bad", from: "1.0.0" },
        null,
      ]),
    ],
  ]);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
  const list = loadHistory("opencode");
  expect(list).toHaveLength(1);
  expect(list[0].ok).toBe(true);
});

test("storageSet evicts notes cache entries on quota error and retries", () => {
  const store = new Map<string, string>([["notes:old", "x".repeat(100)]]);
  let quotaFull = true;
  vi.stubGlobal("localStorage", {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    removeItem: (k: string) => {
      store.delete(k);
      quotaFull = false;
    },
    setItem: (k: string, v: string) => {
      if (quotaFull) throw new Error("QuotaExceededError");
      store.set(k, v);
    },
  });
  expect(storageSet("proxy", "direct")).toBe(true);
  expect(store.get("proxy")).toBe("direct");
  expect(store.has("notes:old")).toBe(false);
});
