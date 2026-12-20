import { expect, test, vi, beforeEach } from "vitest";
import { available, batchable, createLibrary, ids, status } from "./library";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ Channel: class {}, invoke: vi.fn() }));
let disconnected = false;
const calls: string[] = [];
beforeEach(() => {
  disconnected = false;
  calls.length = 0;
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    const { tool } = args as { tool: string };
    if (cmd === "local")
      return { version: tool === "kimi" ? "0.42.0" : "2.0.0", path: tool };
    if (cmd === "release") return { version: "2.1.0", checked: 123 };
    if (cmd === "proxy_down") return disconnected;
    calls.push(tool);
    if (tool === "claude") throw Error("test failure");
    return { version: "2.1.0", path: tool };
  });
});
test("batch isolates failures and excludes major upgrades, Codex and skipped versions", async () => {
  const lib = createLibrary();
  await lib.start();
  lib.skip("agy");
  await lib.enqueue(ids);
  expect(calls).toEqual(["claude", "opencode"]);
  expect(lib.snapshot().opencode.done).toBe(true);
  expect(lib.snapshot().claude.failure).toMatch(/test failure/);
  expect(batchable(lib.snapshot().claude)).toBe(false);
});
test("remove waiting job and reject duplicate submissions", async () => {
  const lib = createLibrary();
  await lib.start();
  const drain = lib.enqueue(["agy", "opencode", "opencode"]);
  expect(lib.snapshot().opencode.phase).toBe("queued");
  lib.cancel("opencode");
  await drain;
  expect(calls).toEqual(["agy"]);
  expect(lib.snapshot().opencode.phase).toBe("");
});
test("single confirmation required for major migration", async () => {
  const lib = createLibrary();
  await lib.start();
  await lib.enqueue(["kimi"]);
  expect(calls).toEqual([]);
  await lib.enqueue(["kimi"], true);
  expect(calls).toEqual(["kimi"]);
});

test("confirmed local proxy outage holds the remaining queue", async () => {
  const lib = createLibrary();
  await lib.start();
  disconnected = true;
  await lib.enqueue(["claude", "opencode"]);
  expect(calls).toEqual(["claude"]);
  expect(lib.snapshot().opencode.paused).toBe(true);
  await expect(lib.resume()).rejects.toThrow(/代理/);
  disconnected = false;
  await lib.resume();
  expect(calls).toEqual(["claude", "opencode"]);
});

test("entry conflict keeps local version readable but blocks updates", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    const { tool } = args as { tool: string };
    if (cmd === "local")
      return {
        version: "2.0.0",
        path: "C:\\npm\\opencode.exe",
        conflict: tool === "opencode" ? "C:\\other\\opencode.cmd" : undefined,
      };
    if (cmd === "release") return { version: "2.1.0", checked: 123 };
    if (cmd === "proxy_down") return false;
    calls.push(tool);
    return { version: "2.1.0", path: tool };
  });
  const lib = createLibrary();
  await lib.start();
  const opencode = lib.snapshot().opencode;
  expect(opencode.local?.version).toBe("2.0.0");
  expect(status(opencode)).toBe("存在入口冲突");
  expect(available(opencode)).toBe(false);
  expect(batchable(opencode)).toBe(false);
  await lib.enqueue(["opencode"], true);
  expect(calls).toEqual([]);
});

test("pending marker records interrupted update on restart and clears marker", async () => {
  const store = new Map<string, string>([["pending:opencode", "2.0.0>2.1.0"]]);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
  const lib = createLibrary();
  await lib.start();
  const opencode = lib.snapshot().opencode;
  expect(opencode.interrupted).toMatch(/上次更新中断.*2\.0\.0/);
  expect(opencode.history?.[0]?.result).toMatch(/上次更新中断/);
  expect(store.get("pending:opencode")).toBe("");
});

test("failure clears running phase atomically in the same update", async () => {
  const lib = createLibrary();
  await lib.start();
  const seen: Array<{ failure?: string; phase: string; started?: number }> = [];
  const off = lib.subscribe(() => {
    const c = lib.snapshot().claude;
    seen.push({ failure: c.failure, phase: c.phase, started: c.started });
  });
  await lib.enqueue(["claude"]);
  off();
  const firstFailure = seen.find((s) => s.failure);
  expect(firstFailure).toBeDefined();
  expect(firstFailure?.phase).toBe("");
  expect(firstFailure?.started).toBeUndefined();
});
