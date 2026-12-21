import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { BlackHole, CELESTIAL_PALETTES } from "./BlackHole";
import { useRailIndicator, useRefreshSpin } from "./interaction";
import { updateScene } from "./updateOrbit";
import { Horizon, useSpaceMotion } from "./Horizon";
import { ContextPanel } from "./ContextPanel";
import {
  ChevronIcon,
  Logo,
  OrbitMark,
  RefreshIcon,
  SettingsIcon,
  SharedDefs,
  UpArrowIcon,
} from "./Icons";
import { Notes } from "./Notes";
import { SettingsPage } from "./SettingsPage";
import {
  available,
  batchable,
  catalog,
  caution,
  createLibrary,
  ids,
  installChannel,
  status,
  type Id,
  type Item,
} from "./library";
import "./style.css";

const library = createLibrary();

const TOOL_DESC: Record<Id, string> = {
  codex: "OpenAI 的终端编程助手",
  claude: "Anthropic 的终端编程助手",
  agy: "Google 的命令行智能体",
  opencode: "支持多模型的开源编程工具",
  kimi: "月之暗面的终端编程助手",
};

function InfoModal({ item, close }: { item: Item; close: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  const { id, local, history } = item;
  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        className="modal-panel info-modal"
        role="dialog"
        aria-label="安装位置与历史"
      >
        <h2>{catalog[id][0]} · 安装位置与历史</h2>
        {local && (
          <>
            <p className="info-label">安装路径（{installChannel(id, local)}）</p>
            <pre className="log-block">{local.path}</pre>
          </>
        )}
        {local?.conflict && (
          <>
            <p className="info-label warn">冲突入口（已暂停自动更新）</p>
            <pre className="log-block warn-border">{local.conflict}</pre>
          </>
        )}
        <p className="info-label">
          本机更新历史{history?.length ? ` · 最近 ${history.length} 次` : ""}
        </p>
        {history?.length ? (
          <div className="hist-list">
            {history.map((h) => (
              <div className="hist-row" key={h.time}>
                <span>{new Date(h.time).toLocaleString("zh-CN")}</span>
                <span className="hist-ver">
                  {h.from} → {h.target}
                </span>
                <span
                  className={
                    h.result.includes("成功") || h.result.includes("已核对")
                      ? "hist-ok"
                      : "hist-err"
                  }
                >
                  {h.result}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="info-empty">暂无本机更新记录</p>
        )}
        <div className="modal-foot">
          <button className="btn-ghost" onClick={close}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

function fmtBytes(n: number) {
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(n >= 100 * 1024 * 1024 ? 0 : 1) + " MB";
  if (n >= 1024) return Math.round(n / 1024) + " KB";
  return n + " B";
}

function fmtSpeedParts(bps: number): [string, string] {
  if (bps >= 1024 * 1024) return [(bps / (1024 * 1024)).toFixed(2), "MB/s"];
  if (bps >= 1024) return [(bps / 1024).toFixed(bps >= 100 * 1024 ? 0 : 1), "KB/s"];
  return [String(bps), "B/s"];
}

function NetWave({
  id,
  history,
  active,
}: {
  id: Id;
  history: number[];
  active: boolean;
}) {
  const slots = 32;
  const w = 460;
  const h = 44;
  const baseY = 41;
  const topY = 9;
  const padR = 7;
  const usableW = w - padR;
  const padded = new Array(Math.max(0, slots - history.length))
    .fill(0)
    .concat(history.slice(-slots));
  const peak = Math.max(...padded, 256 * 1024);
  const step = usableW / (slots - 1);
  const coords = padded.map((v, i) => ({
    x: i * step,
    y: baseY - (v / peak) * (baseY - topY),
  }));
  let line = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const mx = ((a.x + b.x) / 2).toFixed(1);
    line += ` C ${mx} ${a.y.toFixed(1)}, ${mx} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }
  const last = coords[coords.length - 1];
  const area = `${line} L ${last.x.toFixed(1)} ${baseY} L 0 ${baseY} Z`;
  const fillId = `wave-fill-${id}`;
  const lineId = `wave-line-${id}`;
  const dotId = `wave-dot-${id}`;
  return (
    <svg
      className={"net-wave" + (active ? " is-live" : "")}
      viewBox={`0 0 ${w} ${h}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.24" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={lineId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.18" />
          <stop offset="55%" stopColor="var(--accent)" stopOpacity="0.88" />
          <stop offset="100%" stopColor="#e6f0ff" stopOpacity="1" />
        </linearGradient>
        <radialGradient id={dotId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
          <stop offset="45%" stopColor="var(--accent)" stopOpacity="0.72" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <line
        x1="0"
        y1={baseY + 0.5}
        x2={w}
        y2={baseY + 0.5}
        stroke="rgba(255,255,255,0.08)"
        strokeWidth="1"
      />
      <path d={area} fill={`url(#${fillId})`} />
      <path
        d={line}
        fill="none"
        stroke={`url(#${lineId})`}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <circle className="net-wave-halo" cx={last.x} cy={last.y} r="7" fill={`url(#${dotId})`} />
      <circle cx={last.x} cy={last.y} r="2.2" fill="#ffffff" />
    </svg>
  );
}

function parseDiagLog(entries: string[]) {
  const steps: { time: string; text: string }[] = [];
  const rawParts: string[] = [];
  for (const item of entries) {
    const m = /^(\S+)\s{2}([\s\S]*)$/.exec(item);
    const time = m ? m[1] : "";
    const body = m ? m[2] : item;
    const rawPrefix = "命令输出（已脱敏）：\n";
    if (body.startsWith(rawPrefix)) {
      const chunk = body.slice(rawPrefix.length).trim();
      if (chunk) rawParts.push(chunk);
    } else if (body.trim()) {
      steps.push({ time, text: body.trim() });
    }
  }
  return { steps, raw: rawParts.join("\n\n") };
}

function DiagDrawer({
  entries,
  copied,
  onCopy,
  onNetwork,
}: {
  entries: string[];
  copied: boolean;
  onCopy: () => void;
  onNetwork: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { steps, raw } = parseDiagLog(entries);
  return (
    <div className="diag-drawer">
      <div className="diag-bar">
        <button
          type="button"
          className="diag-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span>查看诊断详情（已脱敏）</span>
          <ChevronIcon />
        </button>
        <span className="diag-actions">
          <button type="button" className="inline-link" onClick={onCopy}>
            {copied ? "已复制" : "复制记录"}
          </button>
          <button type="button" className="inline-link" onClick={onNetwork}>
            检查网络
          </button>
        </span>
      </div>
      {open && (
        <div className="diag-panel">
          {steps.length > 0 && (
            <ul className="diag-steps">
              {steps.map((s, i) => (
                <li
                  key={i}
                  className={i === steps.length - 1 ? "is-last" : ""}
                >
                  {s.time && <span className="diag-time">{s.time}</span>}
                  <span className="diag-text">{s.text}</span>
                </li>
              ))}
            </ul>
          )}
          {raw && <pre className="log-block diag-raw">{raw}</pre>}
        </div>
      )}
    </div>
  );
}

function Page({
  row: r,
  network,
  openInfo,
  active,
  paused,
  cacheGen,
  onScrollFade,
}: {
  row: Item;
  network: () => void;
  openInfo: () => void;
  active: boolean;
  paused: boolean;
  cacheGen: number;
  onScrollFade: (fade: number) => void;
}) {
  const { id, local, remote, phase, fresh, started } = r;
  const a = local?.version;
  const b = remote?.version;

  const [confirm, setConfirm] = useState("");
  const [abortConfirm, setAbortConfirm] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [linkError, setLinkError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!started) {
      setSeconds(0);
      setAbortConfirm(false);
      return;
    }
    const update = () => setSeconds(Math.floor((Date.now() - started) / 1000));
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [started]);

  /* 二次确认 6 秒无操作自动取消 */
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(""), 6000);
    return () => clearTimeout(t);
  }, [confirm]);

  useEffect(() => {
    if (!abortConfirm) return;
    const t = setTimeout(() => setAbortConfirm(false), 6000);
    return () => clearTimeout(t);
  }, [abortConfirm]);

  useEffect(() => setAbortConfirm(false), [r.taskId]);

  const skipped = available(r) && r.skip === b;
  const warning = caution(r);
  const token = a + "-" + b + "-" + remote?.checked;
  const missing = !a && Boolean(r.issue?.startsWith("未检测"));
  const initialChecking = phase === "checking" && !a && !b;
  const feedbackAge = started
    ? Math.max(0, seconds - Math.floor(((r.feedback || started) - started) / 1000))
    : 0;
  const pulseLive = Boolean(started && feedbackAge <= 30);
  const canOfferAbort = Boolean(
    started && phase !== "verifying" && (r.cancelError || feedbackAge >= 45 || seconds >= 60),
  );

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
    if (!r.log?.length) return;
    try {
      await navigator.clipboard.writeText(r.log.join("\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setLinkError("无法写入剪贴板，请手动选中复制");
    }
  }

  const singleSynced = fresh && Boolean(a && a === b);
  const showDual = !initialChecking && !missing && !singleSynced;

  return (
    <article
      className={"sheet-article" + (active ? "" : " is-hidden")}
      aria-hidden={!active}
      onScroll={(e) => {
        if (!active) return;
        const top = e.currentTarget.scrollTop;
        onScrollFade(Math.max(0.2, 1 - top / 260));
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
                {TOOL_DESC[id]} ·{" "}
                <button className="inline-link" onClick={link}>
                  查看安装指引 ↗
                </button>
              </p>
            </>
          ) : singleSynced ? (
            <div className="ver-pair">
              <div className="ver-col">
                <span className="ver-lbl">当前版本</span>
                <code className="ver-val hero accent-text">{a}</code>
              </div>
              <span className="ver-side-note">已是最新</span>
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
                      {fresh ? "最新版本" : b ? "上次查到" : "最新版本"}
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
              (() => {
                const net = r.net && r.net.bytes > 0 ? r.net : undefined;
                const unpacking = Boolean(
                  net &&
                    net.bps === 0 &&
                    net.bytes >= 512 * 1024 &&
                    net.idleSince &&
                    Date.now() - net.idleSince >= 2500,
                );
                const speedParts =
                  net && net.bps > 0 ? fmtSpeedParts(net.bps) : null;
                const stageLabel = r.cancelling
                  ? "等待退出…"
                  : phase === "queued"
                    ? "排队等待"
                    : phase === "preparing"
                      ? "准备环境"
                      : phase === "verifying"
                        ? "复核版本"
                        : unpacking
                          ? "解压安装"
                          : net
                            ? "下载更新包"
                            : status(r);
                const stepIdx =
                  phase === "verifying"
                    ? 2
                    : phase === "updating"
                      ? 1
                      : 0;
                const showWave = Boolean(
                  net && phase === "updating" && net.history.length >= 1,
                );
                return (
                  <div className="pulse-box">
                    <div className="pulse-top">
                      <div className="pulse-metrics">
                        {speedParts ? (
                          <span className="pulse-speed">
                            {speedParts[0]}
                            <small>{speedParts[1]}</small>
                          </span>
                        ) : (
                          <span className="pulse-phase">
                            {r.cancelling
                              ? "已请求中止，等待退出…"
                              : unpacking
                                ? "下载完成 · 正在解压安装"
                                : status(r)}
                          </span>
                        )}
                        {net && (
                          <span className="pulse-total">
                            已下载 {fmtBytes(net.bytes)}
                          </span>
                        )}
                      </div>
                      <div className="pulse-stage">
                        {speedParts && <span>{stageLabel}</span>}
                        <span className="pulse-sec">{seconds} 秒</span>
                      </div>
                    </div>
                    {showWave && net ? (
                      <NetWave
                        id={id}
                        history={net.history}
                        active={pulseLive && net.bps > 0}
                      />
                    ) : (
                      <div className="pulse-rail">
                        <div
                          className={"pulse-bar" + (pulseLive ? "" : " stalled")}
                        />
                      </div>
                    )}
                    <div className="pulse-foot">
                      <div className="pulse-steps" aria-label="更新阶段">
                        <span
                          className={
                            stepIdx > 0 ? "done" : stepIdx === 0 ? "now" : ""
                          }
                        >
                          准备
                        </span>
                        <span className="sep">›</span>
                        <span
                          className={
                            stepIdx > 1 ? "done" : stepIdx === 1 ? "now" : ""
                          }
                        >
                          下载与安装
                        </span>
                        <span className="sep">›</span>
                        <span className={stepIdx === 2 ? "now" : ""}>
                          版本复核
                        </span>
                      </div>
                      <p className="pulse-sub">
                        {r.cancelError || "更新期间请保持窗口开启"}
                        {!pulseLive && ` · 已 ${feedbackAge} 秒无新输出`}
                        {seconds > 25 && (
                          <>
                            {" · "}
                            <button className="inline-link" onClick={network}>
                              检查网络
                            </button>
                          </>
                        )}
                        {canOfferAbort && !r.cancelling && (
                          <>
                            {" · "}
                            {abortConfirm ? (
                              <>
                                <button
                                  className="inline-link warn-link"
                                  onClick={() => {
                                    setAbortConfirm(false);
                                    void library.abort(id);
                                  }}
                                >
                                  确认中止
                                </button>
                                {" / "}
                                <button
                                  className="inline-link"
                                  onClick={() => setAbortConfirm(false)}
                                >
                                  继续等待
                                </button>
                              </>
                            ) : (
                              <button
                                className="inline-link warn-link"
                                onClick={() => setAbortConfirm(true)}
                              >
                                {r.cancelError ? "重试中止" : "中止更新"}
                              </button>
                            )}
                          </>
                        )}
                      </p>
                    </div>
                  </div>
                );
              })()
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
            ) : (
              <>
                {!singleSynced && !initialChecking && !missing && (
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
                    {r.failure && a && b && a !== b && !warning && (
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
                    <button className="btn-ghost" onClick={network}>
                      检查网络
                    </button>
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
            <p className="status-line ok">✓ 已完成更新，版本复核通过</p>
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
          {(r.failure || r.cancelError) && !!r.log?.length && (
            <DiagDrawer
              entries={r.log}
              copied={copied}
              onCopy={() => void copyLog()}
              onNetwork={network}
            />
          )}
          {remote && !fresh && !phase && (
            <p className="stamp">
              上次成功查询{" "}
              {new Date(remote.checked * 1000).toLocaleString("zh-CN")}
            </p>
          )}
        </section>

        <ContextPanel tool={id} active={active} />

        {(b || a) && (
          <Notes
            key={[id, b || a, library.proxy(), cacheGen].join(":")}
            fresh={fresh}
            tool={id}
            version={(b || a)!}
            current={a}
            proxy={library.proxy()}
            cacheGen={cacheGen}
          />
        )}

        {(local || !!r.history?.length) && (
          <div className="sheet-footnote">
            <button className="footnote-trigger" onClick={openInfo}>
              <span>{local ? installChannel(id, local) : "本机记录"}</span>
              <span className="sep">·</span>
              <span>安装位置与历史</span>
            </button>
          </div>
        )}
      </div>
    </article>
  );
}

function App() {
  const rows = useSyncExternalStore(library.subscribe, library.snapshot);
  const [order, reorder] = useState<Id[]>(() => {
    const saved = localStorage.getItem("order")?.split(",") as Id[] | undefined;
    return saved?.length === ids.length && ids.every((id) => saved.includes(id))
      ? saved
      : ids;
  });
  const [message, notify] = useState("");
  const [discoverHint, setDiscoverHint] = useState("");
  const manual = useRef(false);
  const [active, setActive] = useState<Id>(
    () => ids.find((id) => id === localStorage.getItem("current")) || order[0],
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [infoTool, setInfoTool] = useState<Id | null>(null);
  const [canvasOpacity, setCanvasOpacity] = useState(1);
  const [reducedMotion, setReducedMotion] = useState(
    () => localStorage.getItem("pref:reduced-motion") === "1",
  );
  const [cacheGen, setCacheGen] = useState(0);

  const { still, paused: spacePaused } = useSpaceMotion(reducedMotion);
  const railRef = useRailIndicator(active, settingsOpen, still);
  const [scan, setScan] = useState(0);

  function refreshAll() {
    setCacheGen(0);
    if (!still && !settingsOpen) setScan((n) => n + 1);
    void library.check(ids);
  }

  function select(id: Id) {
    manual.current = true;
    setSettingsOpen(false);
    setActive(id);
    setCanvasOpacity(1);
    localStorage.setItem("current", id);
  }

  function updateReducedMotion(next: boolean) {
    setReducedMotion(next);
    try {
      localStorage.setItem("pref:reduced-motion", next ? "1" : "");
    } catch {
      /* ignore */
    }
  }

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
  const queued = jobs.filter((id) => rows[id].phase === "queued" && !rows[id].paused);
  const failed = ids.filter((id) => rows[id].failure);
  const completed = ids.filter((id) => rows[id].done);

  const headline = pending.length
    ? "正在检查 · " + pending.length
    : jobs.length
      ? [
          jobs.some((id) => rows[id].started) && "更新中 1",
          queued.length > 0 && "排队 " + queued.length,
          paused.length > 0 && "等待网络 " + paused.length,
        ].filter(Boolean).join(" · ")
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

  useEffect(() => {
    const mark = () => {
      manual.current = true;
    };
    const key = (e: KeyboardEvent) => {
      if (
        settingsOpen ||
        infoTool ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      manual.current = true;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") {
        e.preventDefault();
        if (!busy) refreshAll();
      }
      if (
        ["ArrowUp", "ArrowDown"].includes(e.key) &&
        !(e.target as Element)?.closest("article")
      ) {
        e.preventDefault();
        select(
          order[
            (order.indexOf(active) +
              (e.key === "ArrowUp" ? -1 : 1) +
              order.length) %
              order.length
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
  });

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => notify(""), 5500);
    return () => clearTimeout(t);
  }, [message]);

  useEffect(() => {
    if (!discoverHint) return;
    const t = setTimeout(() => setDiscoverHint(""), 3000);
    return () => clearTimeout(t);
  }, [discoverHint]);

  const activePalette = settingsOpen
    ? { rgb: [138, 180, 255] as [number, number, number], sec: [110, 200, 255] as [number, number, number], hex: "#8AB4FF" }
    : CELESTIAL_PALETTES[active];
  const activeRow = rows[active];

  return (
    <main
      className={"cli-app" + (still ? " is-reduced-motion" : "") +
        (spacePaused ? " space-paused" : "")}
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
          <nav className="hdr-nav" aria-label="主导航" data-preview={Boolean(discoverHint)}>
            <button className="hdr-link active" aria-current="page" onClick={() => setDiscoverHint("")}>
              恒星
            </button>
            <button
              className="hdr-link"
              onClick={() =>
                setDiscoverHint("银河页即将开放：探索更多精选 AI 命令行工具与官方来源")
              }
            >
              银河
            </button>
          </nav>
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
        {discoverHint && <div className="toast-hint">{discoverHint}</div>}
      </header>

      <div className="spread">
        <aside className="rail" ref={railRef}>
          <nav className="rail-nav">
            {order.map((id) => {
              const r = rows[id];
              const a = r.local?.version;
              const b = r.remote?.version;
              const isHot = available(r) && r.skip !== b;
              const pal = CELESTIAL_PALETTES[id];

              let sub = "";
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
                  sub = "v" + a + " → " + b;
                  if (!batchable(r)) {
                    geo = (
                      <span className="geo ring-muted" title="需单独确认" />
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
                    localStorage.setItem("order", next.join(","));
                  }}
                >
                  <button
                    aria-pressed={!settingsOpen && id === active}
                    className={
                      "row-btn" + (!settingsOpen && id === active ? " selected" : "")
                    }
                    style={{ "--row-col": pal.hex } as React.CSSProperties}
                    onClick={() => select(id)}
                  >
                    <span className="row-needle" />
                    <span className={"row-logo" + (!a && !r.phase ? " dim" : "")}>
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
            </button>
          </footer>
        </aside>

        <div className="sheets-host">
          {!settingsOpen && <Horizon active={active} still={still} />}
          <BlackHole
            active={active}
            scene={updateScene(activeRow)}
            conflict={Boolean(activeRow.local?.conflict)}
            scan={scan}
            opacity={settingsOpen ? 0 : canvasOpacity}
            reducedMotion={still}
            paused={spacePaused || settingsOpen}
          />
          <div className="ambient-spill" aria-hidden="true" />
          {ids.map((id) => (
            <Page
              key={id}
              row={rows[id]}
              network={() => setSettingsOpen(true)}
              openInfo={() => setInfoTool(id)}
              active={!settingsOpen && active === id}
              paused={!!paused.length}
              cacheGen={cacheGen}
              onScrollFade={setCanvasOpacity}
            />
          ))}
          {settingsOpen && (
            <SettingsPage
              currentProxy={library.proxy()}
              busy={busy}
              reducedMotion={reducedMotion}
              onSetReducedMotion={updateReducedMotion}
              onApplyProxy={(val) => library.setProxy(val)}
              onClearCache={() => setCacheGen((g) => g + 1)}
              onClose={() => setSettingsOpen(false)}
            />
          )}
        </div>
      </div>

      {infoTool && (
        <InfoModal item={rows[infoTool]} close={() => setInfoTool(null)} />
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
void library.start();
