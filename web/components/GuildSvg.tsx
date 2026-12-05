import { useId } from "react";
import type { QuestFlag, QuestPhase, QuestState } from "../../shared";
import { getAvatarColor, getInitialChar, PHASE_SEAL_LABELS } from "../lib/format";

interface SealPalette {
  label: string;
  fill: string;
  bed: string;
  sheen: string;
  rim: string;
  ink: string;
  dashed?: boolean;
  warningArcs?: boolean;
  opacity?: number;
}

function resolveSealPalette(
  state: QuestState,
  flags: QuestFlag[] = [],
  phase: QuestPhase | null = null,
): SealPalette {
  if (state === "claimed" && flags.includes("returned")) {
    return {
      label: "退回",
      fill: "#B42318",
      bed: "#8E1910",
      sheen: "#DE4B3E",
      rim: "#69110A",
      ink: "#FFF6F0",
      warningArcs: true,
    };
  }
  if (state === "claimed" && flags.includes("paused")) {
    return {
      label: "暂停",
      fill: "#7A6348",
      bed: "#614D36",
      sheen: "#9B8265",
      rim: "#493927",
      ink: "#FAF5ED",
    };
  }

  switch (state) {
    case "draft":
      return {
        label: "草稿",
        fill: "#847B70",
        bed: "#6D655C",
        sheen: "#A49B8F",
        rim: "#564F47",
        ink: "#F7F3EC",
        dashed: true,
      };
    case "open":
      return {
        label: "待接",
        fill: "#A62B24",
        bed: "#871F19",
        sheen: "#CE4E46",
        rim: "#661510",
        ink: "#FDF6EC",
      };
    case "claimed":
      return {
        label: phase ? PHASE_SEAL_LABELS[phase] : "运行",
        fill: "#2B5E63",
        bed: "#204A4F",
        sheen: "#468389",
        rim: "#16363A",
        ink: "#F4FAF9",
      };
    case "reviewing":
      return {
        label: "待验",
        fill: "#9F6619",
        bed: "#805010",
        sheen: "#C78B36",
        rim: "#5E3909",
        ink: "#FFF9ED",
      };
    case "done":
      return {
        label: "结案",
        fill: "#245E45",
        bed: "#1B4935",
        sheen: "#3D8365",
        rim: "#123526",
        ink: "#F2FBF6",
      };
    case "cancelled":
      return {
        label: "已撤",
        fill: "#6B655F",
        bed: "#55504B",
        sheen: "#88827B",
        rim: "#403C38",
        ink: "#EAE5DF",
        opacity: 0.84,
      };
  }
}

export function WaxSeal({
  state,
  flags = [],
  phase = null,
  size = "sm",
}: {
  state: QuestState;
  flags?: QuestFlag[];
  phase?: QuestPhase | null;
  size?: "sm" | "lg";
}) {
  const uid = useId().replace(/:/g, "");
  const palette = resolveSealPalette(state, flags, phase);
  const sizePx = size === "lg" ? 68 : 46;

  return (
    <svg
      viewBox="-4 -4 72 72"
      width={sizePx}
      height={sizePx}
      aria-label={`状态印章：${palette.label}`}
      role="img"
      style={{
        display: "block",
        flexShrink: 0,
        opacity: palette.opacity ?? 1,
      }}
    >
      <defs>
        <radialGradient id={`wax-body-${uid}`} cx="34%" cy="28%" r="72%">
          <stop offset="0%" stopColor={palette.sheen} />
          <stop offset="55%" stopColor={palette.fill} />
          <stop offset="100%" stopColor={palette.rim} />
        </radialGradient>
        <radialGradient id={`wax-bed-${uid}`} cx="62%" cy="66%" r="70%">
          <stop offset="0%" stopColor={palette.fill} />
          <stop offset="100%" stopColor={palette.bed} />
        </radialGradient>
        <filter id={`wax-shadow-${uid}`} x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow
            dx="1"
            dy="2.5"
            stdDeviation="1.8"
            floodColor="#2E2012"
            floodOpacity="0.28"
          />
        </filter>
      </defs>

      {/* 1. Organic 10-lobe hand-poured wax rim */}
      <path
        filter={`url(#wax-shadow-${uid})`}
        fill={`url(#wax-body-${uid})`}
        stroke={palette.rim}
        strokeWidth="0.9"
        d="M 58.1 40.5 Q 58.2 51.1 47.8 53.8 Q 41.7 62.0 32.0 59.5 Q 22.0 62.6 16.1 53.8 Q 6.4 50.6 6.0 40.4 Q 0.2 32.0 6.5 23.7 Q 6.0 13.1 15.9 9.8 Q 22.2 1.9 32.0 5.0 Q 42.0 1.2 48.1 9.9 Q 57.7 13.3 57.6 23.7 Q 64.1 32.0 58.1 40.5 Z"
      />
      {/* 2. Specular lip arc */}
      <circle
        cx="32"
        cy="32"
        r="22.8"
        fill="none"
        stroke="rgba(255,255,255,0.22)"
        strokeWidth="1.1"
      />
      {/* 3. Debossed metal die bed */}
      <circle
        cx="32"
        cy="32"
        r="20.4"
        fill={`url(#wax-bed-${uid})`}
        stroke={palette.rim}
        strokeWidth="1.2"
      />
      {/* 4. Engraved inner ring */}
      {palette.warningArcs ? (
        <circle
          cx="32"
          cy="32"
          r="17.6"
          fill="none"
          stroke={palette.ink}
          strokeOpacity="0.62"
          strokeWidth="1.05"
          strokeDasharray="19 8.6"
          strokeDashoffset="4"
        />
      ) : (
        <circle
          cx="32"
          cy="32"
          r="17.6"
          fill="none"
          stroke={palette.ink}
          strokeOpacity="0.48"
          strokeWidth="0.85"
          strokeDasharray={palette.dashed ? "2.5 2" : undefined}
        />
      )}
      {/* 5. Top and bottom diamond micro-ornaments */}
      <polygon
        points="32,12.2 33.4,14.2 32,16.2 30.6,14.2"
        fill={palette.ink}
        fillOpacity="0.65"
      />
      <polygon
        points="32,47.8 33.4,49.8 32,51.8 30.6,49.8"
        fill={palette.ink}
        fillOpacity="0.65"
      />
      {/* 6. -9° tilted serif seal text */}
      <text
        x="32"
        y="32.6"
        textAnchor="middle"
        dominantBaseline="central"
        transform="rotate(-9 32 32)"
        fill={palette.ink}
        fontFamily="var(--font-serif)"
        fontWeight="700"
        fontSize="14.5"
        letterSpacing="1.5"
      >
        {palette.label}
      </text>
    </svg>
  );
}

export function BrassPin({ className }: { className?: string }) {
  const uid = useId().replace(/:/g, "");
  return (
    <svg
      viewBox="-2 -2 24 24"
      width={18}
      height={18}
      aria-hidden="true"
      className={className}
      style={{ display: "block" }}
    >
      <defs>
        <radialGradient id={`pin-head-${uid}`} cx="32%" cy="28%" r="72%">
          <stop offset="0%" stopColor="#F3DF9F" />
          <stop offset="62%" stopColor="#B6873C" />
          <stop offset="100%" stopColor="#684918" />
        </radialGradient>
      </defs>
      <ellipse cx="11.8" cy="12.6" rx="6.8" ry="6.2" fill="rgba(46,30,14,0.28)" />
      <circle
        cx="10"
        cy="10"
        r="6.4"
        fill={`url(#pin-head-${uid})`}
        stroke="#5D4014"
        strokeWidth="0.8"
      />
      <ellipse
        cx="8.1"
        cy="7.9"
        rx="1.9"
        ry="1.3"
        fill="rgba(255,252,240,0.72)"
        transform="rotate(-28 8.1 7.9)"
      />
    </svg>
  );
}

export function GuildCrest({ size = 30 }: { size?: number }) {
  const uid = useId().replace(/:/g, "");
  return (
    <svg
      viewBox="0 0 36 36"
      width={size}
      height={size}
      aria-hidden="true"
      style={{ display: "block", flexShrink: 0 }}
    >
      <defs>
        <linearGradient id={`crest-bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#B5352E" />
          <stop offset="100%" stopColor="#821F1A" />
        </linearGradient>
      </defs>
      <path
        d="M 18 2.5 L 31 6.8 V 17.5 C 31 25.3 25.4 30.8 18 33.5 C 10.6 30.8 5 25.3 5 17.5 V 6.8 Z"
        fill={`url(#crest-bg-${uid})`}
        stroke="#C9A055"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M 18 5.8 L 28 9.1 V 17.2 C 28 23.4 23.6 27.9 18 30.1 C 12.4 27.9 8 23.4 8 17.2 V 9.1 Z"
        fill="none"
        stroke="rgba(253, 246, 236, 0.25)"
        strokeWidth="0.7"
      />
      {/* Four-point relay astrolabe star */}
      <path
        d="M 18 9.2 L 20.1 15.6 L 26.5 17.7 L 20.1 19.8 L 18 26.2 L 15.9 19.8 L 9.5 17.7 L 15.9 15.6 Z"
        fill="#FDF6EC"
      />
      <circle cx="18" cy="17.7" r="1.9" fill="#9E2B25" />
    </svg>
  );
}

export function UserSealAvatar({
  displayName,
  seed,
  size = 32,
}: {
  displayName: string;
  seed?: string;
  size?: number;
}) {
  const palette = getAvatarColor(seed || displayName);
  const initial = getInitialChar(displayName);
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        backgroundColor: palette.bg,
        color: palette.text,
        border: "1.5px solid rgba(255, 250, 240, 0.45)",
        boxShadow: "inset 0 1px 2px rgba(0, 0, 0, 0.16)",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: "var(--font-serif)",
        fontWeight: 700,
        fontSize: Math.round(size * 0.44),
        lineHeight: 1,
        flexShrink: 0,
      }}
    >
      {initial}
    </span>
  );
}
