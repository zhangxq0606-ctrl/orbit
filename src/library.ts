import { Channel, invoke } from "@tauri-apps/api/core";
import { loadHistory, storageGet, storageSet, type HistoryEntry } from "./storage";
import { TOOL_IDS, TOOL_MAP, type ToolId } from "./tools";
import { canUpdate, compare } from "./version";

export type { HistoryEntry };

// Also guard bridge errors and informational events before display or copying.
function safeLog(message: string) {
  const sensitive =
    /passw(?:or)?d|secret|api[\s_-]*key|authorization|bearer|basic\s|cookie|credential|private[\s_-]*key|:\/\/\S*[@?#]|sk-|gh[pous]_|github_pat_|npm_|AIza|AKIA|token\s*[:=]/i;
  return sensitive.test(message) ? "[已隐藏]" : message;
}

function formatClock24(ts = Date.now()) {
  try {
    return new Date(ts).toLocaleTimeString("zh-CN", {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    const d = new Date(ts);
    return [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
  }
}

export const catalog: Record<ToolId, [string, string]> = Object.fromEntries(
  TOOL_IDS.map((id) => [id, [TOOL_MAP[id].name, TOOL_MAP[id].defaultChannel]]),
) as Record<ToolId, [string, string]>;

export type Id = ToolId;
export const ids: Id[] = [...TOOL_IDS];

export type Local = {
  version: string;
  path: string;
  channel?: "npm" | "homebrew" | "winget" | "native";
  conflict?: string;
};
export type EntryInfo = {
  path: string;
  source: string;
  sourceLabel: string;
  supported: boolean;
  active: boolean;
  pathFirst: boolean;
  rank: number;
  version?: string;
  target?: string;
};
export type NetworkProbe = {
  id: string;
  label: string;
  ok: boolean;
  ms?: number;
  detail?: string;
};
export type NetworkDiagnose = {
  ok: boolean;
  route: string;
  routeEndpoint?: string;
  envProxy?: string;
  systemProxy?: string;
  hint?: string;
  totalMs: number;
  probes: NetworkProbe[];
};
export type Release = { version: string; checked: number };
export type NetTelemetry = {
  bytes: number;
  bps: number;
  history: number[];
  idleSince?: number;
};
export type LogEntry = {
  time: string;
  kind: "step" | "raw";
  text: string;
};
export type InstallPlan = {
  supported: boolean;
  channel: "npm" | "winget" | "homebrew" | "manual";
  pinVersion: boolean;
  label: string;
  targetDir: string;
  reason?: string;
};
export type AppUpdate = {
  current: string;
  latest: string;
  url: string;
};
export type Item = {
  history?: HistoryEntry[];
  interrupted?: string;
  paused?: boolean;
  feedback?: number;
  live?: string;
  net?: NetTelemetry;
  cancelling?: boolean;
  taskId?: string;
  cancelError?: string;
  op?: "update" | "install" | "uninstall";
  lastOp?: "update" | "install";
  id: Id;
  local?: Local;
  remote?: Release;
  fresh: boolean;
  skip: string;
  issue?: string;
  network?: string;
  failure?: string;
  phase: "" | "checking" | "queued" | "preparing" | "updating" | "verifying";
  started?: number;
  done?: boolean;
  log?: string[];
  logEntries?: LogEntry[];
};

export function formatLogForCopy(entries?: LogEntry[], fallback?: string[]): string {
  if (entries?.length) {
    return entries
      .map((e) =>
        e.kind === "raw"
          ? `${e.time}  命令输出（已脱敏）：\n${e.text}`
          : `${e.time}  ${e.text}`,
      )
      .join("\n");
  }
  return (fallback || []).join("\n");
}

export function hasConflictIssue(r: Item): boolean {
  return Boolean(
    r.local?.conflict ||
      (r.issue && (r.issue.startsWith("发现") || r.issue.includes("其他入口"))),
  );
}

export function isOnOrbit(r: Item): boolean {
  return Boolean(
    r.local ||
      r.op ||
      (r.phase && r.phase !== "checking") ||
      r.failure ||
      r.interrupted ||
      hasConflictIssue(r),
  );
}
export function available(r: Item) {
  return (
    !r.phase &&
    !r.local?.conflict &&
    canUpdate(r.local?.version || "", r.remote?.version || "", r.fresh)
  );
}
export function installChannel(id: Id, local?: Item["local"]) {
  if (local?.channel === "npm") return "npm · 用户级";
  if (local?.channel === "homebrew") return "Homebrew";
  if (local?.channel === "winget") return "WinGet";
  if (local?.channel === "native") return "原生安装";
  return catalog[id][1];
}
export function caution(r: Item) {
  if (r.id === "codex")
    return "官方更新可能重启后台服务，中断正在运行的任务。请先保存工作。";
  if (
    r.local &&
    r.remote &&
    r.local.version.split(".")[0] !== r.remote.version.split(".")[0]
  )
    return "此更新跨越主版本，请先确认配置与扩展兼容性。";
  return "";
}
export function batchable(r: Item) {
  return available(r) && !caution(r) && r.skip !== r.remote?.version;
}
export function status(r: Item) {
  if (r.paused) return "等待网络";
  if (r.phase) {
    if (r.op === "install") {
      return {
        checking: "正在检查",
        queued: "排队中",
        preparing: "正在准备安装",
        updating: "正在安装",
        verifying: "正在复核安装",
      }[r.phase];
    }
    if (r.op === "uninstall") {
      return {
        checking: "正在检查",
        queued: "排队中",
        preparing: "正在核对安装",
        updating: "正在卸载程序本体",
        verifying: "正在复核卸载结果",
      }[r.phase];
    }
    return {
      checking: "正在检查",
      queued: "排队中",
      preparing: "正在核对安装",
      updating:
        r.local?.channel === "npm"
          ? "正在运行 npm 更新"
          : r.local?.channel === "homebrew"
            ? "正在运行 Homebrew 更新"
            : r.local?.channel === "winget"
              ? "正在运行 WinGet 更新"
              : catalog[r.id][1].startsWith("npm")
                ? "正在运行 npm 更新"
                : "正在执行官方更新",
      verifying: "正在复核版本",
    }[r.phase];
  }
  if (r.failure)
    return !r.local
      ? "无法复核"
      : r.local.version === r.remote?.version
        ? "版本已变，请核实"
        : "更新未完成";
  if (r.local?.conflict) return "存在入口冲突";
  if (r.issue) return "未识别安装";
  if (r.network || !r.fresh) return "检查未完成";
  if (available(r))
    return r.skip === r.remote?.version ? "已跳过此版" : "有更新";
  return compare(r.local!.version, r.remote!.version) > 0
    ? "本机版本较新"
    : "已是最新";
}
export type Library = Record<Id, Item>;

export function createLibrary() {
  const rows = Object.fromEntries(
    ids.map((id) => [
      id,
      {
        id,
        history: loadHistory(id),
        skip: storageGet("skip:" + id) || "",
        fresh: false,
        phase: "checking",
      },
    ]),
  ) as Library;
  let snapshot = { ...rows },
    running = false;
  let proxy = storageGet("proxy") || "auto";
  if (!/^(auto|direct|http:\/\/127\.0\.0\.1:\d{1,5})$/.test(proxy))
    proxy = "auto";
  const queue: Id[] = [];
  const scanGen: Record<Id, number> = Object.fromEntries(
    ids.map((id) => [id, 0]),
  ) as Record<Id, number>;
  let cancelWatch: ReturnType<typeof setTimeout> | undefined;
  let lastQueueBusy = false;
  const listeners = new Set<() => void>();

  function syncQueueBusy() {
    const busyNow = running || queue.length > 0;
    if (busyNow === lastQueueBusy) return;
    lastQueueBusy = busyNow;
    void Promise.resolve(invoke("set_queue_busy", { active: busyNow })).catch(() => {
      /* ignore in test mocks or shutdown */
    });
  }

  function patch(id: Id, change: Partial<Item>) {
    rows[id] = { ...rows[id], ...change };
    snapshot = { ...rows };
    listeners.forEach((f) => f());
  }

  function appendLog(id: Id, text: string, kind: "step" | "raw" = "step") {
    const time = formatClock24();
    const safe = safeLog(text);
    const entry: LogEntry = { time, kind, text: safe };
    const line =
      kind === "raw"
        ? `${time}  命令输出（已脱敏）：\n${safe}`
        : `${time}  ${safe}`;
    patch(id, {
      feedback: Date.now(),
      log: [...(rows[id].log || []), line].slice(-40),
      logEntries: [...(rows[id].logEntries || []), entry].slice(-40),
    });
  }

  const pending = (id: Id) => "pending:" + id;
  function record(
    id: Id,
    from: string,
    target: string,
    result: string,
    ok: boolean,
  ) {
    const list: HistoryEntry[] = [
      { time: Date.now(), from, target, result, ok },
      ...(rows[id].history || []),
    ].slice(0, 12);
    patch(id, { history: list });
    storageSet("history:" + id, JSON.stringify(list));
    storageSet(pending(id), "");
  }

  async function scan(id: Id, opts?: { remoteOnlyInstalled?: boolean }) {
    const tool = id;
    const gen = ++scanGen[id];
    const reqProxy = proxy;
    patch(id, {
      phase: "checking",
      issue: "",
      network: "",
      failure: "",
      fresh: false,
      done: false,
      log: [],
      logEntries: [],
    });
    const marker = storageGet(pending(id));
    const hasPending = Boolean(marker && /^\d+\.\d+\.\d+>\d+\.\d+\.\d+$/.test(marker));
    let detectedLocal = false;
    try {
      const local = await invoke<Local>("local", { tool });
      if (scanGen[id] !== gen) return;
      detectedLocal = true;
      patch(id, { local });
    } catch (e) {
      if (scanGen[id] !== gen) return;
      patch(id, { local: undefined, issue: String(e) });
    }
    if (hasPending) {
      const [from, target] = marker!.split(">");
      const now = rows[id].local;
      if (!now || now.conflict) {
        patch(id, {
          interrupted:
            "上次更新中断，暂时无法确认安装。请核对安装位置后重新检查。",
        });
      } else {
        const matched = now.version === target;
        const result = matched
          ? "已核对目标版本 " + target
          : "上次更新中断，现为 " + now.version;
        patch(id, { interrupted: result });
        record(id, from, target, result, matched);
      }
    }
    if (opts?.remoteOnlyInstalled && !detectedLocal && !hasPending) {
      if (scanGen[id] === gen) patch(id, { phase: "" });
      return;
    }
    try {
      const remote = await invoke<Release>("release", { tool, proxy: reqProxy, cached: false });
      if (scanGen[id] === gen) patch(id, { remote, fresh: true });
    } catch (e) {
      if (scanGen[id] === gen) patch(id, { network: String(e) });
    }
    if (scanGen[id] === gen) patch(id, { phase: "" });
  }

  async function probeRemoteOnly(id: Id) {
    if (rows[id].phase) return;
    const gen = ++scanGen[id];
    const reqProxy = proxy;
    patch(id, {
      phase: "checking",
      network: "",
    });
    try {
      const remote = await invoke<Release>("release", { tool: id, proxy: reqProxy, cached: false });
      if (scanGen[id] === gen) patch(id, { remote, fresh: true });
    } catch (e) {
      if (scanGen[id] === gen) patch(id, { network: String(e) });
    }
    if (scanGen[id] === gen) patch(id, { phase: "" });
  }

  async function start() {
    await Promise.all(
      ids.map(async (tool) => {
        const startGen = scanGen[tool];
        const reqProxy = proxy;
        invoke<Release>("release", { tool, proxy: reqProxy, cached: true })
          .then((remote) => {
            if (scanGen[tool] <= startGen + 1 && !rows[tool].remote && !rows[tool].fresh) {
              patch(tool, { remote });
            }
          })
          .catch(() => {
            /* 缓存缺失时由实时查询接管 */
          });
        await scan(tool, { remoteOnlyInstalled: true });
      }),
    );
  }

  async function checkQueueRoutes(resuming: boolean) {
    const route = proxy;
    const results = await Promise.all(
      queue.map(async (tool) => {
        try {
          return {
            tool,
            blocked: await invoke<boolean>("proxy_down", {
              proxy: route,
              tool,
            }),
          };
        } catch {
          // An unavailable probe cannot confirm an outage or clear a known one.
          return { tool, blocked: resuming };
        }
      }),
    );
    if (route !== proxy) return;
    for (const { tool, blocked } of results) {
      if (queue.includes(tool) && (blocked || resuming))
        patch(tool, { paused: blocked });
    }
  }

  async function drain() {
    if (running) return;
    running = true;
    syncQueueBusy();
    try {
      while (queue.length) {
        const index = queue.findIndex((id) => !rows[id].paused);
        if (index < 0) break;
        const [tool] = queue.splice(index, 1);
        const r = rows[tool];
        const from = r.local!.version,
          target = r.remote!.version;
        const taskId = crypto.getRandomValues(new Uint32Array(4)).join("-");
        const progress = new Channel<string>();
        patch(tool, {
          op: "update",
          phase: "preparing",
          taskId,
          cancelError: undefined,
          started: Date.now(),
          feedback: Date.now(),
          live: undefined,
          net: undefined,
          cancelling: false,
          log: [],
          logEntries: [],
          done: false,
        });
        storageSet(pending(tool), from + ">" + target);
        patch(tool, { interrupted: undefined });
        appendLog(tool, "核对 " + from + " → " + target);
        progress.onmessage = (event) => {
          if (rows[tool].taskId !== taskId) return;
          if (
            event === "cancel_failed" ||
            event === "verifying" ||
            event === "stopped"
          )
            clearTimeout(cancelWatch);
          if (event === "cancel_failed") {
            const message = "未能停止更新进程，可重试中止或等待命令结束。";
            patch(tool, { cancelling: false, cancelError: message });
            appendLog(tool, message);
            return;
          }
          if (event === "stopped") {
            appendLog(tool, "更新进程已退出");
            return;
          }
          if (event === "ping") {
            patch(tool, { feedback: Date.now() });
            return;
          }
          if (event.startsWith("net:")) {
            const [, rawBytes, rawBps] = event.split(":");
            const bytes = Number(rawBytes);
            const bps = Number(rawBps);
            if (!Number.isFinite(bytes) || !Number.isFinite(bps) || bytes <= 0)
              return;
            const prev = rows[tool].net;
            const history = [...(prev?.history || []), bps].slice(-32);
            const idleSince =
              bps > 0 ? undefined : prev?.idleSince ?? Date.now();
            patch(tool, {
              ...(bytes > (prev?.bytes ?? 0) ? { feedback: Date.now() } : {}),
              net: { bytes, bps, history, idleSince },
            });
            return;
          }
          if (event.startsWith("live:")) {
            const line = safeLog(event.slice(5));
            patch(tool, { feedback: Date.now(), live: line });
            return;
          }
          if (event.startsWith("info:")) {
            appendLog(tool, event.slice(5));
            return;
          }
          if (event.startsWith("diag:")) {
            appendLog(tool, event.slice(5), "raw");
            return;
          }
          if (event === "updating" || event === "verifying") {
            patch(tool, {
              phase: event,
              live: undefined,
              ...(event === "verifying" && {
                net: undefined,
                cancelling: false,
                cancelError: undefined,
              }),
            });
            appendLog(tool, status(rows[tool]));
          }
        };

        let shouldCheckRoutes = false;
        try {
          const local = await invoke<Local>("update", {
            taskId,
            tool,
            from,
            target,
            progress,
            proxy,
          });
          patch(tool, {
            local,
            done: true,
            lastOp: "update",
            op: undefined,
            phase: "",
            taskId: undefined,
            cancelError: undefined,
            started: undefined,
            live: undefined,
            net: undefined,
            cancelling: false,
          });
          appendLog(tool, "已复核 " + local.version);
          record(tool, from, target, "更新成功", true);
        } catch (e) {
          patch(tool, {
            phase: "verifying",
            cancelling: false,
            cancelError: undefined,
            taskId: undefined,
            live: undefined,
            net: undefined,
            fresh: false,
          });
          const failure = safeLog(String(e));
          appendLog(tool, failure);
          let local: Local | undefined;
          let issue: string | undefined;
          try {
            local = await invoke<Local>("local", { tool });
          } catch (error) {
            issue = String(error);
          }
          patch(tool, { local, issue, failure, phase: "", started: undefined });
          if (local && !local.conflict) {
            appendLog(tool, "已复核本机版本 " + local.version);
            record(tool, from, target, failure, false);
          } else {
            appendLog(
              tool,
              "安装状态未确认，已保留待复核记录。请核对安装位置后重新检查。",
            );
          }
          shouldCheckRoutes = queue.length > 0;
        } finally {
          clearTimeout(cancelWatch);
          progress.onmessage = () => {};
          // Only clear task state if this tool wasn't already re-entered by a new scan/task.
          if (rows[tool].taskId === taskId || rows[tool].phase === "verifying") {
            patch(tool, {
              op: undefined,
              phase: "",
              taskId: undefined,
              cancelError: undefined,
              started: undefined,
              live: undefined,
              net: undefined,
              cancelling: false,
            });
          }
        }
        // Check remaining queue routes AFTER current tool's finally cleanup so a user-triggered
        // re-check on the failed tool can never be wiped back to idle.
        if (shouldCheckRoutes && queue.length) {
          await checkQueueRoutes(false);
        }
      }
    } finally {
      running = false;
      syncQueueBusy();
    }
  }

  return {
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    snapshot: () => snapshot,
    start,
    proxy: () => proxy,
    setProxy(value: string) {
      if (running || ids.some((id) => rows[id].phase && !rows[id].paused))
        return;
      proxy = value;
      storageSet("proxy", proxy);
      ids.forEach((id) => {
        if (rows[id].paused) return;
        patch(id, { remote: undefined, fresh: false, network: "" });
        if (isOnOrbit(rows[id])) void scan(id);
      });
    },
    check(list: Id[]) {
      list.forEach((id) => {
        if (!rows[id].phase) void scan(id);
      });
    },
    ensureRemote(list: Id[]) {
      list.forEach((id) => {
        if (!rows[id].phase && !rows[id].fresh) void probeRemoteOnly(id);
      });
    },
    skip(id: Id) {
      const r = rows[id];
      if (!available(r)) return;
      const skip = r.skip === r.remote!.version ? "" : r.remote!.version;
      storageSet("skip:" + id, skip);
      patch(id, { skip });
    },
    async retry(id: Id) {
      const old = rows[id];
      if (
        old.phase ||
        !old.failure ||
        !old.local ||
        !old.remote ||
        caution(old)
      )
        return;
      await scan(id);
      if (
        rows[id].remote?.version === old.remote.version &&
        rows[id].local?.version === old.local.version &&
        batchable(rows[id])
      ) {
        await this.enqueue([id]);
      }
    },
    async resume() {
      if (!queue.length || running) return;
      running = true;
      syncQueueBusy();
      try {
        await checkQueueRoutes(true);
        if (queue.length && queue.every((id) => rows[id].paused))
          throw Error("代理仍未连接或无法确认，请检查网络设置");
      } finally {
        running = false;
        syncQueueBusy();
      }
      await drain();
    },
    enqueue(list: Id[], confirmed = false) {
      if (queue.some((id) => rows[id].paused)) return;
      for (const id of list) {
        const r = rows[id];
        if (
          !batchable(r) &&
          !(
            confirmed &&
            list.length === 1 &&
            available(r) &&
            r.skip !== r.remote!.version
          )
        )
          continue;
        queue.push(id);
        patch(id, { phase: "queued" });
      }
      syncQueueBusy();
      return drain();
    },
    cancel(id: Id) {
      const index = queue.indexOf(id);
      if (index >= 0) {
        queue.splice(index, 1);
        patch(id, { phase: "", paused: false });
        syncQueueBusy();
      }
    },
    async install(id: Id) {
      if (running || rows[id].phase || rows[id].local) return;
      running = true;
      syncQueueBusy();
      let handoffToRun = false;
      try {
        if (!rows[id].fresh || !rows[id].remote?.version) {
          await probeRemoteOnly(id);
        }
        const target = rows[id].remote?.version;
        if (!target || !rows[id].fresh || rows[id].local || rows[id].phase) return;
        handoffToRun = true;
        const taskId = crypto.getRandomValues(new Uint32Array(4)).join("-");
        const progress = new Channel<string>();
        patch(id, {
          op: "install",
          phase: "preparing",
          taskId,
          cancelError: undefined,
          started: Date.now(),
          feedback: Date.now(),
          live: undefined,
          net: undefined,
          cancelling: false,
          failure: undefined,
          log: [],
          logEntries: [],
          done: false,
        });
        appendLog(id, "准备安装 v" + target);
      progress.onmessage = (event) => {
        if (rows[id].taskId !== taskId) return;
        if (event === "cancel_failed" || event === "verifying" || event === "stopped")
          clearTimeout(cancelWatch);
        if (event === "cancel_failed") {
          const message = "未能停止安装进程，可重试中止或等待命令结束。";
          patch(id, { cancelling: false, cancelError: message });
          appendLog(id, message);
          return;
        }
        if (event === "stopped") {
          appendLog(id, "安装进程已退出");
          return;
        }
        if (event === "ping") {
          patch(id, { feedback: Date.now() });
          return;
        }
        if (event.startsWith("net:")) {
          const [, rawBytes, rawBps] = event.split(":");
          const bytes = Number(rawBytes);
          const bps = Number(rawBps);
          if (!Number.isFinite(bytes) || !Number.isFinite(bps) || bytes <= 0) return;
          const prev = rows[id].net;
          const history = [...(prev?.history || []), bps].slice(-32);
          const idleSince = bps > 0 ? undefined : prev?.idleSince ?? Date.now();
          patch(id, {
            ...(bytes > (prev?.bytes ?? 0) ? { feedback: Date.now() } : {}),
            net: { bytes, bps, history, idleSince },
          });
          return;
        }
        if (event.startsWith("live:")) {
          patch(id, { feedback: Date.now(), live: safeLog(event.slice(5)) });
          return;
        }
        if (event.startsWith("info:")) {
          appendLog(id, event.slice(5));
          return;
        }
        if (event.startsWith("diag:")) {
          appendLog(id, event.slice(5), "raw");
          return;
        }
        if (event === "updating" || event === "verifying") {
          patch(id, {
            phase: event,
            live: undefined,
            ...(event === "verifying" && {
              net: undefined,
              cancelling: false,
              cancelError: undefined,
            }),
          });
          appendLog(id, status(rows[id]));
        }
      };
      try {
        const local = await invoke<Local>("install_tool", {
          taskId,
          tool: id,
          target,
          progress,
          proxy,
        });
        patch(id, {
          local,
          issue: "",
          failure: "",
          done: true,
          lastOp: "install",
          op: undefined,
          phase: "",
          taskId: undefined,
          cancelError: undefined,
          started: undefined,
          live: undefined,
          net: undefined,
          cancelling: false,
        });
        appendLog(id, "已安装并复核 v" + local.version);
        record(id, "未安装", local.version, "安装成功", true);
      } catch (e) {
        patch(id, {
          phase: "verifying",
          cancelling: false,
          cancelError: undefined,
          taskId: undefined,
          live: undefined,
          net: undefined,
        });
        const failure = safeLog(String(e));
        appendLog(id, failure);
        let local: Local | undefined;
        let issue: string | undefined = rows[id].issue;
        try {
          local = await invoke<Local>("local", { tool: id });
          issue = "";
        } catch (err) {
          issue = String(err);
        }
        patch(id, { local, issue, failure, op: undefined, phase: "", started: undefined });
      } finally {
        clearTimeout(cancelWatch);
        progress.onmessage = () => {};
        if (rows[id].taskId === taskId) {
          patch(id, {
            op: undefined,
            phase: "",
            taskId: undefined,
            cancelError: undefined,
            started: undefined,
            live: undefined,
            net: undefined,
            cancelling: false,
          });
        }
        running = false;
        syncQueueBusy();
        if (queue.length) void drain();
      }
      } finally {
        if (!handoffToRun) {
          running = false;
          syncQueueBusy();
          if (queue.length) void drain();
        }
      }
    },
    async uninstall(id: Id) {
      if (running || rows[id].phase || !rows[id].local) return;
      const from = rows[id].local!.version;
      running = true;
      syncQueueBusy();
      const taskId = crypto.getRandomValues(new Uint32Array(4)).join("-");
      const progress = new Channel<string>();
      patch(id, {
        op: "uninstall",
        phase: "preparing",
        taskId,
        cancelError: undefined,
        started: Date.now(),
        feedback: Date.now(),
        live: undefined,
        net: undefined,
        cancelling: false,
        failure: undefined,
        log: [],
        logEntries: [],
        done: false,
      });
      appendLog(id, "准备卸载 v" + from + "（不触碰个人配置）");
      progress.onmessage = (event) => {
        if (rows[id].taskId !== taskId) return;
        if (event === "ping") {
          patch(id, { feedback: Date.now() });
          return;
        }
        if (event.startsWith("info:")) {
          appendLog(id, event.slice(5));
          return;
        }
        if (event.startsWith("diag:")) {
          appendLog(id, event.slice(5), "raw");
          return;
        }
        if (event === "updating" || event === "verifying") {
          patch(id, { phase: event });
          appendLog(id, status(rows[id]));
        }
      };
      try {
        await invoke("uninstall_tool", {
          taskId,
          tool: id,
          progress,
        });
        patch(id, {
          local: undefined,
          issue: "未检测到支持的安装",
          failure: "",
          done: false,
          lastOp: undefined,
          op: undefined,
          phase: "",
          taskId: undefined,
          started: undefined,
        });
        appendLog(id, "卸载完成，个人配置已保留");
        record(id, from, "已卸载", "已卸载（保留配置）", true);
      } catch (e) {
        patch(id, {
          phase: "verifying",
          cancelling: false,
          cancelError: undefined,
          taskId: undefined,
          live: undefined,
          net: undefined,
        });
        const failure = safeLog(String(e));
        appendLog(id, failure);
        let local: Local | undefined;
        let issue: string | undefined;
        try {
          local = await invoke<Local>("local", { tool: id });
        } catch (err) {
          issue = String(err);
        }
        patch(id, { local, issue, failure, op: undefined, phase: "", started: undefined });
      } finally {
        clearTimeout(cancelWatch);
        progress.onmessage = () => {};
        if (rows[id].taskId === taskId) {
          patch(id, {
            op: undefined,
            phase: "",
            taskId: undefined,
            cancelError: undefined,
            started: undefined,
            live: undefined,
            net: undefined,
            cancelling: false,
          });
        }
        running = false;
        syncQueueBusy();
        if (queue.length) void drain();
      }
    },
    async abort(id: Id) {
      const r = rows[id];
      const taskId = r.taskId;
      if (!taskId || r.cancelling || r.phase === "verifying") return;
      patch(id, {
        cancelling: true,
        cancelError: undefined,
      });
      appendLog(id, "已请求中止，等待进程退出");
      const failed = () => {
        const current = rows[id];
        if (
          current.taskId !== taskId ||
          !current.cancelling ||
          current.phase === "verifying"
        )
          return;
        const message = "未确认中止，更新可能仍在运行。可重试中止或等待结束。";
        patch(id, {
          cancelling: false,
          cancelError: message,
        });
        appendLog(id, message);
      };
      clearTimeout(cancelWatch);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const accepted = await Promise.race([
          invoke<boolean>("cancel_update", { taskId }),
          new Promise<false>((resolve) => {
            timer = setTimeout(() => resolve(false), 5000);
          }),
        ]);
        if (accepted !== true) failed();
        else if (rows[id].taskId === taskId && rows[id].cancelling)
          cancelWatch = setTimeout(failed, 8000);
      } catch {
        failed();
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
