import { useCallback, useEffect, useRef } from "react";

// Exact cubic-bezier(0.45, 0.05, 0.18, 1) air-damping curve:
// gentle acceleration + long buoyant deceleration tail.
function cubicBezierY(x: number, x1: number, y1: number, x2: number, y2: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const sampleX = (t: number) =>
    ((1 - 3 * x2 + 3 * x1) * t + (3 * x2 - 6 * x1)) * t * t + 3 * x1 * t;
  const sampleY = (t: number) =>
    ((1 - 3 * y2 + 3 * y1) * t + (3 * y2 - 6 * y1)) * t * t + 3 * y1 * t;

  let lo = 0;
  let hi = 1;
  let t = x;
  for (let i = 0; i < 12; i++) {
    t = (lo + hi) * 0.5;
    if (sampleX(t) < x) lo = t;
    else hi = t;
  }
  return sampleY(t);
}

function airEase(p: number): number {
  return cubicBezierY(p, 0.45, 0.05, 0.18, 1);
}

function canScrollAncestor(target: EventTarget | null, deltaY: number): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== document.body && el !== document.documentElement) {
    const style = window.getComputedStyle(el);
    const oy = style.overflowY;
    if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 2) {
      if (deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 2) return true;
      if (deltaY < 0 && el.scrollTop > 2) return true;
    }
    el = el.parentElement;
  }
  return false;
}

export function useAirScroll(sectionIds: readonly string[], reduced: boolean) {
  const animRaf = useRef<number>(0);
  const lastTriggerAt = useRef<number>(0);
  const lastWheelAt = useRef<number>(0);
  const lockedUntilSilent = useRef<boolean>(false);
  const silentTimer = useRef<number>(0);
  const accDelta = useRef<number>(0);
  const accStart = useRef<number>(0);

  const cancelAnim = useCallback(() => {
    if (animRaf.current) {
      cancelAnimationFrame(animRaf.current);
      animRaf.current = 0;
    }
  }, []);

  const animateToY = useCallback(
    (targetY: number) => {
      cancelAnim();
      const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const clamped = Math.max(0, Math.min(maxY, targetY));
      if (reduced) {
        window.scrollTo(0, clamped);
        return;
      }
      const startY = window.scrollY;
      const dist = clamped - startY;
      if (Math.abs(dist) < 2) return;
      // Keep single-screen glide calm (~960ms) and gently stretch multi-screen jumps
      // (e.g. hero -> download) up to ~1320ms so long trips feel buoyant, not rushed.
      const pages = Math.abs(dist) / Math.max(1, window.innerHeight);
      const duration = Math.round(Math.min(1320, 960 + Math.max(0, pages - 1) * 165));
      const startTime = performance.now();

      const step = (now: number) => {
        const p = Math.min(1, (now - startTime) / duration);
        window.scrollTo(0, startY + dist * airEase(p));
        if (p < 1) {
          animRaf.current = requestAnimationFrame(step);
        } else {
          animRaf.current = 0;
        }
      };
      animRaf.current = requestAnimationFrame(step);
    },
    [cancelAnim, reduced],
  );

  const scrollToSection = useCallback(
    (id: string) => {
      const el = document.getElementById(id);
      if (!el) return;
      animateToY(el.offsetTop);
    },
    [animateToY],
  );

  useEffect(() => {
    if (reduced) return;

    const getSections = () =>
      sectionIds
        .map((id) => document.getElementById(id))
        .filter((el): el is HTMLElement => Boolean(el));

    const currentSectionIndex = (sections: HTMLElement[]) => {
      const sy = window.scrollY;
      const vh = window.innerHeight;
      let best = 0;
      let bestDist = Infinity;
      sections.forEach((el, i) => {
        const d = Math.abs(el.offsetTop - sy);
        if (d < bestDist && el.offsetTop <= sy + vh * 0.55) {
          bestDist = d;
          best = i;
        }
      });
      return best;
    };

    const onWheel = (e: WheelEvent) => {
      if (window.innerWidth <= 900 || e.ctrlKey || e.metaKey) return;
      if (canScrollAncestor(e.target, e.deltaY)) return;

      const sections = getSections();
      if (sections.length < 2) return;

      const sy = window.scrollY;
      const vh = window.innerHeight;
      const idx = currentSectionIndex(sections);
      const cur = sections[idx];
      const curTop = cur.offsetTop;
      const curBottom = curTop + cur.offsetHeight;
      const dir = e.deltaY > 0 ? 1 : -1;

      // Gracefully yield to native scroll when a section exceeds viewport height
      // (e.g. expanded OS trust guide) until user reaches its top or bottom boundary.
      if (cur.offsetHeight > vh + 24) {
        if (dir > 0 && sy + vh < curBottom - 12) return;
        if (dir < 0 && sy > curTop + 12) return;
      }

      // Yield at document top/bottom boundaries.
      if ((idx === 0 && dir < 0 && sy <= 2) || (idx === sections.length - 1 && dir > 0 && sy + vh >= document.documentElement.scrollHeight - 2)) {
        return;
      }

      e.preventDefault();

      const now = performance.now();
      lastWheelAt.current = now;
      if (silentTimer.current) window.clearTimeout(silentTimer.current);
      silentTimer.current = window.setTimeout(() => {
        lockedUntilSilent.current = false;
        accDelta.current = 0;
      }, 200);

      if (lockedUntilSilent.current || now - lastTriggerAt.current < 720) {
        return;
      }

      if (now - accStart.current > 140) {
        accStart.current = now;
        accDelta.current = 0;
      }
      accDelta.current += e.deltaY;

      if (Math.abs(accDelta.current) < 24) return;

      const nextIdx = Math.max(0, Math.min(sections.length - 1, idx + (accDelta.current > 0 ? 1 : -1)));
      accDelta.current = 0;
      if (nextIdx === idx) return;

      lastTriggerAt.current = now;
      lockedUntilSilent.current = true;
      animateToY(sections[nextIdx].offsetTop);
    };

    const onInterrupt = () => cancelAnim();

    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("touchstart", onInterrupt, { passive: true });
    window.addEventListener("mousedown", onInterrupt, { passive: true });
    return () => {
      cancelAnim();
      if (silentTimer.current) window.clearTimeout(silentTimer.current);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("touchstart", onInterrupt);
      window.removeEventListener("mousedown", onInterrupt);
    };
  }, [animateToY, cancelAnim, reduced, sectionIds]);

  return { scrollToSection, animateToY };
}
