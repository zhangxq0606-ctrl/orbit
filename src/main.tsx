import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { BlackHole } from "./BlackHole";
import { ContextPanel } from "./ContextPanel";
import { DiagDrawer } from "./components/DiagDrawer";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { InfoModal } from "./components/InfoModal";
import { AppUpdateModal } from "./components/AppUpdateModal";
import { PulseBox } from "./components/PulseBox";
import { Horizon, useSpaceMotion } from "./Horizon";
import {
  Logo,
  OrbitMark,
  RefreshIcon,
  SettingsIcon,
  SharedDefs,
  UpArrowIcon,
} from "./Icons";
import { useRailIndicator, useRefreshSpin } from "./interaction";
import {
  available,
  batchable,
  catalog,
  caution,
  createLibrary,
  formatLogForCopy,
  ids,
  installChannel,
  status,
  type AppUpdate,
  type Id,
  type InstallPlan,
  type Item,
} from "./library";
import { Notes } from "./Notes";
import { SettingsPage } from "./SettingsPage";
import { loadOrder, storageGet, storageSet } from "./storage";
import { CELESTIAL_PALETTES, TOOL_MAP } from "./tools";
import { updateScene } from "./updateOrbit";
import "./style.css";

const library = createLibrary();

const Page = React.memo(function Page({
  row: r,
  network,
  openInfo,
  paused,
  busy,
  cacheGen,
  initialScrollTop,
  onScrollState,
  initialNotesOpen,
  onNotesToggle,
}: {
  row: Item;
  network: () => void;
  openInfo: () => void;
  paused: boolean;
  busy: boolean;
  cacheGen: number;
  initialScrollTop: number;
  onScrollState: (id: Id, top: number) => void;
  initialNotesOpen: boolean;
  onNotesToggle: (id: Id, open: boolean) => void;
}) {
  const { id, local, remote, phase, fresh, started } = r;
  const a = local?.version;
  const b = remote?.version;

  const articleRef = useRef<HTMLElement | null>(null);
  const [confirm, setConfirm] = useState("");
  const [linkError, setLinkError] = useState("");
  const [copied, setCopied] = useState(false);
  const [installPlan, setInstallPlan] = useState<InstallPlan | null>(null);

  const missing = !a && Boolean(r.issue?.startsWith("未检测"));

  useEffect(() => {
    if (!missing) {
      setInstallPlan(null);
      return;
    }
    let alive = true;
    invoke<InstallPlan>("install_plan", { tool: id })
      .then((plan) => {
        if (alive) setInstallPlan(plan);
      })
      .catch(() => {
        if (alive) setInstallPlan(null);
      });
    return () => {
      alive = false;
    };
  }, [id, missing]);

  useEffect(() => {
    const el = articleRef.current;
    if (!el) return;
    el.scrollTop = initialScrollTop;
    onScrollState(id, initialScrollTop);
  }, [id, initialScrollTop, onScrollState]);

  /* 二次确认 6 秒无操作自动取消 */
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(""), 6000);
    return () => clearTimeout(t);
  }, [confirm]);

  const skipped = available(r) && r.skip === b;
  const warning = caution(r);
  const token = a + "-" + b + "-" + remote?.checked;
  const initialChecking = phase === "checking" && !a && !b;

  function action() {
    if (warning && confirm !== token) {
      setConfirm(token);
      return;
    }
    setConfirm("");
    void library.enqueue([id], true);
  }

  function link() {
    invoke("official_page", { tool: id }).catch((e) => setLinkError(String(e)));
  }

  async function copyLog() {
    const text = formatLogForCopy(r.logEntries, r.log);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setLinkError("无法写入剪贴板，请手动选中复制");
    }
  }

  const sameVersion = Boolean(a && b && a === b);
  const singleSynced = fresh && sameVersion;
  const singleStable =
    Boolean(a) &&
    ((sameVersion && (fresh || phase === "checking")) ||
      (!b && phase === "checking"));
  const showDual = !initialChecking && !missing && !singleStable && Boolean(b);
  const diagEntries = r.logEntries || [];
  const hasRawDiag = diagEntries.some((e) => e.kind === "raw" && e.text.trim());
  const isLocalGuardFailure =
    Boolean(r.failure) &&
    !hasRawDiag &&
    /正在运行|入口冲突|已取消|已中止/.test(r.failure || "");
  const canRetryUpdate = Boolean(r.failure && a && b && a !== b && !warning);
  const showNetworkAction =
    Boolean(r.network) ||
    /网络|代理|连接|超时|HTTP|DNS|SSL|TLS|不可达/i.test(r.failure || "");
  const showDiagDrawer =
    Boolean(r.failure || r.cancelError) &&
    diagEntries.length > 0 &&
    !isLocalGuardFailure;

  return (
    <article
      ref={articleRef}
      className="sheet-article"
      onScroll={(e) => {
        onScrollState(id, e.currentTarget.scrollTop);
      }}
    >
      <div className="sheet-inner">
        <div className="detail-head">
          <span className="hero-logo">
            <Logo id={id} />
          </span>
          <h1>{catalog[id][0]}</h1>
        </div>

        {linkError && <p className="status-line err">{linkError}</p>}

        <section className="ver-section">
          {initialChecking ? (
            <div className="ver-checking">
              <span className="geo dot-pulse" />
              <span>正在核对本机与官方来源…</span>
            </div>
          ) : missing ? (
            <>
              <div className="ver-pair">
                <div className="ver-col">
                  <span className="ver-lbl">可用版本</span>
                  <code className="ver-val hero">{fresh && b ? b : "—"}</code>
                </div>
              </div>
              <p className="missing-desc">
                {TOOL_MAP[id].desc}
                {installPlan?.supported ? (
                  <span className="install-meta"> · {installPlan.label}</span>
                ) : installPlan?.reason ? (
                  <span className="install-meta"> · {installPlan.reason}</span>
                ) : null}
              </p>
            </>
          ) : singleStable ? (
            <div className="ver-pair">
              <div className="ver-col">
                <span className="ver-lbl">当前版本</span>
                <code className="ver-val hero accent-text">{a}</code>
              </div>
              {singleSynced && <span className="ver-side-note">已是最新</span>}
            </div>
          ) : (
            <div className="ver-pair">
              <div className="ver-col">
                <span className="ver-lbl">当前版本</span>
                <code className={"ver-val " + (showDual && b ? "old" : "hero")}>
                  {a || "—"}
                </code>
              </div>
              {showDual && (
                <>
                  <div className="ver-arrow" aria-hidden="true">
                    <div className="fiber-arrow" />
                  </div>
                  <div className="ver-col">
                    <span className="ver-lbl">
                      {fresh || r.failure ? "最新版本" : b ? "上次查到" : "最新版本"}
                    </span>
                    <code
                      className={
                        "ver-val hero accent-text" +
                        (available(r) ? " with-bar" : "") +
                        (skipped ? " skipped" : "")
                      }
                    >
                      {b || "—"}
                    </code>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="action-bar" aria-live="polite">
            {started ? (
              <PulseBox
                row={r}
                onNetwork={network}
                onAbort={() => void library.abort(id)}
              />
            ) : available(r) && !skipped ? (
              <>
                <button
                  className={
                    confirm === token ? "btn-warn-outline" : "btn-primary hero"
                  }
                  disabled={paused}
                  onClick={action}
                >
                  {confirm === token ? "确认更新" : "更新至 " + b}
                </button>
                {confirm === token ? (
                  <button className="btn-ghost" onClick={() => setConfirm("")}>
                    取消
                  </button>
                ) : (
                  <button
                    className="btn-ghost"
                    onClick={() => library.skip(id)}
                  >
                    跳过此版本
                  </button>
                )}
              </>
            ) : missing ? (
              <>
                {installPlan?.supported && fresh && b && (
                  <button
                    className="btn-primary hero"
                    disabled={busy || paused}
                    onClick={() => void library.install(id)}
                  >
                    {installPlan.pinVersion
                      ? "一键安装 v" + b
                      : "安装渠道最新版"}
                  </button>
                )}
                <button className="btn-ghost" onClick={link}>
                  查看安装指引 ↗
                </button>
                {r.failure && (
                  <button
                    className="btn-ghost"
                    onClick={() => library.check([id])}
                  >
                    重新检查
                  </button>
                )}
              </>
            ) : (
              <>
                {!singleSynced &&
                  !initialChecking &&
                  !missing &&
                  !canRetryUpdate && (
                    <span className="state-text">{status(r)}</span>
                  )}
                {phase === "queued" && (
                  <button
                    className="btn-ghost"
                    onClick={() => library.cancel(id)}
                  >
                    移出队列
                  </button>
                )}
                {skipped && (
                  <button
                    className="btn-ghost"
                    onClick={() => library.skip(id)}
                  >
                    恢复提醒
                  </button>
                )}
                {(r.failure || r.network) && !phase && (
                  <>
                    {canRetryUpdate && (
                      <button
                        className="btn-primary hero"
                        onClick={() => library.retry(id)}
                      >
                        重试更新
                      </button>
                    )}
                    <button
                      className="btn-ghost"
                      onClick={() => library.check([id])}
                    >
                      重新检查
                    </button>
                    {showNetworkAction && (
                      <button className="btn-ghost" onClick={network}>
                        检查网络
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </div>

          {confirm === token && available(r) && (
            <p className="status-line warn">{warning}（6 秒后自动取消）</p>
          )}
          {r.interrupted && !started && (
            <p className="status-line">{r.interrupted}</p>
          )}
          {r.done && (
            <p className="status-line ok">
              {r.lastOp === "install"
                ? "✓ 已完成安装，版本复核通过"
                : "✓ 已完成更新，版本复核通过"}
            </p>
          )}
          {r.local?.conflict && !phase && (
            <p className="status-line warn">
              发现其他安装入口，已暂停自动更新。请保留单一入口后重新检查。
              <button className="inline-link" onClick={openInfo}>
                查看冲突入口
              </button>
            </p>
          )}
          {[r.failure, r.issue, r.network].filter(Boolean).map((m) => (
            <p className="status-line err" key={m}>
              {m}
            </p>
          ))}
          {showDiagDrawer && (
            <DiagDrawer
              entries={diagEntries}
              copied={copied}
              onCopy={() => void copyLog()}
            />
          )}
          {remote && !fresh && !phase && !r.failure && (
            <p className="stamp">
              上次成功查询{" "}
              {new Date(remote.checked * 1000).toLocaleString("zh-CN")}
            </p>
          )}
        </section>

        {(b || a) && (
          <Notes
            key={[id, b || a, library.proxy(), cacheGen].join(":")}
            fresh={fresh || Boolean(r.failure)}
            tool={id}
            version={(b || a)!}
            current={a}
            proxy={library.proxy()}
            cacheGen={cacheGen}
            initialOpen={initialNotesOpen}
            onToggleOpen={(open) => onNotesToggle(id, open)}
          />
        )}

        <ContextPanel tool={id} active={true} />

        {(local || !!r.history?.length) && (
          <div className="sheet-footnote">
            <button className="footnote-trigger" onClick={openInfo}>
              <span>{local ? installChannel(id, local) : "本机记录"}</span>
              <span className="sep">·</span>
              <span>
                {local && !local.conflict && local.channel && local.channel !== "native"
                  ? "路径、历史与卸载"
                  : "安装位置与历史"}
              </span>
            </button>
          </div>
        )}
      </div>
    </article>
  );
});

function App() {
  const rows = useSyncExternalStore(library.subscribe, library.snapshot);
  const [order, reorder] = useState<Id[]>(() => loadOrder(ids));
  const [message, notify] = useState("");
  const manual = useRef(false);
  const [active, setActive] = useState<Id>(() => {
    const saved = storageGet("current");
    return ids.find((id) => id === saved) || order[0];
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [infoTool, setInfoTool] = useState<Id | null>(null);
  const [cacheGen, setCacheGen] = useState(0);
  const [appUpdate, setAppUpdate] = useState<AppUpdate | null>(null);
  const [appUpdateOpen, setAppUpdateOpen] = useState(false);
  const [launchPhase, setLaunchPhase] = useState<"hold" | "reveal" | "done">(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
        ? "done"
        : "hold",
  );

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let tReveal = 0;
    let tDone = 0;
    const raf1 = requestAnimationFrame(() => {
      invoke("show_main_window").catch(() => {
        /* Best-effort reveal; backend fallback timer also guarantees visibility. */
      });
      if (reduced) {
        setLaunchPhase("done");
        return;
      }
      tReveal = window.setTimeout(() => setLaunchPhase("reveal"), 55);
      tDone = window.setTimeout(() => setLaunchPhase("done"), 560);
    });
    return () => {
      cancelAnimationFrame(raf1);
      window.clearTimeout(tReveal);
      window.clearTimeout(tDone);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    invoke<AppUpdate | null>("check_app_update", { proxy: library.proxy() })
      .then((res) => {
        if (alive && res) setAppUpdate(res);
      })
      .catch(() => {
        /* App update check is strictly best-effort and never interrupts startup. */
      });
    return () => {
      alive = false;
    };
  }, []);

  const sheetsHostRef = useRef<HTMLDivElement | null>(null);
  const scrollPosRef = useRef<Partial<Record<Id, number>>>({});
  const notesOpenRef = useRef<Partial<Record<Id, boolean>>>({});

  const handleNotesToggle = useCallback((id: Id, open: boolean) => {
    notesOpenRef.current[id] = open;
  }, []);

  const { still, paused: spacePaused, hidden: docHidden } =
    useSpaceMotion();
  const railRef = useRailIndicator(active, settingsOpen, still);
  const [scan, setScan] = useState(0);

  const applyScrollFade = useCallback((top: number) => {
    const host = sheetsHostRef.current;
    if (!host) return;
    const fade = Math.max(0.2, 1 - top / 260);
    host.style.setProperty("--bh-scroll-fade", fade.toFixed(3));
  }, []);

  const handleScrollState = useCallback(
    (id: Id, top: number) => {
      scrollPosRef.current[id] = top;
      applyScrollFade(top);
    },
    [applyScrollFade],
  );

  const openNetwork = useCallback(() => setSettingsOpen(true), []);
  const openInfoActive = useCallback(() => setInfoTool(active), [active]);

  const refreshAll = useCallback(() => {
    setCacheGen(0);
    if (!still && !settingsOpen) setScan((n) => n + 1);
    void library.check(ids);
  }, [still, settingsOpen]);

  const select = useCallback(
    (id: Id) => {
      manual.current = true;
      setSettingsOpen(false);
      setActive(id);
      applyScrollFade(scrollPosRef.current[id] || 0);
      storageSet("current", id);
    },
    [applyScrollFade],
  );

  const moveTool = useCallback((id: Id, delta: -1 | 1) => {
    reorder((prev) => {
      const idx = prev.indexOf(id);
      const nextIdx = idx + delta;
      if (idx < 0 || nextIdx < 0 || nextIdx >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(nextIdx, 0, moved);
      storageSet("order", next.join(","));
      return next;
    });
  }, []);

  const pending = ids.filter((id) => rows[id].phase === "checking");
  const refreshRef = useRefreshSpin(pending.length > 0, still);
  const paused = ids.filter((id) => rows[id].paused);
  const hot = order.filter(
    (id) => available(rows[id]) && rows[id].skip !== rows[id].remote?.version,
  );
  const uncertain = ids.filter(
    (id) =>
      rows[id].issue ||
      rows[id].network ||
      rows[id].failure ||
      rows[id].local?.conflict,
  );
  const list = order.filter((id) => batchable(rows[id]));
  const busy = ids.some((id) => rows[id].phase && !rows[id].paused);
  const jobs = ids.filter(
    (id) => rows[id].phase && rows[id].phase !== "checking",
  );
  const queued = jobs.filter(
    (id) => rows[id].phase === "queued" && !rows[id].paused,
  );
  const failed = ids.filter((id) => rows[id].failure);
  const completed = ids.filter((id) => rows[id].done);

  const headline = pending.length
    ? "正在检查 · " + pending.length
    : jobs.length
      ? [
          jobs.some((id) => rows[id].started) && "更新中 1",
          queued.length > 0 && "排队 " + queued.length,
          paused.length > 0 && "等待网络 " + paused.length,
        ]
          .filter(Boolean)
          .join(" · ")
      : failed.length
        ? failed.length + " 款未完成"
        : completed.length
          ? "已更新 " + completed.length + " 项"
          : hot.length
            ? hot.length +
              " 款可更新" +
              (uncertain.length ? " · " + uncertain.length + " 款待核对" : "")
            : uncertain.length
              ? uncertain.length + " 款待核对"
              : ids.some((id) => available(rows[id]))
                ? "已跳过可用更新"
                : "全部已是最新";

  useEffect(() => {
    if (!pending.length && !manual.current) {
      if (hot.length) setActive(hot[0]);
      manual.current = true;
    }
  }, [pending.length, hot]);

  const eventStateRef = useRef({
    settingsOpen,
    infoTool,
    busy,
    order,
    active,
    refreshAll,
    select,
    moveTool,
  });
  eventStateRef.current = {
    settingsOpen,
    infoTool,
    busy,
    order,
    active,
    refreshAll,
    select,
    moveTool,
  };

  useEffect(() => {
    const mark = () => {
      manual.current = true;
    };
    const key = (e: KeyboardEvent) => {
      const st = eventStateRef.current;
      if (
        st.settingsOpen ||
        st.infoTool ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      manual.current = true;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") {
        e.preventDefault();
        if (!st.busy) st.refreshAll();
      }
      if (
        ["ArrowUp", "ArrowDown"].includes(e.key) &&
        !(e.target as Element)?.closest("article")
      ) {
        e.preventDefault();
        const delta = e.key === "ArrowUp" ? -1 : 1;
        if (e.altKey) {
          st.moveTool(st.active, delta);
          return;
        }
        st.select(
          st.order[
            (st.order.indexOf(st.active) + delta + st.order.length) %
              st.order.length
          ],
        );
      }
    };
    const close = () =>
      notify("更新尚未结束，已保留窗口。完成复核后即可关闭。");
    window.addEventListener("busy-close", close);
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", mark);
    return () => {
      window.removeEventListener("busy-close", close);
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", mark);
    };
  }, []);

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => notify(""), 5500);
    return () => clearTimeout(t);
  }, [message]);

  const activePalette = settingsOpen
    ? {
        rgb: [138, 180, 255] as [number, number, number],
        sec: [110, 200, 255] as [number, number, number],
        hex: "#8AB4FF",
      }
    : CELESTIAL_PALETTES[active];
  const activeRow = rows[active];

  return (
    <main
      className={
        "cli-app" +
        (still ? " is-reduced-motion" : "") +
        (spacePaused ? " space-paused" : "") +
        (launchPhase !== "done" ? ` is-launch-${launchPhase}` : "")
      }
      style={
        {
          "--tool-rgb": activePalette.rgb.join(", "),
          "--tool-sec-rgb": activePalette.sec.join(", "),
          "--tool-hex": activePalette.hex,
        } as React.CSSProperties
      }
    >
      <SharedDefs />
      <div className="deep-space" aria-hidden="true" />
      {launchPhase !== "done" && (
        <div
          className={
            "launch-veil" + (launchPhase === "reveal" ? " is-revealing" : "")
          }
          aria-hidden="true"
        >
          <span className="launch-flare" />
          <span className="launch-mark">
            <OrbitMark />
          </span>
        </div>
      )}
      {message && (
        <div className="notice" role="status">
          {message}
        </div>
      )}

      <header className="app-header">
        <div className="hdr-left">
          <div className="brand">
            <OrbitMark />
            <span>Orbit</span>
          </div>
          {appUpdate && (
            <button
              type="button"
              className="hdr-update-pill"
              title={`Orbit 发现新版本 v${appUpdate.latest}，点击下载更新`}
              onClick={() => setAppUpdateOpen(true)}
            >
              新版 v{appUpdate.latest} ↑
            </button>
          )}
        </div>

        <div className="hdr-right">
          <span className="hdr-status" aria-live="polite">
            {headline}
          </span>
          {paused.length && !busy ? (
            <button
              className="btn-primary"
              onClick={() => library.resume().catch((e) => notify(String(e)))}
            >
              恢复队列 · {paused.length}
            </button>
          ) : jobs.length > 0 ? (
            <button
              className="btn-ghost"
              onClick={() =>
                select(jobs.find((id) => rows[id].started) || jobs[0])
              }
            >
              查看更新任务
            </button>
          ) : !busy &&
            failed.length > 1 &&
            failed.some((id) => !caution(rows[id]) && rows[id].local) ? (
            <button
              className="btn-ghost"
              onClick={() => {
                void Promise.all(failed.map((id) => library.retry(id)));
              }}
            >
              仅重试失败项
            </button>
          ) : failed.length > 0 ? (
            <button className="btn-ghost" onClick={() => select(failed[0])}>
              定位未完成项
            </button>
          ) : (
            !busy &&
            list.length > 1 && (
              <button
                className="btn-primary"
                onClick={() => library.enqueue(list)}
              >
                全部更新 · {list.length}
              </button>
            )
          )}
          <button
            className="btn-icon-round"
            disabled={busy}
            aria-label="检查更新"
            title="检查更新"
            ref={refreshRef}
            onClick={refreshAll}
          >
            <RefreshIcon />
          </button>
        </div>
      </header>

      <div className="spread">
        <aside className="rail" ref={railRef}>
          <nav className="rail-nav" aria-label="CLI 工具列表">
            {order.map((id) => {
              const r = rows[id];
              const a = r.local?.version;
              const b = r.remote?.version;
              const isHot = available(r) && r.skip !== b;
              const pal = CELESTIAL_PALETTES[id];

              let sub: React.ReactNode = "";
              let muted = false;
              let geo: React.ReactNode = null;

              if (r.started) {
                sub = status(r);
                geo = <span className="geo dot-accent" />;
              } else if (r.phase === "queued") {
                sub = "排队中";
                muted = true;
                geo = <span className="geo dot-muted" />;
              } else if (r.failure) {
                sub = "更新未完成";
                geo = <span className="geo sq-err" title="更新未完成" />;
              } else if (a) {
                if (r.local?.conflict) {
                  sub = "v" + a + " · 入口冲突";
                  geo = (
                    <span
                      className="geo sq-warn-hollow"
                      title="存在入口冲突"
                    />
                  );
                } else if (isHot) {
                  sub = (
                    <>
                      v{a} → <span className="row-ver-new">{b}</span>
                    </>
                  );
                  geo = batchable(r) ? (
                    <span className="geo dot-ready" title="有可用更新" />
                  ) : (
                    <span className="geo ring-ready" title="需单独确认" />
                  );
                } else if (r.network) {
                  sub = "v" + a + " · 检查失败";
                  geo = (
                    <span className="geo sq-muted-hollow" title="检查失败" />
                  );
                } else if (available(r) && r.skip === b) {
                  sub = "已跳过 " + b;
                  muted = true;
                } else {
                  sub = "v" + a;
                  muted = true;
                }
              } else if (r.phase) {
                sub = "检查中";
                muted = true;
                geo = <span className="geo dot-pulse" />;
              } else if (r.issue?.startsWith("发现")) {
                sub = "入口冲突";
                geo = (
                  <span className="geo sq-warn-hollow" title="存在入口冲突" />
                );
              } else {
                sub = "未识别";
                muted = true;
              }

              return (
                <div
                  className="row-wrap"
                  key={id}
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData("text/plain", id)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = e.dataTransfer.getData("text/plain") as Id;
                    if (!ids.includes(from) || from === id) return;
                    const next = order.filter((k) => k !== from);
                    next.splice(order.indexOf(id), 0, from);
                    reorder(next);
                    storageSet("order", next.join(","));
                  }}
                >
                  <button
                    aria-pressed={!settingsOpen && id === active}
                    className={
                      "row-btn" +
                      (!settingsOpen && id === active ? " selected" : "")
                    }
                    style={{ "--row-col": pal.hex } as React.CSSProperties}
                    onClick={() => select(id)}
                  >
                    <span className="row-needle" />
                    <span
                      className={"row-logo" + (!a && !r.phase ? " dim" : "")}
                    >
                      <Logo id={id} />
                    </span>
                    <span className="row-text">
                      <span className="row-name">{catalog[id][0]}</span>
                      <span className={"row-sub" + (muted ? " muted" : "")}>
                        {sub}
                      </span>
                    </span>
                    <span className="geo-slot">{geo}</span>
                  </button>
                  {isHot && batchable(r) && (
                    <button
                      disabled={!!paused.length}
                      className="quick-up"
                      aria-label={"快速更新 " + catalog[id][0]}
                      title="更新"
                      onClick={() => {
                        select(id);
                        void library.enqueue([id]);
                      }}
                    >
                      <UpArrowIcon />
                    </button>
                  )}
                </div>
              );
            })}
          </nav>
          <footer className="rail-foot">
            <button
              type="button"
              aria-pressed={settingsOpen}
              className={"foot-settings" + (settingsOpen ? " selected" : "")}
              onClick={() => setSettingsOpen((v) => !v)}
            >
              <span className="row-needle" />
              <SettingsIcon />
              <span>设置</span>
              {appUpdate && (
                <span
                  className="foot-update-dot"
                  title={`Orbit 发现新版本 v${appUpdate.latest}`}
                />
              )}
            </button>
          </footer>
        </aside>

        <div className="sheets-host" ref={sheetsHostRef}>
          {!settingsOpen && (
            <Horizon
              active={active}
              still={still}
              paused={spacePaused}
              docHidden={docHidden}
            />
          )}
          <BlackHole
            active={active}
            scene={updateScene(activeRow)}
            conflict={Boolean(activeRow.local?.conflict)}
            scan={scan}
            hidden={settingsOpen}
            docHidden={docHidden}
            still={still}
            paused={spacePaused || settingsOpen}
          />
          <div className="ambient-spill" aria-hidden="true" />
          {!settingsOpen && (
            <Page
              key={active}
              row={activeRow}
              network={openNetwork}
              openInfo={openInfoActive}
              paused={!!paused.length}
              busy={busy}
              cacheGen={cacheGen}
              initialScrollTop={scrollPosRef.current[active] || 0}
              onScrollState={handleScrollState}
              initialNotesOpen={
                notesOpenRef.current[active] ??
                (available(activeRow) && activeRow.skip !== activeRow.remote?.version)
              }
              onNotesToggle={handleNotesToggle}
            />
          )}
          {settingsOpen && (
            <SettingsPage
              stationary={still || spacePaused}
              currentProxy={library.proxy()}
              busy={busy}
              appUpdate={appUpdate}
              onOpenUpdate={() => setAppUpdateOpen(true)}
              onApplyProxy={(val) => {
                setCacheGen(0);
                library.setProxy(val);
              }}
              onClose={() => setSettingsOpen(false)}
            />
          )}
        </div>
      </div>

      {infoTool && (
        <InfoModal
          item={rows[infoTool]}
          busy={busy}
          onUninstall={() => void library.uninstall(infoTool)}
          close={() => setInfoTool(null)}
        />
      )}
      {appUpdateOpen && appUpdate && (
        <AppUpdateModal
          update={appUpdate}
          proxy={library.proxy()}
          busy={busy}
          close={() => setAppUpdateOpen(false)}
        />
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
void library.start();
