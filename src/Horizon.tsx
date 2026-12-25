import React, { useEffect, useState } from "react";
import type { Id } from "./library";
import { TOOL_MAP } from "./tools";

export function useSpaceMotion() {
  const [system] = useState(() => matchMedia("(prefers-reduced-motion: reduce)"));
  const [still, setStill] = useState(system.matches);
  const [paused, setPaused] = useState(!document.hasFocus() || document.hidden);
  const [hidden, setHidden] = useState(document.hidden);
  useEffect(() => {
    const sync = () => {
      setHidden(document.hidden);
      setPaused(!document.hasFocus() || document.hidden);
      setStill(system.matches);
    };
    sync();
    system.addEventListener("change", sync);
    window.addEventListener("blur", sync);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      system.removeEventListener("change", sync);
      window.removeEventListener("blur", sync);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [system]);
  return { still, paused, hidden };
}

export function Horizon({
  active,
  still,
}: {
  active: Id;
  still: boolean;
  paused?: boolean;
  docHidden?: boolean;
}) {
  // Keep only the departing and arriving worlds, even during rapid switches.
  const [world, setWorld] = useState(active);
  const [departing, setDeparting] = useState<Id | null>(null);
  if (world !== active) {
    setDeparting(still ? null : world);
    setWorld(active);
  } else if (still && departing) {
    setDeparting(null);
  }

  return (
    <div className="horizon" data-world={active} aria-hidden="true">
      {[departing, active].map((id) => {
        if (!id) return null;
        const meta = TOOL_MAP[id];
        return (
          <div
            key={id}
            data-world={id}
            data-surface={meta.surface}
            style={
              meta.hue
                ? ({ "--planet-hue": `${meta.hue}deg` } as React.CSSProperties)
                : undefined
            }
            className={
              "planet " +
              (!departing ? "" : id === active ? "arriving" : "departing")
            }
            onAnimationEnd={(event) => {
              if (event.animationName === "planet-arrive") setDeparting(null);
            }}
          />
        );
      })}
    </div>
  );
}
