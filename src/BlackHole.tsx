import { createOrbit, drawOrbit, type UpdateScene } from "./updateOrbit";
import React, { useEffect, useRef } from "react";
import { CELESTIAL_PALETTES, type CelestialPalette, type ToolId } from "./tools";

export { CELESTIAL_PALETTES, type CelestialPalette };

const SPECTRUM_BANDS: [number, number, number][] = [
  [250, 99, 81],
  [243, 191, 38],
  [54, 180, 129],
  [52, 118, 237],
];

type Props = {
  active: ToolId;
  scene: UpdateScene;
  conflict: boolean;
  scan: number;
  paused: boolean;
  hidden: boolean;
  docHidden: boolean;
  reducedMotion?: boolean;
};

export const BlackHole = React.memo(function BlackHole({
  active,
  scene,
  conflict,
  scan,
  paused,
  hidden,
  docHidden,
  reducedMotion: reducedMotionPref = false,
}: Props) {
  const syncRef = useRef<(() => void) | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({
    active,
    scene,
    conflict,
    scan,
    hidden,
    docHidden,
    reducedMotionPref,
  });
  stateRef.current = {
    active,
    scene,
    conflict,
    scan,
    hidden,
    docHidden,
    reducedMotionPref,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const isStill = () => stateRef.current.reducedMotionPref;
    const init = CELESTIAL_PALETTES[stateRef.current.active];
    const curRgb = [...init.rgb];
    const curSec = [...init.sec];

    let raf = 0;
    let t = 0;
    let lastFrame = 0;
    const orbitAt = createOrbit();
    let lastScan = stateRef.current.scan;
    let waveStart = -Infinity;

    const dust = Array.from({ length: 160 }, (_, i) => ({
      a: Math.random() * Math.PI * 2,
      r: 58 + Math.pow(Math.random(), 1.32) * 132,
      yOff: (Math.random() - 0.5) * 12,
      spd: 0.0042 + (1 / (48 + (i % 24) * 7.5)) * 0.92,
      sz: 0.65 + Math.random() * 1.35,
      al: 0.24 + Math.random() * 0.72,
      band: i % 4,
    }));

    const bgStars = Array.from({ length: 42 }, () => ({
      x: 0.06 + Math.random() * 0.92,
      y: Math.random() * 0.94,
      r: 0.4 + Math.random() * 0.95,
      p: Math.random() * Math.PI * 2,
    }));

    // Offscreen cache for the 30-gradient photon ring + event horizon + accretion strands.
    const staticCanvas = document.createElement("canvas");
    const staticCtx = staticCanvas.getContext("2d");
    let staticKey = "";
    let releaseTimer = 0;
    let metrics = { w: 0, h: 0, hostW: 0, hostH: 0, dpr: 1 };

    function measure() {
      if (!canvas || !ctx) return;
      const rect = canvas.getBoundingClientRect();
      const hostRect = canvas.parentElement?.getBoundingClientRect() ?? rect;
      if (!rect.width || !rect.height) {
        metrics = { w: 0, h: 0, hostW: 0, hostH: 0, dpr: 1 };
        return;
      }
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      metrics = {
        w: rect.width,
        h: rect.height,
        hostW: hostRect.width,
        hostH: hostRect.height,
        dpr,
      };
      const tw = Math.round(rect.width * dpr);
      const th = Math.round(rect.height * dpr);
      if (canvas.width !== tw || canvas.height !== th) {
        canvas.width = tw;
        canvas.height = th;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    function ensureCanvasSize() {
      if (!canvas || !ctx) return false;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (!metrics.w || !metrics.h || metrics.dpr !== dpr) {
        measure();
      }
      if (!metrics.w || !metrics.h) return false;
      const tw = Math.round(metrics.w * metrics.dpr);
      const th = Math.round(metrics.h * metrics.dpr);
      if (canvas.width !== tw || canvas.height !== th) {
        canvas.width = tw;
        canvas.height = th;
        ctx.setTransform(metrics.dpr, 0, 0, metrics.dpr, 0, 0);
      }
      return true;
    }

    function releaseBuffers() {
      if (canvas && (canvas.width > 1 || canvas.height > 1)) {
        canvas.width = 1;
        canvas.height = 1;
      }
      if (staticCanvas.width > 1 || staticCanvas.height > 1) {
        staticCanvas.width = 1;
        staticCanvas.height = 1;
        staticKey = "";
      }
    }

    function ensureStaticLayer(
      tw: number,
      th: number,
      dpr: number,
      cx: number,
      cy: number,
      tilt: number,
      coreR: number,
      r1: number,
      g1: number,
      b1: number,
      r2: number,
      g2: number,
      b2: number,
      multiBands: [number, number, number][] | null,
      scale: number,
      brightness: number,
    ) {
      if (!staticCtx) return false;
      // Quantize RGB and brightness during transitions so offscreen 30-gradient cache isn't rebuilt every frame.
      const q = (v: number) => Math.round(v / 6) * 6;
      const bBucket = Math.round(brightness * 10);
      const key = `${tw}x${th}:${Math.round(cx)},${Math.round(cy)}:${q(r1)},${q(g1)},${q(b1)}:${q(r2)},${q(g2)},${q(b2)}:${multiBands ? 1 : 0}:${bBucket}`;
      if (key === staticKey) return true;
      if (staticCanvas.width !== tw || staticCanvas.height !== th) {
        staticCanvas.width = tw;
        staticCanvas.height = th;
      }
      staticCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      staticCtx.clearRect(0, 0, tw / dpr, th / dpr);
      staticCtx.save();
      staticCtx.translate(cx, cy);
      staticCtx.rotate(tilt);

      staticCtx.globalCompositeOperation = "lighter";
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
        const gTop = staticCtx.createLinearGradient(-rad, -rad, rad, 0);
        gTop.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},${alpha * 0.2})`);
        gTop.addColorStop(0.3, `rgba(${col[0]},${col[1]},${col[2]},${alpha})`);
        gTop.addColorStop(0.75, `rgba(${col[0]},${col[1]},${col[2]},${alpha * 0.4})`);
        gTop.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
        staticCtx.strokeStyle = gTop;
        staticCtx.lineWidth = (1.6 + (1 - f) * 1.8) * scale;
        staticCtx.beginPath();
        staticCtx.arc(0, 0, rad, Math.PI * 1.02, Math.PI * 1.98);
        staticCtx.stroke();

        staticCtx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${alpha * 0.45})`;
        staticCtx.lineWidth = (1.1 + (1 - f)) * scale;
        staticCtx.beginPath();
        staticCtx.arc(0, 2 * scale, rad * 0.96, Math.PI * 0.08, Math.PI * 0.92);
        staticCtx.stroke();
      }
      staticCtx.globalCompositeOperation = "source-over";

      const hole = staticCtx.createRadialGradient(0, 0, coreR * 0.78, 0, 0, coreR + 6);
      hole.addColorStop(0, "rgba(2, 3, 5, 1)");
      hole.addColorStop(0.87, "rgba(3, 4, 8, 0.99)");
      hole.addColorStop(0.95, `rgba(${r1},${g1},${b1},0.82)`);
      hole.addColorStop(1, "rgba(0,0,0,0)");
      staticCtx.fillStyle = hole;
      staticCtx.beginPath();
      staticCtx.arc(0, 0, coreR + 6, 0, Math.PI * 2);
      staticCtx.fill();

      staticCtx.globalCompositeOperation = "lighter";
      const strands = 16;
      for (let j = 0; j < strands; j++) {
        const f = j / (strands - 1);
        const rx = (128 + f * 56) * scale;
        const ry = (18 + f * 15) * scale;
        const col = multiBands
          ? multiBands[j % 4]
          : j === 0
            ? [255, 253, 246]
            : f < 0.45
              ? [r1, g1, b1]
              : [r2, g2, b2];
        const baseA = (0.36 - f * 0.25) * brightness;
        const dg = staticCtx.createLinearGradient(-rx, 0, rx, 0);
        dg.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},0)`);
        dg.addColorStop(0.25, `rgba(${col[0]},${col[1]},${col[2]},${Math.max(0.04, baseA)})`);
        dg.addColorStop(0.55, `rgba(${col[0]},${col[1]},${col[2]},${Math.max(0.02, baseA * 0.72)})`);
        dg.addColorStop(0.86, `rgba(${col[0]},${col[1]},${col[2]},${Math.max(0.01, baseA * 0.16)})`);
        dg.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
        staticCtx.strokeStyle = dg;
        staticCtx.lineWidth = (2.2 - f * 1.1) * scale;
        staticCtx.beginPath();
        staticCtx.ellipse(0, 3 * scale, rx, ry, 0, 0.04, Math.PI - 0.04);
        staticCtx.stroke();
      }
      staticCtx.restore();
      staticKey = key;
      return true;
    }

    function drawDust(
      front: boolean,
      r1: number,
      g1: number,
      b1: number,
      multiBands: [number, number, number][] | null,
      scale: number,
    ) {
      if (!ctx) return;
      for (const d of dust) {
        const z = Math.sin(d.a);
        if (front ? z < 0 : z >= 0) continue;
        const x = Math.cos(d.a) * d.r * scale;
        const y = (z * d.r * 0.24 + d.yOff * 0.35) * scale;
        const col = multiBands ? multiBands[d.band] : [r1, g1, b1];
        const dop = 0.65 + (x < 0 ? 0.52 : 0);
        if (front) {
          const tail = d.r < 115 ? 6 : 3.5;
          const px = Math.cos(d.a - d.spd * tail) * d.r * scale;
          const py =
            (Math.sin(d.a - d.spd * tail) * d.r * 0.24 + d.yOff * 0.35) * scale;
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

    function renderFrame(now: number) {
      if (!ctx || !canvas) return;
      if (!ensureCanvasSize()) return;
      const { w, h, hostW, hostH, dpr } = metrics;
      ctx.clearRect(0, 0, w, h);

      // Normalize animation speed to 60fps baseline so 120Hz/144Hz/240Hz monitors never overspeed.
      const dt = lastFrame > 0 ? Math.min((now - lastFrame) / 16.6667, 3) : 1;
      lastFrame = now;

      const st = stateRef.current;
      const pal = CELESTIAL_PALETTES[st.active];
      const still = isStill();
      const lerpRate = still ? 1 : 1 - Math.pow(1 - 0.075, dt);
      for (let i = 0; i < 3; i++) {
        const diff = pal.rgb[i] - curRgb[i];
        curRgb[i] = Math.abs(diff) < 0.35 ? pal.rgb[i] : curRgb[i] + diff * lerpRate;
        const diff2 = pal.sec[i] - curSec[i];
        curSec[i] = Math.abs(diff2) < 0.35 ? pal.sec[i] : curSec[i] + diff2 * lerpRate;
      }
      const [r1, g1, b1] = curRgb.map(Math.round);
      const [r2, g2, b2] = curSec.map(Math.round);
      const multiBands = pal.multi ? SPECTRUM_BANDS : null;

      const orbit = orbitAt(st.active, st.scene, now, still || pausedRef.current);
      const brightness = 1 + (orbit?.approach ?? 0) * 0.22 + (orbit?.flash ?? 0) * 1.35;
      if (!still) {
        t += 0.013 * dt;
        for (const d of dust) d.a += d.spd * dt;
      }

      const scale = Math.min(1, hostW / 680);
      const cx = w - hostW * 0.165;
      const cy = hostH * 0.195;
      const tilt = -0.17;
      const coreR = 49 * scale;

      // Keep the star field behind the limb within the local upper-right canvas.
      const horizonHeight = Math.min(hostW * (840 / 1600), hostH * 0.64);
      const leftOffset = hostW - w;
      for (const s of bgStars) {
        const sx = s.x * w;
        const sy = s.y * h;
        const hostX = (leftOffset + sx) / hostW;
        const aboveLimb = (hostH - sy) / horizonHeight;
        if (aboveLimb < 0.76 - 0.62 * (1 - hostX) ** 2) continue;
        const tw = still ? 0.65 : 0.25 + 0.75 * Math.abs(Math.sin(t * 0.45 + s.p));
        ctx.fillStyle = `rgba(224,236,255,${(tw * 0.2).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      const glowR = 310 * scale;
      const bgGlow = ctx.createRadialGradient(cx, cy, coreR * 0.65, cx, cy, glowR);
      bgGlow.addColorStop(0, `rgba(${r1},${g1},${b1},${0.23 * brightness})`);
      bgGlow.addColorStop(0.38, `rgba(${r2},${g2},${b2},${0.09 * brightness})`);
      bgGlow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = bgGlow;
      ctx.beginPath();
      ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(tilt);
      drawDust(false, r1, g1, b1, multiBands, scale);
      ctx.restore();

      if (
        ensureStaticLayer(
          canvas.width,
          canvas.height,
          dpr,
          cx,
          cy,
          tilt,
          coreR,
          r1,
          g1,
          b1,
          r2,
          g2,
          b2,
          multiBands,
          scale,
          brightness,
        )
      ) {
        ctx.drawImage(staticCanvas, 0, 0, w, h);
      }

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(tilt);
      ctx.globalCompositeOperation = "lighter";
      drawDust(true, r1, g1, b1, multiBands, scale);
      ctx.globalCompositeOperation = "source-over";

      if (orbit) drawOrbit(ctx, orbit, scale, [r1, g1, b1].join(","));
      if (st.conflict) {
        ctx.strokeStyle = "rgba(245,181,71,.72)";
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.arc(0, 0, coreR + 24 * scale, -0.6, 1.8);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();

      if (st.scan !== lastScan) {
        lastScan = st.scan;
        waveStart = now;
      }
      const progress = (now - waveStart) / 560;
      if (!still && progress < 1) {
        ctx.strokeStyle = `rgba(${r1},${g1},${b1},${0.55 * (1 - progress) ** 2})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(cx, cy, coreR + (10 + 155 * progress) * scale, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    function loop(now: number) {
      if (document.hidden || stateRef.current.hidden) return;
      renderFrame(now);
      if (!pausedRef.current && !isStill()) raf = requestAnimationFrame(loop);
    }

    function sync() {
      cancelAnimationFrame(raf);
      window.clearTimeout(releaseTimer);
      lastFrame = 0;
      // Hidden WebViews or Settings view: suspend RAF and release GPU canvas buffers after grace window.
      if (document.hidden || stateRef.current.docHidden || stateRef.current.hidden) {
        const { active, scene } = stateRef.current;
        orbitAt(active, scene, performance.now(), true);
        releaseTimer = window.setTimeout(() => {
          if (document.hidden || stateRef.current.docHidden || stateRef.current.hidden) {
            releaseBuffers();
          }
        }, 1200);
        return;
      }
      if (pausedRef.current || isStill()) {
        const { active, scene } = stateRef.current;
        orbitAt(active, scene, performance.now(), true);
      }
      raf = requestAnimationFrame(loop);
    }

    syncRef.current = sync;
    const onResize = () => {
      measure();
      sync();
    };
    measure();
    const observer = new ResizeObserver(onResize);
    observer.observe(canvas);
    if (canvas.parentElement) observer.observe(canvas.parentElement);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(releaseTimer);
      observer.disconnect();
      releaseBuffers();
    };
  }, []);

  useEffect(() => {
    syncRef.current?.();
  }, [active, scene, conflict, scan, reducedMotionPref, paused, hidden, docHidden]);

  return (
    <canvas
      ref={canvasRef}
      className={"fx-canvas" + (hidden ? " is-hidden" : "")}
      aria-hidden="true"
    />
  );
});
