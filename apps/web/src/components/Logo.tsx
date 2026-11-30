import { useId } from "react";

/**
 * Preflight mark: an attitude indicator (sky, ground, wings level). Colours follow the theme tokens so it inverts
 * cleanly in dark mode; the favicon uses the light-theme values.
 */
export function Logo({ size = 24, className }: { size?: number; className?: string }) {
  const clip = `pf-logo-${useId().replace(/:/g, "")}`;
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={className} aria-hidden>
      <defs>
        <clipPath id={clip}>
          <rect width="32" height="32" rx="8" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect width="32" height="32" fill="var(--foreground)" />
        <path d="M0 19.5 L32 16.5 V32 H0 Z" fill="var(--accent)" />
      </g>
      <path d="M7 17.6 H12.2 L16 21 L19.8 17.6 H25" fill="none" stroke="var(--background)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16" cy="10" r="1.9" fill="var(--background)" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={className ?? "flex items-center gap-2"}>
      <Logo size={22} />
      <span className="text-[15px] font-semibold tracking-tight">Preflight</span>
    </span>
  );
}
