import soundprintIconSrc from '../assets/soundprint-icon.png';

export interface SoundprintAppIconProps {
  size?: number;
  className?: string;
  pulse?: boolean;
}

/**
 * Authentic Bijak Laras Soundprint app icon emblem (warm ivory acoustic ridges
 * on deep matte obsidian with a single restrained Signal Red focal dot).
 */
export function SoundprintAppIcon({
  size = 36,
  className = '',
  pulse = false,
}: SoundprintAppIconProps) {
  const radius = Math.round(size * 0.24);
  return (
    <img
      src={soundprintIconSrc}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      className={`block shrink-0 object-cover border border-[var(--color-border-strong)] shadow-[0_6px_18px_rgba(0,0,0,0.45)] ${
        pulse ? 'bl-sp-pulse' : ''
      } ${className}`}
      style={{ width: size, height: size, borderRadius: radius }}
    />
  );
}

export interface SoundprintGlyphProps {
  size?: number;
  active?: boolean;
}

/**
 * Crisp monochrome vector Soundprint mark for bottom navigation & compact UI slots.
 */
export function SoundprintGlyph({ size = 21, active = false }: SoundprintGlyphProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <g
        stroke="currentColor"
        strokeWidth="34"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      >
        <path d="M106 206 C132 122 206 78 286 84 C378 92 436 168 424 260 C419 294 409 320 398 340" />
        <path d="M104 288 C134 252 146 210 166 178 C194 132 252 114 304 134 C358 154 384 214 364 282 C346 344 316 390 278 426" />
        <path d="M132 342 C164 306 184 264 202 220 C220 176 266 162 302 184 C334 204 338 250 318 296 C296 348 262 390 218 428" />
        <path d="M168 386 C198 352 222 316 242 276" />
      </g>
      <circle cx="264" cy="232" r="28" fill={active ? '#FF4D3D' : 'currentColor'} />
    </svg>
  );
}

/**
 * Nothing OS dot-matrix organic Soundprint wave rendered on the My Sound hero card.
 * Purely decorative acoustic signature shaped lightly by bass/vocal/treble profile deltas.
 */
export function SoundprintAura({
  bassDb = 0,
  vocalDb = 0,
  trebleDb = 0,
}: {
  bassDb?: number;
  vocalDb?: number;
  trebleDb?: number;
}) {
  const dots: Array<{ cx: number; cy: number; r: number; fill: string }> = [];
  const bassBias = Math.max(-1.6, Math.min(1.6, bassDb * 0.3));
  const vocalBias = Math.max(-1.4, Math.min(1.4, vocalDb * 0.35));
  const trebleBias = Math.max(-1.6, Math.min(1.6, trebleDb * 0.3));

  for (let x = 0; x < 44; x++) {
    const t = x / 43;
    const shapeOffset =
      bassBias * Math.exp(-((t - 0.14) ** 2) / 0.03) +
      vocalBias * Math.exp(-((t - 0.52) ** 2) / 0.04) +
      trebleBias * Math.exp(-((t - 0.85) ** 2) / 0.035);
    const center = Math.round(2.4 * Math.sin(x * 0.21) + 1.2 * Math.cos(x * 0.34) - shapeOffset);
    const spread = Math.max(1, Math.round(1.5 + 1.9 * Math.sin(x * 0.13) ** 2));
    for (let y = -spread; y <= spread; y++) {
      const isEdge = Math.abs(y) === spread;
      const isFocal = x === 22 && y === 0;
      const fill = isFocal
        ? '#FF4D3D'
        : isEdge
          ? 'rgba(245,243,236,0.26)'
          : 'rgba(245,243,236,0.84)';
      dots.push({
        cx: x * 7 + 8,
        cy: 34 + (center + y) * 4.2,
        r: isFocal ? 2.5 : 1.45,
        fill,
      });
    }
  }

  return (
    <svg
      width="100%"
      height="68"
      viewBox="0 0 320 68"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
      className="block"
    >
      {dots.map((d, idx) => (
        <circle key={idx} cx={d.cx} cy={d.cy} r={d.r} fill={d.fill} />
      ))}
    </svg>
  );
}
