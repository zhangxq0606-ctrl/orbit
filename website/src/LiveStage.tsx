import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BlackHole } from "@orbit/BlackHole";
import { Horizon } from "@orbit/Horizon";
import {
  ChevronIcon,
  Logo,
  OrbitMark,
  RefreshIcon,
  SettingsIcon,
} from "@orbit/Icons";
import { StarChart } from "@orbit/components/StarChart";
import { StarTrails } from "@orbit/components/StarTrails";
import { CELESTIAL_PALETTES, TOOL_IDS, TOOL_MAP, type ToolId } from "@orbit/tools";
import type { Library } from "@orbit/library";
import type { UpdateScene } from "@orbit/updateOrbit";
import {
  DEMO_PLANS,
  DEMO_SUMMARIES,
  EXTRA_DETAIL,
  EXTRA_LATEST,
  buildInitialLibrary,
  createDemoTrailsReport,
  getExtraDetail,
} from "./demoData";
import {
  APP_VERSION,
  DEMO_TOOLS,
  DEMO_TOOL_IDS,
  ISSUES_URL,
  ORBIT_CHANGELOG,
  RELEASES_URL,
  REPO_URL,
  type DemoChange,
  type DemoToolId,
} from "./data";

export type DemoView = "orbit" | "chart" | "trails";

type Props = {
  activeTool: ToolId;
  onSelectTool: (id: ToolId) => void;
  reduced: boolean;
  onFocusHint?: (hint: string) => void;
  externalTrigger?: { kind: "update" | "settings" | "context" | "notes" | "chart" | "trails"; seq: number } | null;
};

type RunState = {
  phase: "preparing" | "updating" | "verifying";
  speedMbps: number;
  bytesMb: number;
  history: number[];
  elapsed: number;
};

function fmtInline(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    return <kbd key={i}>{part.slice(1, -1)}</kbd>;
  });
}

function DemoOrbitalTrack({
  lead,
  changes,
}: {
  lead: string;
  changes: DemoChange[];
}) {
  const [hotIdx, setHotIdx] = useState<number | null>(null);
  const [beamH, setBeamH] = useState(0);

  return (
    <div
      className={"orbital-track" + (hotIdx !== null ? " is-hovering" : "")}
      onMouseLeave={() => {
        setHotIdx(null);
        setBeamH(0);
      }}
    >
      <div className="track-rail" aria-hidden="true" />
      <div
        className="track-beam"
        style={{ height: `${beamH}px` }}
        aria-hidden="true"
      />
      <div className="lead-node">
        <p className="lead-copy">{fmtInline(lead)}</p>
      </div>
      <div className="orbital-entries">
        {changes.map((c, idx) => {
          const prev = changes[idx - 1];
          const bucket =
            c.kind === "breaking" ? 0 : c.kind === "fix" || c.kind === "change" ? 2 : 1;
          const prevBucket = prev
            ? prev.kind === "breaking"
              ? 0
              : prev.kind === "fix" || prev.kind === "change"
                ? 2
                : 1
            : bucket;
          const gap = Boolean(prev && prevBucket !== 2 && bucket === 2);
          const cls = bucket === 0 ? "k-break" : bucket === 2 ? "k-fix" : "k-feat";
          return (
            <div
              key={idx}
              className={
                "orbital-row " +
                cls +
                (gap ? " sec-gap" : "") +
                (hotIdx === idx ? " is-hot" : "")
              }
              onMouseEnter={(e) => {
                setHotIdx(idx);
                setBeamH(Math.max(0, e.currentTarget.offsetTop + 14 - 11));
              }}
            >
              <span className="orbital-glyph" aria-hidden="true" />
              <p className="orbital-copy">{fmtInline(c.text)}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DemoWave({ history, speedMbps, bytesMb, phase, elapsed }: RunState) {
  const max = Math.max(12, ...history);
  const w = 420;
  const h = 38;
  const pts = history.map((v, i) => {
    const x = history.length > 1 ? (i / (history.length - 1)) * w : w;
    const y = h - 4 - (v / max) * (h - 10);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const path = pts.length > 1 ? `M ${pts.join(" L ")}` : `M 0,${h - 6} L ${w},${h - 6}`;
  const area = `${path} L ${w},${h} L 0,${h} Z`;
  const lastPt = pts[pts.length - 1]?.split(",") ?? [String(w), String(h - 6)];

  const stepIdx = phase === "preparing" ? 0 : phase === "updating" ? 1 : 2;
  const steps = ["核对通道", "下载更新", "复核版本"];

  return (
    <div className="demo-pulse">
      <div className="demo-pulse-top">
        <div className="demo-pulse-metrics">
          {phase === "updating" ? (
            <>
              <span className="demo-pulse-speed">
                {speedMbps.toFixed(1)}
                <small>MB/s</small>
              </span>
              <span className="demo-pulse-total">{bytesMb.toFixed(1)} MB</span>
            </>
          ) : (
            <span className="demo-pulse-phase">
              {phase === "preparing" ? "核对官方通道与进程占用…" : "正在复核本机版本…"}
            </span>
          )}
        </div>
        <span className="demo-pulse-sec">{elapsed.toFixed(1)}s</span>
      </div>
      <svg className="demo-wave" viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        <defs>
          <linearGradient id="demo-wave-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgb(var(--tool-rgb))" stopOpacity="0.32" />
            <stop offset="100%" stopColor="rgb(var(--tool-rgb))" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill="url(#demo-wave-fill)" />
        <path
          d={path}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <circle
          cx={lastPt[0]}
          cy={lastPt[1]}
          r="3.2"
          fill="#ffffff"
          style={{ filter: "drop-shadow(0 0 6px var(--accent))" }}
        />
      </svg>
      <div className="demo-pulse-steps">
        {steps.map((lbl, i) => (
          <React.Fragment key={lbl}>
            {i > 0 && <span className="sep">·</span>}
            <span className={i < stepIdx ? "done" : i === stepIdx ? "now" : ""}>
              {lbl}
            </span>
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}

export function LiveStage({
  activeTool,
  onSelectTool,
  reduced,
  externalTrigger,
}: Props) {
  const [view, setView] = useState<DemoView>("orbit");
  const [previewTool, setPreviewTool] = useState<ToolId | null>(null);
  const [installed, setInstalled] = useState<Partial<Record<ToolId, string>>>(() =>
    initialInstalledFromDemo(),
  );
  const [versions, setVersions] = useState<Record<ToolId, string>>(() => {
    const base = {} as Record<ToolId, string>;
    for (const id of TOOL_IDS) base[id] = EXTRA_LATEST[id];
    for (const [id, v] of Object.entries(DEMO_TOOLS)) {
      if (v) base[id as ToolId] = v.current;
    }
    return base;
  });
  const [runningId, setRunningId] = useState<ToolId | null>(null);
  const [runningOp, setRunningOp] = useState<"update" | "install">("update");
  const [runState, setRunState] = useState<RunState | null>(null);
  const [doneMap, setDoneMap] = useState<Partial<Record<ToolId, boolean>>>({});
  const [scanPulse, setScanPulse] = useState(0);
  const [ctxOpen, setCtxOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(true);
  const [codexPreset, setCodexPreset] = useState<"256" | "512" | "default">("default");
  const [ocAuto, setOcAuto] = useState(true);
  const [ocBuf, setOcBuf] = useState<string>("");
  const [ocKeep, setOcKeep] = useState(15000);
  const [kimiRatio, setKimiRatio] = useState<number | null>(null);
  const [kimiReserved, setKimiReserved] = useState<number | null>(null);
  const [ctxFeedback, setCtxFeedback] = useState<{
    msg: string;
    undo?: () => void;
  } | null>(null);

  const timerRef = useRef<number | null>(null);
  const installTimersRef = useRef<number[]>([]);
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const switchRef = useRef<HTMLElement | null>(null);
  const [pillStyle, setPillStyle] = useState({ left: 3, width: 64 });

  const trailsReport = useMemo(() => createDemoTrailsReport(), []);
  const rows: Library = useMemo(() => {
    const base = buildInitialLibrary(installed);
    for (const id of TOOL_IDS) {
      const row = base[id];
      const cur = versions[id];
      if (row.local) row.local.version = cur;
      row.remote = { version: EXTRA_LATEST[id], checked: Date.now() };
      if (runningId === id) {
        row.phase = runningOp === "install" ? "preparing" : "updating";
        row.op = runningOp;
      }
    }
    return base;
  }, [installed, versions, runningId, runningOp]);

  // Move the optical pill smoothly under the active tab
  useEffect(() => {
    const host = switchRef.current;
    const idx = view === "orbit" ? 0 : view === "chart" ? 1 : 2;
    if (!host || idx < 0) {
      if (pillRef.current) pillRef.current.style.opacity = "0";
      return;
    }
    const btn = host.querySelectorAll<HTMLButtonElement>("button.view-tab")[idx];
    if (!btn) return;
    setPillStyle({ left: btn.offsetLeft, width: btn.offsetWidth });
    if (pillRef.current) pillRef.current.style.opacity = "1";
  }, [view]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      installTimersRef.current.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  useEffect(() => {
    setCtxFeedback(null);
  }, [activeTool, view]);

  const openOrbitTool = useCallback(
    (id: ToolId) => {
      setPreviewTool(null);
      setView("orbit");
      onSelectTool(id);
    },
    [onSelectTool],
  );

  function resetToolVersion(id: ToolId) {
    const orig = (DEMO_TOOLS as Record<string, { current: string }>)[id];
    setVersions((v) => ({ ...v, [id]: orig ? orig.current : EXTRA_LATEST[id] }));
    setDoneMap((d) => ({ ...d, [id]: false }));
  }

  const startSimulatedUpdate = useCallback(
    (id: ToolId) => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      const detail = EXTRA_DETAIL[id];
      const totalMb = detail.downloadMb;
      setRunningOp("update");
      setRunningId(id);
      setDoneMap((d) => ({ ...d, [id]: false }));
      let tick = 0;
      let bytes = 0;
      const history: number[] = [0.8, 2.4];
      setRunState({ phase: "preparing", speedMbps: 0, bytesMb: 0, history, elapsed: 0.2 });

      timerRef.current = window.setInterval(() => {
        tick += 1;
        const elapsed = tick * 0.16;
        if (tick <= 3) {
          setRunState({ phase: "preparing", speedMbps: 0, bytesMb: 0, history: [0.4, 0.8], elapsed });
          return;
        }
        if (bytes < totalMb) {
          const wave = 8.4 + Math.sin(tick * 0.65) * 3.1 + (tick % 3 === 0 ? 1.6 : -0.6);
          const speed = Math.max(4.2, wave);
          bytes = Math.min(totalMb, bytes + speed * 0.19);
          history.push(speed);
          if (history.length > 26) history.shift();
          setRunState({ phase: "updating", speedMbps: speed, bytesMb: bytes, history: [...history], elapsed });
          return;
        }
        if (tick <= 24) {
          setRunState((prev) => ({
            phase: "verifying",
            speedMbps: 0,
            bytesMb: totalMb,
            history: prev?.history ?? history,
            elapsed,
          }));
          return;
        }
        if (timerRef.current) window.clearInterval(timerRef.current);
        timerRef.current = null;
        setVersions((v) => ({ ...v, [id]: EXTRA_LATEST[id] }));
        setDoneMap((d) => ({ ...d, [id]: true }));
        setRunningId(null);
        setRunState(null);
      }, 160);
    },
    [],
  );

  function startSimulatedInstall(id: ToolId) {
    if (runningId) return;
    setPreviewTool(null);
    setRunningOp("install");
    setRunningId(id);
    setVersions((v) => ({ ...v, [id]: EXTRA_LATEST[id] }));
    const timers: number[] = [];
    timers.push(
      window.setTimeout(() => {
        setInstalled((m) => ({ ...m, [id]: EXTRA_LATEST[id] }));
        setRunningId(null);
      }, 1700),
    );
    installTimersRef.current.push(...timers);
  }

  useEffect(() => {
    if (!externalTrigger) return;
    if (externalTrigger.kind === "chart") {
      setPreviewTool(null);
      setView("chart");
    } else if (externalTrigger.kind === "trails") {
      setPreviewTool(null);
      setView("trails");
    } else if (externalTrigger.kind === "update") {
      setPreviewTool(null);
      setView("orbit");
      onSelectTool("agy");
      resetToolVersion("agy");
      window.setTimeout(() => startSimulatedUpdate("agy"), 80);
    } else if (externalTrigger.kind === "context") {
      setPreviewTool(null);
      setView("orbit");
      onSelectTool("codex");
      setCtxOpen(true);
      setNotesOpen(false);
    } else if (externalTrigger.kind === "notes") {
      setPreviewTool(null);
      setView("orbit");
      onSelectTool("agy");
      setNotesOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalTrigger]);

  // StarChart uses window keyboard events (/, arrows) — scope them so page typing is safe
  const toolDetail = getExtraDetail(activeTool);
  const curVer = versions[activeTool];
  const hasUpdate = curVer !== EXTRA_LATEST[activeTool];
  const isRunningHere = runningId === activeTool;
  const orbitIds = TOOL_IDS.filter((id) => Boolean(installed[id]));
  const installedCount = orbitIds.length;
  const updatableIds = orbitIds.filter((id) => versions[id] !== EXTRA_LATEST[id]);
  const isFullView = (view === "chart" && previewTool === null) || view === "trails";

  const palette =
    view === "chart" || view === "trails"
      ? { rgb: [138, 180, 255] as [number, number, number], sec: [110, 200, 255] as [number, number, number], hex: "#8AB4FF" }
      : CELESTIAL_PALETTES[activeTool];

  const scene: UpdateScene = useMemo(() => {
    if (isRunningHere) return "running";
    if (doneMap[activeTool]) return "success";
    if (hasUpdate) return "ready";
    return "quiet";
  }, [activeTool, doneMap, hasUpdate, isRunningHere]);

  const codexWin = codexPreset === "256" ? 256 : codexPreset === "512" ? 512 : 272;

  return (
    <div
      className="stage-shell"
      style={
        {
          "--tool-rgb": palette.rgb.join(", "),
          "--tool-sec-rgb": palette.sec.join(", "),
          "--tool-hex": palette.hex,
          "--accent": palette.hex,
        } as React.CSSProperties
      }
    >
      <div className="stage-hdr">
        <div className="stage-brand">
          <OrbitMark />
          <span>Orbit</span>
        </div>

        <nav
          className="view-switch"
          ref={switchRef}
          aria-label="演示主视图切换"
        >
          <span
            ref={pillRef}
            className="view-switch-pill"
            style={{ transform: `translateX(${pillStyle.left}px)`, width: pillStyle.width }}
            aria-hidden="true"
          />
          <button
            type="button"
            className={"view-tab" + (view === "orbit" ? " active" : "")}
            aria-current={view === "orbit" ? "page" : undefined}
            onClick={() => {
              setPreviewTool(null);
              setView("orbit");
            }}
          >
            <span>恒星</span>
            <span className="view-tab-n">{installedCount}</span>
            {updatableIds.length > 0 && <span className="view-tab-dot" title={`${updatableIds.length} 款可更新`} />}
          </button>
          <button
            type="button"
            className={"view-tab" + (view === "chart" ? " active" : "")}
            aria-current={view === "chart" ? "page" : undefined}
            onClick={() => {
              setPreviewTool(null);
              setView("chart");
            }}
          >
            <span>星座</span>
            {TOOL_IDS.length - installedCount > 0 && (
              <span className="view-tab-n">{TOOL_IDS.length - installedCount}</span>
            )}
          </button>
          <button
            type="button"
            className={"view-tab" + (view === "trails" ? " active" : "")}
            aria-current={view === "trails" ? "page" : undefined}
            onClick={() => {
              setPreviewTool(null);
              setView("trails");
            }}
          >
            <span>星轨</span>
          </button>
        </nav>

        <div className="stage-hdr-right">
          {!isFullView && (
            <>
              <span className="stage-hdr-status">
                {runningId
                  ? runningOp === "install"
                    ? `正在安装 ${TOOL_MAP[runningId].name}`
                    : `正在更新 ${TOOL_MAP[runningId].name}`
                  : updatableIds.length > 0
                    ? `${updatableIds.length} 款可更新`
                    : `${installedCount} 款均为最新`}
              </span>
              {updatableIds.length > 0 && !runningId && (
                <button
                  type="button"
                  className="stage-hdr-btn"
                  onClick={() => {
                    const next = updatableIds[0];
                    openOrbitTool(next);
                    window.setTimeout(() => startSimulatedUpdate(next), 40);
                  }}
                >
                  全部更新 · {updatableIds.length}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="stage-hdr-ico"
            title="模拟重新扫描"
            aria-label="模拟重新扫描"
            onClick={() => setScanPulse((n) => n + 1)}
          >
            <RefreshIcon />
          </button>
        </div>
      </div>

      <div className={"stage-spread" + (isFullView ? " is-full" : "")}>
        {!isFullView && (
          <aside className="stage-rail">
            <nav aria-label="已入轨恒星列表">
              {orbitIds.map((id) => {
                const v = versions[id];
                const upd = v !== EXTRA_LATEST[id];
                const sel = activeTool === id;
                const p = CELESTIAL_PALETTES[id];
                return (
                  <button
                    key={id}
                    type="button"
                    className={"stage-row" + (sel ? " selected" : "")}
                    style={{ "--row-col": p.hex } as React.CSSProperties}
                    onClick={() => openOrbitTool(id)}
                  >
                    <span className="stage-needle" aria-hidden="true" />
                    <span className="stage-row-logo">
                      <Logo id={id} />
                    </span>
                    <span className="stage-row-text">
                      <span className="stage-row-name">{TOOL_MAP[id].name}</span>
                      <span className="stage-row-sub">
                        {runningId === id
                          ? "正在更新…"
                          : upd
                            ? `v${v} → ${EXTRA_LATEST[id]}`
                            : `v${v}`}
                      </span>
                    </span>
                    {upd && runningId !== id && <span className="stage-dot" aria-hidden="true" />}
                  </button>
                );
              })}
            </nav>

            <div className="stage-rail-foot">
              <button
                type="button"
                className="stage-foot-btn is-demo-disabled"
                disabled
                title="演示模式不开放设置页"
              >
                <span className="stage-needle" aria-hidden="true" />
                <SettingsIcon />
                <span>设置</span>
              </button>
            </div>
          </aside>
        )}

        <div className="stage-host" data-full={isFullView}>
          {view === "chart" && previewTool === null ? (

            <div className="demo-const-host">
              <StarChart
                rows={rows}
                proxy="auto"
                busy={runningId !== null}
                paused={false}
                onOpenOrbit={openOrbitTool}
                onPreview={(id) => {
                  setPreviewTool(id);
                  onSelectTool(id);
                }}
                onInstall={startSimulatedInstall}
                onUpdate={(id) => {
                  openOrbitTool(id);
                  window.setTimeout(() => startSimulatedUpdate(id), 40);
                }}
                onOfficial={(id) => {
                  window.open(id === "hermes" ? "https://github.com/NousResearch/hermes-agent" : REPO_URL, "_blank", "noopener,noreferrer");
                }}
                planOverrides={DEMO_PLANS}
                summaryOverrides={DEMO_SUMMARIES}
                keyboardEnabled={false}
              />
              <span className="demo-sample-note" aria-hidden="true">演示数据</span>
            </div>
          ) : view === "trails" ? (
            <div className="demo-trails-host">
              <StarTrails
                report={trailsReport}
                loading={false}
                error=""
                onOpenChart={() => setView("chart")}
                hideShare
              />
              <span className="demo-sample-note" aria-hidden="true">演示账本</span>
            </div>
          ) : (
            <>
              <Horizon active={activeTool} still={reduced} />
              <BlackHole
                active={activeTool}
                scene={scene}
                conflict={false}
                scan={scanPulse}
                paused={false}
                hidden={false}
                docHidden={false}
                still={reduced}
              />
              <div className="stage-spill" aria-hidden="true" />

              <div className="stage-article">
                {previewTool !== null && (
                  <div className="preview-bar">
                    <button
                      type="button"
                      className="preview-back"
                      onClick={() => setPreviewTool(null)}
                    >
                      ← 返回星座
                    </button>
                    {installed[previewTool] && (
                      <button
                        type="button"
                        className="preview-go"
                        onClick={() => openOrbitTool(previewTool)}
                      >
                        前往恒星 →
                      </button>
                    )}
                  </div>
                )}

                <div className="stage-detail-head">
                  <span className="stage-hero-logo">
                    <Logo id={activeTool} />
                  </span>
                  <h3>{TOOL_MAP[activeTool].name}</h3>
                </div>

                {installed[activeTool] ? (
                  <>
                    <div className="stage-ver-block">
                      {hasUpdate ? (
                        <div className="stage-ver-pair">
                          <div className="stage-ver-col">
                            <span>当前版本</span>
                            <code className="old">{curVer}</code>
                          </div>
                          <div className="stage-fiber" aria-hidden="true" />
                          <div className="stage-ver-col">
                            <span>最新版本</span>
                            <code className="hero with-bar">{EXTRA_LATEST[activeTool]}</code>
                          </div>
                        </div>
                      ) : (
                        <div className="stage-ver-pair">
                          <div className="stage-ver-col">
                            <span>当前版本</span>
                            <code className="hero">{curVer}</code>
                          </div>
                          <span className="stage-synced">已是最新</span>
                        </div>
                      )}

                      <div className="stage-actions">
                        {isRunningHere && runState ? (
                          <DemoWave {...runState} />
                        ) : hasUpdate ? (
                          <button
                            type="button"
                            className="stage-btn-primary"
                            disabled={runningId !== null}
                            onClick={() => startSimulatedUpdate(activeTool)}
                          >
                            更新至 {EXTRA_LATEST[activeTool]}
                          </button>
                        ) : doneMap[activeTool] ? (
                          <div className="stage-done-row">
                            <span className="stage-ok">✓ 已完成更新，版本复核通过</span>
                            <button
                              type="button"
                              className="stage-replay"
                              onClick={() => resetToolVersion(activeTool)}
                            >
                              重播体验
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </div>

                    {(activeTool === "codex" || activeTool === "opencode" || activeTool === "kimi") && (
                      <details className="stage-fold" open={ctxOpen} onToggle={(e) => setCtxOpen(e.currentTarget.open)}>
                        <summary>
                          <span>
                            {activeTool === "codex" ? "上下文窗口" : activeTool === "opencode" ? "上下文与压缩" : "自动压缩策略"}
                          </span>
                          <span className="stage-fold-meta accent">
                            {activeTool === "codex"
                              ? `主模型 · ${codexWin}k`
                              : activeTool === "opencode"
                                ? `${ocAuto ? "自动压缩开" : "自动压缩关"}${ocBuf ? ` · 缓冲 ${ocBuf}` : ""} · 保留 ${ocKeep / 1000}k`
                                : `触发 ${kimiRatio ? `${Math.round(kimiRatio * 100)}%` : "默认"} · 预留 ${kimiReserved ? `${kimiReserved / 1000}k` : "默认"}`}
                            <ChevronIcon />
                          </span>
                        </summary>
                        <div className="stage-fold-body">
                          {activeTool === "codex" && (
                            <div className="demo-codex-meter">
                              <div className="demo-codex-top">
                                <span>主模型 <small>上下文窗口</small></span>
                                <span className="demo-codex-num"><strong>{codexWin}k</strong> / 872k</span>
                              </div>
                              <div className="demo-gauge">
                                <div className="demo-gauge-fill" style={{ width: `${(codexWin / 872) * 100}%` }} />
                              </div>
                              <div className="demo-blade-row">
                                <div className="demo-blade">
                                  {([["256", "256k"], ["512", "512k"], ["default", "默认 272k"]] as const).map(([val, lbl]) => (
                                    <button
                                      key={val}
                                      type="button"
                                      className={codexPreset === val ? "on" : ""}
                                      onClick={() => {
                                        const prev = codexPreset;
                                        if (prev === val) return;
                                        setCodexPreset(val);
                                        setCtxFeedback({
                                          msg: val === "default" ? "已恢复默认窗口" : `已写入独立清单为 ${val}k（未改动 config.toml）`,
                                          undo: () => {
                                            setCodexPreset(prev);
                                            setCtxFeedback({ msg: "已撤回本次修改" });
                                          },
                                        });
                                      }}
                                    >
                                      {lbl}
                                    </button>
                                  ))}
                                </div>
                                <span className="demo-codex-hint">
                                  {codexPreset === "256" ? "压缩 220k" : codexPreset === "512" ? "压缩 440k" : "自动补齐新模型"}
                                </span>
                              </div>
                            </div>
                          )}
                          {activeTool === "opencode" && (
                            <div className="demo-ctx-rows">
                              <div className="demo-ctx-row">
                                <span>自动压缩</span>
                                <div className="demo-blade">
                                  {([true, false] as const).map((v) => (
                                    <button
                                      key={String(v)}
                                      type="button"
                                      className={ocAuto === v ? "on" : ""}
                                      onClick={() => {
                                        const prev = ocAuto;
                                        setOcAuto(v);
                                        setCtxFeedback({ msg: "已无损更新 opencode.jsonc（注释保留）", undo: () => setOcAuto(prev) });
                                      }}
                                    >
                                      {v ? "开启" : "关闭"}
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <div className="demo-ctx-row">
                                <span>触发缓冲</span>
                                <div className="demo-blade">
                                  {["", "10%", "15%", "20%", "30%"].map((v) => (
                                    <button
                                      key={v || "def"}
                                      type="button"
                                      className={ocBuf === v ? "on" : ""}
                                      onClick={() => {
                                        setOcBuf(v);
                                        setCtxFeedback({ msg: v ? `触发缓冲已设为 ${v}` : "触发缓冲已恢复默认" });
                                      }}
                                    >
                                      {v || "默认"}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>
                          )}
                          {activeTool === "kimi" && (
                            <div className="demo-ctx-rows">
                              <div className="demo-ctx-row">
                                <span>触发比例</span>
                                <div className="demo-blade">
                                  {([[null, "默认"], [0.75, "75%"], [0.85, "85%"], [0.92, "92%"]] as const).map(([v, lbl]) => (
                                    <button
                                      key={lbl}
                                      type="button"
                                      className={kimiRatio === v ? "on" : ""}
                                      onClick={() => {
                                        setKimiRatio(v);
                                        setCtxFeedback({ msg: v ? `触发比例已写入 ${Math.round(v * 100)}%（钩子未改动）` : "触发比例已恢复默认" });
                                      }}
                                    >
                                      {lbl}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>
                          )}
                          {ctxFeedback && (
                            <div className="demo-ctx-fb">
                              <span>✓ {ctxFeedback.msg}</span>
                              {ctxFeedback.undo && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    ctxFeedback.undo?.();
                                  }}
                                >
                                  撤回
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </details>
                    )}

                    <details className="stage-fold" open={notesOpen} onToggle={(e) => setNotesOpen(e.currentTarget.open)}>
                      <summary>
                        <span>更新说明</span>
                        <span className="stage-fold-meta">中文摘要 · v{EXTRA_LATEST[activeTool]}<ChevronIcon /></span>
                      </summary>
                      <div className="stage-fold-body">
                        <DemoOrbitalTrack lead={toolDetail.lead} changes={toolDetail.changes} />
                      </div>
                    </details>
                  </>
                ) : (
                  <div className="stage-uninstalled">
                    <div className="stage-uninstalled-ver">
                      <span>最新版本</span>
                      <code className="hero">v{EXTRA_LATEST[activeTool]}</code>
                    </div>
                    <p className="stage-uninstalled-desc">{TOOL_MAP[activeTool].desc}</p>
                    {runningId === activeTool ? (
                      <button type="button" className="stage-btn-primary" disabled>正在安装并入轨…</button>
                    ) : (
                      <button
                        type="button"
                        className="stage-btn-primary"
                        disabled={runningId !== null}
                        onClick={() => startSimulatedInstall(activeTool)}
                      >
                        安装最新版（演示）
                      </button>
                    )}
                    <div className="stage-uninstalled-ch">{toolDetail.channel} · {TOOL_MAP[activeTool].channels}</div>
                    <div className="stage-notes-title">更新说明</div>
                    <DemoOrbitalTrack lead={toolDetail.lead} changes={toolDetail.changes} />
                  </div>
                )}

                <div className="stage-footnote">
                  <span>{toolDetail.channel}</span>
                  <span>·</span>
                  <span>多入口冲突自动拦截</span>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function initialInstalledFromDemo(): Partial<Record<ToolId, string>> {
  const out: Partial<Record<ToolId, string>> = {};
  for (const id of ["codex", "claude", "agy", "opencode", "kimi"] as DemoToolId[]) {
    out[id] = DEMO_TOOLS[id].current;
  }
  return out;
}
