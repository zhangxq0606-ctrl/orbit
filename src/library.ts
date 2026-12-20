import { Channel, invoke } from "@tauri-apps/api/core";
import { canUpdate, compare } from "./version";

export const catalog = {
  codex: ["Codex", "原生安装"],
  claude: ["Claude Code", "原生安装"],
  agy: ["Antigravity", "原生安装"],
  opencode: ["OpenCode", "npm · 用户级"],
  kimi: ["Kimi Code", "npm · 用户级"],
};
export type Id = keyof typeof catalog;
export const ids = Object.keys(catalog) as Id[];
type Local = { version: string; path: string; conflict?: string };
type Release = { version: string; checked: number };
export type HistoryEntry = {
  time: number;
  from: string;
  target: string;
  result: string;
};
export type Item = {
  history?: HistoryEntry[];
  interrupted?: string;
  paused?: boolean;
  feedback?: number;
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
      updating: catalog[r.id][1].startsWith("npm")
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
    await Promise.all([local, remote]);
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
        const marker = localStorage.getItem(pending(tool));
        if (marker) {
          const [from, target] = marker.split(">");
          if ([from, target].every((v) => /^\d+\.\d+\.\d+$/.test(v))) {
            const now = rows[tool].local?.version;
            const result =
              now === target
                ? "重新打开后已核对目标版本"
                : "上次更新中断，" + (now ? "现为 " + now : "未能确认本机版本");
            patch(tool, { interrupted: result });
            record(tool, from, target, result);
          }
        }
      }),
    );
  }
  async function drain() {
    if (running || queue.some((id) => rows[id].paused)) return;
    running = true;
    try {
      while (queue.length) {
        const tool = queue.shift()!;
        const r = rows[tool];
        const from = r.local!.version,
          target = r.remote!.version;
        const progress = new Channel<string>();
        const log = (message: string) =>
          patch(tool, {
            feedback: Date.now(),
            log: [
              ...(rows[tool].log || []),
              new Date().toLocaleTimeString() + "  " + message,
            ],
          });
        patch(tool, {
          phase: "preparing",
          started: Date.now(),
          log: [],
          done: false,
        });
        save(pending(tool), from + ">" + target);
        patch(tool, { interrupted: undefined });
        log("核对 " + from + " → " + target);
        progress.onmessage = (event) => {
          if (event.startsWith("diag:")) {
            log("命令输出（已脱敏）：\n" + event.slice(5));
            return;
          }
          if (event === "updating" || event === "verifying") {
            patch(tool, { phase: event });
            log(status(rows[tool]));
          }
        };
        try {
          const local = await invoke<Local>("update", {
            tool,
            from,
            target,
            progress,
            proxy,
          });
          patch(tool, { local, done: true, phase: "", started: undefined });
          log("已复核 " + local.version);
          record(tool, from, target, "更新成功");
        } catch (e) {
          patch(tool, {
            failure: String(e),
            fresh: false,
            phase: "",
            started: undefined,
          });
          record(tool, from, target, String(e));
          log(String(e));
          try {
            patch(tool, { local: await invoke<Local>("local", { tool }) });
          } catch (error) {
            patch(tool, { local: undefined, issue: String(error) });
          }
          if (
            queue.length &&
            (await invoke<boolean>("proxy_down", { proxy }).catch(
              () => false,
            )) === true
          ) {
            queue.forEach((id) => patch(id, { paused: true }));
            break;
          }
        } finally {
          progress.onmessage = () => {};
          patch(tool, { phase: "", started: undefined });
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
      if (await invoke<boolean>("proxy_down", { proxy }))
        throw Error("代理仍未连接，请检查网络设置");
      queue.forEach((id) => patch(id, { paused: false }));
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
  };
}
