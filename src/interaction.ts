import { useLayoutEffect, useRef } from "react";
import type { Id } from "./library";

export function useRailIndicator(active: Id, settings: boolean, still: boolean) {
  const rail = useRef<HTMLElement>(null);
  const previous = useRef<HTMLSpanElement | null>(null);
  const flight = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    const target = rail.current?.querySelector<HTMLSpanElement>(".selected .row-needle");
    if (!target) return;
    const source = previous.current;
    previous.current = target;
    if (!source || source === target || still) {
      flight.current?.cancel();
      return;
    }

    // Sample before cancelling so a second click continues from the visible point.
    const from = source.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    const dy = from.top + from.height / 2 - to.top - to.height / 2;
    const color = getComputedStyle(source).backgroundColor;
    flight.current?.cancel();
    const tail = Math.sign(dy) * 9;
    flight.current = target.animate([
      { transform: `translateY(${dy}px)`, height: from.height + "px", backgroundColor: color },
      { transform: `translateY(${dy}px)`, height: "4px", width: "4px", offset: .2 },
      { transform: `translateY(${dy * .38}px)`, height: "5px", width: "4px",
        boxShadow: `0 ${tail}px 6px currentColor, 0 0 10px currentColor`, offset: .53 },
      { transform: "translateY(0)", height: "4px", width: "4px", offset: .78 },
      { transform: "translateY(0)", height: to.height + "px" },
    ], { duration: 280, easing: "ease-in-out" });
  }, [active, settings, still]);
  return rail;
}

export function useRefreshSpin(checking: boolean, still: boolean) {
  const button = useRef<HTMLButtonElement>(null);
  const spin = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const icon = button.current?.querySelector("svg");
    if (!icon) return;
    const phase = spin.current?.effect?.getComputedTiming().progress ?? 0;
    spin.current?.cancel();
    spin.current = null;
    if (still) return;
    if (checking) {
      spin.current = icon.animate(
        [{ transform: "rotate(0turn)" }, { transform: "rotate(1turn)" }],
        { duration: 900, iterations: Infinity },
      );
    } else if (phase) {
      const end = phase < .12 ? 0 : 1;
      spin.current = icon.animate(
        [{ transform: `rotate(${phase}turn)` }, { transform: `rotate(${end}turn)` }],
        { duration: 260, easing: "ease-out" },
      );
    }
  }, [checking, still]);
  return button;
}
