import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { OrbitMark } from "./Icons";
import { OrbitalTrack } from "./Notes";
import { ORBIT_CHANGELOG } from "./changelog";
import { type AppUpdate, type NetworkDiagnose } from "./library";

const APP_VERSION = "0.5.1";

function openProjectLink(kind: "repo" | "releases" | "issues" | "website") {
  invoke("project_link", { kind }).catch((e) => {
    console.error("打开项目链接失败", e);
  });
}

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
  id: "network" | "repo" | "log" | "website";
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
    rxRatio: 0.34,
    ryRatio: 0.255,
    tilt: -0.18,
    period: 56000,
    startAngle: -2.42,
  },
  {
    id: "log",
    label: "更新日志",
    tint: "#ffd08c",
    rxRatio: 0.39,
    ryRatio: 0.295,
    tilt: -0.1,
    period: 56000,
    startAngle: 2.34,
  },
  {
    id: "website",
    label: "官方网站",
    tint: "#6ee7c8",
    rxRatio: 0.43,
    ryRatio: 0.33,
    tilt: 0.16,
    period: 56000,
    startAngle: -0.78,
  },
  {
    id: "repo",
    label: "开源仓库",
    tint: "#c4a8ff",
    rxRatio: 0.46,
    ryRatio: 0.35,
    tilt: 0.1,
    period: 56000,
    startAngle: 0.78,
  },
];
type Satellite = SatelliteSpec["id"];

type Point = { x: number; y: number };
type PopoverPos = {
  left: number;
  top: number;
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

  let best = { x: pad, y: pad, score: Infinity };
  for (const cand of rawCandidates) {
    const x = clampX(cand.x);
    const y = clampY(cand.y);
    // Compute penetration into the central Orbit logo zone: zero-overlap positions always win;
    // on very tight viewports fall back to the corner with minimal overlap rather than covering center.
    const nearestX = Math.max(x, Math.min(cx, x + pw));
    const nearestY = Math.max(y, Math.min(cy, y + ph));
    const coreDist = Math.hypot(cx - nearestX, cy - nearestY);
    const corePen = Math.max(0, coreR - coreDist);
    let score = corePen > 0 ? 50000 + corePen * 400 : 0;
    if (circleRectOverlap(sx, sy, satR, x, y, pw, ph)) score += 2400;
    const pcx = x + pw / 2;
    const pcy = y + ph / 2;
    score += Math.hypot(pcx - sx, pcy - sy);
    const outDot = (pcx - cx) * (sx - cx) + (pcy - cy) * (sy - cy);
    if (outDot < 0) score += 90;
    if (score < best.score) best = { x, y, score };
  }

  return {
    left: best.x,
    top: best.y,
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
      // The tilted ellipse also projects part of its long axis vertically; reserve 72px for sat-sub.
      const verticalLimit = Math.sqrt(Math.max(0,
        (H / 2 - 72) ** 2 - (rx * Math.sin(s.tilt)) ** 2,
      )) / Math.cos(s.tilt);
      const ry = Math.min(Math.max(96, H * s.ryRatio), verticalLimit);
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
  onOpenUpdate,
  onFoundUpdate,
  onApplyProxy,
  onClose,
}: {
  currentProxy: string;
  busy: boolean;
  stationary: boolean;
  appUpdate?: AppUpdate | null;
  onOpenUpdate?: () => void;
  onFoundUpdate?: (u: AppUpdate) => void;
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
  const [diag, setDiag] = useState<NetworkDiagnose | null>(null);
  const [diagErr, setDiagErr] = useState("");
  const [testing, setTesting] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateCheckHint, setUpdateCheckHint] = useState("");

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
  }, [selected, anchor, mode, dirty, diag, diagErr, testing]);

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
      setDiag(null);
      setDiagErr("");
    }
    select(null);
    pin(false);
    trigger.current?.focus({ preventScroll: true });
  }

  const escStateRef = useRef({ testing, view, logOrigin, selected, dismiss, onClose });
  escStateRef.current = { testing, view, logOrigin, selected, dismiss, onClose };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const st = escStateRef.current;
      if (st.testing) return;
      if (st.view === "changelog") setView(st.logOrigin);
      else if (st.view === "about") setView("main");
      else if (st.selected) st.dismiss();
      else st.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const invalid =
    mode === "manual" &&
    (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535);

  async function runDiagnose() {
    if (invalid || testing) return;
    setDiag(null);
    setDiagErr("");
    setTesting(true);
    try {
      const res = await invoke<NetworkDiagnose>("diagnose", {
        proxy: value,
      });
      setDiag(res);
    } catch (e) {
      setDiagErr(String(e));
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

  async function handleCheckAppUpdate(e: React.MouseEvent) {
    e.stopPropagation();
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    setUpdateCheckHint("");
    try {
      const res = await invoke<AppUpdate | null>("check_app_update", {
        proxy: currentProxy,
      });
      if (res) {
        onFoundUpdate?.(res);
        setUpdateCheckHint(`发现新版 v${res.latest}`);
      } else {
        setUpdateCheckHint("已是最新");
      }
    } catch {
      setUpdateCheckHint("检查失败");
    } finally {
      setCheckingUpdate(false);
    }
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
                    <g className="orbit-plane" fill="none">
                      {/* 无轨引力星盘：零椭圆轨道线、零实线弧尾，仅保留渐隐星尘微粒 */}
                      <g className="orbit-wake">
                        {[
                          { a: 0.14, w: 3.1, o: 0.72 },
                          { a: 0.27, w: 2.5, o: 0.54 },
                          { a: 0.43, w: 2.0, o: 0.36 },
                          { a: 0.62, w: 1.5, o: 0.21 },
                          { a: 0.84, w: 1.1, o: 0.11 },
                        ].map((d) => (
                          <circle
                            key={d.a}
                            cx={100 * Math.cos(d.a)}
                            cy={-100 * Math.sin(d.a)}
                            r=".01"
                            stroke={tint}
                            strokeWidth={d.w}
                            strokeLinecap="round"
                            opacity={d.o}
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                      </g>
                    </g>
                  </g>
                );
              })}
            </svg>

            <div className="orbit-core-wrap">
              <button
                type="button"
                className="orbit-core"
                aria-label={appUpdate ? `发现 Orbit 新版本 v${appUpdate.latest}` : "关于 Orbit"}
                disabled={dirty || testing}
                onClick={() => (appUpdate && onOpenUpdate ? onOpenUpdate() : navigate("about"))}
              >
                <span className="core-corona" aria-hidden="true" />
                <OrbitMark />
                <strong>Orbit</strong>
                <small className={appUpdate ? "has-update" : ""}>
                  {appUpdate ? `v${APP_VERSION} → ${appUpdate.latest}` : `v${APP_VERSION}`}
                </small>
                <span className="core-cue">{appUpdate ? "立即更新 ›" : "关于 Orbit ›"}</span>
              </button>
              {!appUpdate && (
                <button
                  type="button"
                  className="core-check-btn"
                  disabled={checkingUpdate || dirty || testing}
                  onClick={handleCheckAppUpdate}
                >
                  {checkingUpdate
                    ? "正在检查新版…"
                    : updateCheckHint || "检查新版"}
                </button>
              )}
            </div>

            {/* 无轨多倾角公转微行星（按高频主次配权；悬停看注记，外链与日志单击直达） */}
            {satellites.map(({ id, label, tint }) => {
              const netModeLabel =
                currentProxy === "direct"
                  ? "直连"
                  : currentProxy.startsWith("http://127.0.0.1:")
                    ? `代理 :${currentProxy.split(":")[2]}`
                    : "自动代理";
              const netDiagTag = diag
                ? diag.ok
                  ? ` · ${diag.probes.filter((p) => p.ok).length} 源可达`
                  : " · 连通受限"
                : "";
              const satSub =
                id === "network"
                  ? `${netModeLabel}${netDiagTag}`
                  : id === "website"
                    ? "orbit.captainxq.me"
                    : id === "log"
                      ? appUpdate
                        ? `v${appUpdate.latest} 可用`
                        : `v${APP_VERSION}`
                      : "GitHub";
              return (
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
                    if (id === "log") {
                      return navigate("changelog");
                    }
                    if (id === "repo") {
                      return openProjectLink("repo");
                    }
                    if (id === "website") {
                      return openProjectLink("website");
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
                  <span className="sat-cap">
                    <span className="sat-name">{label}</span>
                    <span className="sat-sub">{satSub}</span>
                  </span>
                </button>
              );
            })}

            {/* 原处展开的精雕星图注记浮层（绝不遮盖中心 Logo） */}
            {selected && activeSpec && (
              <section
                key={selected}
                ref={panelRef}
                tabIndex={-1}
                className={
                  "orbit-panel" +
                  (selected === "network" && diag ? " has-diag" : "")
                }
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
                        (selected === "network" && diag?.ok ? " is-ok" : "")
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
                            setDiag(null);
                            setDiagErr("");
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
                            setDiag(null);
                            setDiagErr("");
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

                    {diag && (
                      <div className="op-diag-box" role="status">
                        <div className={"op-diag-head " + (diag.ok ? "ok" : "err")}>
                          <span
                            className="op-diag-route"
                            title={diag.routeEndpoint || diag.route}
                          >
                            {diag.ok ? "✓ " : "✕ "}
                            {diag.route}
                            {diag.routeEndpoint && (
                              <span className="op-diag-ep">
                                {diag.routeEndpoint.replace(/^http:\/\//, "")}
                              </span>
                            )}
                          </span>
                          <span className="op-diag-ms">{diag.totalMs} ms</span>
                        </div>
                        <div className="op-probe-grid">
                          {diag.probes.map((p) => (
                            <div
                              key={p.id}
                              className={"op-probe-row " + (p.ok ? "ok" : "err")}
                            >
                              <span className="op-probe-name">
                                <i className="op-probe-dot" aria-hidden="true" />
                                {p.label}
                              </span>
                              <span className="op-probe-val">
                                {p.ok
                                  ? p.ms !== undefined
                                    ? `${p.ms} ms`
                                    : "可达"
                                  : p.detail || "失败"}
                              </span>
                            </div>
                          ))}
                        </div>
                        {diag.envProxy &&
                          diag.systemProxy &&
                          diag.envProxy !== diag.systemProxy && (
                            <p className="op-diag-env">
                              进程 {diag.envProxy.replace(/^http:\/\//, "")} ≠ 系统{" "}
                              {diag.systemProxy.replace(/^http:\/\//, "")}
                            </p>
                          )}
                        {diag.hint && <p className="op-diag-hint">{diag.hint}</p>}
                      </div>
                    )}
                    {diagErr && (
                      <div
                        title={diagErr}
                        role="status"
                        className="op-diag err"
                      >
                        ✕ {diagErr}
                      </div>
                    )}
                  </div>
                ) : selected === "website" ? (
                  <div className="op-body">
                    <div className="op-repo-meta">
                      <code>orbit.captainxq.me</code>
                      <span>官网</span>
                    </div>
                    <p className="op-log-lead">
                      提供 Windows 与 macOS 双端安装包、SHA-256 校验指引与在线交互演示。
                    </p>
                    <div className="op-actions">
                      <button
                        type="button"
                        className="op-primary"
                        onClick={() => openProjectLink("website")}
                      >
                        访问官方网站 ↗
                      </button>
                    </div>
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
                        onClick={() =>
                          appUpdate && onOpenUpdate
                            ? onOpenUpdate()
                            : openProjectLink("releases")
                        }
                      >
                        {appUpdate ? `更新至 v${appUpdate.latest}` : "发布页 ↗"}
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
                <button
                  type="button"
                  className="about-status has-update"
                  onClick={() =>
                    onOpenUpdate ? onOpenUpdate() : openProjectLink("releases")
                  }
                >
                  更新至 v{appUpdate.latest}
                </button>
              ) : (
                <span className="about-status">已是最新</span>
              )}
            </div>
            <p>让你的 AI CLI，始终在轨。</p>
            <nav aria-label="Orbit 项目">
              <button type="button" onClick={() => openProjectLink("website")}>官方网站 ↗</button>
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
