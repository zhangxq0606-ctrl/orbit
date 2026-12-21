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

test("live stream updates heartbeat and abort invokes cancel_update", async () => {
  let resolveUpdate!: (v: { version: string; path: string }) => void;
  let capturedProgress: { onmessage?: (e: string) => void } | undefined;
  let cancelCalled = false;

  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "cancel_update") {
      cancelCalled = true;
      return true;
    }
    const { tool, progress } = (args || {}) as {
      tool: string;
      progress?: { onmessage?: (e: string) => void };
    };
    if (cmd === "local") return { version: "2.0.0", path: tool };
    if (cmd === "release") return { version: "2.1.0", checked: 123 };
    if (cmd === "update") {
      capturedProgress = progress;
      return await new Promise((resolve) => {
        resolveUpdate = resolve;
      });
    }
    return false;
  });

  const lib = createLibrary();
  await lib.start();
  const job = lib.enqueue(["opencode"]);
  await Promise.resolve();
  capturedProgress?.onmessage?.("updating");
  capturedProgress?.onmessage?.("live:reify:@opencode/cli");
  expect(lib.snapshot().opencode.live).toBe("reify:@opencode/cli");

  capturedProgress?.onmessage?.("live:API_KEY = FAKE1");
  capturedProgress?.onmessage?.('diag:{"password": "FAKE2"}');
  capturedProgress?.onmessage?.("info:https://example.invalid/?q=FAKE3");
  expect(lib.snapshot().opencode.live).toBe("[已隐藏]");
  expect(lib.snapshot().opencode.log?.join("\n")).not.toContain("FAKE");

  await lib.abort("opencode");
  expect(cancelCalled).toBe(true);
  expect(lib.snapshot().opencode.cancelling).toBe(true);

  resolveUpdate({ version: "2.1.0", path: "opencode" });
  await job;
  expect(lib.snapshot().opencode.live).toBeUndefined();
  expect(lib.snapshot().opencode.cancelling).toBe(false);
});

test("failed cancellation is retryable, late replies cannot change the next task", async () => {
  const ids: string[] = [];
  let finish!: () => void;
  let acknowledge!: (accepted: boolean) => void;
  let emit!: (event: string) => void;
  let attempt = 0;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    const { tool, taskId, progress } = args as {
      tool: string; taskId: string; progress: { onmessage: (event: string) => void };
    };
    if (cmd === "local") return { version: "2.0.0", path: tool };
    if (cmd === "release") return { version: "2.1.0", checked: 123 };
    if (cmd === "cancel_update") {
      expect(taskId).toBe(ids[0]);
      attempt++;
      if (attempt === 1) return false;
      if (attempt === 2) throw Error("unavailable");
      if (attempt === 3) return true;
      return new Promise<boolean>((resolve) => { acknowledge = resolve; });
    }
    if (cmd === "update") {
      ids.push(taskId);
      emit = progress.onmessage;
      return new Promise((resolve) => {
        finish = () => resolve({ version: "2.1.0", path: tool });
      });
    }
    return false;
  });
  const lib = createLibrary();
  await lib.start();
  const drain = lib.enqueue(["opencode", "claude"]);
  for (let i = 0; i < 2; i++) {
    await lib.abort("opencode");
    expect(lib.snapshot().opencode.cancelling).toBe(false);
    expect(lib.snapshot().opencode.cancelError).toMatch(/重试/);
  }
  await lib.abort("opencode");
  emit("cancel_failed");
  expect(lib.snapshot().opencode.cancelling).toBe(false);
  const late = lib.abort("opencode");
  emit("verifying");
  await lib.abort("opencode");
  expect(attempt).toBe(4);
  finish();
  await vi.waitFor(() => expect(ids.length).toBe(2));
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).not.toBe(ids[0]);
  acknowledge(false);
  await late;
  expect(lib.snapshot().opencode.cancelError).toBeUndefined();
  expect(lib.snapshot().claude.cancelling).toBe(false);
  finish();
  await drain;
});

test("pending marker survives an unavailable installation until a verified rescan", async () => {
  const store = new Map([["pending:opencode", "2.0.0>2.1.0"]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  let missing = true;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    const { tool } = args as { tool: string };
    if (cmd === "local" && missing && tool === "opencode") throw Error("missing");
    return { version: "2.1.0", path: tool, checked: 123 };
  });
  const lib = createLibrary();
  await lib.start();
  expect(store.get("pending:opencode")).toBe("2.0.0>2.1.0");
  expect(lib.snapshot().opencode.interrupted).toContain("无法确认");
  missing = false;
  lib.check(["opencode"]);
  await vi.waitFor(() => expect(store.get("pending:opencode")).toBe(""));
  expect(lib.snapshot().opencode.history?.[0].result).toContain("已核对目标版本");
});

test("missing cancellation reply or missing exit event restores retry", async () => {
  vi.useFakeTimers();
  try {
    let finish!: () => void;
    let reply = false;
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      const { tool } = args as { tool: string };
      if (cmd === "local") return { version: "2.0.0", path: tool };
      if (cmd === "release") return { version: "2.1.0", checked: 123 };
      if (cmd === "cancel_update") return reply || new Promise(() => {});
      if (cmd === "update") return new Promise((resolve) => {
        finish = () => resolve({ version: "2.1.0", path: tool });
      });
      return false;
    });
    const lib = createLibrary();
    await lib.start();
    const update = lib.enqueue(["opencode"]);
    const abort = lib.abort("opencode");
    await vi.advanceTimersByTimeAsync(5001);
    await abort;
    expect(lib.snapshot().opencode.cancelling).toBe(false);
    reply = true;
    await lib.abort("opencode");
    expect(lib.snapshot().opencode.cancelling).toBe(true);
    await vi.advanceTimersByTimeAsync(8001);
    expect(lib.snapshot().opencode.cancelError).toMatch(/重试/);
    finish();
    await update;
    expect(lib.snapshot().opencode.cancelError).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

test("only tools depending on a disconnected proxy wait, direct routes continue", async () => {
  const base = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "proxy_down") return (args as { tool: string }).tool === "agy" && disconnected;
    return base(cmd, args);
  });
  const lib = createLibrary();
  await lib.start();
  disconnected = true;
  await lib.enqueue(["claude", "agy", "opencode"]);
  expect(calls).toEqual(["claude", "opencode"]);
  expect(lib.snapshot().agy.paused).toBe(true);
  expect(lib.snapshot().opencode.done).toBe(true);
  disconnected = false;
  await lib.resume();
  expect(calls).toEqual(["claude", "opencode", "agy"]);
});

test("probe error alone does not block the next update", async () => {
  const base = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "proxy_down") throw Error("probe unavailable");
    return base(cmd, args);
  });
  const lib = createLibrary();
  await lib.start();
  await lib.enqueue(["claude", "opencode"]);
  expect(lib.snapshot().opencode.done).toBe(true);
});
