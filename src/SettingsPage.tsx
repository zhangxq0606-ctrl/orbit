import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { OrbitMark } from "./Icons";
import { OrbitalTrack } from "./Notes";
import { type AppUpdate } from "./library";

const APP_VERSION = "0.2.0";

function openProjectLink(kind: "repo" | "releases" | "issues") {
  invoke("project_link", { kind }).catch((e) => {
    console.error("打开项目链接失败", e);
  });
}

const ORBIT_CHANGELOG = [
  {
    version: "v0.2.0",
    lead: "单核聚焦 AI CLI 全生命周期：支持受控一键安装与干净卸载、光学天体环绕设置页、原生最大化星轨开屏与五款官方源统一。",
    entries: [
      {
        kind: "feat" as const,
        text: "**受控一键安装与干净卸载** 支持 npm、WinGet 与 Homebrew 渠道直接安装未装工具，或干净卸载程序本体且绝不触碰个人配置与密钥。",
      },
      {
        kind: "feat" as const,
        text: "**光学星盘设置与多版日志** 设置页升级为三维深空星盘，原处展开悬浮浮层并保留多版本更新日志；启动采用零白屏最大化星轨揭幕。",
      },
      {
        kind: "feat" as const,
        text: "**上下文调校体验重构** Codex 自动静默补齐新模型缓存，Kimi 与 OpenCode 支持一键点回默认，修改后就地提供轻撤回。",
      },
      {
        kind: "fix" as const,
        text: "**多环境兼容与全源统一** Windows 放宽非默认 npm 全局目录（nvm-windows / fnm / 自定义前缀）识别，Antigravity 切至官方 GitHub 发布源实时同步日志。",
      },
    ],
  },
  {
    version: "v0.1.1",
    lead: "缩小黑洞画布，降低显存占用与安装包体积。",
    entries: [
      {
        kind: "feat" as const,
        text: "**黑洞画布局部化与离屏缓存** 将实时画布裁回右上角局部并缓存静态光环层，窗口隐藏或切入设置页自动释放显存缓冲。",
      },
      {
        kind: "feat" as const,
        text: "**星球与星空贴图无损重采样** 五款星球与底图按高清窗口比例重采样，安装包瘦身约 1 MB，切页显存占用更轻。",
      },
      {
        kind: "feat" as const,
        text: "**星轨遥测与全局设置** 无框实时网速曲线、全干线连通性测试、五款官方矢量标志与失败就地分层诊断。",
      },
      {
        kind: "fix" as const,
        text: "**全量代理与多渠道可靠性** 覆盖 `.npmrc` 静态代理优先级，双端兼容原生 / npm / Homebrew / WinGet 更新与防锁保护。",
      },
    ],
  },
  {
    version: "v0.1.0",
    lead: "首个公开内测版，支持 Windows x64 和 macOS Apple Silicon。",
    entries: [
      {
        kind: "feat" as const,
        text: "**五款 CLI 巡检** 集中检查 Codex、Claude Code、Antigravity、OpenCode 和 Kimi Code 的安装与版本状态。",
      },
      {
        kind: "feat" as const,
        text: "**中文摘要** 阅读版本更新要点，随时对照官方原文。",
      },
    ],
  },
];

function ProbeIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5M19.1 4.9c3.9 3.9 3.9 10.2 0 14.1M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
      <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

type SatelliteSpec = {
  id: "network" | "repo" | "log";
  label: string;
  tint: string;
  rxRatio: number;
  ryRatio: number;
  tilt: number; // radians
  period: number; // ms per revolution
  startAngle: number;
};

const satellites: readonly SatelliteSpec[] = [
  {
    id: "network",
    label: "网络连接",
    tint: "#78dcff",
    rxRatio: 0.40,
    ryRatio: 0.30,
    tilt: -0.21,
    period: 48000,
    startAngle: -2.42,
  },
  {
    id: "repo",
    label: "开源仓库",
    tint: "#c4a8ff",
    rxRatio: 0.47,
    ryRatio: 0.36,
    tilt: 0.14,
    period: 64000,
    startAngle: -0.44,
  },
  {
    id: "log",
    label: "更新日志",
    tint: "#ffd08c",
    rxRatio: 0.435,
    ryRatio: 0.33,
    tilt: -0.07,
    period: 56000,
    startAngle: 1.56,
  },
];
type Satellite = SatelliteSpec["id"];

type Point = { x: number; y: number };
type PopoverPos = {
  left: number;
  top: number;
  lineFrom: Point;
  lineTo: Point;
};

function orbitPoint(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  tilt: number,
  angle: number,
) {
  const lx = rx * Math.cos(angle);
  const ly = ry * Math.sin(angle);
  const cosT = Math.cos(tilt);
  const sinT = Math.sin(tilt);
  return {
    x: cx + lx * cosT - ly * sinT,
    y: cy + lx * sinT + ly * cosT,
    depth: Math.sin(angle),
  };
}

function circleRectOverlap(
  cx: number,
  cy: number,
  r: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
) {
  const nearestX = Math.max(rx, Math.min(cx, rx + rw));
  const nearestY = Math.max(ry, Math.min(cy, ry + rh));
  const dx = cx - nearestX;
  const dy = cy - nearestY;
  return dx * dx + dy * dy < r * r;
}

function computePopoverPosition(
  W: number,
  H: number,
  sx: number,
  sy: number,
  pw: number,
  ph: number,
): PopoverPos {
  const cx = W / 2;
  const cy = H / 2;
  const pad = 12;
  const gap = 48;
  const coreR = H < 500 ? 74 : 94;
  const satR = 46;

  const clampX = (x: number) => Math.max(pad, Math.min(W - pw - pad, x));
  const clampY = (y: number) => Math.max(pad, Math.min(H - ph - pad, y));

  const rawCandidates: Point[] = [
    { x: sx - pw / 2, y: pad },
    { x: sx - pw / 2, y: H - ph - pad },
    { x: pad, y: sy - ph / 2 },
    { x: W - pw - pad, y: sy - ph / 2 },
    ...[pad, W - pw - pad].flatMap(x => [pad, H - ph - pad].map(y => ({ x, y }))),
    { x: sx + gap, y: sy - ph / 2 },
    { x: sx - pw - gap, y: sy - ph / 2 },
    { x: sx - pw / 2, y: sy + gap + 12 },
    { x: sx - pw / 2, y: sy - ph - gap },
    { x: sx + gap * 0.7, y: sy + gap * 0.8 },
    { x: sx - pw - gap * 0.7, y: sy + gap * 0.8 },
    { x: sx + gap * 0.7, y: sy - ph - gap * 0.8 },
    { x: sx - pw - gap * 0.7, y: sy - ph - gap * 0.8 },
    { x: sx < cx ? pad : W - pw - pad, y: sy < cy ? pad : H - ph - pad },
  ];

  let best = { x: clampX(sx + gap), y: clampY(sy - ph / 2), score: Infinity };
  for (const cand of rawCandidates) {
    const x = clampX(cand.x);
    const y = clampY(cand.y);
    if (circleRectOverlap(cx, cy, coreR, x, y, pw, ph)) continue;
    let score = 0;
    if (circleRectOverlap(sx, sy, satR, x, y, pw, ph)) score += 2400;
    const pcx = x + pw / 2;
    const pcy = y + ph / 2;
    score += Math.hypot(pcx - sx, pcy - sy);
    const outDot = (pcx - cx) * (sx - cx) + (pcy - cy) * (sy - cy);
    if (outDot < 0) score += 90;
    if (score < best.score) best = { x, y, score };
  }

  const anchorX = Math.max(best.x + 14, Math.min(best.x + pw - 14, sx));
  const anchorY = Math.max(best.y + 14, Math.min(best.y + ph - 14, sy));
  const dx = anchorX - sx;
  const dy = anchorY - sy;
  const dist = Math.hypot(dx, dy) || 1;
  const startOffset = Math.min(22, dist * 0.35);

  return {
    left: best.x,
    top: best.y,
    lineFrom: {
      x: sx + (dx / dist) * startOffset,
      y: sy + (dy / dist) * startOffset,
    },
    lineTo: { x: anchorX, y: anchorY },
  };
}

function useSolarSystem(
  stationary: boolean,
  docking: boolean,
  selected: Satellite | null,
  onSelectedPos: (pt: Point, size: { w: number; h: number }) => void,
) {
  const stageRef = useRef<HTMLDivElement>(null);
  const anglesRef = useRef<number[]>(satellites.map((s) => s.startAngle));
  const speedRef = useRef(0);
  const selectedRef = useRef<Satellite | null>(selected);
  const cbRef = useRef(onSelectedPos);
  selectedRef.current = selected;
  cbRef.current = onSelectedPos;

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const tracks = stage.querySelectorAll<SVGGElement>(".orbit-plane");
    const wakes = stage.querySelectorAll<SVGGElement>(".orbit-wake");
    const bodies = stage.querySelectorAll<HTMLElement>(".satellite");

    let frame = 0;
    let last = performance.now();
    let W = 0;
    let H = 0;

    const radii = (s: SatelliteSpec) => {
      const rx = Math.min(W * s.rxRatio, W / 2 - 50, H * .88);
      // The tilted ellipse also projects part of its long axis vertically.
      const verticalLimit = Math.sqrt(Math.max(0,
        (H / 2 - 56) ** 2 - (rx * Math.sin(s.tilt)) ** 2,
      )) / Math.cos(s.tilt);
      const ry = Math.min(Math.max(108, H * s.ryRatio), verticalLimit);
      return { rx, ry };
    };

    const draw = () => {
      if (W <= 0 || H <= 0) return;
      const cx = W / 2;
      const cy = H / 2;

      satellites.forEach((spec, i) => {
        const { rx, ry } = radii(spec);
        const angle = anglesRef.current[i];
        const pt = orbitPoint(cx, cy, rx, ry, spec.tilt, angle);

        // Rotate the wake in the circular plane before projecting it onto the ellipse.
        wakes[i].setAttribute("transform", `rotate(${angle * 180 / Math.PI})`);

        const body = bodies[i];
        if (body) {
          const isSel = selectedRef.current === spec.id;
          const depthScale = isSel ? 1.08 : 0.93 + pt.depth * 0.14;
          const depthOpacity =
            selectedRef.current && !isSel
              ? 0.22
              : isSel
                ? 1
                : 0.78 + (pt.depth + 1) * 0.11;
          body.style.setProperty("--sun", `${Math.atan2(cy - pt.y, cx - pt.x)}rad`);
          body.style.transform = `translate3d(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px, 0) translate(-50%, -50%) scale(${depthScale.toFixed(3)})`;
          body.style.opacity = depthOpacity.toFixed(2);
          body.style.zIndex = isSel ? "6" : pt.depth < -0.15 ? "1" : "3";
        }

        if (selectedRef.current === spec.id) {
          cbRef.current({ x: pt.x, y: pt.y }, { w: W, h: H });
        }
      });
    };

    const resize = () => {
      W = stage.clientWidth;
      H = stage.clientHeight;
      tracks.forEach((track, i) => {
        const spec = satellites[i];
        const { rx, ry } = radii(spec);
        track.setAttribute("transform",
          `translate(${W / 2} ${H / 2}) rotate(${spec.tilt * 180 / Math.PI}) scale(${rx / 100} ${ry / 100})`,
        );
      });
      draw();
    };

    const tick = (now: number) => {
      const dt = Math.min(50, now - last);
      last = now;
      speedRef.current +=
        ((docking ? 0 : 1) - speedRef.current) * (1 - Math.exp(-dt / 70));
      satellites.forEach((spec, i) => {
        anglesRef.current[i] +=
          (dt * speedRef.current * Math.PI * 2) / spec.period;
      });
      draw();
      if (!docking || speedRef.current > 0.008) {
        frame = requestAnimationFrame(tick);
      }
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(stage);
    if (!stationary) frame = requestAnimationFrame(tick);

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [stationary, docking, selected]);

  return stageRef;
}

export function SettingsPage({
  currentProxy,
  busy,
  stationary,
  appUpdate,
  onApplyProxy,
  onClose,
}: {
  currentProxy: string;
  busy: boolean;
  stationary: boolean;
  appUpdate?: AppUpdate | null;
  onApplyProxy: (value: string) => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<"main" | "about" | "changelog">("main");
  const [logOrigin, setLogOrigin] = useState<"main" | "about">("about");

  const [mode, setMode] = useState(
    currentProxy.startsWith("http") ? "manual" : currentProxy,
  );
  const [port, setPort] = useState(() =>
    currentProxy.startsWith("http://127.0.0.1:")
      ? currentProxy.split(":")[2]
      : "",
  );
  const [result, setResult] = useState("");
  const [ok, setOk] = useState(true);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    setMode(currentProxy.startsWith("http") ? "manual" : currentProxy);
    setPort(
      currentProxy.startsWith("http://127.0.0.1:")
        ? currentProxy.split(":")[2]
        : "",
    );
  }, [currentProxy]);

  const [selected, select] = useState<Satellite | null>(null);
  const [pinned, pin] = useState(false);
  const [anchor, setAnchor] = useState<{
    pt: Point;
    size: { w: number; h: number };
  } | null>(null);
  const [popPos, setPopPos] = useState<PopoverPos | null>(null);

  const trigger = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const leaveTimer = useRef<number | null>(null);

  const value = mode === "manual" ? "http://127.0.0.1:" + port : mode;
  const dirty = value !== currentProxy;
  const locked = dirty || testing || pinned;

  const clearLeaveTimer = () => {
    if (leaveTimer.current !== null) {
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
  };

  const scheduleSoftClose = () => {
    clearLeaveTimer();
    if (locked) return;
    leaveTimer.current = window.setTimeout(() => {
      select(null);
      leaveTimer.current = null;
    }, 200);
  };

  useEffect(() => () => clearLeaveTimer(), []);

  const stageRef = useSolarSystem(
    stationary || view !== "main",
    selected !== null || view !== "main",
    view === "main" ? selected : null,
    (pt, size) => {
      setAnchor((prev) =>
        prev &&
        Math.abs(prev.pt.x - pt.x) < 0.8 &&
        Math.abs(prev.pt.y - pt.y) < 0.8 &&
        prev.size.w === size.w &&
        prev.size.h === size.h
          ? prev
          : { pt, size },
      );
    },
  );

  useLayoutEffect(() => {
    if (!selected || !anchor) {
      setPopPos(null);
      return;
    }
    const el = panelRef.current;
    const pw = el ? el.offsetWidth : 278;
    const ph = el ? el.offsetHeight : 168;
    setPopPos(
      computePopoverPosition(
        anchor.size.w,
        anchor.size.h,
        anchor.pt.x,
        anchor.pt.y,
        pw,
        ph,
      ),
    );
  }, [selected, anchor, mode, dirty, result, testing]);

  function dismiss() {
    clearLeaveTimer();
    if (testing) return;
    if (dirty) {
      setMode(currentProxy.startsWith("http") ? "manual" : currentProxy);
      setPort(
        currentProxy.startsWith("http://127.0.0.1:")
          ? currentProxy.split(":")[2]
          : "",
      );
      setResult("");
    }
    select(null);
    pin(false);
    trigger.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (testing) return;
        if (view === "changelog") setView(logOrigin);
        else if (view === "about") setView("main");
        else if (selected) dismiss();
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const invalid =
    mode === "manual" &&
    (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535);

  async function runDiagnose() {
    if (invalid || testing) return;
    setResult("");
    setTesting(true);
    try {
      const res = await invoke<string>("diagnose", {
        proxy: value,
      });
      setOk(true);
      setResult(res);
    } catch (e) {
      setOk(false);
      setResult(String(e));
    } finally {
      setTesting(false);
    }
  }

  function navigate(next: typeof view) {
    clearLeaveTimer();
    if (view !== "changelog") setLogOrigin(view);
    select(null);
    pin(false);
    setView(next);
  }

  function handleBack() {
    if (testing || dirty) return;
    if (view === "main") onClose();
    else if (view === "about") navigate("main");
    else navigate(logOrigin);
  }

  const activeSpec = satellites.find((s) => s.id === selected) ?? null;
  const backLabel =
    view === "main"
      ? "返回"
      : view === "about"
        ? "返回设置"
        : logOrigin === "about"
          ? "返回关于"
          : "返回设置";

  return (
    <article
      key={view}
      className="sheet-article settings-sheet"
      data-still={stationary}
      aria-label="设置"
    >
      <div className="settings-sky-layer" aria-hidden="true" />
      <div className="sheet-inner settings-inner">
        <header className="settings-head">
          <div className="settings-head-left">
            <button
              type="button"
              className="settings-back"
              disabled={testing || dirty}
              onClick={handleBack}
            >
              <span aria-hidden="true">←</span>
              <span>{backLabel}</span>
            </button>
          </div>
          <h1>
            {view === "main"
              ? "设置"
              : view === "about"
                ? "关于 Orbit"
                : "更新日志"}
          </h1>
          <div className="settings-head-right" aria-hidden="true" />
        </header>

        {view === "main" ? (
          <div
            className="orrery"
            ref={stageRef}
            onClick={(e) => {
              if (
                selected &&
                !dirty &&
                !testing &&
                e.target === e.currentTarget
              ) {
                dismiss();
              }
            }}
          >
            <svg className="orrery-svg" aria-hidden="true">
              {satellites.map(({ id, tint }) => {
                const dimmed = Boolean(selected && selected !== id);
                return (
                  <g
                    key={id}
                    className={"orbit-layer" + (dimmed ? " is-dim" : "")}
                  >
                    <linearGradient id={`wake-${id}`} gradientUnits="userSpaceOnUse"
                      x1="0" y1="-86.603" x2="0" y2="0">
                      <stop stopColor={tint} stopOpacity="0" />
                      <stop offset=".65" stopColor={tint} stopOpacity=".24" />
                      <stop offset="1" stopColor={tint} stopOpacity=".85" />
                    </linearGradient>
                    <g className="orbit-plane" fill="none">
                      <circle r="100" stroke={tint} strokeOpacity=".06" vectorEffect="non-scaling-stroke" />
                      <g className="orbit-wake">
                        <path d="M50 -86.60254 A100 100 0 0 1 100 0"
                          stroke={`url(#wake-${id})`} strokeWidth="1.35" vectorEffect="non-scaling-stroke" />
                        {[.2, .39, .62, .88].map((a, i) => (
                          <circle key={a} cx={100 * Math.cos(a)} cy={-100 * Math.sin(a)}
                            r=".01" stroke={tint} strokeWidth={3 - i * .62}
                            opacity={.76 - i * .18} vectorEffect="non-scaling-stroke" />
                        ))}
                      </g>
                    </g>
                  </g>
                );
              })}

              {selected && popPos && activeSpec && (
                <g className="tether-line">
                  <line
                    x1={popPos.lineFrom.x}
                    y1={popPos.lineFrom.y}
                    x2={popPos.lineTo.x}
                    y2={popPos.lineTo.y}
                    stroke={activeSpec.tint}
                    strokeOpacity="0.52"
                    strokeWidth="1"
                    strokeDasharray="2 3"
                  />
                  <circle
                    cx={popPos.lineTo.x}
                    cy={popPos.lineTo.y}
                    r="2.6"
                    fill={activeSpec.tint}
                    opacity="0.9"
                  />
                </g>
              )}
            </svg>

            <button
              type="button"
              className="orbit-core"
              aria-label="关于 Orbit"
              disabled={dirty || testing}
              onClick={() => navigate("about")}
            >
              <span className="core-corona" aria-hidden="true" />
              <OrbitMark />
              <strong>Orbit</strong>
              <small className={appUpdate ? "has-update" : ""}>v{APP_VERSION}</small>
              <span className="core-cue">关于 Orbit ›</span>
            </button>

            {/* 独立多轨环绕卫星 */}
            {satellites.map(({ id, label, tint }) => (
              <button
                key={id}
                type="button"
                className="satellite"
                aria-label={label}
                data-body={id}
                style={{ "--tint": tint } as React.CSSProperties}
                aria-expanded={selected === id}
                disabled={(dirty || testing) && selected !== id}
                onPointerEnter={(e) => {
                  clearLeaveTimer();
                  if (!locked && e.pointerType === "mouse") {
                    trigger.current = e.currentTarget;
                    select(id);
                  }
                }}
                onPointerLeave={(e) => {
                  if (e.pointerType === "mouse") scheduleSoftClose();
                }}
                onClick={(e) => {
                  clearLeaveTimer();
                  if (id === "log" && pinned && selected === "log") {
                    return navigate("changelog");
                  }
                  if (id === "repo" && pinned && selected === "repo") {
                    return openProjectLink("repo");
                  }
                  trigger.current = e.currentTarget;
                  select(id);
                  pin(true);
                  if (e.detail === 0) {
                    requestAnimationFrame(() => panelRef.current?.focus());
                  }
                }}
              >
                <i aria-hidden="true" />
                <span className="sat-name">{label}</span>
              </button>
            ))}

            {/* 原处展开的精雕星图注记浮层（绝不遮盖中心 Logo） */}
            {selected && activeSpec && (
              <section
                key={selected}
                ref={panelRef}
                tabIndex={-1}
                className="orbit-panel"
                aria-label={activeSpec.label}
                style={
                  {
                    "--panel-tint": activeSpec.tint,
                    left: popPos ? `${popPos.left}px` : undefined,
                    top: popPos ? `${popPos.top}px` : undefined,
                    visibility: popPos ? "visible" : "hidden",
                  } as React.CSSProperties
                }
                onPointerEnter={clearLeaveTimer}
                onPointerLeave={(e) => {
                  if (e.pointerType === "mouse") scheduleSoftClose();
                }}
                onFocus={() => pin(true)}
                onPointerDown={() => pin(true)}
              >
                <header className="op-head">
                  <span className="op-title">
                    <i
                      className={
                        "op-dot" +
                        (selected === "network" && result && ok
                          ? " is-ok"
                          : "")
                      }
                      aria-hidden="true"
                    />
                    <span>{activeSpec.label}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={dirty ? "放弃" : "关闭"}
                    className="op-close"
                    disabled={testing}
                    onClick={dismiss}
                  >
                    {dirty ? "放弃" : "×"}
                  </button>
                </header>

                {selected === "network" ? (
                  <div className="op-body">
                    <div
                      className="op-seg"
                      role="radiogroup"
                      aria-label="连接方式"
                    >
                      {(
                        [
                          ["auto", "自动检测"],
                          ["direct", "直连"],
                          ["manual", "本地代理"],
                        ] as const
                      ).map(([val, text]) => (
                        <button
                          key={val}
                          type="button"
                          role="radio"
                          aria-checked={mode === val}
                          className={mode === val ? "on" : ""}
                          disabled={testing}
                          onClick={() => {
                            setMode(val);
                            setResult("");
                          }}
                        >
                          {text}
                        </button>
                      ))}
                    </div>

                    {mode === "manual" && (
                      <div className="op-port-row">
                        <span className="op-port-prefix">127.0.0.1 :</span>
                        <input
                          aria-label="本机端口"
                          aria-invalid={invalid}
                          inputMode="numeric"
                          className={
                            "op-port-input" +
                            (port && invalid ? " invalid" : "")
                          }
                          value={port}
                          disabled={testing}
                          placeholder="端口"
                          onChange={(e) => {
                            setPort(e.target.value);
                            setResult("");
                          }}
                        />
                        {port && invalid && (
                          <span className="port-inline-err">1–65535</span>
                        )}
                      </div>
                    )}

                    <div className="op-actions">
                      <button
                        type="button"
                        className="op-probe"
                        disabled={invalid || testing}
                        onClick={() => void runDiagnose()}
                      >
                        <ProbeIcon />
                        <span>{testing ? "探测中…" : "测试连通性"}</span>
                      </button>
                      {dirty && (
                        <button
                          type="button"
                          className="op-primary"
                          disabled={invalid || busy || testing}
                          onClick={() => {
                            onApplyProxy(value);
                            onClose();
                          }}
                        >
                          {busy ? "等待任务结束" : "应用并重新检查"}
                        </button>
                      )}
                    </div>

                    {result && (
                      <div
                        title={result}
                        role="status"
                        className={"op-diag " + (ok ? "ok" : "err")}
                      >
                        {ok ? "✓ " : "✕ "}
                        {result}
                      </div>
                    )}
                  </div>
                ) : selected === "repo" ? (
                  <div className="op-body">
                    <div className="op-repo-meta">
                      <code>zhangxq0606-ctrl/orbit</code>
                      <span>MIT</span>
                    </div>
                    <div className="op-repo-links">
                      <button
                        type="button"
                        className="op-primary"
                        onClick={() => openProjectLink("repo")}
                      >
                        打开仓库 ↗
                      </button>
                      <button
                        type="button"
                        className="op-quiet-btn"
                        onClick={() => openProjectLink("releases")}
                      >
                        {appUpdate ? `新版 v${appUpdate.latest} ↗` : "发布页 ↗"}
                      </button>
                      <button
                        type="button"
                        className="op-quiet-btn"
                        onClick={() => openProjectLink("issues")}
                      >
                        反馈 ↗
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="op-body">
                    <div className="op-log-ver">
                      <code>{ORBIT_CHANGELOG[0].version}</code>
                      <span>共 {ORBIT_CHANGELOG.length} 个版本记录</span>
                    </div>
                    <p className="op-log-lead">{ORBIT_CHANGELOG[0].lead}</p>
                    <div className="op-actions">
                      <button
                        type="button"
                        className="op-primary"
                        onClick={() => navigate("changelog")}
                      >
                        浏览全部版本 →
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}
          </div>
        ) : view === "changelog" ? (
          <div className="release-track">
            {ORBIT_CHANGELOG.map(({ version, lead, entries }, index) => (
              <details key={version} open={index === 0}>
                <summary>
                  <ClockIcon />
                  <span>{version}</span>
                  {index === 0 && <small>当前版本</small>}
                </summary>
                <OrbitalTrack lead={lead} entries={entries} />
              </details>
            ))}
          </div>
        ) : (
          <div className="orbit-about">
            <div className="about-emblem">
              <span className="core-corona" aria-hidden="true" />
              <OrbitMark />
            </div>
            <strong>Orbit</strong>
            <div className="about-version">
              <code>v{APP_VERSION}</code>
              {appUpdate ? (
                <button type="button" className="about-status has-update" onClick={() => openProjectLink("releases")}>
                  发现新版 v{appUpdate.latest} ↗
                </button>
              ) : (
                <span className="about-status">已是最新</span>
              )}
            </div>
            <p>让你的 AI CLI，始终在轨。</p>
            <nav aria-label="Orbit 项目">
              <button type="button" onClick={() => navigate("changelog")}>更新日志</button>
              <button type="button" onClick={() => openProjectLink("repo")}>开源仓库 ↗</button>
              <button type="button" onClick={() => openProjectLink("releases")}>版本发布 ↗</button>
              <button type="button" onClick={() => openProjectLink("issues")}>反馈问题 ↗</button>
            </nav>
            <footer>MIT 开源许可 · by 比特海盗</footer>
          </div>
        )}
      </div>
    </article>
  );
}
