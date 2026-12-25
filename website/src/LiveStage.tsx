import React, { useEffect, useMemo, useRef, useState } from "react";
import { BlackHole } from "@orbit/BlackHole";
import { Horizon } from "@orbit/Horizon";
import {
  ChevronIcon,
  Logo,
  OrbitMark,
  RefreshIcon,
  SettingsIcon,
} from "@orbit/Icons";
import { CELESTIAL_PALETTES } from "@orbit/tools";
import type { UpdateScene } from "@orbit/updateOrbit";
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

type Props = {
  activeTool: DemoToolId;
  onSelectTool: (id: DemoToolId) => void;
  reduced: boolean;
  onFocusHint?: (hint: string) => void;
  externalTrigger?: { kind: "update" | "settings" | "context" | "notes"; seq: number } | null;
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

type SatId = "network" | "repo" | "log";

const DEMO_SATS: {
  id: SatId;
  label: string;
  tint: string;
  rx: number;
  ry: number;
  tilt: number;
  speed: number;
  phase: number;
  size: number;
}[] = [
  { id: "network", label: "网络连接", tint: "#78dcff", rx: 0.42, ry: 0.25, tilt: -14, speed: 0.26, phase: -0.35, size: 34 },
  { id: "repo", label: "开源仓库", tint: "#c4a8ff", rx: 0.46, ry: 0.29, tilt: 13, speed: 0.2, phase: 1.55, size: 38 },
  { id: "log", label: "更新日志", tint: "#ffd08c", rx: 0.37, ry: 0.22, tilt: 27, speed: 0.31, phase: 3.15, size: 30 },
];

function DemoSettingsAstrolabe({
  onBack,
  reduced,
}: {
  onBack: () => void;
  reduced: boolean;
}) {
  const [view, setView] = useState<"orrery" | "about">("orrery");
  const [activeSat, setActiveSat] = useState<SatId | null>(null);
  const [pinnedSat, setPinnedSat] = useState<SatId | null>(null);
  const [proxyMode, setProxyMode] = useState<"auto" | "direct" | "manual">("auto");
  const [probeMsg, setProbeMsg] = useState("");
  const [angles, setAngles] = useState(() => DEMO_SATS.map((s) => s.phase));
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ w: 600, h: 420 });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r && r.width > 0 && r.height > 0) setBox({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [view]);

  useEffect(() => {
    if (reduced || view !== "orrery" || activeSat || pinnedSat) return;
    let raf = 0;
    let prev = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - prev) / 1000);
      prev = now;
      setAngles((cur) => cur.map((a, i) => a + DEMO_SATS[i].speed * dt));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reduced, view, activeSat, pinnedSat]);

  const openSat = pinnedSat ?? activeSat;
  const cx = box.w / 2;
  const cy = box.h / 2;
  const scale = Math.min(box.w, box.h * 1.38);

  const positions = DEMO_SATS.map((s, i) => {
    const a = angles[i];
    const rad = (s.tilt * Math.PI) / 180;
    const rx = scale * s.rx;
    const ry = scale * s.ry;
    const lx = rx * Math.cos(a);
    const ly = ry * Math.sin(a);
    const x = cx + lx * Math.cos(rad) - ly * Math.sin(rad);
    const y = cy + lx * Math.sin(rad) + ly * Math.cos(rad);
    const depth = (Math.sin(a) + 1) / 2;
    const sunDeg = (Math.atan2(cy - y, cx - x) * 180) / Math.PI;
    return { s, x, y, rx, ry, depth, sunDeg };
  });

  const activePos = openSat ? positions.find((p) => p.s.id === openSat) : null;

  return (
    <div className="demo-settings">
      <div className="demo-settings-head">
        <button
          type="button"
          className="demo-back"
          onClick={() => (view === "about" ? setView("orrery") : onBack())}
        >
          ← {view === "about" ? "星盘" : "返回"}
        </button>
        <span className="demo-settings-title">
          {view === "about" ? "关于 Orbit" : "设置"}
        </span>
        <span />
      </div>

      {view === "about" ? (
        <div className="demo-about">
          <div className="demo-about-emblem">
            <span className="demo-corona" aria-hidden="true" />
            <OrbitMark />
          </div>
          <strong>Orbit</strong>
          <code>v{APP_VERSION} · 已是最新版本</code>
          <p className="demo-about-slogan">让你的 AI CLI，始终在轨。</p>
          <div className="demo-about-links">
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GitHub 仓库
            </a>
            <span>·</span>
            <a href={RELEASES_URL} target="_blank" rel="noreferrer">
              发布页
            </a>
            <span>·</span>
            <a href={ISSUES_URL} target="_blank" rel="noreferrer">
              问题反馈
            </a>
          </div>
          <footer>MIT 开源许可 · by 比特海盗</footer>
        </div>
      ) : (
        <div
          className="demo-orrery"
          ref={stageRef}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setPinnedSat(null);
              setActiveSat(null);
            }
          }}
        >
          <svg className="demo-orrery-svg" aria-hidden="true">
            {positions.map(({ s, rx, ry }) => (
              <ellipse
                key={s.id}
                cx={cx}
                cy={cy}
                rx={rx}
                ry={ry}
                transform={`rotate(${s.tilt} ${cx} ${cy})`}
                fill="none"
                stroke={s.tint}
                strokeOpacity={openSat && openSat !== s.id ? 0.08 : 0.22}
                strokeWidth="1"
              />
            ))}
          </svg>

          <button
            type="button"
            className="demo-core"
            onClick={() => {
              setPinnedSat(null);
              setActiveSat(null);
              setView("about");
            }}
            title="点击进入关于 Orbit"
          >
            <span className="demo-corona" aria-hidden="true" />
            <OrbitMark />
            <strong>Orbit</strong>
            <small>v{APP_VERSION}</small>
            <span className="demo-core-cue">关于 Orbit</span>
          </button>

          {positions.map(({ s, x, y, depth, sunDeg }) => {
            const isSel = openSat === s.id;
            const zIndex = isSel ? 8 : depth > 0.5 ? 4 : 1;
            return (
              <button
                key={s.id}
                type="button"
                className={"demo-sat" + (isSel ? " is-open" : "")}
                style={
                  {
                    transform: `translate(${x - 42}px, ${y - 24}px) scale(${(0.84 + depth * 0.24).toFixed(3)})`,
                    zIndex,
                    "--tint": s.tint,
                    "--sun": `${sunDeg.toFixed(1)}deg`,
                  } as React.CSSProperties
                }
                onMouseEnter={() => {
                  if (!pinnedSat) setActiveSat(s.id);
                }}
                onMouseLeave={() => {
                  if (!pinnedSat) setActiveSat(null);
                }}
                onClick={() => {
                  setPinnedSat((cur) => (cur === s.id ? null : s.id));
                  setActiveSat(s.id);
                }}
              >
                <i style={{ width: `${s.size}px` }} />
                <span>{s.label}</span>
              </button>
            );
          })}

          {activePos &&
            (() => {
              const popW = 238;
              const popH = 156;
              const pad = 12;
              const core = {
                l: cx - 92,
                r: cx + 92,
                t: cy - 88,
                b: cy + 88,
              };
              const overlapArea = (l: number, t: number) => {
                const ox = Math.max(0, Math.min(l + popW, core.r) - Math.max(l, core.l));
                const oy = Math.max(0, Math.min(t + popH, core.b) - Math.max(t, core.t));
                return ox * oy;
              };
              const clamp = (v: number, lo: number, hi: number) =>
                Math.max(lo, Math.min(hi, v));
              const candidates = [
                // Prefer outward radial side away from center logo
                {
                  l: clamp(activePos.x + (activePos.x >= cx ? 28 : -popW - 28), pad, box.w - popW - pad),
                  t: clamp(activePos.y - popH / 2, pad, box.h - popH - pad),
                },
                {
                  l: clamp(activePos.x - popW / 2, pad, box.w - popW - pad),
                  t: clamp(activePos.y + (activePos.y >= cy ? 34 : -popH - 34), pad, box.h - popH - pad),
                },
                {
                  l: clamp(activePos.x >= cx ? box.w - popW - pad : pad, pad, box.w - popW - pad),
                  t: clamp(activePos.y >= cy ? box.h - popH - pad : pad, pad, box.h - popH - pad),
                },
                {
                  l: clamp(activePos.x >= cx ? box.w - popW - pad : pad, pad, box.w - popW - pad),
                  t: clamp(activePos.y >= cy ? pad : box.h - popH - pad, pad, box.h - popH - pad),
                },
              ];
              candidates.sort((a, b) => {
                const oa = overlapArea(a.l, a.t);
                const ob = overlapArea(b.l, b.t);
                if (oa !== ob) return oa - ob;
                const da = Math.hypot(a.l + popW / 2 - activePos.x, a.t + popH / 2 - activePos.y);
                const db = Math.hypot(b.l + popW / 2 - activePos.x, b.t + popH / 2 - activePos.y);
                return da - db;
              });
              const chosen = candidates[0];
              return (
                <div
                  className="demo-popover"
                  style={
                    {
                      "--panel-tint": activePos.s.tint,
                      left: `${chosen.l}px`,
                      top: `${chosen.t}px`,
                    } as React.CSSProperties
                  }
                  onMouseEnter={() => {
                    if (!pinnedSat) setActiveSat(activePos.s.id);
                  }}
                  onMouseLeave={() => {
                    if (!pinnedSat) setActiveSat(null);
                  }}
                >
              <div className="demo-pop-head">
                <span className="demo-pop-title">
                  <i />
                  {activePos.s.label}
                </span>
                <button
                  type="button"
                  className="demo-pop-close"
                  onClick={() => {
                    setPinnedSat(null);
                    setActiveSat(null);
                  }}
                >
                  ×
                </button>
              </div>
              {activePos.s.id === "network" && (
                <div className="demo-pop-body">
                  <div className="demo-pop-seg">
                    {(
                      [
                        ["auto", "自动检测"],
                        ["direct", "直连"],
                        ["manual", "本地代理"],
                      ] as const
                    ).map(([m, lbl]) => (
                      <button
                        key={m}
                        type="button"
                        className={proxyMode === m ? "on" : ""}
                        onClick={() => {
                          setProxyMode(m);
                          setProbeMsg("");
                        }}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <div className="demo-pop-row">
                    <button
                      type="button"
                      className="demo-pop-link"
                      onClick={() =>
                        setProbeMsg("npm 源与 GitHub 均可达（118 ms）")
                      }
                    >
                      测试连通性
                    </button>
                    <span className="demo-pop-meta">免重启生效</span>
                  </div>
                  {probeMsg && <div className="demo-pop-ok">✓ {probeMsg}</div>}
                </div>
              )}
              {activePos.s.id === "repo" && (
                <div className="demo-pop-body">
                  <code className="demo-pop-repo">zhangxq0606-ctrl/orbit</code>
                  <p className="demo-pop-desc">MIT 协议开源，纯本地运行无遥测。</p>
                  <div className="demo-pop-links">
                    <a href={REPO_URL} target="_blank" rel="noreferrer">
                      仓库主页 ↗
                    </a>
                    <a href={RELEASES_URL} target="_blank" rel="noreferrer">
                      历史发行 ↗
                    </a>
                  </div>
                </div>
              )}
              {activePos.s.id === "log" && (
                <div className="demo-pop-body">
                  {ORBIT_CHANGELOG.slice(0, 2).map((item) => (
                    <div key={item.version} className="demo-pop-log">
                      <code>{item.version}</code>
                      <span>{item.lead}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
              );
            })()}
        </div>
      )}
    </div>
  );
}

export function LiveStage({
  activeTool,
  onSelectTool,
  reduced,
  externalTrigger,
}: Props) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [versions, setVersions] = useState<Record<DemoToolId, string>>({
    codex: DEMO_TOOLS.codex.current,
    claude: DEMO_TOOLS.claude.current,
    agy: DEMO_TOOLS.agy.current,
    opencode: DEMO_TOOLS.opencode.current,
    kimi: DEMO_TOOLS.kimi.current,
  });
  const [runningId, setRunningId] = useState<DemoToolId | null>(null);
  const [runState, setRunState] = useState<RunState | null>(null);
  const [doneMap, setDoneMap] = useState<Partial<Record<DemoToolId, boolean>>>({});
  const [scanPulse, setScanPulse] = useState(0);

  // Interactive context states with real inline Undo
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
  const [ctxOpen, setCtxOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(true);

  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

  useEffect(() => {
    setCtxFeedback(null);
  }, [activeTool, settingsOpen]);

  useEffect(() => {
    if (!externalTrigger) return;
    if (externalTrigger.kind === "settings") {
      setSettingsOpen(true);
    } else if (externalTrigger.kind === "update") {
      setSettingsOpen(false);
      onSelectTool("agy");
      setVersions((v) => ({ ...v, agy: DEMO_TOOLS.agy.current }));
      setDoneMap((d) => ({ ...d, agy: false }));
      setTimeout(() => startSimulatedUpdate("agy"), 60);
    } else if (externalTrigger.kind === "context") {
      setSettingsOpen(false);
      onSelectTool("codex");
      setCtxOpen(true);
      setNotesOpen(false);
    } else if (externalTrigger.kind === "notes") {
      setSettingsOpen(false);
      onSelectTool("agy");
      setNotesOpen(true);
    }
  }, [externalTrigger]);

  function startSimulatedUpdate(id: DemoToolId) {
    if (runningId) return;
    if (timerRef.current) window.clearInterval(timerRef.current);
    const totalMb = DEMO_TOOLS[id].downloadMb;
    setRunningId(id);
    setDoneMap((d) => ({ ...d, [id]: false }));
    let tick = 0;
    let bytes = 0;
    const history: number[] = [0.8, 2.4];
    setRunState({
      phase: "preparing",
      speedMbps: 0,
      bytesMb: 0,
      history,
      elapsed: 0.2,
    });

    timerRef.current = window.setInterval(() => {
      tick += 1;
      const elapsed = tick * 0.16;
      if (tick <= 3) {
        setRunState({
          phase: "preparing",
          speedMbps: 0,
          bytesMb: 0,
          history: [0.4, 0.8],
          elapsed,
        });
        return;
      }
      if (bytes < totalMb) {
        const wave = 8.4 + Math.sin(tick * 0.65) * 3.1 + (tick % 3 === 0 ? 1.6 : -0.6);
        const speed = Math.max(4.2, wave);
        bytes = Math.min(totalMb, bytes + speed * 0.19);
        history.push(speed);
        if (history.length > 26) history.shift();
        setRunState({
          phase: "updating",
          speedMbps: speed,
          bytesMb: bytes,
          history: [...history],
          elapsed,
        });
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
      setVersions((v) => ({ ...v, [id]: DEMO_TOOLS[id].latest }));
      setDoneMap((d) => ({ ...d, [id]: true }));
      setRunningId(null);
      setRunState(null);
    }, 160);
  }

  const tool = DEMO_TOOLS[activeTool];
  const curVer = versions[activeTool];
  const hasUpdate = curVer !== tool.latest;
  const isRunningHere = runningId === activeTool;

  const updatableCount = DEMO_TOOL_IDS.filter(
    (id) => versions[id] !== DEMO_TOOLS[id].latest,
  ).length;

  const palette = CELESTIAL_PALETTES[activeTool];
  const scene: UpdateScene = useMemo(() => {
    if (isRunningHere) return "running";
    if (doneMap[activeTool]) return "success";
    if (hasUpdate) return "ready";
    return "quiet";
  }, [activeTool, doneMap, hasUpdate, isRunningHere]);

  const codexWin =
    codexPreset === "256" ? 256 : codexPreset === "512" ? 512 : 272;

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
        <div className="stage-hdr-right">
          <span className="stage-hdr-status">
            {runningId
              ? `正在更新 ${DEMO_TOOLS[runningId].name}`
              : updatableCount > 0
                ? `${updatableCount} 款可更新`
                : "5 款均为最新"}
          </span>
          {updatableCount > 0 && !runningId && (
            <button
              type="button"
              className="stage-hdr-btn"
              onClick={() => {
                const next = DEMO_TOOL_IDS.find(
                  (id) => versions[id] !== DEMO_TOOLS[id].latest,
                );
                if (next) {
                  setSettingsOpen(false);
                  onSelectTool(next);
                  startSimulatedUpdate(next);
                }
              }}
            >
              全部更新 · {updatableCount}
            </button>
          )}
          <button
            type="button"
            className="stage-hdr-ico"
            title="模拟重新扫描光波"
            aria-label="模拟重新扫描"
            onClick={() => setScanPulse((n) => n + 1)}
          >
            <RefreshIcon />
          </button>
        </div>
      </div>

      <div className="stage-spread">
        <aside className="stage-rail">
          <nav aria-label="模拟侧栏 CLI 列表">
            {DEMO_TOOL_IDS.map((id) => {
              const t = DEMO_TOOLS[id];
              const v = versions[id];
              const upd = v !== t.latest;
              const sel = !settingsOpen && activeTool === id;
              const p = CELESTIAL_PALETTES[id];
              return (
                <button
                  key={id}
                  type="button"
                  className={"stage-row" + (sel ? " selected" : "")}
                  style={{ "--row-col": p.hex } as React.CSSProperties}
                  onClick={() => {
                    setSettingsOpen(false);
                    onSelectTool(id);
                  }}
                >
                  <span className="stage-needle" aria-hidden="true" />
                  <span className="stage-row-logo">
                    <Logo id={id} />
                  </span>
                  <span className="stage-row-text">
                    <span className="stage-row-name">{t.name}</span>
                    <span className="stage-row-sub">
                      {runningId === id
                        ? "正在更新…"
                        : upd
                          ? `v${v} → ${t.latest}`
                          : `v${v}`}
                    </span>
                  </span>
                  {upd && runningId !== id && (
                    <span className="stage-dot" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="stage-rail-foot">
            <button
              type="button"
              className={"stage-foot-btn" + (settingsOpen ? " selected" : "")}
              onClick={() => setSettingsOpen((v) => !v)}
            >
              <span className="stage-needle" aria-hidden="true" />
              <SettingsIcon />
              <span>设置</span>
            </button>
          </div>
        </aside>

        <div className="stage-host">
          {settingsOpen ? (
            <DemoSettingsAstrolabe
              onBack={() => setSettingsOpen(false)}
              reduced={reduced}
            />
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
                <div className="stage-detail-head">
                  <span className="stage-hero-logo">
                    <Logo id={activeTool} />
                  </span>
                  <h3>{tool.name}</h3>
                </div>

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
                        <code className="hero with-bar">{tool.latest}</code>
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
                        disabled={Boolean(runningId)}
                        onClick={() => startSimulatedUpdate(activeTool)}
                      >
                        更新至 {tool.latest}
                      </button>
                    ) : doneMap[activeTool] ? (
                      <div className="stage-done-row">
                        <span className="stage-ok">✓ 已完成更新，版本复核通过</span>
                        <button
                          type="button"
                          className="stage-replay"
                          onClick={() => {
                            setVersions((v) => ({
                              ...v,
                              [activeTool]: DEMO_TOOLS[activeTool].current,
                            }));
                            setDoneMap((d) => ({ ...d, [activeTool]: false }));
                          }}
                        >
                          重播体验
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>

                {(activeTool === "codex" ||
                  activeTool === "opencode" ||
                  activeTool === "kimi") && (
                  <details
                    className="stage-fold"
                    open={ctxOpen}
                    onToggle={(e) => setCtxOpen(e.currentTarget.open)}
                  >
                    <summary>
                      <span>
                        {activeTool === "codex"
                          ? "上下文窗口"
                          : activeTool === "opencode"
                            ? "上下文与压缩"
                            : "自动压缩策略"}
                      </span>
                      <span className="stage-fold-meta accent">
                        {activeTool === "codex"
                          ? `gpt-6.3-astra · ${codexWin}k`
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
                            <span>
                              gpt-6.3-astra <small>主模型</small>
                            </span>
                            <span className="demo-codex-num">
                              <strong>{codexWin}k</strong> / 872k
                            </span>
                          </div>
                          <div className="demo-gauge">
                            <div
                              className="demo-gauge-fill"
                              style={{ width: `${(codexWin / 872) * 100}%` }}
                            />
                          </div>
                          <div className="demo-blade-row">
                            <div className="demo-blade">
                              {(
                                [
                                  ["256", "256k"],
                                  ["512", "512k"],
                                  ["default", "默认 272k"],
                                ] as const
                              ).map(([val, lbl]) => (
                                <button
                                  key={val}
                                  type="button"
                                  className={codexPreset === val ? "on" : ""}
                                  onClick={() => {
                                    const prev = codexPreset;
                                    if (prev === val) return;
                                    setCodexPreset(val);
                                    setCtxFeedback({
                                      msg:
                                        val === "default"
                                          ? "已恢复默认窗口"
                                          : `已写入独立清单为 ${val}k（未改动 config.toml）`,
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
                              {codexPreset === "256"
                                ? "压缩 220k"
                                : codexPreset === "512"
                                  ? "压缩 440k"
                                  : "自动补齐新模型"}
                            </span>
                          </div>
                        </div>
                      )}

                      {activeTool === "opencode" && (
                        <div className="demo-ctx-rows">
                          <div className="demo-ctx-row">
                            <span>自动压缩</span>
                            <div className="demo-blade">
                              {(
                                [
                                  [true, "开启"],
                                  [false, "关闭"],
                                ] as const
                              ).map(([v, lbl]) => (
                                <button
                                  key={lbl}
                                  type="button"
                                  className={ocAuto === v ? "on" : ""}
                                  onClick={() => {
                                    const prev = ocAuto;
                                    if (prev === v) return;
                                    setOcAuto(v);
                                    setCtxFeedback({
                                      msg: "已无损更新 opencode.jsonc（注释保留）",
                                      undo: () => {
                                        setOcAuto(prev);
                                        setCtxFeedback({ msg: "已撤回本次修改" });
                                      },
                                    });
                                  }}
                                >
                                  {lbl}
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
                                    const prev = ocBuf;
                                    if (prev === v) return;
                                    setOcBuf(v);
                                    setCtxFeedback({
                                      msg: v
                                        ? `触发缓冲已设为 ${v}`
                                        : "触发缓冲已恢复默认",
                                      undo: () => {
                                        setOcBuf(prev);
                                        setCtxFeedback({ msg: "已撤回本次修改" });
                                      },
                                    });
                                  }}
                                >
                                  {v || "默认"}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="demo-ctx-row">
                            <span>保留对话</span>
                            <div className="demo-blade">
                              {[10000, 15000, 30000, 50000].map((v) => (
                                <button
                                  key={v}
                                  type="button"
                                  className={ocKeep === v ? "on" : ""}
                                  onClick={() => {
                                    const prev = ocKeep;
                                    if (prev === v) return;
                                    setOcKeep(v);
                                    setCtxFeedback({
                                      msg: `保留对话已设为 ${v / 1000}k`,
                                      undo: () => {
                                        setOcKeep(prev);
                                        setCtxFeedback({ msg: "已撤回本次修改" });
                                      },
                                    });
                                  }}
                                >
                                  {v / 1000}k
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
                              {(
                                [
                                  [null, "默认"],
                                  [0.75, "75%"],
                                  [0.85, "85%"],
                                  [0.92, "92%"],
                                ] as const
                              ).map(([v, lbl]) => (
                                <button
                                  key={lbl}
                                  type="button"
                                  className={kimiRatio === v ? "on" : ""}
                                  onClick={() => {
                                    const prev = kimiRatio;
                                    if (prev === v) return;
                                    setKimiRatio(v);
                                    setCtxFeedback({
                                      msg: v
                                        ? `触发比例已写入 ${Math.round(v * 100)}%（钩子未改动）`
                                        : "触发比例已恢复默认",
                                      undo: () => {
                                        setKimiRatio(prev);
                                        setCtxFeedback({ msg: "已撤回本次修改" });
                                      },
                                    });
                                  }}
                                >
                                  {lbl}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="demo-ctx-row">
                            <span>预留输出</span>
                            <div className="demo-blade">
                              {(
                                [
                                  [null, "默认"],
                                  [32000, "32k"],
                                  [50000, "50k"],
                                  [64000, "64k"],
                                ] as const
                              ).map(([v, lbl]) => (
                                <button
                                  key={lbl}
                                  type="button"
                                  className={kimiReserved === v ? "on" : ""}
                                  onClick={() => {
                                    const prev = kimiReserved;
                                    if (prev === v) return;
                                    setKimiReserved(v);
                                    setCtxFeedback({
                                      msg: v
                                        ? `预留输出已写入 ${v / 1000}k`
                                        : "预留输出已恢复默认",
                                      undo: () => {
                                        setKimiReserved(prev);
                                        setCtxFeedback({ msg: "已撤回本次修改" });
                                      },
                                    });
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
                            <button type="button" onClick={ctxFeedback.undo}>
                              撤回
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </details>
                )}

                <details
                  className="stage-fold"
                  open={notesOpen}
                  onToggle={(e) => setNotesOpen(e.currentTarget.open)}
                >
                  <summary>
                    <span>更新说明</span>
                    <span className="stage-fold-meta">
                      中文摘要 · v{tool.latest}
                      <ChevronIcon />
                    </span>
                  </summary>
                  <div className="stage-fold-body">
                    <DemoOrbitalTrack lead={tool.lead} changes={tool.changes} />
                  </div>
                </details>

                <div className="stage-footnote">
                  <span>{tool.channel}</span>
                  <span>·</span>
                  <span>安装位置与历史</span>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
