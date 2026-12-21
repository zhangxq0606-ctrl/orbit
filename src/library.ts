import { Channel, invoke } from "@tauri-apps/api/core";
import { canUpdate, compare } from "./version";

// Also guard bridge errors and informational events before display or copying.
function safeLog(message: string) {
  const sensitive = /passw(?:or)?d|token|secret|api[\s_-]*key|authorization|bearer|basic\s|cookie|credential|private[\s_-]*key|:\/\/\S*[@?#]|sk-|gh[pous]_|github_pat_|npm_/i;
  return sensitive.test(message) ? "[已隐藏]" : message;
}

export const catalog = {
  codex: ["Codex", "原生安装"],
  claude: ["Claude Code", "原生安装"],
  agy: ["Antigravity", "原生安装"],
  opencode: ["OpenCode", "npm · 用户级"],
  kimi: ["Kimi Code", "npm · 用户级"],
};
export type Id = keyof typeof catalog;
export const ids = Object.keys(catalog) as Id[];
type Local = {
  version: string;
  path: string;
  channel?: "npm" | "homebrew" | "winget" | "native";
  conflict?: string;
};
type Release = { version: string; checked: number };
export type HistoryEntry = {
  time: number;
  from: string;
  target: string;
  result: string;
};
export type NetTelemetry = {
  bytes: number;
  bps: number;
  history: number[];
  idleSince?: number;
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
};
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
  if (r.phase)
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
function history(id: Id): HistoryEntry[] {
  try {
    const saved = JSON.parse(localStorage.getItem("history:" + id) || "[]");
    return Array.isArray(saved) ? saved.slice(0, 12) : [];
  } catch {
    return [];
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    console.warn("无法保存本地记录", key);
  }
}
export function createLibrary() {
  const rows = Object.fromEntries(
    ids.map((id) => [
      id,
      {
        id,
        history: history(id),
        skip: localStorage.getItem("skip:" + id) || "",
        fresh: false,
        phase: "checking",
      },
    ]),
  ) as Library;
  let snapshot = { ...rows },
    running = false;
  let proxy = localStorage.getItem("proxy") || "auto";
  if (!/^(auto|direct|http:\/\/127\.0\.0\.1:\d{1,5})$/.test(proxy))
    proxy = "auto";
  const queue: Id[] = [];
  let cancelWatch: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  function patch(id: Id, change: Partial<Item>) {
    rows[id] = { ...rows[id], ...change };
    snapshot = { ...rows };
    listeners.forEach((f) => f());
  }
  const pending = (id: Id) => "pending:" + id;
  function record(id: Id, from: string, target: string, result: string) {
    const list = [
      { time: Date.now(), from, target, result },
      ...(rows[id].history || []),
    ].slice(0, 12);
    patch(id, { history: list });
    save("history:" + id, JSON.stringify(list));
    save(pending(id), "");
  }
  async function scan(id: Id) {
    const tool = id;
    patch(id, {
      phase: "checking",
      issue: "",
      network: "",
      failure: "",
      fresh: false,
      done: false,
      log: [],
    });
    const local = invoke<Local>("local", { tool })
      .then((local) => patch(id, { local }))
      .catch((e) => patch(id, { local: undefined, issue: String(e) }));
    const remote = invoke<Release>("release", { tool, proxy, cached: false })
      .then((remote) => patch(id, { remote, fresh: true }))
      .catch((e) => patch(id, { network: String(e) }));
    await local;
    const marker = localStorage.getItem(pending(id));
    if (marker && /^\d+\.\d+\.\d+>\d+\.\d+\.\d+$/.test(marker)) {
      const [from, target] = marker.split(">");
      const now = rows[id].local;
      if (!now || now.conflict) {
        patch(id, { interrupted: "上次更新中断，暂时无法确认安装。请核对安装位置后重新检查。" });
      } else {
        const result = now.version === target
          ? "已核对目标版本 " + target
          : "上次更新中断，现为 " + now.version;
        patch(id, { interrupted: result });
        record(id, from, target, result);
      }
    }
    await remote;
    patch(id, { phase: "" });
  }
  async function start() {
    await Promise.all(
      ids.map(async (tool) => {
        invoke<Release>("release", { tool, proxy, cached: true })
          .then((remote) => {
            if (!rows[tool].remote) patch(tool, { remote });
          })
          .catch(() => {
            /* 缓存缺失时由实时查询接管 */
          });
        await scan(tool);
      }),
    );
  }
  async function checkQueueRoutes(resuming: boolean) {
    const route = proxy;
    const results = await Promise.all(queue.map(async (tool) => {
      try {
        return { tool, blocked: await invoke<boolean>("proxy_down", { proxy: route, tool }) };
      } catch {
        // An unavailable probe cannot confirm an outage or clear a known one.
        return { tool, blocked: resuming };
      }
    }));
    if (route !== proxy) return;
    for (const { tool, blocked } of results) {
      if (queue.includes(tool) && (blocked || resuming)) patch(tool, { paused: blocked });
    }
  }
  async function drain() {
    if (running) return;
    running = true;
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
        const log = (message: string) =>
          patch(tool, {
            feedback: Date.now(),
            log: [
              ...(rows[tool].log || []),
              new Date().toLocaleTimeString() + "  " + safeLog(message),
            ].slice(-40),
          });
        patch(tool, {
          phase: "preparing",
          taskId,
          cancelError: undefined,
          started: Date.now(),
          feedback: Date.now(),
          live: undefined,
          net: undefined,
          cancelling: false,
          log: [],
          done: false,
        });
        save(pending(tool), from + ">" + target);
        patch(tool, { interrupted: undefined });
        log("核对 " + from + " → " + target);
        progress.onmessage = (event) => {
          if (rows[tool].taskId !== taskId) return;
          if (event === "cancel_failed" || event === "verifying" || event === "stopped")
            clearTimeout(cancelWatch);
          if (event === "cancel_failed") {
            const message = "未能停止更新进程，可重试中止或等待命令结束。";
            patch(tool, { cancelling: false, cancelError: message });
            log(message);
            return;
          }
          if (event === "stopped") {
            log("更新进程已退出");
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
            if (!Number.isFinite(bytes) || !Number.isFinite(bps) || bytes <= 0) return;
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
            log(event.slice(5));
            return;
          }
          if (event.startsWith("diag:")) {
            log("命令输出（已脱敏）：\n" + event.slice(5));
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
            log(status(rows[tool]));
          }
        };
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
            phase: "",
            taskId: undefined,
            cancelError: undefined,
            started: undefined,
            live: undefined,
            net: undefined,
            cancelling: false,
          });
          log("已复核 " + local.version);
          record(tool, from, target, "更新成功");
        } catch (e) {
          patch(tool, {
            phase: "verifying", cancelling: false, cancelError: undefined,
            taskId: undefined, live: undefined, net: undefined, fresh: false,
          });
          const failure = safeLog(String(e));
          log(failure);
          let local: Local | undefined;
          let issue: string | undefined;
          try {
            local = await invoke<Local>("local", { tool });
          } catch (error) {
            issue = String(error);
          }
          patch(tool, { local, issue, failure, phase: "", started: undefined });
          if (local && !local.conflict) {
            log("已复核本机版本 " + local.version);
            record(tool, from, target, failure);
          } else {
            log("安装状态未确认，已保留待复核记录。请核对安装位置后重新检查。");
          }
          if (queue.length) await checkQueueRoutes(false);
        } finally {
          clearTimeout(cancelWatch);
          progress.onmessage = () => {};
          patch(tool, {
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
    } finally {
      running = false;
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
      localStorage.setItem("proxy", proxy);
      ids.forEach((id) => {
        if (rows[id].paused) return;
        patch(id, { remote: undefined });
        void scan(id);
      });
    },
    check(list: Id[]) {
      list.forEach((id) => {
        if (!rows[id].phase) void scan(id);
      });
    },
    skip(id: Id) {
      const r = rows[id];
      if (!available(r)) return;
      const skip = r.skip === r.remote!.version ? "" : r.remote!.version;
      localStorage.setItem("skip:" + id, skip);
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
      try {
        await checkQueueRoutes(true);
        if (queue.length && queue.every((id) => rows[id].paused))
          throw Error("代理仍未连接或无法确认，请检查网络设置");
      } finally {
        running = false;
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
      return drain();
    },
    cancel(id: Id) {
      const index = queue.indexOf(id);
      if (index >= 0) {
        queue.splice(index, 1);
        patch(id, { phase: "", paused: false });
      }
    },
    async abort(id: Id) {
      const r = rows[id];
      const taskId = r.taskId;
      if (!taskId || r.cancelling || r.phase === "verifying") return;
      patch(id, {
        cancelling: true,
        cancelError: undefined,
        log: [
          ...(r.log || []),
          new Date().toLocaleTimeString() + "  已请求中止，等待进程退出",
        ].slice(-40),
      });
      const failed = () => {
        const current = rows[id];
        if (current.taskId !== taskId || !current.cancelling || current.phase === "verifying") return;
        const message = "未确认中止，更新可能仍在运行。可重试中止或等待结束。";
        patch(id, {
          cancelling: false, cancelError: message,
          log: [...(current.log || []), new Date().toLocaleTimeString() + "  " + message].slice(-40),
        });
      };
      clearTimeout(cancelWatch);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const accepted = await Promise.race([
          invoke<boolean>("cancel_update", { taskId }),
          new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), 5000); }),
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
