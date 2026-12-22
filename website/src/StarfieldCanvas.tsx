import React, { useEffect, useRef } from "react";
import { CELESTIAL_PALETTES, type ToolId } from "@orbit/tools";

type Props = {
  world: ToolId;
  reduced: boolean;
};

type Star = {
  x: number;
  y: number;
  r: number;
  alpha: number;
  twinkleSpd: number;
  phase: number;
  parallax: number;
  tint: string;
};

type Meteor = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  len: number;
  life: number;
  maxLife: number;
  width: number;
};

export const StarfieldCanvas = React.memo(function StarfieldCanvas({
  world,
  reduced,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const worldRef = useRef<ToolId>(world);
  worldRef.current = world;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let w = window.innerWidth;
    let h = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    function resize() {
      if (!canvas || !ctx) return;
      w = window.innerWidth;
      h = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    window.addEventListener("resize", resize);

    const tints = ["#ffffff", "#dbeafe", "#fef3c7", "#e0e7ff"];
    const stars: Star[] = Array.from({ length: 54 }, (_, i) => {
      const layer = i % 3;
      return {
        x: Math.random(),
        y: Math.random(),
        r: layer === 0 ? 0.55 + Math.random() * 0.4 : layer === 1 ? 0.8 + Math.random() * 0.5 : 1.1 + Math.random() * 0.55,
        alpha: layer === 0 ? 0.24 + Math.random() * 0.3 : layer === 1 ? 0.35 + Math.random() * 0.35 : 0.45 + Math.random() * 0.4,
        twinkleSpd: 0.4 + Math.random() * 1.1,
        phase: Math.random() * Math.PI * 2,
        parallax: layer === 0 ? 0.025 : layer === 1 ? 0.06 : 0.115,
        tint: tints[i % tints.length],
      };
    });

    const meteors: Meteor[] = [];
    let nextMeteorAt = 0.6;
    let elapsed = 0;
    let last = performance.now();
    let raf = 0;

    function spawnMeteor() {
      const fromRight = Math.random() > 0.22;
      const startX = fromRight
        ? w * (0.45 + Math.random() * 0.6)
        : w * (0.05 + Math.random() * 0.45);
      const startY = h * (-0.04 + Math.random() * 0.36);
      const angleDeg = fromRight
        ? 144 + Math.random() * 14 // down-left
        : 22 + Math.random() * 14; // down-right
      const rad = (angleDeg * Math.PI) / 180;
      const speed = 520 + Math.random() * 340;
      meteors.push({
        x: startX,
        y: startY,
        vx: Math.cos(rad) * speed,
        vy: Math.sin(rad) * speed,
        len: 105 + Math.random() * 105,
        life: 0,
        maxLife: 0.72 + Math.random() * 0.55,
        width: 1.05 + Math.random() * 0.65,
      });
    }

    function drawStatic() {
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      const sy = window.scrollY || 0;
      for (const s of stars) {
        const py = ((s.y * h - sy * s.parallax) % h + h) % h;
        ctx.globalAlpha = s.alpha;
        ctx.fillStyle = s.tint;
        ctx.beginPath();
        ctx.arc(s.x * w, py, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    if (reduced) {
      drawStatic();
      const onScroll = () => drawStatic();
      window.addEventListener("scroll", onScroll, { passive: true });
      return () => {
        window.removeEventListener("resize", resize);
        window.removeEventListener("scroll", onScroll);
      };
    }

    function frame(now: number) {
      raf = requestAnimationFrame(frame);
      if (document.hidden || !ctx) {
        last = now;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      elapsed += dt;

      ctx.clearRect(0, 0, w, h);
      const sy = window.scrollY || 0;

      // 3-layer parallax starfield
      for (const s of stars) {
        const tw = 0.7 + 0.3 * Math.sin(elapsed * s.twinkleSpd + s.phase);
        const py = ((s.y * h - sy * s.parallax) % h + h) % h;
        ctx.globalAlpha = s.alpha * tw;
        ctx.fillStyle = s.tint;
        ctx.beginPath();
        ctx.arc(s.x * w, py, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Livelier periodic meteors
      if (elapsed >= nextMeteorAt && meteors.length < 5) {
        spawnMeteor();
        nextMeteorAt = elapsed + 0.9 + Math.random() * 1.6;
      }

      const [r, g, b] = CELESTIAL_PALETTES[worldRef.current].rgb;
      for (let i = meteors.length - 1; i >= 0; i--) {
        const m = meteors[i];
        m.life += dt;
        if (m.life >= m.maxLife) {
          meteors.splice(i, 1);
          continue;
        }
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        const p = m.life / m.maxLife;
        // Fast ignition, long quiet atmospheric fade
        const env = p < 0.14 ? p / 0.14 : Math.pow(1 - (p - 0.14) / 0.86, 1.55);
        const spd = Math.hypot(m.vx, m.vy);
        const ux = m.vx / spd;
        const uy = m.vy / spd;
        const curLen = m.len * (0.65 + 0.35 * Math.sin(p * Math.PI));
        const tx = m.x - ux * curLen;
        const ty = m.y - uy * curLen;

        const grad = ctx.createLinearGradient(m.x, m.y, tx, ty);
        grad.addColorStop(0, `rgba(255, 255, 255, ${(0.95 * env).toFixed(3)})`);
        grad.addColorStop(0.24, `rgba(${r}, ${g}, ${b}, ${(0.62 * env).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

        ctx.globalAlpha = 1;
        ctx.strokeStyle = grad;
        ctx.lineWidth = m.width;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(m.x, m.y);
        ctx.lineTo(tx, ty);
        ctx.stroke();

        // Crisp luminous head
        ctx.fillStyle = `rgba(255, 255, 255, ${(0.95 * env).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.width * 0.95, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, [reduced]);

  return <canvas ref={canvasRef} className="starfield-canvas" aria-hidden="true" />;
});
