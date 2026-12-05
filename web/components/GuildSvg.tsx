import { useId, useState } from "react";
import { HardDrive, Layers } from "lucide-react";
import type {
  GpuAvailabilityStatus,
  QuestFlag,
  QuestPhase,
  QuestState,
} from "../../shared";
import { getAvatarColor, getInitialChar, PHASE_SEAL_LABELS } from "../lib/format";

/* === 1. Guild Quest Rank Tier Helper (Pure Frontend Derived from GPU Hours) === */
export type QuestRankTier = "S" | "A" | "B" | "C";

export function getQuestRank(gpuHours: number): {
  tier: QuestRankTier;
  title: string;
  rimTop: string;
  rimBot: string;
  enamelTop: string;
  enamelBot: string;
  ink: string;
} {
  if (gpuHours >= 200) {
    return {
      tier: "S",
      title: "S 级重型委托（≥200 卡时）",
      rimTop: "#F6DC8C",
      rimBot: "#A36B16",
      enamelTop: "#B3261F",
      enamelBot: "#6A110D",
      ink: "#FFF2C2",
    };
  }
  if (gpuHours >= 60) {
    return {
      tier: "A",
      title: "A 级高阶委托（60–199 卡时）",
      rimTop: "#E8C375",
      rimBot: "#8E5C1A",
      enamelTop: "#9B401E",
      enamelBot: "#5D210C",
      ink: "#FFF7E6",
    };
  }
  if (gpuHours >= 16) {
    return {
      tier: "B",
      title: "B 级标准委托（16–59 卡时）",
      rimTop: "#DDBA72",
      rimBot: "#825C22",
      enamelTop: "#2E5B7D",
      enamelBot: "#18374E",
      ink: "#F2F8FC",
    };
  }
  return {
    tier: "C",
    title: "C 级轻量快单（<16 卡时）",
    rimTop: "#D2B36F",
    rimBot: "#7A5B27",
    enamelTop: "#27684D",
    enamelBot: "#16412F",
    ink: "#EFFAF5",
  };
}

export function QuestRankCrest({
  gpuHours,
  size = "sm",
}: {
  gpuHours: number;
  size?: "sm" | "lg";
}) {
  const uid = useId().replace(/:/g, "");
  const rank = getQuestRank(gpuHours);
  const w = size === "lg" ? 36 : 26;
  const h = size === "lg" ? 40 : 29;

  return (
    <span
      className="quest-rank-wrap"
      title={rank.title}
      aria-label={rank.title}
      style={{ display: "inline-flex", flexShrink: 0, lineHeight: 0 }}
    >
      <svg viewBox="0 0 32 36" width={w} height={h} role="img" aria-hidden="true">
        <defs>
          <linearGradient id={`rk-rim-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={rank.rimTop} />
            <stop offset="100%" stopColor={rank.rimBot} />
          </linearGradient>
          <linearGradient id={`rk-en-${uid}`} x1="20%" y1="0%" x2="80%" y2="100%">
            <stop offset="0%" stopColor={rank.enamelTop} />
            <stop offset="100%" stopColor={rank.enamelBot} />
          </linearGradient>
        </defs>
        {/* Outer gilded shield */}
        <path
          d="M 16 1.5 L 29.5 6.5 L 28 21.5 C 27 28 22 32.5 16 34.5 C 10 32.5 5 28 4 21.5 L 2.5 6.5 Z"
          fill={`url(#rk-rim-${uid})`}
          stroke="#4A2E0D"
          strokeWidth="1"
          strokeLinejoin="round"
        />
        {/* Inner enamel body */}
        <path
          d="M 16 4.3 L 26.7 8.3 L 25.4 20.9 C 24.5 26 20.5 29.7 16 31.4 C 11.5 29.7 7.5 26 6.6 20.9 L 5.3 8.3 Z"
          fill={`url(#rk-en-${uid})`}
          stroke="rgba(42, 20, 8, 0.45)"
          strokeWidth="0.6"
        />
        {/* Upper specular facet */}
        <path
          d="M 5.4 8.4 L 16 4.4 L 26.6 8.4 L 26 14.3 Q 16 12.2 6 14.3 Z"
          fill="rgba(255,255,255,0.16)"
        />
        {/* S-rank crown micro-studs */}
        {rank.tier === "S" && (
          <>
            <circle cx="16" cy="7.4" r="1.15" fill="#FFF2C2" />
            <circle cx="12.2" cy="8.5" r="0.85" fill="#F5D883" />
            <circle cx="19.8" cy="8.5" r="0.85" fill="#F5D883" />
          </>
        )}
        {/* A/B bottom diamond accent */}
        {(rank.tier === "A" || rank.tier === "B") && (
          <polygon points="16,26.6 17.5,28.1 16,29.6 14.5,28.1" fill={rank.rimTop} opacity="0.85" />
        )}
        {/* Rank glyph */}
        <text
          x="16"
          y="19.8"
          textAnchor="middle"
          dominantBaseline="central"
          fill="rgba(24,10,4,0.45)"
          fontFamily="var(--font-serif)"
          fontWeight="800"
          fontSize="15.5"
          dx="0.5"
          dy="0.8"
        >
          {rank.tier}
        </text>
        <text
          x="16"
          y="19.8"
          textAnchor="middle"
          dominantBaseline="central"
          fill={rank.ink}
          fontFamily="var(--font-serif)"
          fontWeight="800"
          fontSize="15.5"
        >
          {rank.tier}
        </text>
      </svg>
    </span>
  );
}

/* === 2. Forged Antique-Brass Corner Bracket with Dome Rivets === */
export function BrassCornerBracket({
  position,
  size = 52,
}: {
  position: "tl" | "tr" | "bl" | "br";
  size?: number;
}) {
  const uid = useId().replace(/:/g, "");
  return (
    <svg
      viewBox="0 0 56 56"
      width={size}
      height={size}
      aria-hidden="true"
      className={`brass-bracket bracket-${position}`}
    >
      <defs>
        <linearGradient id={`br-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#F0D690" />
          <stop offset="46%" stopColor="#BC8B3A" />
          <stop offset="100%" stopColor="#6D4915" />
        </linearGradient>
        <radialGradient id={`rv-${uid}`} cx="32%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#FFF4CB" />
          <stop offset="55%" stopColor="#C1903E" />
          <stop offset="100%" stopColor="#5C3B0E" />
        </radialGradient>
      </defs>
      <path
        d="M 2 2 L 46 2 L 54 7.5 L 46 13.5 L 22 13.5 C 16 13.5 13.5 16 13.5 22 L 13.5 46 L 7.5 54 L 2 46 Z"
        fill={`url(#br-${uid})`}
        stroke="#4A2E0D"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M 5.5 5.5 L 43 5.5 L 48.2 7.5 L 43 9.8 L 20.2 9.8 C 13.4 9.8 9.8 13.4 9.8 20.2 L 9.8 43 L 7.5 48.2 L 5.5 43 Z"
        fill="none"
        stroke="#FCE8B0"
        strokeOpacity="0.65"
        strokeWidth="0.9"
      />
      <circle cx="8.6" cy="8.6" r="3.1" fill={`url(#rv-${uid})`} stroke="#4A2E0D" strokeWidth="0.7" />
      <circle cx="34.5" cy="7.6" r="2.2" fill={`url(#rv-${uid})`} stroke="#4A2E0D" strokeWidth="0.65" />
      <circle cx="7.6" cy="34.5" r="2.2" fill={`url(#rv-${uid})`} stroke="#4A2E0D" strokeWidth="0.65" />
    </svg>
  );
}

/* === 3. Upgraded 3D Sculpted Wax Seal (sm=54px, lg=78px, mini=38px) === */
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
      fill: "#B8251A",
      bed: "#8E170F",
      sheen: "#E45244",
      rim: "#630E08",
      ink: "#FFF6F0",
      warningArcs: true,
    };
  }
  if (state === "claimed" && flags.includes("paused")) {
    return {
      label: "暂停",
      fill: "#7D6447",
      bed: "#604B34",
      sheen: "#A48868",
      rim: "#473724",
      ink: "#FAF5ED",
    };
  }

  switch (state) {
    case "draft":
      return {
        label: "草稿",
        fill: "#847A6E",
        bed: "#6A6157",
        sheen: "#A99F92",
        rim: "#524B43",
        ink: "#F7F3EC",
        dashed: true,
      };
    case "open":
      return {
        label: "待接",
        fill: "#A82922",
        bed: "#851D17",
        sheen: "#D6534A",
        rim: "#61130E",
        ink: "#FDF6EC",
      };
    case "claimed":
      return {
        label: phase ? PHASE_SEAL_LABELS[phase] : "运行",
        fill: "#265E64",
        bed: "#1B484D",
        sheen: "#478A91",
        rim: "#123438",
        ink: "#F4FAF9",
      };
    case "reviewing":
      return {
        label: "待验",
        fill: "#A66918",
        bed: "#83500F",
        sheen: "#D4963D",
        rim: "#5E3708",
        ink: "#FFF9ED",
      };
    case "done":
      return {
        label: "结案",
        fill: "#226146",
        bed: "#184A34",
        sheen: "#3E8B6A",
        rim: "#103524",
        ink: "#F2FBF6",
      };
    case "cancelled":
      return {
        label: "已撤",
        fill: "#6B645E",
        bed: "#534D48",
        sheen: "#8B847D",
        rim: "#3D3935",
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
  size?: "mini" | "sm" | "lg";
}) {
  const uid = useId().replace(/:/g, "");
  const palette = resolveSealPalette(state, flags, phase);
  const sizePx = size === "lg" ? 78 : size === "mini" ? 40 : 54;

  const waxPath =
    "M 58.1 40.5 Q 58.2 51.1 47.8 53.8 Q 41.7 62.0 32.0 59.5 Q 22.0 62.6 16.1 53.8 Q 6.4 50.6 6.0 40.4 Q 0.2 32.0 6.5 23.7 Q 6.0 13.1 15.9 9.8 Q 22.2 1.9 32.0 5.0 Q 42.0 1.2 48.1 9.9 Q 57.7 13.3 57.6 23.7 Q 64.1 32.0 58.1 40.5 Z";

  return (
    <svg
      viewBox="-4 -4 72 72"
      width={sizePx}
      height={sizePx}
      aria-label={`状态火漆印：${palette.label}`}
      role="img"
      style={{
        display: "block",
        flexShrink: 0,
        opacity: palette.opacity ?? 1,
      }}
    >
      <defs>
        <radialGradient id={`wax-body-${uid}`} cx="32%" cy="26%" r="74%">
          <stop offset="0%" stopColor={palette.sheen} />
          <stop offset="52%" stopColor={palette.fill} />
          <stop offset="100%" stopColor={palette.rim} />
        </radialGradient>
        <radialGradient id={`wax-bed-${uid}`} cx="62%" cy="66%" r="72%">
          <stop offset="0%" stopColor={palette.fill} />
          <stop offset="100%" stopColor={palette.bed} />
        </radialGradient>
        <filter id={`wax-shadow-${uid}`} x="-20%" y="-20%" width="145%" height="145%">
          <feDropShadow
            dx="1.2"
            dy="2.8"
            stdDeviation="2.1"
            floodColor="#2C1B0C"
            floodOpacity="0.32"
          />
        </filter>
      </defs>

      {/* 1. Under-extruded thick wax depth shadow */}
      <path
        d={waxPath}
        transform="translate(0.9, 1.5)"
        fill={palette.rim}
        opacity="0.72"
      />
      {/* 2. Organic 10-lobe hand-poured wax rim */}
      <path
        filter={`url(#wax-shadow-${uid})`}
        fill={`url(#wax-body-${uid})`}
        stroke={palette.rim}
        strokeWidth="0.95"
        d={waxPath}
      />
      {/* 3. Glossy upper-left hot-wax highlight arc */}
      <path
        d="M 13.2 19.6 A 22.2 22.2 0 0 1 39.2 10.6"
        fill="none"
        stroke="rgba(255,252,240,0.40)"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <circle
        cx="32"
        cy="32"
        r="22.8"
        fill="none"
        stroke="rgba(255,255,255,0.20)"
        strokeWidth="1"
      />
      {/* 4. Deep debossed metal die bed + inner shadow ring */}
      <circle
        cx="32"
        cy="32"
        r="20.4"
        fill={`url(#wax-bed-${uid})`}
        stroke={palette.rim}
        strokeWidth="1.25"
      />
      <circle
        cx="32"
        cy="32"
        r="19.9"
        fill="none"
        stroke="rgba(20,10,4,0.34)"
        strokeWidth="1.5"
      />
      {/* 5. Engraved inner ring */}
      {palette.warningArcs ? (
        <circle
          cx="32"
          cy="32"
          r="17.2"
          fill="none"
          stroke={palette.ink}
          strokeOpacity="0.65"
          strokeWidth="1.1"
          strokeDasharray="18.5 8.5"
          strokeDashoffset="4"
        />
      ) : (
        <circle
          cx="32"
          cy="32"
          r="17.2"
          fill="none"
          stroke={palette.ink}
          strokeOpacity="0.52"
          strokeWidth="0.9"
          strokeDasharray={palette.dashed ? "2.6 2" : undefined}
        />
      )}
      {/* 6. Top & bottom diamond micro-ornaments */}
      <polygon
        points="32,12.2 33.5,14.2 32,16.2 30.5,14.2"
        fill={palette.ink}
        fillOpacity="0.7"
      />
      <polygon
        points="32,47.8 33.5,49.8 32,51.8 30.5,49.8"
        fill={palette.ink}
        fillOpacity="0.7"
      />
      {/* 7. -9° tilted debossed serif calligraphy */}
      <text
        x="32.6"
        y="33.3"
        textAnchor="middle"
        dominantBaseline="central"
        transform="rotate(-9 32 32)"
        fill="rgba(24, 10, 4, 0.42)"
        fontFamily="var(--font-serif)"
        fontWeight="700"
        fontSize="14.8"
        letterSpacing="1.6"
      >
        {palette.label}
      </text>
      <text
        x="32"
        y="32.6"
        textAnchor="middle"
        dominantBaseline="central"
        transform="rotate(-9 32 32)"
        fill={palette.ink}
        fontFamily="var(--font-serif)"
        fontWeight="700"
        fontSize="14.8"
        letterSpacing="1.6"
      >
        {palette.label}
      </text>
    </svg>
  );
}

/* === 4. Cast Brass / Crimson-Lacquer Thumbtack Pin (24px default) === */
export function BrassPin({
  className,
  size = 24,
  variant = "brass",
}: {
  className?: string;
  size?: number;
  variant?: "brass" | "crimson";
}) {
  const uid = useId().replace(/:/g, "");
  const isCrimson = variant === "crimson";

  return (
    <svg
      viewBox="-2 -2 28 28"
      width={size}
      height={size}
      aria-hidden="true"
      className={className}
      style={{ display: "block" }}
    >
      <defs>
        <radialGradient id={`pin-head-${uid}`} cx="32%" cy="28%" r="72%">
          <stop offset="0%" stopColor={isCrimson ? "#F07A6E" : "#FAE9B0"} />
          <stop offset="56%" stopColor={isCrimson ? "#A8241D" : "#BC8B3A"} />
          <stop offset="100%" stopColor={isCrimson ? "#5D100C" : "#644414"} />
        </radialGradient>
        <radialGradient id={`pin-rim-${uid}`} cx="35%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#F5E1A4" />
          <stop offset="100%" stopColor="#6D4A18" />
        </radialGradient>
      </defs>
      {/* Ground drop shadow */}
      <ellipse cx="14.2" cy="15.2" rx="8.6" ry="7.8" fill="rgba(42,24,10,0.32)" />
      {/* Turned brass collar */}
      <circle
        cx="12"
        cy="12"
        r="8.4"
        fill={`url(#pin-rim-${uid})`}
        stroke="#4C310C"
        strokeWidth="0.9"
      />
      {/* Raised central dome */}
      <circle
        cx="12"
        cy="12"
        r="6.6"
        fill={`url(#pin-head-${uid})`}
        stroke={isCrimson ? "#6E1813" : "#7D591E"}
        strokeWidth="0.7"
      />
      {/* Crisp specular highlight */}
      <ellipse
        cx="9.5"
        cy="9.2"
        rx="2.3"
        ry="1.5"
        fill="rgba(255,252,240,0.78)"
        transform="rotate(-28 9.5 9.2)"
      />
    </svg>
  );
}

/* === 5. Bespoke Painterly Guild Crest (with Graceful SVG Fallback) === */
export function GuildCrest({ size = 38 }: { size?: number }) {
  const uid = useId().replace(/:/g, "");
  const [imgFailed, setImgFailed] = useState(false);

  if (!imgFailed) {
    return (
      <img
        src="/assets/guild-crest.png"
        alt="算力搭子协会纹章"
        width={size}
        height={size}
        onError={() => setImgFailed(true)}
        style={{
          width: size,
          height: size,
          objectFit: "contain",
          display: "block",
          flexShrink: 0,
          filter: "drop-shadow(0 2px 4px rgba(52, 30, 12, 0.24))",
        }}
      />
    );
  }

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
        d="M 18 9.2 L 20.1 15.6 L 26.5 17.7 L 20.1 19.8 L 18 26.2 L 15.9 19.8 L 9.5 17.7 L 15.9 15.6 Z"
        fill="#FDF6EC"
      />
      <circle cx="18" cy="17.7" r="1.9" fill="#9E2B25" />
    </svg>
  );
}

/* === 6. Woodblock Ink Stamp & Gilded Swallowtail Ribbon & Gemstone Status === */
export function InkStamp({
  label,
  tone = "pine",
  showIcon = true,
}: {
  label: string;
  tone?: "pine" | "ochre";
  showIcon?: boolean;
}) {
  return (
    <span className={`guild-ink-stamp ${tone === "ochre" ? "tone-ochre" : ""}`}>
      {showIcon && <HardDrive size={11} />}
      <span>{label}</span>
    </span>
  );
}

export function ReuseRibbon({
  label = "复用环境",
  title,
  onClick,
}: {
  label?: string;
  title?: string;
  onClick?: () => void;
}) {
  if (onClick) {
    return (
      <button
        type="button"
        className="guild-reuse-ribbon clickable"
        title={title}
        onClick={onClick}
      >
        <Layers size={11} />
        <span>{label}</span>
      </button>
    );
  }
  return (
    <span className="guild-reuse-ribbon" title={title}>
      <Layers size={11} />
      <span>{label}</span>
    </span>
  );
}

export function StatusGem({ status }: { status: GpuAvailabilityStatus }) {
  return <span className={`status-gem gem-${status}`} aria-hidden="true" />;
}

/* === 7. Retro Morandi Surname Seal Avatar === */
export function UserSealAvatar({
  displayName,
  seed,
  size = 32,
  brassRing = false,
}: {
  displayName: string;
  seed?: string;
  size?: number;
  brassRing?: boolean;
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
        border: brassRing
          ? "1.8px solid var(--brass-bright)"
          : "1.5px solid rgba(255, 250, 240, 0.52)",
        boxShadow: brassRing
          ? "0 1px 3px rgba(52, 30, 12, 0.24), inset 0 1px 2px rgba(0, 0, 0, 0.16)"
          : "inset 0 1px 2px rgba(0, 0, 0, 0.16)",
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
