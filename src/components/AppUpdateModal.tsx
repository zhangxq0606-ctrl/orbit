import React, { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { CloseIcon } from "../Icons";
import { type AppUpdate } from "../library";

type DownloadedUpdate = {
  version: string;
  fileName: string;
  size: number;
};

type ProgressPayload = {
  stage: string;
  received: number;
  total?: number | null;
};

type UpdatePhase = "idle" | "downloading" | "verifying" | "ready" | "error";

const MAC_QUARANTINE_CMD = "xattr -dr com.apple.quarantine /Applications/Orbit.app";

// --- Exact Arc-Length LUT for Hohmann Transfer Arc: (36, 94) -> ctrl (178, -6) -> (320, 94) ---
const P0: readonly [number, number] = [36, 94];
const P1: readonly [number, number] = [178, -6];
const P2: readonly [number, number] = [320, 94];
const LUT_STEPS = 240;

function bezierPt(t: number): [number, number] {
  const u = 1 - t;
  return [
    u * u * P0[0] + 2 * u * t * P1[0] + t * t * P2[0],
    u * u * P0[1] + 2 * u * t * P1[1] + t * t * P2[1],
  ];
}

const lutT = new Float64Array(LUT_STEPS + 1);
const lutS = new Float64Array(LUT_STEPS + 1);
let TOTAL_ARC_LEN = 0;
{
  let prev = bezierPt(0);
  lutT[0] = 0;
  lutS[0] = 0;
  for (let i = 1; i <= LUT_STEPS; i += 1) {
    const t = i / LUT_STEPS;
    const cur = bezierPt(t);
    TOTAL_ARC_LEN += Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
    lutT[i] = t;
    lutS[i] = TOTAL_ARC_LEN;
    prev = cur;
  }
}

function pointAtFraction(u: number): [number, number] {
  const clamped = Math.max(0, Math.min(1, u));
  const targetS = clamped * TOTAL_ARC_LEN;
  let lo = 0;
  let hi = LUT_STEPS;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lutS[mid] < targetS) lo = mid + 1;
    else hi = mid;
  }
  const i = Math.max(1, lo);
  const s0 = lutS[i - 1];
  const s1 = lutS[i];
  const alpha = s1 > s0 ? (targetS - s0) / (s1 - s0) : 0;
  const t = lutT[i - 1] + (lutT[i] - lutT[i - 1]) * alpha;
  return bezierPt(t);
}

const TICK_COUNT = 21;
const TICK_META = Array.from({ length: TICK_COUNT }, (_, k) => {
  const frac = k / (TICK_COUNT - 1);
  const [x, y] = pointAtFraction(frac);
  const lift = Math.sin(frac * Math.PI) * 9.5;
  return { frac, x, y: y - lift, baseR: k % 5 === 0 ? 1.15 : 0.72 };
});

const RGB_BLUE: readonly [number, number, number] = [138, 180, 255];
const RGB_OK: readonly [number, number, number] = [92, 224, 165];
const RGB_WARN: readonly [number, number, number] = [242, 183, 107];

function rgbStr(c: readonly [number, number, number]): string {
  return `rgb(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])})`;
}

function colorForPhase(phase: UpdatePhase): readonly [number, number, number] {
  if (phase === "ready") return RGB_OK;
  if (phase === "error") return RGB_WARN;
  return RGB_BLUE;
}

function fmtMbNum(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

function fmtSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${fmtMbNum(bytes)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function fmtSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bps / 1024))} KB/s`;
}

export function AppUpdateModal({
  update,
  proxy,
  busy,
  close,
  onInstalled,
}: {
  update: AppUpdate;
  proxy: string;
  busy: boolean;
  close: () => void;
  onInstalled?: (version: string) => void;
}) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const isMac =
    typeof navigator !== "undefined" &&
    `${navigator.platform} ${navigator.userAgent}`.toLowerCase().includes("mac");

  const [phase, setPhase] = useState<UpdatePhase>("idle");
  const [stage, setStage] = useState("");
  const [received, setReceived] = useState(0);
  const [total, setTotal] = useState<number | null>(null);
  const [downloaded, setDownloaded] = useState<DownloadedUpdate | null>(null);
  const [error, setError] = useState("");
  const [installing, setInstalling] = useState(false);
  const [copied, setCopied] = useState(false);
  const [rippleKey, setRippleKey] = useState(0);

  // Refs driven at 60fps without triggering React re-renders
  const arcGlowRef = useRef<SVGPathElement | null>(null);
  const arcMainRef = useRef<SVGPathElement | null>(null);
  const cometGlowRef = useRef<SVGPathElement | null>(null);
  const cometTailRef = useRef<SVGPathElement | null>(null);
  const headGradRef = useRef<SVGLinearGradientElement | null>(null);
  const beadRef = useRef<SVGGElement | null>(null);
  const beadPulseRef = useRef<SVGCircleElement | null>(null);
  const beadHaloRef = useRef<SVGCircleElement | null>(null);
  const beadCoreRef = useRef<SVGCircleElement | null>(null);
  const targetHaloRef = useRef<SVGCircleElement | null>(null);
  const targetCoreRef = useRef<SVGCircleElement | null>(null);
  const gStop0Ref = useRef<SVGStopElement | null>(null);
  const gStop1Ref = useRef<SVGStopElement | null>(null);
  const hStop0Ref = useRef<SVGStopElement | null>(null);
  const sStop0Ref = useRef<SVGStopElement | null>(null);
  const sStop1Ref = useRef<SVGStopElement | null>(null);
  const sStop2Ref = useRef<SVGStopElement | null>(null);
  const cStop1Ref = useRef<SVGStopElement | null>(null);
  const cStop2Ref = useRef<SVGStopElement | null>(null);
  const tickRefs = useRef<(SVGCircleElement | null)[]>([]);
  const pctNumRef = useRef<HTMLSpanElement | null>(null);
  const subStatsRef = useRef<HTMLSpanElement | null>(null);

  const animRef = useRef<{
    phase: UpdatePhase;
    targetProg: number;
    displayProg: number;
    curRgb: [number, number, number];
    received: number;
    total: number | null;
    speedBps: number;
    displaySpeed: number;
    stage: string;
  }>({
    phase: "idle",
    targetProg: 0,
    displayProg: 0,
    curRgb: [...RGB_BLUE],
    received: 0,
    total: null,
    speedBps: 0,
    displaySpeed: 0,
    stage: "",
  });

  const speedRef = useRef<{ bytes: number; time: number; smooth: number }>({
    bytes: 0,
    time: 0,
    smooth: 0,
  });

  useEffect(() => {
    const a = animRef.current;
    a.phase = phase;
    if (phase === "idle") {
      a.targetProg = 0;
    } else if (phase === "verifying" || phase === "ready") {
      a.targetProg = 1;
    } else if (phase === "error" && a.displayProg < 0.06) {
      a.targetProg = 0.36;
    }
  }, [phase]);

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (animRef.current.phase !== "downloading" && animRef.current.phase !== "verifying") {
          close();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      prevFocus?.focus?.();
    };
  }, [close]);

  // 60fps damped orbital transfer loop (interpolates discrete backend chunks into silk-smooth motion)
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

    const frame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      const a = animRef.current;

      if (reduced) {
        a.displayProg = a.targetProg;
        a.displaySpeed = a.speedBps;
        const wc = colorForPhase(a.phase);
        a.curRgb[0] = wc[0];
        a.curRgb[1] = wc[1];
        a.curRgb[2] = wc[2];
      } else {
        const kProg = a.phase === "idle" ? 12 : 8.5;
        a.displayProg += (a.targetProg - a.displayProg) * (1 - Math.exp(-kProg * dt));
        if (Math.abs(a.targetProg - a.displayProg) < 0.0004) {
          a.displayProg = a.targetProg;
        }
        a.displaySpeed += (a.speedBps - a.displaySpeed) * (1 - Math.exp(-4.5 * dt));

        const wc = colorForPhase(a.phase);
        const kCol = 1 - Math.exp(-6.5 * dt);
        a.curRgb[0] += (wc[0] - a.curRgb[0]) * kCol;
        a.curRgb[1] += (wc[1] - a.curRgb[1]) * kCol;
        a.curRgb[2] += (wc[2] - a.curRgb[2]) * kCol;
      }

      const p = a.displayProg;
      const velocity = reduced ? 0 : Math.min(1, Math.abs(a.targetProg - p) * 5.2);
      const hex = rgbStr(a.curRgb);

      arcGlowRef.current?.setAttribute("stroke", hex);
      gStop0Ref.current?.setAttribute("stop-color", hex);
      gStop1Ref.current?.setAttribute("stop-color", hex);
      hStop0Ref.current?.setAttribute("stop-color", hex);
      sStop0Ref.current?.setAttribute("stop-color", hex);
      sStop1Ref.current?.setAttribute("stop-color", hex);
      sStop2Ref.current?.setAttribute("stop-color", hex);
      cStop1Ref.current?.setAttribute("stop-color", hex);
      cStop2Ref.current?.setAttribute("stop-color", hex);

      const showArc = p > 0.002;
      const curLen = TOTAL_ARC_LEN * p;
      const offset = TOTAL_ARC_LEN - curLen;

      if (arcGlowRef.current) {
        const glowOp = !showArc
          ? "0"
          : a.phase === "verifying" && !reduced
            ? (0.42 + Math.sin(now * 0.012) * 0.14).toFixed(3)
            : "1";
        arcGlowRef.current.setAttribute("opacity", glowOp);
        arcGlowRef.current.setAttribute("stroke-dashoffset", offset.toFixed(2));
      }
      if (arcMainRef.current) {
        arcMainRef.current.setAttribute("opacity", showArc ? "1" : "0");
        arcMainRef.current.setAttribute("stroke-dashoffset", offset.toFixed(2));
      }

      const isMoving = a.phase === "downloading";
      if (isMoving && p > 0.01) {
        const tailFrac = Math.min(p, 0.18 + velocity * 0.07);
        const tailLen = TOTAL_ARC_LEN * tailFrac;
        const tailStart = curLen - tailLen;
        const [tx0, ty0] = pointAtFraction(Math.max(0, p - tailFrac));
        const [tx1, ty1] = pointAtFraction(p);
        if (headGradRef.current) {
          headGradRef.current.setAttribute("x1", tx0.toFixed(1));
          headGradRef.current.setAttribute("y1", ty0.toFixed(1));
          headGradRef.current.setAttribute("x2", tx1.toFixed(1));
          headGradRef.current.setAttribute("y2", ty1.toFixed(1));
        }
        const breath = reduced ? 0.86 : 0.82 + Math.sin(now * 0.0045) * 0.12;
        const gapLen = TOTAL_ARC_LEN * 2;
        if (cometTailRef.current) {
          cometTailRef.current.setAttribute(
            "stroke-dasharray",
            `${tailLen.toFixed(2)} ${gapLen.toFixed(2)}`,
          );
          cometTailRef.current.setAttribute("stroke-dashoffset", (-tailStart).toFixed(2));
          cometTailRef.current.setAttribute("opacity", (breath * Math.min(1, p * 8)).toFixed(3));
        }
        if (cometGlowRef.current) {
          const glowTailLen = tailLen * 0.68;
          cometGlowRef.current.setAttribute(
            "stroke-dasharray",
            `${glowTailLen.toFixed(2)} ${gapLen.toFixed(2)}`,
          );
          cometGlowRef.current.setAttribute(
            "stroke-dashoffset",
            (-(curLen - glowTailLen)).toFixed(2),
          );
          cometGlowRef.current.setAttribute(
            "opacity",
            (0.34 * breath * Math.min(1, p * 8)).toFixed(3),
          );
        }
      } else {
        cometTailRef.current?.setAttribute("opacity", "0");
        cometGlowRef.current?.setAttribute("opacity", "0");
      }

      const showBead = (a.phase === "downloading" || a.phase === "error") && p > 0.002;
      if (beadRef.current) {
        beadRef.current.setAttribute("opacity", showBead ? "1" : "0");
      }
      if (showBead) {
        const [bx, by] = pointAtFraction(p);
        const sx = bx.toFixed(2);
        const sy = by.toFixed(2);
        beadPulseRef.current?.setAttribute("cx", sx);
        beadPulseRef.current?.setAttribute("cy", sy);
        beadHaloRef.current?.setAttribute("cx", sx);
        beadHaloRef.current?.setAttribute("cy", sy);
        beadCoreRef.current?.setAttribute("cx", sx);
        beadCoreRef.current?.setAttribute("cy", sy);
        beadHaloRef.current?.setAttribute("r", (6.4 + velocity * 2.2).toFixed(2));
        beadCoreRef.current?.setAttribute("r", (2.65 + velocity * 0.35).toFixed(2));
      }

      if (targetHaloRef.current) {
        const haloR =
          a.phase === "ready"
            ? 17.5
            : a.phase === "verifying" && !reduced
              ? 14.5 + Math.sin(now * 0.01) * 2.0
              : 11;
        targetHaloRef.current.setAttribute("r", haloR.toFixed(1));
      }
      if (targetCoreRef.current) {
        targetCoreRef.current.setAttribute("fill", a.phase === "idle" ? "#9dc2ff" : "#ffffff");
        targetCoreRef.current.setAttribute("r", a.phase === "ready" ? "4.1" : "3.7");
      }

      for (let i = 0; i < TICK_COUNT; i += 1) {
        const dot = tickRefs.current[i];
        if (!dot) continue;
        const m = TICK_META[i];
        const d = p - m.frac;
        if (!showArc || d < -0.045) {
          dot.setAttribute("fill", "#ffffff");
          dot.setAttribute("opacity", "0.11");
          dot.setAttribute("r", m.baseR.toFixed(2));
        } else if (d < 0.065 && isMoving && !reduced) {
          const wave = Math.cos(((d - 0.01) / 0.055) * (Math.PI / 2));
          const boost = Math.max(0, wave);
          dot.setAttribute("fill", boost > 0.45 ? "#f4fbff" : hex);
          dot.setAttribute("opacity", (0.48 + boost * 0.48).toFixed(2));
          dot.setAttribute("r", (m.baseR + boost * 0.58).toFixed(2));
        } else {
          dot.setAttribute("fill", hex);
          dot.setAttribute("opacity", a.phase === "ready" ? "0.52" : "0.58");
          dot.setAttribute("r", m.baseR.toFixed(2));
        }
      }

      if (a.phase === "downloading" && pctNumRef.current && subStatsRef.current) {
        if (a.total && a.total > 0) {
          const pctInt = Math.min(99, Math.round(p * 100));
          const recvBytes = Math.min(a.total, Math.round(a.total * p));
          pctNumRef.current.textContent = String(pctInt);
          const spd = a.displaySpeed > 0 ? ` · ${fmtSpeed(a.displaySpeed)}` : "";
          subStatsRef.current.textContent =
            a.total >= 1024 * 1024
              ? `${fmtMbNum(recvBytes)} / ${fmtMbNum(a.total)} MB${spd}`
              : `${fmtSize(recvBytes)} / ${fmtSize(a.total)}${spd}`;
        } else if (a.received > 0) {
          pctNumRef.current.textContent = "…";
          const spd = a.displaySpeed > 0 ? ` · ${fmtSpeed(a.displaySpeed)}` : "";
          subStatsRef.current.textContent = `${fmtSize(a.received)}${spd}`;
        } else {
          pctNumRef.current.textContent = "0";
          subStatsRef.current.textContent = a.stage || "连接下载通道…";
        }
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  async function startDownload() {
    if (phase === "downloading" || phase === "verifying") return;
    setPhase("downloading");
    setStage("正在连接下载通道…");
    setReceived(0);
    setTotal(null);
    setError("");
    speedRef.current = { bytes: 0, time: Date.now(), smooth: 0 };
    animRef.current.received = 0;
    animRef.current.total = null;
    animRef.current.speedBps = 0;
    animRef.current.displaySpeed = 0;
    animRef.current.stage = "正在连接下载通道…";
    animRef.current.targetProg = 0.05;

    const ch = new Channel<string>();
    ch.onmessage = (raw) => {
      try {
        const p = JSON.parse(raw) as ProgressPayload;
        if (typeof p.stage === "string") {
          setStage(p.stage);
          animRef.current.stage = p.stage;
          if (p.stage.includes("校验") && !p.stage.includes("清单")) {
            setPhase("verifying");
            animRef.current.targetProg = 1;
          }
        }
        if (p.total === null || typeof p.total === "number") {
          const nextTotal = p.total ?? null;
          setTotal(nextTotal);
          animRef.current.total = nextTotal;
        }
        if (typeof p.received === "number") {
          setReceived(p.received);
          animRef.current.received = p.received;
          const t = p.total ?? animRef.current.total;
          if (t && t > 0) {
            animRef.current.targetProg = Math.max(0.05, Math.min(0.995, p.received / t));
          } else if (p.received > 0) {
            animRef.current.targetProg = Math.min(0.85, 0.08 + p.received / (10 * 1024 * 1024));
          }
          const now = Date.now();
          const prev = speedRef.current;
          const dt = (now - prev.time) / 1000;
          if (p.received > prev.bytes && dt >= 0.25) {
            const inst = (p.received - prev.bytes) / dt;
            const smooth = prev.smooth > 0 ? prev.smooth * 0.4 + inst * 0.6 : inst;
            speedRef.current = { bytes: p.received, time: now, smooth };
            animRef.current.speedBps = smooth;
          } else if (p.received < prev.bytes) {
            speedRef.current = { bytes: p.received, time: now, smooth: 0 };
            animRef.current.speedBps = 0;
          }
        }
      } catch {
        /* Ignore malformed progress frame */
      }
    };

    try {
      const res = await invoke<DownloadedUpdate>("download_app_update", {
        version: update.latest,
        proxy,
        progress: ch,
      });
      setDownloaded(res);
      animRef.current.targetProg = 1;
      setPhase("ready");
      setStage("SHA-256 已通过");
      setRippleKey((k) => k + 1);
    } catch (e) {
      const msg = String(e);
      if (msg.includes("已取消")) {
        setPhase("idle");
        setStage("");
      } else {
        setPhase("error");
        setError(msg);
      }
    }
  }

  async function cancelDownload() {
    try {
      await invoke("cancel_app_update");
    } catch {
      /* Best effort cancel */
    }
  }

  async function installNow() {
    if (!downloaded || installing) return;
    setInstalling(true);
    setError("");
    try {
      await invoke("install_app_update", { fileName: downloaded.fileName });
      onInstalled?.(update.latest);
    } catch (e) {
      setError(String(e));
    } finally {
      setInstalling(false);
    }
  }

  async function copyMacCmd() {
    try {
      await navigator.clipboard.writeText(MAC_QUARANTINE_CMD);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* Ignore clipboard failure */
    }
  }

  const inFlight = phase === "downloading" || phase === "verifying";
  const isRetrying = phase === "downloading" && stage.includes("重试");

  let title = "发现新版本";
  let desc = "官方包自动校验，保留配置";
  if (phase === "downloading") {
    title = isRetrying ? "正在自动续传" : "正在下载";
    desc = isRetrying ? stage : "获取官方安装包";
  } else if (phase === "verifying") {
    title = "正在校验";
    desc = "核对文件完整性";
  } else if (phase === "ready") {
    title = isMac ? "镜像已就绪" : "准备就绪";
    desc = isMac ? "打开后将 Orbit 拖入应用程序" : "安装时将自动退出";
  } else if (phase === "error") {
    title = "下载中断";
    desc = error || "可从断点继续下载";
  }

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !inFlight) close();
      }}
    >
      <div
        className="modal-panel app-update-modal"
        data-phase={phase}
        role="dialog"
        aria-modal="true"
        aria-label="Orbit 版本更新"
      >
        <div className="au-ambient is-blue" aria-hidden="true" />
        <div className="au-ambient is-ok" aria-hidden="true" />
        <div className="au-ambient is-warn" aria-hidden="true" />

        <button
          ref={closeBtnRef}
          type="button"
          className="au-close-x"
          disabled={inFlight}
          aria-label="关闭"
          title="关闭"
          onClick={close}
        >
          <CloseIcon />
        </button>

        <div className="au-kicker">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="4.2" fill="#070a12" stroke="#dce7ff" strokeWidth="1.5" />
            <path
              d="M4.2 15.8C2.4 10.6 6.2 4.4 12.6 3.5c3.2-.45 6 .6 7.6 2.5"
              stroke="#8ab4ff"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
            <circle cx="18.6" cy="5.8" r="1.5" fill="#fff" />
          </svg>
          <span>Orbit 变轨升级</span>
        </div>

        <div className="au-arc-stage">
          <svg className="au-arc-svg" viewBox="0 0 356 118" aria-hidden="true">
            <defs>
              <linearGradient id="au-tr-grad" x1="0%" y1="100%" x2="100%" y2="0%">
                <stop ref={gStop0Ref} offset="0%" stopColor="#8ab4ff" stopOpacity="0.14" />
                <stop ref={gStop1Ref} offset="66%" stopColor="#8ab4ff" stopOpacity="0.78" />
                <stop offset="100%" stopColor="#f2fbff" stopOpacity="0.98" />
              </linearGradient>
              <linearGradient
                ref={headGradRef}
                id="au-head-grad"
                gradientUnits="userSpaceOnUse"
                x1="36"
                y1="94"
                x2="178"
                y2="44"
              >
                <stop ref={hStop0Ref} offset="0%" stopColor="#8ab4ff" stopOpacity="0" />
                <stop offset="58%" stopColor="#b9d6ff" stopOpacity="0.76" />
                <stop offset="100%" stopColor="#ffffff" stopOpacity="1" />
              </linearGradient>
              <radialGradient id="au-star-glow" cx="50%" cy="50%" r="50%">
                <stop ref={sStop0Ref} offset="0%" stopColor="#8ab4ff" stopOpacity="0.48" />
                <stop ref={sStop1Ref} offset="52%" stopColor="#8ab4ff" stopOpacity="0.1" />
                <stop ref={sStop2Ref} offset="100%" stopColor="#8ab4ff" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="au-comet-glow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.9" />
                <stop ref={cStop1Ref} offset="38%" stopColor="#8ab4ff" stopOpacity="0.52" />
                <stop ref={cStop2Ref} offset="100%" stopColor="#8ab4ff" stopOpacity="0" />
              </radialGradient>
              <filter id="au-arc-halo" x="-20%" y="-30%" width="140%" height="160%">
                <feGaussianBlur stdDeviation="3.6" />
              </filter>
              <filter id="au-head-blur" x="-30%" y="-40%" width="160%" height="180%">
                <feGaussianBlur stdDeviation="2.0" />
              </filter>
            </defs>

            <g>
              {TICK_META.map((m, idx) => (
                <circle
                  key={idx}
                  ref={(el) => {
                    tickRefs.current[idx] = el;
                  }}
                  cx={m.x.toFixed(1)}
                  cy={m.y.toFixed(1)}
                  r={m.baseR}
                  fill="#ffffff"
                  opacity="0.11"
                />
              ))}
            </g>

            <path
              d="M 36 94 Q 178 10 320 94"
              fill="none"
              stroke="rgba(255,255,255,0.038)"
              strokeWidth="1"
            />
            <path
              d="M 36 94 Q 178 -6 320 94"
              fill="none"
              stroke="rgba(255,255,255,0.12)"
              strokeWidth="1.25"
              strokeDasharray="3 5"
            />

            <path
              ref={arcGlowRef}
              d="M 36 94 Q 178 -6 320 94"
              fill="none"
              stroke="#8ab4ff"
              strokeWidth="4.6"
              strokeOpacity="0.34"
              strokeLinecap="round"
              strokeDasharray={TOTAL_ARC_LEN.toFixed(2)}
              strokeDashoffset={TOTAL_ARC_LEN.toFixed(2)}
              filter="url(#au-arc-halo)"
              opacity="0"
            />
            <path
              ref={arcMainRef}
              d="M 36 94 Q 178 -6 320 94"
              fill="none"
              stroke="url(#au-tr-grad)"
              strokeWidth="1.85"
              strokeLinecap="round"
              strokeDasharray={TOTAL_ARC_LEN.toFixed(2)}
              strokeDashoffset={TOTAL_ARC_LEN.toFixed(2)}
              opacity="0"
            />

            <path
              ref={cometGlowRef}
              d="M 36 94 Q 178 -6 320 94"
              fill="none"
              stroke="#ffffff"
              strokeWidth="3.2"
              strokeLinecap="round"
              filter="url(#au-head-blur)"
              opacity="0"
            />
            <path
              ref={cometTailRef}
              d="M 36 94 Q 178 -6 320 94"
              fill="none"
              stroke="url(#au-head-grad)"
              strokeWidth="2.15"
              strokeLinecap="round"
              opacity="0"
            />

            <circle
              cx="36"
              cy="94"
              r="3.8"
              fill="#0b101d"
              stroke="rgba(167,180,204,0.52)"
              strokeWidth="1.35"
            />

            <circle ref={targetHaloRef} cx="320" cy="94" r="11" fill="url(#au-star-glow)" />
            {rippleKey > 0 && (
              <circle
                key={rippleKey}
                className="au-star-ripple is-burst"
                cx="320"
                cy="94"
                r="9"
                fill="none"
                stroke="#5ce0a5"
                strokeWidth="1.2"
              />
            )}
            <path
              className="au-verify-orbit"
              d="M 320 82 A 12 12 0 0 1 332 94"
              fill="none"
              stroke="#b9d6ff"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <g className="au-star-rays">
              <line
                x1="305"
                y1="94"
                x2="335"
                y2="94"
                stroke="#e9fff5"
                strokeWidth="0.9"
                strokeLinecap="round"
              />
              <line
                x1="320"
                y1="79"
                x2="320"
                y2="109"
                stroke="#e9fff5"
                strokeWidth="0.9"
                strokeLinecap="round"
              />
            </g>
            <circle ref={targetCoreRef} cx="320" cy="94" r="3.8" fill="#9dc2ff" opacity="0.88" />

            <g ref={beadRef} opacity="0">
              <circle
                ref={beadPulseRef}
                className="au-comet-pulse"
                cx="36"
                cy="94"
                r="11"
                fill="url(#au-comet-glow)"
              />
              <circle
                ref={beadHaloRef}
                cx="36"
                cy="94"
                r="6.5"
                fill="url(#au-comet-glow)"
                opacity="0.85"
              />
              <circle ref={beadCoreRef} cx="36" cy="94" r="2.7" fill="#ffffff" />
            </g>
          </svg>

          <div className="au-arc-center">
            {phase === "idle" && (
              <>
                <strong className="au-ver-center">v{update.latest}</strong>
                <span className="au-arc-sub">{isMac ? "macOS · DMG" : "Windows · x64"}</span>
              </>
            )}
            {phase === "downloading" && (
              <>
                <strong className="au-pct">
                  <span ref={pctNumRef}>0</span>
                  {total && total > 0 && <small>%</small>}
                </strong>
                <span ref={subStatsRef} className="au-arc-sub">
                  {stage || "连接下载通道…"}
                </span>
              </>
            )}
            {phase === "verifying" && (
              <>
                <div className="au-lock-seal is-verify" aria-hidden="true">
                  <svg className="au-verify-spin" width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <circle
                      cx="8"
                      cy="8"
                      r="5.5"
                      stroke="rgba(138,180,255,0.22)"
                      strokeWidth="1.6"
                    />
                    <path
                      d="M8 2.5 A 5.5 5.5 0 0 1 13.5 8"
                      stroke="#c8dfff"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  </svg>
                </div>
                <span className="au-arc-sub is-verify">校验 SHA-256…</span>
              </>
            )}
            {phase === "ready" && (
              <>
                <div className="au-lock-seal" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <path
                      className="au-check-draw"
                      d="M3.2 8.4L6.5 11.6L12.8 4.8"
                      stroke="#5ce0a5"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
                <span className="au-arc-sub is-ok">SHA-256 已通过</span>
              </>
            )}
            {phase === "error" && (
              <>
                <div className="au-lock-seal is-err" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <path
                      d="M8 4.4V8.8"
                      stroke="#f2b76b"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                    <circle cx="8" cy="11.6" r="1" fill="#f2b76b" />
                  </svg>
                </div>
                <span className="au-arc-sub is-warn">
                  {received > 0 ? "已保留断点" : "连接未完成"}
                </span>
              </>
            )}
          </div>

          <div className="au-arc-nodes">
            <span className="au-node-old">v{update.current}</span>
            <span className="au-node-new">v{update.latest}</span>
          </div>
        </div>

        <h2 className="au-title">{title}</h2>
        <p className={"au-desc" + (phase === "error" ? " is-err" : "")}>{desc}</p>

        {phase === "ready" && isMac && (
          <div className="au-cmd">
            <code>{MAC_QUARANTINE_CMD}</code>
            <button
              type="button"
              className={copied ? "is-ok" : ""}
              onClick={() => void copyMacCmd()}
            >
              {copied ? "已复制 ✓" : "复制"}
            </button>
          </div>
        )}

        {phase === "ready" && error && <p className="au-desc is-err au-install-err">{error}</p>}

        <div className="au-cta-wrap">
          {phase === "downloading" ? (
            <button type="button" className="au-cta-cancel" onClick={() => void cancelDownload()}>
              取消下载
            </button>
          ) : phase === "verifying" ? (
            <button type="button" className="au-cta-cancel" disabled>
              校验中…
            </button>
          ) : phase === "ready" ? (
            <button
              type="button"
              className="au-cta-solid"
              disabled={installing || (!isMac && busy)}
              title={!isMac && busy ? "请等待当前 CLI 更新任务完成后再安装" : undefined}
              onClick={() => void installNow()}
            >
              <span className="au-cta-sheen" aria-hidden="true" />
              <span>{installing ? "正在启动向导…" : isMac ? "打开镜像" : "立即安装"}</span>
            </button>
          ) : (
            <button type="button" className="au-cta-solid" onClick={() => void startDownload()}>
              <span className="au-cta-sheen" aria-hidden="true" />
              <span>
                {phase === "error" ? (received > 0 ? "继续下载" : "重试下载") : "立即下载"}
              </span>
            </button>
          )}
        </div>

        <div className="au-foot">
          <button
            type="button"
            className="au-link-subtle"
            onClick={() => void invoke("project_link", { kind: "releases" }).catch(() => {})}
          >
            发布说明 ↗
          </button>
          <button
            type="button"
            className="au-link-subtle"
            onClick={() =>
              void invoke("open_app_update_asset", { version: update.latest }).catch(() => {})
            }
          >
            浏览器下载 ↗
          </button>
        </div>
      </div>
    </div>
  );
}
