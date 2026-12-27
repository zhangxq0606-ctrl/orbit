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
        <mask
          id="agy-mask"
          maskUnits="userSpaceOnUse"
          width="24"
          height="23"
          x="0"
          y="1"
        >
          <path
            d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"
            fill="#fff"
          />
        </mask>
        <filter
          id="agy-f1"
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="17.587"
          width="19.838"
          x="-3.288"
          y="-11.917"
        >
          <feGaussianBlur stdDeviation="1.117" />
        </filter>
        <filter
          id="agy-f2"
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="38.565"
          width="38.9"
          x="4.251"
          y="-13.493"
        >
          <feGaussianBlur stdDeviation="5.4" />
        </filter>
        <filter
          id="agy-f3"
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="36.517"
          width="40.955"
          x="-21.889"
          y="-10.592"
        >
          <feGaussianBlur stdDeviation="4.591" />
        </filter>
        <filter
          id="agy-f5"
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="36.595"
          width="36.632"
          x="-19.099"
          y="-10.278"
        >
          <feGaussianBlur stdDeviation="4.591" />
        </filter>
        <filter
          id="agy-f6"
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="34.087"
          width="33.533"
          x=".981"
          y="8.758"
        >
          <feGaussianBlur stdDeviation="4.363" />
        </filter>
        <filter
          id="agy-f7"
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="35.276"
          width="35.978"
          x="-6.143"
          y="-21.659"
        >
          <feGaussianBlur stdDeviation="3.954" />
        </filter>
        <filter
          id="agy-f8"
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="46.523"
          width="45.114"
          x="-11.96"
          y="-.46"
        >
          <feGaussianBlur stdDeviation="3.531" />
        </filter>
        <filter
          id="agy-f9"
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="24.054"
          width="25.094"
          x="10.485"
          y=".58"
        >
          <feGaussianBlur stdDeviation="3.159" />
        </filter>
        <filter
          id="agy-f10"
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="30.007"
          width="33.508"
          x="5.833"
          y="-12.467"
        >
          <feGaussianBlur stdDeviation="2.669" />
        </filter>
        <filter
          id="agy-f11"
          colorInterpolationFilters="sRGB"
          filterUnits="userSpaceOnUse"
          height="26.151"
          width="22.194"
          x="-8.355"
          y="-8.876"
        >
          <feGaussianBlur stdDeviation="3.303" />
        </filter>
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
        <linearGradient id="gemini-grad" x1="12%" y1="12%" x2="88%" y2="88%">
          <stop offset="0%" stopColor="#4F8BFF" />
          <stop offset="55%" stopColor="#8E7CFF" />
          <stop offset="100%" stopColor="#D679FF" />
        </linearGradient>
        <linearGradient id="qwen-grad" x1="14%" y1="12%" x2="86%" y2="88%">
          <stop offset="0%" stopColor="#A78BFA" />
          <stop offset="100%" stopColor="#6366F1" />
        </linearGradient>
        <linearGradient id="minimax-grad" x1="0%" y1="15%" x2="100%" y2="85%">
          <stop offset="0%" stopColor="#FB7185" />
          <stop offset="100%" stopColor="#FB923C" />
        </linearGradient>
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
    <svg
      className="logo"
      viewBox={id === "kimi" ? "1.4 -1.4 23 23" : "0 0 24 24"}
      aria-hidden="true"
    >
      {id === "opencode" ? (
        <>
          <path fill="#6d6f76" d="M7.5 9.75h9v9h-9z" />
          <path
            fill="currentColor"
            fillRule="evenodd"
            d="M3 0.75h18v22.5H3V0.75zm4.5 4.5v13.5h9V5.25h-9z"
          />
        </>
      ) : id === "claude" ? (
        <path
          fill="#D97757"
          d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"
        />
      ) : id === "agy" ? (
        <g mask="url(#agy-mask)">
          <g filter="url(#agy-f1)">
            <path
              d="M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z"
              fill="#FFE432"
            />
          </g>
          <g filter="url(#agy-f2)">
            <path
              d="M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z"
              fill="#FC413D"
            />
          </g>
          <g filter="url(#agy-f3)">
            <path
              d="M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z"
              fill="#00B95C"
            />
          </g>
          <g filter="url(#agy-f5)">
            <path
              d="M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z"
              fill="#00B95C"
            />
          </g>
          <g filter="url(#agy-f6)">
            <path
              d="M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z"
              fill="#3186FF"
            />
          </g>
          <g filter="url(#agy-f7)">
            <path
              d="M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z"
              fill="#FBBC04"
            />
          </g>
          <g filter="url(#agy-f8)">
            <path
              d="M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z"
              fill="#3186FF"
            />
          </g>
          <g filter="url(#agy-f9)">
            <path
              d="M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z"
              fill="#749BFF"
            />
          </g>
          <g filter="url(#agy-f10)">
            <path
              d="M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z"
              fill="#FC413D"
            />
          </g>
          <g filter="url(#agy-f11)">
            <path
              d="M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z"
              fill="#FFEE48"
            />
          </g>
        </g>
      ) : id === "kimi" ? (
        <>
          <path
            d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z"
            fill="#1783FF"
          />
          <path
            d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z"
            fill="currentColor"
          />
        </>
      ) : id === "pi" ? (
        <>
          <path
            d="M4.2 7.2h15.6"
            fill="none"
            stroke="#34D399"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            d="M8.8 7.5v10.1c0 1.4-.7 2.2-1.9 2.4M15.4 7.5v9.4c0 1.7.9 2.5 2.4 2.5.6 0 1.1-.15 1.5-.4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : id === "copilot" ? (
        <>
          <path
            fill="currentColor"
            d="M12 4.2c-4.7 0-7.8 2.2-8.4 6.2-.9.4-1.6 1.4-1.6 2.8 0 1.5.8 2.6 1.8 3 .8 2.4 3.5 3.6 8.2 3.6s7.4-1.2 8.2-3.6c1-.4 1.8-1.5 1.8-3 0-1.4-.7-2.4-1.6-2.8-.6-4-3.7-6.2-8.4-6.2zm-4.1 6.3c1.6 0 2.7 1.1 2.7 2.8s-1.1 2.9-2.7 2.9-2.8-1.2-2.8-2.9 1.2-2.8 2.8-2.8zm8.2 0c1.6 0 2.8 1.1 2.8 2.8s-1.2 2.9-2.8 2.9-2.7-1.2-2.7-2.9 1.1-2.8 2.7-2.8z"
          />
          <circle cx="8.1" cy="13.3" r="1.25" fill="#818CF8" />
          <circle cx="15.9" cy="13.3" r="1.25" fill="#818CF8" />
        </>
      ) : id === "gemini" ? (
        <path
          fill="url(#gemini-grad)"
          d="M12 1.6C12 7.4 16.6 12 22.4 12 16.6 12 12 16.6 12 22.4 12 16.6 7.4 12 1.6 12 7.4 12 12 7.4 12 1.6Z"
        />
      ) : id === "qwen" ? (
        <path
          fill="url(#qwen-grad)"
          fillRule="evenodd"
          d="M12 1.8l3.1 4.6 5.5-.1-2.6 4.9 2.9 4.7-5.5.1L12 22.2l-3.4-6.2-5.5-.1 2.9-4.7-2.6-4.9 5.5.1L12 1.8zm0 6.1a4.1 4.1 0 1 0 0 8.2 4.1 4.1 0 0 0 0-8.2z"
        />
      ) : id === "minimax" ? (
        <g fill="url(#minimax-grad)">
          <rect x="2.2" y="9.2" width="2.4" height="5.6" rx="1.2" />
          <rect x="6.5" y="5.6" width="2.4" height="12.8" rx="1.2" />
          <rect x="10.8" y="3" width="2.4" height="18" rx="1.2" />
          <rect x="15.1" y="5.6" width="2.4" height="12.8" rx="1.2" />
          <rect x="19.4" y="9.2" width="2.4" height="5.6" rx="1.2" />
        </g>
      ) : id === "qoder" ? (
        <>
          <path
            d="M12 3.2a8.2 8.2 0 1 0 5.9 13.9"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <path
            d="M13.6 13.4l5.8 5.8"
            fill="none"
            stroke="#2DD4BF"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          <circle cx="17.8" cy="6.6" r="2.1" fill="#2DD4BF" />
        </>
      ) : id === "openclaw" ? (
        <>
          <path
            d="M10.2 4.2C6 4.8 3.2 8 3.2 12c0 3.7 2.5 6.8 6.3 7.6-.8-1.8-.9-3.9-.2-5.8.5-1.3 1.4-2.2 2.4-2.8-1.4-.4-2.4-1.5-2.5-3.1-.1-1.4.4-2.7 1-3.7z"
            fill="#F87171"
          />
          <path
            d="M13.8 4.2c4.2.6 7 3.8 7 7.8 0 3.7-2.5 6.8-6.3 7.6.8-1.8.9-3.9.2-5.8-.5-1.3-1.4-2.2-2.4-2.8 1.4-.4 2.4-1.5 2.5-3.1.1-1.4-.4-2.7-1-3.7z"
            fill="currentColor"
          />
        </>
      ) : id === "hermes" ? (
        <>
          <path
            d="M12 4.2v15.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M12 8.4C8.4 8.2 5.4 6.8 3 4.8c.7 2.9 2.4 5 5.4 6.1-2 .4-3.7.2-5-.4 1.3 2.1 3.7 3.4 8.6 3.5M12 8.4c3.6-.2 6.6-1.6 9-3.6-.7 2.9-2.4 5-5.4 6.1 2 .4 3.7.2 5-.4-1.3 2.1-3.7 3.4-8.6 3.5"
            fill="none"
            stroke="#FBBF24"
            strokeWidth="1.95"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <path
          fill="currentColor"
          fillRule="evenodd"
          d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"
        />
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

export function CloseIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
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
      aria-hidden="true"
    >
      <line
        x1="4"
        y1="6.5"
        x2="20"
        y2="6.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeOpacity="0.46"
      />
      <line
        x1="4"
        y1="12"
        x2="20"
        y2="12"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeOpacity="0.46"
      />
      <line
        x1="4"
        y1="17.5"
        x2="20"
        y2="17.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeOpacity="0.46"
      />
      <circle className="s-dot-1" cx="9" cy="6.5" r="2.15" fill="currentColor" />
      <circle className="s-dot-2" cx="15.5" cy="12" r="2.15" fill="currentColor" />
      <circle className="s-dot-3" cx="10.5" cy="17.5" r="2.15" fill="currentColor" />
    </svg>
  );
}
