import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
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
import { StarChart } from "./components/StarChart";
import { StarTrails } from "./components/StarTrails";
import { Horizon, useSpaceMotion } from "./Horizon";
import type { TrailsReport } from "./trailsModel";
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
  hasConflictIssue,
  ids,
  installChannel,
  isOnOrbit,
  status,
  type AppUpdate,
  type Id,
  type InstallPlan,
  type Item,
} from "./library";
import { Notes } from "./Notes";
import {
  extractScore,
  fetchSummaryRecord,
  getCachedSummary,
  getNotesRevision,
  observeNotes,
  scoreLabel,
  scoreTier,
  type UpdateScoreInfo,
} from "./notesCache";
import { ORBIT_CHANGELOG } from "./changelog";
import { SettingsPage } from "./SettingsPage";
import { loadOrder, storageGet, storageSet } from "./storage";
import { CELESTIAL_PALETTES, TOOL_MAP } from "./tools";
import { updateScene } from "./updateOrbit";
import { isMultiVersionGap } from "./version";
import "./style.css";

const library = createLibrary();

const Page = React.memo(function Page({
  row: r,
  scoreInfo,
  network,
  openInfo,
  paused,
  busy,
  cacheGen,
  initialScrollTop,
  onScrollState,
  initialNotesOpen,
  onNotesToggle,
  backToChart,
  onGoOrbit,
}: {
  row: Item;
  scoreInfo?: UpdateScoreInfo | null;
  network: () => void;
  openInfo: () => void;
  paused: boolean;
  busy: boolean;
  cacheGen: number;
  initialScrollTop: number;
  onScrollState: (id: Id, top: number) => void;
  initialNotesOpen: boolean;
  onNotesToggle: (id: Id, open: boolean) => void;
  backToChart?: () => void;
  onGoOrbit?: () => void;
}) {
  const { id, local, remote, phase, fresh, started } = r;
  const a = local?.version;
  const b = remote?.version;

  const articleRef = useRef<HTMLElement | null>(null);
  const scoreAnchorRef = useRef<HTMLSpanElement | null>(null);
  const [confirm, setConfirm] = useState("");
  const [linkError, setLinkError] = useState("");
  const [copied, setCopied] = useState(false);
  const [scoreOpen, setScoreOpen] = useState(false);
  const [installPlan, setInstallPlan] = useState<InstallPlan | null>(null);

  useEffect(() => {
    if (!scoreOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        scoreAnchorRef.current &&
        !scoreAnchorRef.current.contains(e.target as Node)
      ) {
        setScoreOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setScoreOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [scoreOpen]);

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
  const conflictOnly = !r.local && hasConflictIssue(r);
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
        {backToChart && (
          <div className="preview-bar">
            <button type="button" className="preview-back" onClick={backToChart}>
              ← 返回星座
            </button>
            {isOnOrbit(r) && onGoOrbit && (
              <button type="button" className="preview-go" onClick={onGoOrbit}>
                前往「恒星」管理 →
              </button>
            )}
          </div>
        )}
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
                      <span>
                        {fresh || r.failure ? "最新版本" : b ? "上次查到" : "最新版本"}
                      </span>
                      {available(r) && scoreInfo && (() => {
                        const tier = scoreTier(scoreInfo.score);
                        const label = scoreLabel(scoreInfo.score);
                        const multiGap = Boolean(a && b && isMultiVersionGap(a, b));
                        return (
                          <span
                            ref={scoreAnchorRef}
                            className={"score-anchor" + (scoreOpen ? " is-open" : "")}
                          >
                            <button
                              type="button"
                              className={"score-trigger-b tier-" + tier}
                              aria-expanded={scoreOpen}
                              aria-haspopup="dialog"
                              aria-label={`推荐 ${scoreInfo.score}/5 ${label}${scoreInfo.reason ? "，" + scoreInfo.reason : ""}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setScoreOpen((v) => !v);
                              }}
                            >
                              <span className="b-sep" aria-hidden="true">·</span>
                              <span className="star-pips" aria-hidden="true">
                                {[1, 2, 3, 4, 5].map((n) => (
                                  <i
                                    key={n}
                                    className={"star-pip" + (n <= scoreInfo.score ? " on" : "")}
                                  />
                                ))}
                              </span>
                              <span className="score-dotted">
                                <span className="score-num-b">
                                  推荐 {scoreInfo.score}/5
                                </span>
                                <span className="b-sep" aria-hidden="true">·</span>
                                <span className="score-tag-b">{label}</span>
                              </span>
                              {multiGap && (
                                <span className="score-behind">· 已跨多版</span>
                              )}
                            </button>
                            <div
                              className="score-popover"
                              role="dialog"
                              aria-label="更新推荐解读"
                            >
                              <div className="pop-head">
                                <span className="pop-title">更新推荐指数</span>
                                <span className={"pop-val tier-" + tier}>
                                  {scoreInfo.score}/5 · {label}
                                </span>
                              </div>
                              <div className="pop-scale" aria-hidden="true">
                                {[1, 2, 3, 4, 5].map((n) => (
                                  <div
                                    key={n}
                                    className={
                                      "pop-seg tier-" +
                                      tier +
                                      (n <= scoreInfo.score ? " on" : "") +
                                      (n === scoreInfo.score ? " cur" : "")
                                    }
                                  >
                                    <span className="pop-bar" />
                                    <span className="pop-seg-lbl">
                                      {scoreLabel(n)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                              {scoreInfo.reason && (
                                <p className="pop-reason">{scoreInfo.reason}</p>
                              )}
                              {multiGap && (
                                <p className="pop-gap">
                                  本机已跳过中间版本，评分为 v{b} 单版评估，建议核对累积变更
                                </p>
                              )}
                            </div>
                          </span>
                        );
                      })()}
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
          {(r.local?.conflict || conflictOnly) && !phase && (
            <p className="status-line warn">
              {r.local?.conflict
                ? "发现其他安装入口，已暂停自动更新。请保留单一入口后重新检查。"
                : "未在支持目录找到安装，另检测到其他同名入口，已暂停自动更新。"}
              <button className="inline-link" onClick={openInfo}>
                排查并定位入口
              </button>
            </p>
          )}
          {[
            r.failure,
            conflictOnly || (missing && r.issue === "未检测到支持的安装")
              ? ""
              : r.issue,
            r.network,
          ]
            .filter(Boolean)
            .map((m) => (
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

        {(local || !!r.history?.length || conflictOnly) && (
          <div className="sheet-footnote">
            <button className="footnote-trigger" onClick={openInfo}>
              <span>
                {local
                  ? installChannel(id, local)
                  : conflictOnly
                    ? "多入口冲突"
                    : "本机记录"}
              </span>
              <span className="sep">·</span>
              <span>
                {hasConflictIssue(r)
                  ? "冲突排查与历史"
                  : local && !local.conflict && local.channel && local.channel !== "native"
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
  const userSwitchedView = useRef(false);
  const [view, setView] = useState<"orbit" | "chart" | "trails">("orbit");
  const [previewTool, setPreviewTool] = useState<Id | null>(null);
  const [trailsReport, setTrailsReport] = useState<TrailsReport | null>(null);
  const [trailsLoading, setTrailsLoading] = useState(false);
  const [trailsError, setTrailsError] = useState("");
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
  const viewSwitchRef = useRef<HTMLElement>(null);
  const viewPillRef = useRef<HTMLSpanElement>(null);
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

  const onOrbitOrder = order.filter((id) => isOnOrbit(rows[id]));
  const pending = ids.filter((id) => rows[id].phase === "checking");
  const refreshRef = useRefreshSpin(pending.length > 0, still);
  const paused = ids.filter((id) => rows[id].paused);
  const hot = onOrbitOrder.filter(
    (id) => available(rows[id]) && rows[id].skip !== rows[id].remote?.version,
  );
  useSyncExternalStore(observeNotes, getNotesRevision);
  const hotSignature = hot
    .map((id) => `${id}:${rows[id].remote?.version || ""}`)
    .join(",");
  const activeProxy = library.proxy();
  useEffect(() => {
    if (!hotSignature) return;
    for (const id of hot) {
      const targetVer = rows[id].remote?.version;
      if (!targetVer) continue;
      void fetchSummaryRecord({
        tool: id,
        version: targetVer,
        proxy: activeProxy,
        keepVersions: [rows[id].local?.version, targetVer],
      });
    }
  }, [hotSignature, activeProxy, cacheGen]);
  const uncertain = onOrbitOrder.filter(
    (id) =>
      rows[id].network ||
      rows[id].failure ||
      rows[id].local?.conflict ||
      (rows[id].issue &&
        (rows[id].issue.startsWith("发现") ||
          rows[id].issue.includes("其他入口"))),
  );
  const list = onOrbitOrder.filter((id) => batchable(rows[id]));
  const busy = ids.some((id) => rows[id].phase && !rows[id].paused);
  const jobs = ids.filter(
    (id) => rows[id].phase && rows[id].phase !== "checking",
  );
  const queued = jobs.filter(
    (id) => rows[id].phase === "queued" && !rows[id].paused,
  );
  const failed = ids.filter((id) => rows[id].failure);
  const retryableFailed = failed.filter(
    (id) =>
      rows[id].failedOp !== "uninstall" &&
      rows[id].failedOp !== "install" &&
      !caution(rows[id]) &&
      rows[id].local,
  );
  const completed = onOrbitOrder.filter((id) => rows[id].done);

  const openNetwork = useCallback(() => setSettingsOpen(true), []);

  const showingChartList =
    !settingsOpen && view === "chart" && previewTool === null;
  const detailId: Id =
    view === "chart" && previewTool
      ? previewTool
      : onOrbitOrder.includes(active)
        ? active
        : onOrbitOrder[0] || active;

  const openInfoActive = useCallback(() => setInfoTool(detailId), [detailId]);

  const trailsGenRef = useRef(0);
  const trailsLoadingRef = useRef(false);

  const loadTrails = useCallback((forceRefresh = false) => {
    if (trailsLoadingRef.current && forceRefresh) return;
    const gen = ++trailsGenRef.current;
    trailsLoadingRef.current = true;
    setTrailsLoading(true);
    setTrailsError("");
    const tzOffsetMinutes = -new Date().getTimezoneOffset();
    invoke<TrailsReport>("trails_report", { tzOffsetMinutes, forceRefresh })
      .then((res) => {
        if (trailsGenRef.current !== gen) return;
        setTrailsReport(res);
      })
      .catch((e) => {
        if (trailsGenRef.current !== gen) return;
        setTrailsError(String(e));
      })
      .finally(() => {
        if (trailsGenRef.current !== gen) return;
        trailsLoadingRef.current = false;
        setTrailsLoading(false);
      });
  }, []);

  const refreshAll = useCallback(() => {
    if (view === "trails") {
      if (!trailsLoadingRef.current) loadTrails(false);
      return;
    }
    setCacheGen(0);
    if (!still && !settingsOpen) setScan((n) => n + 1);
    if (view === "chart") {
      if (previewTool) {
        library.check([previewTool]);
      } else {
        library.check(ids);
      }
      return;
    }
    library.refreshOrbit();
  }, [still, settingsOpen, view, previewTool, loadTrails]);

  const select = useCallback(
    (id: Id) => {
      manual.current = true;
      userSwitchedView.current = true;
      setSettingsOpen(false);
      setView("orbit");
      setPreviewTool(null);
      setActive(id);
      applyScrollFade(scrollPosRef.current[id] || 0);
      storageSet("current", id);
    },
    [applyScrollFade],
  );

  const openChart = useCallback(() => {
    userSwitchedView.current = true;
    setSettingsOpen(false);
    setView("chart");
    setPreviewTool(null);
    library.ensureRemote(ids);
  }, []);

  const openTrails = useCallback(() => {
    userSwitchedView.current = true;
    setSettingsOpen(false);
    setView("trails");
    setPreviewTool(null);
    if (!trailsReport && !trailsLoading) {
      loadTrails(false);
    }
  }, [trailsReport, trailsLoading, loadTrails]);

  const openOrbitView = useCallback(() => {
    userSwitchedView.current = true;
    setSettingsOpen(false);
    setView("orbit");
    setPreviewTool(null);
  }, []);

  const openPreview = useCallback(
    (id: Id) => {
      userSwitchedView.current = true;
      setSettingsOpen(false);
      setView("chart");
      setPreviewTool(id);
      applyScrollFade(scrollPosRef.current[id] || 0);
      library.ensureRemote([id]);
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

  useLayoutEffect(() => {
    const nav = viewSwitchRef.current;
    const pill = viewPillRef.current;
    if (!nav || !pill) return;
    const syncPill = () => {
      if (settingsOpen) {
        pill.style.opacity = "0";
        return;
      }
      const tab = nav.querySelector<HTMLButtonElement>(".view-tab.active");
      if (!tab) {
        pill.style.opacity = "0";
        return;
      }
      pill.style.width = `${tab.offsetWidth}px`;
      pill.style.transform = `translate3d(${tab.offsetLeft}px, 0, 0)`;
      pill.style.opacity = "1";
    };
    syncPill();
    const ro = new ResizeObserver(syncPill);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [view, settingsOpen, onOrbitOrder.length, hot.length]);

  const headline = pending.length
    ? "正在检查 · " + pending.length
    : jobs.length
      ? [
          jobs.some((id) => rows[id].started) &&
            (rows[jobs.find((id) => rows[id].started)!].op === "install"
              ? "安装中 1"
              : rows[jobs.find((id) => rows[id].started)!].op === "uninstall"
                ? "卸载中 1"
                : "更新中 1"),
          queued.length > 0 && "排队 " + queued.length,
          paused.length > 0 && "等待网络 " + paused.length,
        ]
          .filter(Boolean)
          .join(" · ")
      : failed.length
        ? failed.length + " 款未完成"
        : completed.length
          ? "已就绪 " + completed.length + " 项"
          : onOrbitOrder.length === 0
            ? "从星座选择 CLI 入轨"
            : hot.length
              ? hot.length +
                " 款可更新" +
                (uncertain.length ? " · " + uncertain.length + " 款待核对" : "")
              : uncertain.length
                ? uncertain.length + " 款待核对"
                : onOrbitOrder.some((id) => available(rows[id]))
                  ? "已跳过可用更新"
                  : "恒星全部最新";

  useEffect(() => {
    if (!pending.length && !manual.current) {
      if (onOrbitOrder.length === 0) {
        if (!userSwitchedView.current) {
          setView("chart");
          library.ensureRemote(ids);
        }
      } else if (hot.length) {
        setActive(hot[0]);
      } else if (!onOrbitOrder.includes(active)) {
        setActive(onOrbitOrder[0]);
      }
      manual.current = true;
    }
  }, [pending.length, hot, onOrbitOrder, active]);

  useEffect(() => {
    if (view === "orbit" && onOrbitOrder.length > 0 && !onOrbitOrder.includes(active)) {
      setActive(onOrbitOrder[0]);
    }
  }, [view, onOrbitOrder, active]);

  const eventStateRef = useRef({
    settingsOpen,
    infoTool,
    appUpdateOpen,
    busy,
    view,
    previewTool,
    onOrbitOrder,
    active: detailId,
    refreshAll,
    select,
    moveTool,
  });
  eventStateRef.current = {
    settingsOpen,
    infoTool,
    appUpdateOpen,
    busy,
    view,
    previewTool,
    onOrbitOrder,
    active: detailId,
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
        st.appUpdateOpen ||
        document.querySelector('[aria-modal="true"]') ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      if (e.key === "Escape" && st.view === "chart" && st.previewTool) {
        setPreviewTool(null);
        return;
      }
      manual.current = true;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") {
        e.preventDefault();
        if (!st.busy) st.refreshAll();
      }
      if (
        st.view === "orbit" &&
        st.onOrbitOrder.length > 1 &&
        ["ArrowUp", "ArrowDown"].includes(e.key) &&
        !(e.target as Element)?.closest("article")
      ) {
        e.preventDefault();
        const delta = e.key === "ArrowUp" ? -1 : 1;
        if (e.altKey) {
          st.moveTool(st.active, delta);
          return;
        }
        const idx = st.onOrbitOrder.indexOf(st.active);
        const safeIdx = idx < 0 ? 0 : idx;
        st.select(
          st.onOrbitOrder[
            (safeIdx + delta + st.onOrbitOrder.length) % st.onOrbitOrder.length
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

  const activePalette =
    settingsOpen ||
    showingChartList ||
    view === "trails" ||
    (view === "orbit" && onOrbitOrder.length === 0)
      ? {
          rgb: [138, 180, 255] as [number, number, number],
          sec: [110, 200, 255] as [number, number, number],
          hex: "#8AB4FF",
        }
      : CELESTIAL_PALETTES[detailId];
  const activeRow = rows[detailId];
  const showRail = view === "orbit";
  const showDetailPage =
    !settingsOpen &&
    ((view === "orbit" && onOrbitOrder.length > 0) ||
      (view === "chart" && previewTool !== null));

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
              aria-label={`Orbit 有新版本 v${appUpdate.latest}，点击升级`}
              title={`Orbit 发现新版本 v${appUpdate.latest}（当前 v${appUpdate.current}），点击升级`}
              onClick={() => setAppUpdateOpen(true)}
            >
              <span className="hdr-update-orb" aria-hidden="true" />
              <span className="hdr-update-label">新版</span>
              <span className="hdr-update-ver">v{appUpdate.latest}</span>
              <span className="hdr-update-arr-wrap" aria-hidden="true">
                <UpArrowIcon />
              </span>
            </button>
          )}
        </div>

        <nav className="view-switch" ref={viewSwitchRef} aria-label="主视图切换">
          <span
            className="view-switch-pill"
            ref={viewPillRef}
            aria-hidden="true"
          />
          <button
            type="button"
            aria-current={view === "orbit" && !settingsOpen ? "page" : undefined}
            className={
              "view-tab" + (view === "orbit" && !settingsOpen ? " active" : "")
            }
            onClick={openOrbitView}
          >
            <span>恒星</span>
            <span className="view-tab-n">{onOrbitOrder.length}</span>
            {hot.length > 0 && (
              <span className="view-tab-dot" title={`${hot.length} 款可更新`} />
            )}
          </button>
          <button
            type="button"
            aria-current={view === "chart" && !settingsOpen ? "page" : undefined}
            className={
              "view-tab" + (view === "chart" && !settingsOpen ? " active" : "")
            }
            onClick={openChart}
          >
            <span>星座</span>
            {ids.length - onOrbitOrder.length > 0 && (
              <span className="view-tab-n">
                {ids.length - onOrbitOrder.length}
              </span>
            )}
          </button>
          <button
            type="button"
            aria-current={view === "trails" && !settingsOpen ? "page" : undefined}
            className={
              "view-tab" + (view === "trails" && !settingsOpen ? " active" : "")
            }
            onClick={openTrails}
          >
            <span>星轨</span>
          </button>
        </nav>

        <div className="hdr-right">
          {(!settingsOpen &&
            (view === "orbit" ||
              jobs.length > 0 ||
              paused.length > 0 ||
              failed.length > 0)) && (
            <span className="hdr-status" aria-live="polite">
              {headline}
            </span>
          )}
          {!settingsOpen && (
            <>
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
                  onClick={() => {
                    const jobId = jobs.find((id) => rows[id].started) || jobs[0];
                    if (isOnOrbit(rows[jobId])) select(jobId);
                    else openPreview(jobId);
                  }}
                >
                  查看任务
                </button>
              ) : !busy && failed.length > 1 && retryableFailed.length > 0 ? (
                <button
                  className="btn-ghost"
                  onClick={() => {
                    void Promise.all(retryableFailed.map((id) => library.retry(id)));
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
                disabled={busy || (view === "trails" && trailsLoading)}
                aria-label="检查更新"
                title={
                  view === "trails"
                    ? trailsReport
                      ? `刷新本地星轨（上次 ${trailsReport.scanMs} ms，缓存命中 ${trailsReport.cacheHits}；Shift+点击强制重建）`
                      : "刷新本地星轨（Shift+点击强制重建缓存）"
                    : view === "chart"
                      ? "刷新星座版本"
                      : "检查恒星更新"
                }
                ref={refreshRef}
                onClick={(e) => {
                  if (view === "trails") {
                    if (!trailsLoadingRef.current) loadTrails(e.shiftKey);
                    return;
                  }
                  refreshAll();
                }}
              >
                <RefreshIcon />
              </button>
            </>
          )}
          {!showRail && (
            <button
              type="button"
              className={
                "btn-icon-round" + (settingsOpen ? " active" : "")
              }
              aria-pressed={settingsOpen}
              aria-label="设置"
              title="设置"
              onClick={() => setSettingsOpen((v) => !v)}
            >
              <SettingsIcon />
              {appUpdate && <span className="hdr-settings-dot" />}
            </button>
          )}
        </div>
      </header>

      <div className={"spread" + (!showRail ? " is-full" : "")}>
        {showRail && (
          <aside className="rail" ref={railRef}>
            <nav className="rail-nav" aria-label="恒星 CLI 工具列表">
              {onOrbitOrder.map((id) => {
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
                  sub = "未完成";
                  geo = <span className="geo sq-err" title="未完成" />;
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
                    const rowScore = extractScore(getCachedSummary(id, b));
                    const isLowScore = Boolean(rowScore && rowScore.score <= 2);
                    const multiGap = Boolean(a && b && isMultiVersionGap(a, b));
                    const rowTip = rowScore
                      ? `更新推荐 ${rowScore.score}/5` +
                        (rowScore.reason ? ` · ${rowScore.reason}` : "") +
                        (multiGap ? "（已跨多版）" : "") +
                        (!batchable(r) ? " · 需单独确认" : "")
                      : batchable(r)
                        ? "有可用更新"
                        : "需单独确认";
                    sub = (
                      <>
                        v{a} →{" "}
                        <span className={"row-ver-new" + (isLowScore ? " is-low" : "")}>
                          {b}
                        </span>
                      </>
                    );
                    if (rowScore) {
                      const glyph =
                        rowScore.score === 5 ? (
                          <svg
                            className="rail-star-b"
                            viewBox="0 0 12 12"
                            fill="currentColor"
                            aria-hidden="true"
                          >
                            <path d="M6 0.6L7.35 4.65L11.4 6L7.35 7.35L6 11.4L4.65 7.35L0.6 6L4.65 4.65Z" />
                          </svg>
                        ) : rowScore.score === 4 ? (
                          <span className="geo dot-ready" />
                        ) : rowScore.score === 3 ? (
                          <span className="geo dot-mid" />
                        ) : (
                          <span className="geo ring-muted" />
                        );
                      geo = (
                        <>
                          <span className="rail-hover-b" aria-hidden="true">
                            {rowScore.score}/5
                          </span>
                          <span className="geo-glyph" aria-label={rowTip}>
                            {glyph}
                          </span>
                        </>
                      );
                    } else {
                      geo = (
                        <span className="geo-glyph" title={rowTip}>
                          {batchable(r) ? (
                            <span className="geo dot-ready" />
                          ) : (
                            <span className="geo ring-ready" />
                          )}
                        </span>
                      );
                    }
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
                } else if (
                  r.issue?.startsWith("发现") ||
                  r.issue?.includes("其他入口")
                ) {
                  sub = "入口冲突";
                  geo = (
                    <span className="geo sq-warn-hollow" title="存在入口冲突" />
                  );
                } else {
                  sub = "待核对";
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
                      aria-pressed={!settingsOpen && id === detailId}
                      className={
                        "row-btn" +
                        (!settingsOpen && id === detailId ? " selected" : "")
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
                <SettingsIcon />
                <span>设置</span>
                <span className="foot-settings-meta">
                  {appUpdate ? (
                    <span
                      className="foot-ver has-update"
                      title={`Orbit 有新版本 v${appUpdate.latest}（当前 ${ORBIT_CHANGELOG[0].version}）`}
                    >
                      新版 v{appUpdate.latest}
                    </span>
                  ) : (
                    <span className="foot-ver">{ORBIT_CHANGELOG[0].version}</span>
                  )}
                </span>
              </button>
            </footer>
          </aside>
        )}

        <div className="sheets-host" ref={sheetsHostRef}>
          {showDetailPage && (
            <Horizon
              active={detailId}
              still={still}
              paused={spacePaused}
              docHidden={docHidden}
            />
          )}
          <BlackHole
            active={detailId}
            scene={updateScene(activeRow)}
            conflict={Boolean(activeRow.local?.conflict)}
            scan={scan}
            hidden={!showDetailPage}
            docHidden={docHidden}
            still={still}
            paused={spacePaused || !showDetailPage}
          />
          <div className="ambient-spill" aria-hidden="true" />
          {showDetailPage && (
            <Page
              key={detailId}
              row={activeRow}
              scoreInfo={
                available(activeRow)
                  ? extractScore(
                      getCachedSummary(detailId, activeRow.remote?.version),
                    )
                  : null
              }
              network={openNetwork}
              openInfo={openInfoActive}
              paused={!!paused.length}
              busy={busy}
              cacheGen={cacheGen}
              initialScrollTop={scrollPosRef.current[detailId] || 0}
              onScrollState={handleScrollState}
              initialNotesOpen={
                notesOpenRef.current[detailId] ??
                (available(activeRow) &&
                  activeRow.skip !== activeRow.remote?.version)
              }
              onNotesToggle={handleNotesToggle}
              backToChart={
                view === "chart" && previewTool
                  ? () => setPreviewTool(null)
                  : undefined
              }
              onGoOrbit={
                view === "chart" && previewTool
                  ? () => select(previewTool)
                  : undefined
              }
            />
          )}
          {!settingsOpen && view === "orbit" && onOrbitOrder.length === 0 && (
            <section className="orbit-empty" aria-label="暂无恒星工具">
              <div className="orbit-empty-inner">
                <span className="orbit-empty-mark">
                  <OrbitMark />
                </span>
                <h2>
                  {pending.length > 0
                    ? "正在扫描本机已安装的 CLI…"
                    : "当前轨道尚无已识别的 AI CLI"}
                </h2>
                <p>
                  {pending.length > 0
                    ? "识别到本机工具后会自动落入左侧轨道，也可先去星座探索全部收录。"
                    : `星座已收录 ${ids.length} 款海内外主流 AI CLI，支持一键安装、版本对比与中文更新摘要。`}
                </p>
                <button
                  type="button"
                  className="btn-primary hero"
                  onClick={openChart}
                >
                  打开星座探索 →
                </button>
              </div>
            </section>
          )}
          {showingChartList && (
            <StarChart
              rows={rows}
              proxy={library.proxy()}
              busy={busy}
              paused={!!paused.length}
              onOpenOrbit={select}
              onPreview={openPreview}
              onInstall={(id) => {
                // Directly open detail preview without invoking ensureRemote first,
                // so library.install(id) isn't silently rejected by phase==="checking".
                manual.current = true;
                userSwitchedView.current = true;
                setSettingsOpen(false);
                setView("chart");
                setPreviewTool(id);
                applyScrollFade(0);
                void library.install(id);
              }}
              onUpdate={(id) => {
                select(id);
                void library.enqueue([id]);
              }}
              onOfficial={(id) => {
                invoke("official_page", { tool: id }).catch((e) =>
                  notify(String(e)),
                );
              }}
            />
          )}
          {!settingsOpen && view === "trails" && (
            <StarTrails
              report={trailsReport}
              loading={trailsLoading}
              error={trailsError}
              onOpenChart={openChart}
            />
          )}
          {settingsOpen && (
            <SettingsPage
              stationary={still || spacePaused}
              currentProxy={library.proxy()}
              busy={busy}
              appUpdate={appUpdate}
              onOpenUpdate={() => setAppUpdateOpen(true)}
              onFoundUpdate={(u) => setAppUpdate(u)}
              onApplyProxy={(val) => {
                setCacheGen(0);
                library.setProxy(val);
                if (view === "chart") {
                  library.ensureRemote(ids);
                }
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
          onRecheck={() => library.check([infoTool])}
          close={() => setInfoTool(null)}
        />
      )}
      {appUpdateOpen && appUpdate && (
        <AppUpdateModal
          update={appUpdate}
          proxy={library.proxy()}
          busy={busy}
          close={() => setAppUpdateOpen(false)}
          onInstalled={(version) => {
            if (appUpdate.latest === version) setAppUpdate(null);
          }}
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
