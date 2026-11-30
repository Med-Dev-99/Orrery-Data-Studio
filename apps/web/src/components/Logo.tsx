/**
 * Orrery mark: a sun, an orbit seen from above and two planets, the clockwork model of the solar system the product is named
 * after. Colours follow the theme tokens so it inverts cleanly in dark mode; the favicon uses the light-theme values.
 */
export function Logo({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="8" fill="var(--foreground)" />
      <circle cx="16" cy="16" r="10.2" fill="none" stroke="var(--background)" strokeOpacity="0.5" strokeWidth="1.5" />
      <circle cx="16" cy="16" r="3.4" fill="var(--background)" />
      <circle cx="11.2" cy="19.4" r="1.5" fill="var(--background)" fillOpacity="0.75" />
      <circle cx="23.2" cy="8.8" r="3.3" fill="var(--accent)" stroke="var(--foreground)" strokeWidth="1.5" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={className ?? "flex items-center gap-2"}>
      <Logo size={22} />
      <span className="text-[15px] font-semibold tracking-tight">Orrery</span>
    </span>
  );
}
