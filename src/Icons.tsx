import React from "react";
import { type Id } from "./library";

export function SharedDefs() {
  return (
    <svg
      width="0"
      height="0"
      style={{ position: "absolute" }}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="spectrum" x2="0" y2="1">
          <stop stopColor="#fa6351" />
          <stop offset=".28" stopColor="#f3bf26" />
          <stop offset=".55" stopColor="#36b481" />
          <stop offset=".91" stopColor="#3476ed" />
        </linearGradient>
        <radialGradient id="orbit-glow" cx="50%" cy="50%" r="50%">
          <stop offset="30%" stopColor="#8ab4ff" stopOpacity="0.32" />
          <stop offset="68%" stopColor="#4e74c9" stopOpacity="0.09" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="orbit-arc-a" x1="12%" y1="80%" x2="88%" y2="20%">
          <stop offset="0%" stopColor="#8da8d6" />
          <stop offset="55%" stopColor="#e3eeff" />
          <stop offset="100%" stopColor="#ffffff" />
        </linearGradient>
        <linearGradient id="orbit-arc-b" x1="88%" y1="20%" x2="12%" y2="80%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="55%" stopColor="#c4dafc" />
          <stop offset="100%" stopColor="#6b86b8" />
        </linearGradient>
        <radialGradient id="orbit-star" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="50%" stopColor="#9cc5ff" stopOpacity="0.7" />
          <stop offset="100%" stopColor="#5b8cff" stopOpacity="0" />
        </radialGradient>
      </defs>
    </svg>
  );
}

export function OrbitMark() {
  return (
    <svg
      className="brand-mark"
      viewBox="0 0 128 128"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="64" cy="64" r="50" fill="url(#orbit-glow)" opacity="0.65" />
      <g transform="rotate(-18 64 64)">
        <path
          d="M 22 76 C 17 41 44 17 80 20 C 89 21 97 25 103 30 C 88 26 70 28 56 38 C 41 48 34 62 34 76 C 34 83 23 84 22 76 Z"
          fill="url(#orbit-arc-a)"
        />
        <path
          d="M 106 56 C 109 90 81 112 46 108 C 32 106 21 98 18 89 C 33 98 53 100 70 91 C 85 83 93 70 94 56 C 94 49 105 49 106 56 Z"
          fill="url(#orbit-arc-b)"
        />
      </g>
      <circle cx="101" cy="34" r="11" fill="url(#orbit-star)" />
      <circle cx="101" cy="34" r="6" fill="#ffffff" />
      <circle
        cx="64"
        cy="64"
        r="18.5"
        fill="#020306"
        stroke="rgba(215,232,255,0.22)"
        strokeWidth="1.3"
      />
    </svg>
  );
}

export function Logo({ id }: { id: Id }) {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
      {id === "opencode" ? (
        <>
          <path
            fill="currentColor"
            fillRule="evenodd"
            d="M1 1H31V31H1ZM8 8V24H24V8Z"
          />
          <path fill="#9aa0aa" d="M8 14H19V24H8Z" />
        </>
      ) : id === "claude" ? (
        <g stroke="#cd653d" strokeWidth="3.2">
          {Array.from({ length: 12 }, (_, i) => (
            <path
              key={i}
              transform={"rotate(" + i * 30 + " 16 16)"}
              d={"M16 17L14 " + (i % 3 === 0 ? 1 : 3)}
            />
          ))}
        </g>
      ) : id === "agy" ? (
        <path
          d="M2 27Q6 22 11 10Q16 -2 21 10Q26 22 30 27Q25 28 21 20Q16 12 11 20Q7 28 2 27"
          fill="url(#spectrum)"
        />
      ) : id === "kimi" ? (
        <>
          <path
            fill="currentColor"
            d="M5 4H11V14L20 4H27L17 15L28 28H20L11 17V28H5Z"
          />
          <circle cx="27" cy="6" r="4" fill="#3b82f6" />
        </>
      ) : (
        <g
          stroke="currentColor"
          fill="none"
          strokeWidth="2.4"
          strokeLinejoin="round"
        >
          {[0, 60, 120, 180, 240, 300].map((i) => (
            <path
              transform={"rotate(" + i + " 16 16)"}
              key={i}
              d="M11 19V10Q11 1 19 2Q24 3 25 8L16 13"
            />
          ))}
        </g>
      )}
    </svg>
  );
}

export function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 4v5h-5" />
    </svg>
  );
}

export function ChevronIcon() {
  return (
    <svg
      className="chev"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

export function UpArrowIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 19V5" />
      <path d="m6 11 6-6 6 6" />
    </svg>
  );
}

export function SettingsIcon() {
  return (
    <svg
      className="settings-ico"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  );
}
