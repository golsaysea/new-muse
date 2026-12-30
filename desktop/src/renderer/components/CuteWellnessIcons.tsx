import type { CatBreakTheme } from "@shared/wellness";

/** Cute rounded cat paw icon with a tiny twinkling star — used in Sidebar & Wellness Tools header. */
export function CuteCatPawIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
      <ellipse cx="14" cy="18.5" rx="6.2" ry="4.8" fill="currentColor" opacity="0.92" />
      <circle cx="7.4" cy="12.2" r="2.3" fill="currentColor" />
      <circle cx="11.7" cy="9.2" r="2.4" fill="currentColor" />
      <circle cx="16.6" cy="9.2" r="2.4" fill="currentColor" />
      <circle cx="20.8" cy="12.2" r="2.3" fill="currentColor" />
      <path d="M23.5 3.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z" fill="#F5B841" />
    </svg>
  );
}

/** Cute chubby smiling kitty head with blush & moon-star vibe — used in Sidebar mini capsule. */
export function CuteCatFaceIcon({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
      <path d="M7 13L5.5 5.5L12.5 9.2Z" fill="#F7B267" stroke="#D9822B" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M25 13L26.5 5.5L19.5 9.2Z" fill="#F7B267" stroke="#D9822B" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M8 11.4L7.1 7.6L10.7 9.6Z" fill="#FCD5CE" />
      <path d="M24 11.4L24.9 7.6L21.3 9.6Z" fill="#FCD5CE" />
      <ellipse cx="16" cy="18.2" rx="11" ry="9.4" fill="#FFD194" stroke="#D9822B" strokeWidth="1.4" />
      <path d="M14.5 9.2v2.4M16 8.9v2.8M17.5 9.2v2.4" stroke="#D9822B" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="11.8" cy="17.2" r="1.5" fill="#2D231C" />
      <circle cx="20.2" cy="17.2" r="1.5" fill="#2D231C" />
      <circle cx="11.3" cy="16.7" r="0.5" fill="#FFFFFF" />
      <circle cx="19.7" cy="16.7" r="0.5" fill="#FFFFFF" />
      <ellipse cx="9.2" cy="19.6" rx="1.9" ry="1.1" fill="#F7949E" opacity="0.7" />
      <ellipse cx="22.8" cy="19.6" rx="1.9" ry="1.1" fill="#F7949E" opacity="0.7" />
      <path d="M14.6 19.6c.4.8 1.2 1.1 1.4.4.2.7 1 .4 1.4-.4" stroke="#2D231C" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M26.5 2l.7 1.6 1.6.7-1.6.7-.7 1.6-.7-1.6-1.6-.7 1.6-.7.7-1.6z" fill="#F5B841" />
    </svg>
  );
}

/** Cute dreamy crescent moon + stars icon for Scheduled Shutdown card. */
export function CuteSleepMoonIcon({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
      <path
        d="M21.8 19.8A8.6 8.6 0 0 1 11.4 9.2a8.6 8.6 0 1 0 12.2 11.5c-.6-.3-1.2-.5-1.8-.9z"
        fill="#F7C96E"
        stroke="#D99829"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M22.5 5.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z" fill="#7DD3FC" />
      <path d="M26.8 12.5l.5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5.5-1.2z" fill="#FDE68A" />
      <circle cx="18.2" cy="8.2" r="1.1" fill="#FDE68A" />
    </svg>
  );
}

/** Cute warm eye + sparkle sun icon for Eye-Care Filter card. */
export function CuteWarmEyeIcon({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
      <path
        d="M4.5 16.5C7.4 11.6 11.5 9.2 16 9.2s8.6 2.4 11.5 7.3c-2.9 4.9-7 7.3-11.5 7.3S7.4 21.4 4.5 16.5z"
        fill="#FEF3C7"
        stroke="#D97706"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="16" cy="16.5" r="4.4" fill="#F59E0B" />
      <circle cx="16" cy="16.5" r="2.1" fill="#2D231C" />
      <circle cx="14.9" cy="15.4" r="0.9" fill="#FFFFFF" />
      <path d="M25.5 5l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6.6-1.5z" fill="#FBBF24" />
    </svg>
  );
}

const CAT_PALETTE: Record<
  CatBreakTheme,
  {
    body: string;
    belly: string;
    stroke: string;
    stripe: string;
    earInner: string;
    collar: string;
    cheek: string;
    groundA: string;
    groundB: string;
    starA: string;
    starB: string;
  }
> = {
  orange_meadow: {
    body: "#FDBA74",
    belly: "#FFF3E0",
    stroke: "#B45309",
    stripe: "#EA580C",
    earInner: "#FBCFE8",
    collar: "#34D399",
    cheek: "#FB7185",
    groundA: "#2D6A4F",
    groundB: "#40916C",
    starA: "#FDE68A",
    starB: "#93C5FD",
  },
  white_starry: {
    body: "#F8FAFC",
    belly: "#FFFFFF",
    stroke: "#64748B",
    stripe: "#CBD5E1",
    earInner: "#FBCFE8",
    collar: "#60A5FA",
    cheek: "#FDA4AF",
    groundA: "#1E293B",
    groundB: "#334155",
    starA: "#FDE047",
    starB: "#BAE6FD",
  },
  tuxedo_cloud: {
    body: "#334155",
    belly: "#F8FAFC",
    stroke: "#0F172A",
    stripe: "#1E293B",
    earInner: "#F9A8D4",
    collar: "#F472B6",
    cheek: "#FDA4AF",
    groundA: "#4C1D95",
    groundB: "#6D28D9",
    starA: "#FDE68A",
    starB: "#F9A8D4",
  },
};

/**
 * Super-cute 60fps animated running kitten SVG scene (chasing twinkling stars across scrolling hills/clouds!).
 * Works in both the full-screen eye-care overlay AND as a compact live preview inside the Settings/Tools card.
 */
export function RunningCatScene({
  theme = "orange_meadow",
  compact = false,
}: {
  theme?: CatBreakTheme;
  compact?: boolean;
}) {
  const p = CAT_PALETTE[theme] ?? CAT_PALETTE.orange_meadow;
  return (
    <div className={compact ? "relative h-28 w-full overflow-hidden rounded-xl" : "relative h-56 w-full max-w-[560px] overflow-hidden rounded-3xl"}>
      <svg viewBox="0 0 560 220" className="size-full" aria-hidden="true">
        {/* Soft glowing moon in upper right */}
        <g transform="translate(472, 46)">
          <circle cx="0" cy="0" r="28" fill={p.starA} opacity="0.16" />
          <path d="M8 -14 A15 15 0 1 0 14 10 A12 12 0 1 1 8 -14 Z" fill={p.starA} />
        </g>

        {/* Twinkling cute 4-point stars */}
        <g className="anim-star-twinkle" style={{ animationDelay: "0s" }}>
          <path d="M84 36l2.5 6.5 6.5 2.5-6.5 2.5-2.5 6.5-2.5-6.5-6.5-2.5 6.5-2.5z" fill={p.starA} />
        </g>
        <g className="anim-star-twinkle" style={{ animationDelay: "0.9s" }}>
          <path d="M196 28l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill={p.starB} />
        </g>
        <g className="anim-star-twinkle" style={{ animationDelay: "1.6s" }}>
          <path d="M358 44l3 7.5 7.5 3-7.5 3-3 7.5-3-7.5-7.5-3 7.5-3z" fill={p.starA} />
        </g>
        <g className="anim-star-twinkle" style={{ animationDelay: "0.5s" }}>
          <path d="M412 86l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill={p.starB} />
        </g>

        {/* Drifting soft clouds */}
        <g className="anim-cloud-slow" opacity="0.22">
          <g transform="translate(95, 76)">
            <ellipse cx="0" cy="0" rx="28" ry="11" fill="#FFFFFF" />
            <circle cx="-10" cy="-7" r="11" fill="#FFFFFF" />
            <circle cx="8" cy="-9" r="13" fill="#FFFFFF" />
          </g>
          <g transform="translate(360, 62)">
            <ellipse cx="0" cy="0" rx="34" ry="12" fill="#FFFFFF" />
            <circle cx="-12" cy="-7" r="12" fill="#FFFFFF" />
            <circle cx="10" cy="-9" r="14" fill="#FFFFFF" />
          </g>
          <g transform="translate(560, 82)">
            <ellipse cx="0" cy="0" rx="28" ry="10" fill="#FFFFFF" />
            <circle cx="-8" cy="-6" r="10" fill="#FFFFFF" />
            <circle cx="8" cy="-8" r="12" fill="#FFFFFF" />
          </g>
        </g>

        {/* Scrolling rolling meadow / starry cloud ground (2x width seamless loop) */}
        <g className="anim-ground-scroll">
          <path
            d="M0 176 Q70 156 140 174 T280 174 T420 174 T560 174 T700 174 T840 174 T980 174 T1120 176 L1120 225 L0 225 Z"
            fill={p.groundA}
            opacity="0.72"
          />
          <path
            d="M0 188 Q90 170 180 186 T360 186 T540 186 T720 186 T900 186 T1120 188 L1120 225 L0 225 Z"
            fill={p.groundB}
            opacity="0.85"
          />
          {/* Little decorative grass tufts / stardust pebbles moving past under the kitten's paws */}
          {[40, 125, 220, 315, 420, 510, 600, 685, 780, 875, 980, 1070].map((gx, i) => (
            <circle key={gx} cx={gx} cy={196 + (i % 2) * 8} r={i % 3 === 0 ? 3.2 : 2.2} fill={i % 2 === 0 ? p.starA : "#FFFFFF"} opacity="0.55" />
          ))}
        </g>

        {/* Soft shadow beneath running cat */}
        <ellipse cx="268" cy="184" rx="44" ry="8" fill="#000000" opacity="0.24" />

        {/* Little floating chasing star right in front of the kitten's nose */}
        <g transform="translate(362, 114)" className="anim-cat-bob" style={{ animationDelay: "0.22s" }}>
          <path d="M0 -11l2.8 7.2 7.2 2.8-7.2 2.8-2.8 7.2-2.8-7.2-7.2-2.8 7.2-2.8z" fill="#FDE047" />
        </g>

        {/* SUPER CUTE RUNNING CAT */}
        <g transform="translate(210, 96)">
          <g className="anim-cat-bob">
            {/* Happy wagging tail */}
            <g className="anim-cat-tail">
              <path
                d="M16 44 C-4 38 -12 16 2 10 C11 6 15 16 9 23"
                fill="none"
                stroke={p.body}
                strokeWidth="12"
                strokeLinecap="round"
              />
              <path
                d="M16 44 C-4 38 -12 16 2 10 C11 6 15 16 9 23"
                fill="none"
                stroke={p.stroke}
                strokeWidth="2"
                strokeLinecap="round"
                opacity="0.45"
              />
            </g>

            {/* Back legs (behind body) */}
            <g className="anim-cat-leg-b">
              <rect x="20" y="56" width="13" height="28" rx="6.5" fill={p.body} stroke={p.stroke} strokeWidth="2" />
              <ellipse cx="26.5" cy="81" rx="5" ry="3.2" fill={p.belly} />
            </g>
            <g className="anim-cat-leg-a">
              <rect x="74" y="56" width="13" height="28" rx="6.5" fill={p.body} stroke={p.stroke} strokeWidth="2" />
              <ellipse cx="80.5" cy="81" rx="5" ry="3.2" fill={p.belly} />
            </g>

            {/* Chubby cat body */}
            <ellipse cx="56" cy="48" rx="42" ry="25" fill={p.body} stroke={p.stroke} strokeWidth="2.2" />
            {/* Soft cream tummy */}
            <ellipse cx="60" cy="57" rx="28" ry="13" fill={p.belly} />
            {/* Cute back stripes (visible on tabby) */}
            <path d="M40 25c2 6 2 11 0 15M52 24c2 6 2 12 0 16M64 25c2 5 2 10 0 14" stroke={p.stripe} strokeWidth="3.2" strokeLinecap="round" opacity="0.6" />

            {/* Front legs (in front of body) */}
            <g className="anim-cat-leg-a">
              <rect x="29" y="58" width="13" height="28" rx="6.5" fill={p.body} stroke={p.stroke} strokeWidth="2" />
              <ellipse cx="35.5" cy="83" rx="4.5" ry="2.8" fill={p.earInner} />
            </g>
            <g className="anim-cat-leg-b">
              <rect x="83" y="58" width="13" height="28" rx="6.5" fill={p.body} stroke={p.stroke} strokeWidth="2" />
              <ellipse cx="89.5" cy="83" rx="4.5" ry="2.8" fill={p.earInner} />
            </g>

            {/* Cute collar + golden bell */}
            <path d="M77 35 Q88 45 80 57" fill="none" stroke={p.collar} strokeWidth="5" strokeLinecap="round" />
            <circle cx="88" cy="51" r="4.8" fill="#FBBF24" stroke="#B45309" strokeWidth="1.4" />
            <circle cx="89" cy="52" r="1.2" fill="#92400E" />

            {/* Round adorable cat head */}
            <g transform="translate(76, 4)">
              {/* Ears */}
              <path d="M6 16 L2 -2 L19 7 Z" fill={p.body} stroke={p.stroke} strokeWidth="2.2" strokeLinejoin="round" />
              <path d="M8 13 L5.5 3.5 L15 8.5 Z" fill={p.earInner} />
              <path d="M29 14 L39 -2 L42 17 Z" fill={p.body} stroke={p.stroke} strokeWidth="2.2" strokeLinejoin="round" />
              <path d="M31.5 12.5 L37.5 3.5 L39 14 Z" fill={p.earInner} />
              {/* Head */}
              <ellipse cx="24" cy="24" rx="23" ry="19" fill={p.body} stroke={p.stroke} strokeWidth="2.2" />
              {/* Cute forehead stripes */}
              <path d="M20 7v5M24 6v6M28 7v5" stroke={p.stripe} strokeWidth="2.2" strokeLinecap="round" opacity="0.65" />
              {/* White muzzle patch on tuxedo */}
              {theme === "tuxedo_cloud" && <ellipse cx="27" cy="31" rx="12" ry="8" fill="#FFFFFF" />}
              {/* Sparkling happy eyes */}
              <circle cx="17" cy="23" r="3.1" fill="#1E1B18" />
              <circle cx="33" cy="23" r="3.1" fill="#1E1B18" />
              <circle cx="16" cy="21.8" r="1.1" fill="#FFFFFF" />
              <circle cx="32" cy="21.8" r="1.1" fill="#FFFFFF" />
              {/* Rosy cheeks */}
              <ellipse cx="11" cy="27.5" rx="3.8" ry="2.1" fill={p.cheek} opacity="0.65" />
              <ellipse cx="39" cy="27.5" rx="3.8" ry="2.1" fill={p.cheek} opacity="0.65" />
              {/* Tiny pink nose & smiling w-mouth */}
              <polygon points="24,26.5 27,26.5 25.5,28.8" fill="#FB7185" />
              <path d="M22.2 29.8 Q24 32 25.5 29.8 Q27 32 28.8 29.8" fill="none" stroke="#1E1B18" strokeWidth="1.6" strokeLinecap="round" />
              {/* Whiskers */}
              <path d="M6 25h-7M6 29l-6 2M43 25h7M43 29l6 2" stroke={p.stroke} strokeWidth="1.4" strokeLinecap="round" opacity="0.55" />
            </g>
          </g>
        </g>
      </svg>
    </div>
  );
}

/** Cute sleepy curled-up kitty wearing a starry nightcap — shown in the 60s Scheduled Shutdown Warning Window. */
export function SleepyCatSvg({ className = "h-32 w-44" }: { className?: string }) {
  return (
    <svg viewBox="0 0 180 130" className={className} aria-hidden="true">
      {/* Glowing crescent moon behind */}
      <g transform="translate(136, 30)">
        <circle cx="0" cy="0" r="22" fill="#FDE68A" opacity="0.16" />
        <path d="M6 -12 A13 13 0 1 0 12 9 A10 10 0 1 1 6 -12 Z" fill="#FDE68A" />
      </g>
      {/* Floating Zzz */}
      <text x="108" y="48" fill="#93C5FD" fontSize="14" fontWeight="700" className="anim-zzz">
        Z
      </text>
      <text x="122" y="34" fill="#FDE68A" fontSize="11" fontWeight="700" className="anim-zzz" style={{ animationDelay: "0.8s" }}>
        z
      </text>
      {/* Cozy cushion */}
      <ellipse cx="86" cy="108" rx="64" ry="14" fill="#312E81" opacity="0.7" />
      {/* Curled cat body */}
      <ellipse cx="84" cy="86" rx="44" ry="26" fill="#FDBA74" stroke="#B45309" strokeWidth="2.2" />
      <ellipse cx="84" cy="95" rx="30" ry="13" fill="#FFF3E0" />
      {/* Curled tail */}
      <path d="M44 92 Q28 84 36 70 Q44 62 52 72" fill="none" stroke="#FDBA74" strokeWidth="11" strokeLinecap="round" />
      {/* Sleeping cat head */}
      <g transform="translate(56, 38)">
        <path d="M6 16 L3 0 L18 8 Z" fill="#FDBA74" stroke="#B45309" strokeWidth="2" strokeLinejoin="round" />
        <path d="M32 14 L43 0 L44 17 Z" fill="#FDBA74" stroke="#B45309" strokeWidth="2" strokeLinejoin="round" />
        <ellipse cx="24" cy="24" rx="22" ry="18" fill="#FDBA74" stroke="#B45309" strokeWidth="2" />
        {/* Starry nightcap */}
        <path d="M8 10 Q24 -12 42 8 L49 2 L44 13 Q24 6 8 10 Z" fill="#6366F1" stroke="#312E81" strokeWidth="1.6" strokeLinejoin="round" />
        <circle cx="50" cy="2" r="4" fill="#FDE68A" />
        {/* Closed peaceful sleeping eyes */}
        <path d="M12 24 Q16 28 20 24" fill="none" stroke="#2D231C" strokeWidth="2" strokeLinecap="round" />
        <path d="M28 24 Q32 28 36 24" fill="none" stroke="#2D231C" strokeWidth="2" strokeLinecap="round" />
        {/* Cheeks + tiny smile */}
        <ellipse cx="10" cy="28" rx="3.4" ry="2" fill="#FB7185" opacity="0.6" />
        <ellipse cx="38" cy="28" rx="3.4" ry="2" fill="#FB7185" opacity="0.6" />
        <circle cx="24" cy="29.5" r="2.2" fill="#FB7185" opacity="0.85" />
      </g>
    </svg>
  );
}
