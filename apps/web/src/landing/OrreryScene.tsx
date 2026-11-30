/**
 * Closing illustration: an orrery seen at an angle. Five planets on tilted orbits, periods following Kepler's third law
 * (T ∝ a^1.5) so the inner ones visibly lap the outer ones; the orange one is "your platform". SMIL motion, with a
 * still frame for reduced motion.
 */
const CX = 300;
const CY = 250;
const TILT = 0.34;
const BASE = 4.2; // seconds for the innermost orbit
const PLANETS = [
  { a: 72, r: 4, fill: "#f3f2ee", opacity: 0.75, phase: 0.1 },
  { a: 122, r: 6, fill: "#f3f2ee", opacity: 0.55, phase: 0.55 },
  { a: 178, r: 5, fill: "#f3f2ee", opacity: 0.6, phase: 0.3 },
  { a: 240, r: 8.5, fill: "var(--accent)", opacity: 1, phase: 0.82, glow: true },
  { a: 310, r: 5, fill: "#f3f2ee", opacity: 0.4, phase: 0.62 },
];

const orbitPath = (a: number) => {
  const b = a * TILT;
  return `M ${CX - a} ${CY} a ${a} ${b} 0 1 0 ${2 * a} 0 a ${a} ${b} 0 1 0 ${-2 * a} 0`;
};

/** Point on the orbit at fraction f of a turn, matching orbitPath's start and direction. */
function at(a: number, f: number) {
  const t = Math.PI + f * 2 * Math.PI;
  return { x: CX + a * Math.cos(t), y: CY - a * TILT * Math.sin(t) };
}

export function OrreryScene({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 600 500" className={className} preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <radialGradient id="orrery-sun" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.55" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="orrery-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.6" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g transform={`rotate(-14 ${CX} ${CY})`}>
        {PLANETS.map((p) => (
          <path key={p.a} d={orbitPath(p.a)} fill="none" stroke="#f3f2ee" strokeOpacity={p.glow ? 0.32 : 0.14} strokeWidth="1" strokeDasharray={p.glow ? undefined : "2 5"} />
        ))}
        <circle cx={CX} cy={CY} r="90" fill="url(#orrery-sun)" />
        <circle cx={CX} cy={CY} r="17" fill="#f3f2ee" />
        <circle cx={CX} cy={CY} r="17" fill="var(--accent)" fillOpacity="0.25" />
        {PLANETS.map((p) => {
          const T = BASE * (p.a / PLANETS[0].a) ** 1.5;
          const still = at(p.a, p.phase);
          return (
            <g key={p.a}>
              <g className="motion-reduce:hidden">
                {p.glow && (
                  <circle r={p.r * 4} fill="url(#orrery-glow)">
                    <animateMotion dur={`${T}s`} begin={`${-p.phase * T}s`} repeatCount="indefinite" path={orbitPath(p.a)} />
                  </circle>
                )}
                <circle r={p.r} fill={p.fill} fillOpacity={p.opacity}>
                  <animateMotion dur={`${T}s`} begin={`${-p.phase * T}s`} repeatCount="indefinite" path={orbitPath(p.a)} />
                </circle>
              </g>
              <g className="hidden motion-reduce:inline">
                {p.glow && <circle cx={still.x} cy={still.y} r={p.r * 4} fill="url(#orrery-glow)" />}
                <circle cx={still.x} cy={still.y} r={p.r} fill={p.fill} fillOpacity={p.opacity} />
              </g>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
