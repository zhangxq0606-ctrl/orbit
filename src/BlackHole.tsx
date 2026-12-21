import React, { useEffect, useRef } from "react";
import { type Id } from "./library";

export type CelestialPalette = {
  rgb: [number, number, number];
  sec: [number, number, number];
  hex: string;
  multi?: boolean;
};

/* 新增 CLI 只需补充一行光谱色值 */
export const CELESTIAL_PALETTES: Record<Id, CelestialPalette> = {
  opencode: { rgb: [148, 163, 255], sec: [56, 189, 248], hex: "#A5B4FC" },
  claude: { rgb: [251, 138, 52], sec: [254, 212, 130], hex: "#FB923C" },
  agy: {
    rgb: [72, 188, 255],
    sec: [54, 214, 152],
    hex: "#60C5FF",
    multi: true,
  },
  kimi: { rgb: [59, 142, 252], sec: [110, 230, 255], hex: "#60A5FA" },
  codex: { rgb: [224, 234, 248], sec: [135, 214, 255], hex: "#E2ECF8" },
};

const SPECTRUM_BANDS: [number, number, number][] = [
  [250, 99, 81],
  [243, 191, 38],
  [54, 180, 129],
  [52, 118, 237],
];

type Props = {
  active: Id;
  running: boolean;
  failed: boolean;
  conflict: boolean;
  doneCount: number;
  mouseRef: React.MutableRefObject<{ x: number; y: number }>;
  opacity: number;
  reducedMotion?: boolean;
};

export function BlackHole({
  active,
  running,
  failed,
  conflict,
  doneCount,
  mouseRef,
  opacity,
  reducedMotion: reducedMotionPref = false,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({
    active,
    running,
    failed,
    conflict,
    doneCount,
    reducedMotionPref,
  });
  stateRef.current = {
    active,
    running,
    failed,
    conflict,
    doneCount,
    reducedMotionPref,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    const isStill = () =>
      reducedMotion.matches || stateRef.current.reducedMotionPref;
    const init = CELESTIAL_PALETTES[stateRef.current.active];
    const curRgb = [...init.rgb];
    const curSec = [...init.sec];

    let raf = 0;
    let t = 0;
    let shock1 = 0;
    let shock2 = 0;
    let lastDone = stateRef.current.doneCount;

    const dust = Array.from({ length: 160 }, (_, i) => ({
      a: Math.random() * Math.PI * 2,
      r: 58 + Math.pow(Math.random(), 1.32) * 132,
      yOff: (Math.random() - 0.5) * 12,
      spd: 0.0042 + (1 / (48 + (i % 24) * 7.5)) * 0.92,
      sz: 0.65 + Math.random() * 1.35,
      al: 0.24 + Math.random() * 0.72,
      band: i % 4,
    }));

    const bgStars = Array.from({ length: 60 }, () => ({
      x: 0.22 + Math.random() * 0.77,
      y: Math.random() * 0.96,
      r: 0.4 + Math.random() * 0.95,
      p: Math.random() * Math.PI * 2,
    }));

    function fit() {
      if (!canvas || !ctx) return { w: 0, h: 0 };
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return { w: 0, h: 0 };
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const tw = Math.round(rect.width * dpr);
      const th = Math.round(rect.height * dpr);
      if (canvas.width !== tw || canvas.height !== th) {
        canvas.width = tw;
        canvas.height = th;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      return { w: rect.width, h: rect.height };
    }

    function drawDust(
      front: boolean,
      r1: number,
      g1: number,
      b1: number,
      multiBands: [number, number, number][] | null,
      scale: number,
      isRun: boolean,
    ) {
      if (!ctx) return;
      for (const d of dust) {
        const z = Math.sin(d.a);
        if (front ? z < 0 : z >= 0) continue;
        const pull = isRun ? 0.8 : 1;
        const x = Math.cos(d.a) * d.r * pull * scale;
        const y = (z * d.r * 0.24 * pull + d.yOff * 0.35) * scale;
        const col = multiBands ? multiBands[d.band] : [r1, g1, b1];
        const dop = 0.65 + (x < 0 ? 0.52 : 0);
        if (front) {
          const tail = isRun ? 14 : d.r < 115 ? 6 : 3.5;
          const px = Math.cos(d.a - d.spd * tail) * d.r * pull * scale;
          const py =
            (Math.sin(d.a - d.spd * tail) * d.r * 0.24 * pull + d.yOff * 0.35) *
            scale;
          ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${Math.min(1, d.al * dop)})`;
          ctx.lineWidth = d.sz;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(x, y);
          ctx.stroke();
        } else {
          ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${Math.min(1, d.al * 0.52 * dop)})`;
          ctx.beginPath();
          ctx.arc(x, y, d.sz, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    function renderFrame() {
      if (!ctx) return;
      const { w, h } = fit();
      if (!w || !h) return;
      ctx.clearRect(0, 0, w, h);

      const st = stateRef.current;
      const pal = CELESTIAL_PALETTES[st.active];
      const still = isStill();
      const lerpRate = still ? 1 : 0.075;
      for (let i = 0; i < 3; i++) {
        curRgb[i] += (pal.rgb[i] - curRgb[i]) * lerpRate;
        curSec[i] += (pal.sec[i] - curSec[i]) * lerpRate;
      }
      const [r1, g1, b1] = curRgb.map(Math.round);
      const [r2, g2, b2] = curSec.map(Math.round);
      const multiBands = pal.multi ? SPECTRUM_BANDS : null;

      if (st.doneCount > lastDone) {
        shock1 = 1;
        shock2 = 1;
        lastDone = st.doneCount;
      } else if (st.doneCount < lastDone) {
        lastDone = st.doneCount;
      }

      const speedFactor = still
        ? 0
        : st.failed || st.conflict
          ? 0.14
          : st.running
            ? 4.0
            : 1.0;
      t += 0.013 * speedFactor;
      if (!still) {
        for (const d of dust) d.a += d.spd * speedFactor;
      }

      const fitScale = Math.min(1, w / 680);
      const scale = fitScale;
      const m = mouseRef.current;
      const cx = w * 0.835 + (still ? 0 : (m.x - 0.5) * 14);
      const cy = h * 0.195 + (still ? 0 : (m.y - 0.5) * 9);
      const tilt = -0.17 + (still ? 0 : (m.y - 0.5) * 0.08);
      const coreR = (st.running ? 42 : 49) * scale;

      for (const s of bgStars) {
        const tw = still ? 0.65 : 0.25 + 0.75 * Math.abs(Math.sin(t * 0.45 + s.p));
        ctx.fillStyle = `rgba(224,236,255,${(tw * 0.2).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      const glowR = 310 * scale;
      const bgGlow = ctx.createRadialGradient(cx, cy, coreR * 0.65, cx, cy, glowR);
      bgGlow.addColorStop(0, `rgba(${r1},${g1},${b1},${st.running ? 0.34 : 0.23})`);
      bgGlow.addColorStop(0.38, `rgba(${r2},${g2},${b2},${st.running ? 0.16 : 0.09})`);
      bgGlow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = bgGlow;
      ctx.beginPath();
      ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(tilt);

      drawDust(false, r1, g1, b1, multiBands, scale, st.running);

      ctx.globalCompositeOperation = "lighter";
      for (let k = 0; k < 14; k++) {
        const f = k / 13;
        const rad = coreR + (2 + f * 26) * scale;
        const col = multiBands
          ? multiBands[k % 4]
          : k < 2
            ? [255, 252, 246]
            : k < 8
              ? [r1, g1, b1]
              : [r2, g2, b2];
        const alpha = (1 - f) * (k < 2 ? 0.5 : 0.22);
        const gTop = ctx.createLinearGradient(-rad, -rad, rad, 0);
        gTop.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},${alpha * 0.2})`);
        gTop.addColorStop(0.3, `rgba(${col[0]},${col[1]},${col[2]},${alpha})`);
        gTop.addColorStop(0.75, `rgba(${col[0]},${col[1]},${col[2]},${alpha * 0.4})`);
        gTop.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
        ctx.strokeStyle = gTop;
        ctx.lineWidth = (1.6 + (1 - f) * 1.8) * scale;
        ctx.beginPath();
        ctx.arc(0, 0, rad, Math.PI * 1.02, Math.PI * 1.98);
        ctx.stroke();

        ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${alpha * 0.45})`;
        ctx.lineWidth = (1.1 + (1 - f)) * scale;
        ctx.beginPath();
        ctx.arc(0, 2 * scale, rad * 0.96, Math.PI * 0.08, Math.PI * 0.92);
        ctx.stroke();
      }
      ctx.globalCompositeOperation = "source-over";

      const hole = ctx.createRadialGradient(0, 0, coreR * 0.78, 0, 0, coreR + 6);
      hole.addColorStop(0, "rgba(2, 3, 5, 1)");
      hole.addColorStop(0.87, "rgba(3, 4, 8, 0.99)");
      hole.addColorStop(0.95, `rgba(${r1},${g1},${b1},0.82)`);
      hole.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = hole;
      ctx.beginPath();
      ctx.arc(0, 0, coreR + 6, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalCompositeOperation = "lighter";
      const strands = 16;
      for (let j = 0; j < strands; j++) {
        const f = j / (strands - 1);
        const rx = ((st.running ? 108 : 128) + f * 56) * scale;
        const ry = ((st.running ? 14 : 18) + f * 15) * scale;
        const col = multiBands
          ? multiBands[j % 4]
          : j === 0
            ? [255, 253, 246]
            : f < 0.45
              ? [r1, g1, b1]
              : [r2, g2, b2];
        const baseA = 0.36 - f * 0.25;
        const dg = ctx.createLinearGradient(-rx, 0, rx, 0);
        dg.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},0)`);
        dg.addColorStop(0.25, `rgba(${col[0]},${col[1]},${col[2]},${Math.max(0.04, baseA)})`);
        dg.addColorStop(0.55, `rgba(${col[0]},${col[1]},${col[2]},${Math.max(0.02, baseA * 0.72)})`);
        dg.addColorStop(0.86, `rgba(${col[0]},${col[1]},${col[2]},${Math.max(0.01, baseA * 0.16)})`);
        dg.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
        ctx.strokeStyle = dg;
        ctx.lineWidth = (2.2 - f * 1.1) * scale;
        ctx.beginPath();
        ctx.ellipse(0, 3 * scale, rx, ry, 0, 0.04, Math.PI - 0.04);
        ctx.stroke();
      }

      drawDust(true, r1, g1, b1, multiBands, scale, st.running);
      ctx.globalCompositeOperation = "source-over";

      if (st.failed || st.conflict) {
        const acol = st.failed ? "255, 107, 107" : "245, 181, 71";
        ctx.strokeStyle = `rgba(${acol},${still ? 0.72 : 0.62 + 0.25 * Math.sin(t * 14)})`;
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.arc(0, 0, coreR + 24 * scale, -0.6, 1.8);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();

      if (!still && shock1 > 0.01) {
        const sr = coreR + (1 - shock1) * 420;
        ctx.strokeStyle = `rgba(${r1},${g1},${b1},${shock1 * 0.85})`;
        ctx.lineWidth = 2.6 * shock1;
        ctx.beginPath();
        ctx.arc(cx, cy, sr, 0, Math.PI * 2);
        ctx.stroke();
        shock1 *= 0.94;
      }
      if (!still && shock2 > 0.01) {
        const sr2 = coreR + (1 - shock2) * 300;
        ctx.strokeStyle = `rgba(${r2},${g2},${b2},${shock2 * 0.58})`;
        ctx.lineWidth = 1.4 * shock2;
        ctx.beginPath();
        ctx.arc(cx, cy, sr2, 0, Math.PI * 2);
        ctx.stroke();
        shock2 *= 0.96;
      }
    }

    function loop() {
      if (document.hidden) {
        raf = 0;
        return;
      }
      renderFrame();
      if (!isStill()) {
        raf = requestAnimationFrame(loop);
      } else {
        raf = 0;
      }
    }

    function start() {
      if (!raf && !document.hidden) {
        raf = requestAnimationFrame(loop);
      }
    }

    const onVis = () => {
      if (document.hidden) {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
      } else {
        start();
      }
    };
    const onResize = () => {
      if (isStill()) renderFrame();
    };
    const onMotion = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      start();
    };

    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("resize", onResize);
    window.addEventListener("orbit-motion-sync", onMotion);
    reducedMotion.addEventListener("change", onMotion);
    start();

    return () => {
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orbit-motion-sync", onMotion);
      reducedMotion.removeEventListener("change", onMotion);
    };
  }, [mouseRef]);

  /* 减弱动效模式下切工具或状态变化时补绘单帧；偏好切换时启停动画循环 */
  useEffect(() => {
    window.dispatchEvent(new Event("orbit-motion-sync"));
  }, [reducedMotionPref]);

  useEffect(() => {
    if (!reducedMotionPref && !matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    window.dispatchEvent(new Event("resize"));
  }, [active, running, failed, conflict, reducedMotionPref]);

  return (
    <canvas
      ref={canvasRef}
      className="fx-canvas"
      style={{ opacity }}
      aria-hidden="true"
    />
  );
}
