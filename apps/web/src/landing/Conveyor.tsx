import facts from "./facts.json";
import { logoFill, logoTileStyle } from "../color";
import { LogoSvg, landingTileStyle, type LandingLogo } from "./LogoSvg";

const ITEM = 236; // tile width + gap, px
const SPEED = 70; // px per second

function Track({ layer }: { layer: "vendor" | "model" }) {
  const items = [...facts.conveyor, ...facts.conveyor];
  return (
    <div className="absolute inset-y-0 left-0 flex items-center">
      <div className="flex w-max gap-3 motion-safe:animate-[belt_linear_infinite]" style={{ animationDuration: `${(facts.conveyor.length * ITEM) / SPEED}s` }}>
        {items.map((p, i) => (
          <div key={i} className="flex w-[224px] shrink-0 items-center gap-2.5 rounded-[8px] border border-border bg-surface px-3 py-2.5 shadow-node" aria-hidden={i >= facts.conveyor.length || undefined}>
            {"logo" in p && p.logo ? (
              "image" in p.logo ? (
                <span className="flex size-8 shrink-0 overflow-hidden rounded-[7px] border" style={{ borderColor: landingTileStyle(p.logo as LandingLogo).borderColor }}>
                  <LogoSvg logo={p.logo as LandingLogo} className="size-full object-cover" />
                </span>
              ) : (
                <span className="flex size-8 shrink-0 items-center justify-center rounded-[7px] border" style={landingTileStyle(p.logo as LandingLogo)}>
                  <LogoSvg logo={p.logo as LandingLogo} className="size-[19px]" />
                </span>
              )
            ) : (
              <span className="flex size-8 shrink-0 items-center justify-center rounded-[7px] border text-[9.5px] leading-none font-bold tracking-tight" style={{ ...logoTileStyle(p.color), color: logoFill(p.color) }}>
                {p.mark}
              </span>
            )}
            <span className="grid min-w-0">
              <span className="truncate text-[13px] font-semibold">{p.title}</span>
              {layer === "vendor" ? <span className="truncate text-[11px] text-muted">{p.vendor}</span> : <span className="truncate font-mono text-[10px] tracking-[0.06em] text-accent uppercase">→ {p.model}</span>}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Products ride a conveyor belt left to right. Past the scanner in the middle each one is shown as the behaviour
 * model Preflight simulates it with (two synchronised copies of the belt, each clipped to one half).
 */
export function Conveyor() {
  return (
    <section className="border-y border-border bg-surface py-10" aria-label="Products and the behaviour models they map to">
      <div className="mx-auto mb-7 flex max-w-[1200px] flex-col gap-2 px-4 sm:px-6 md:flex-row md:items-end md:justify-between">
        <h2 className="m-0 text-[22px] leading-tight font-semibold tracking-[-0.02em] sm:text-[26px]">
          {facts.catalog.products} real products in. <span className="text-muted">{facts.catalog.models} behaviour models out.</span>
        </h2>
        <p className="m-0 max-w-[420px] text-[13.5px] leading-relaxed text-muted">Each product is simulated by the model that matches how it behaves, with its own limits, defaults and prices.</p>
      </div>
      <div className="relative h-[92px] overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_6%,black_94%,transparent)]">
        <div className="belt-rail absolute inset-x-0 top-0 h-[5px] motion-safe:animate-[rail_linear_infinite]" style={{ animationDuration: `${14 / SPEED}s` }} />
        <div className="belt-rail absolute inset-x-0 bottom-0 h-[5px] motion-safe:animate-[rail_linear_infinite]" style={{ animationDuration: `${14 / SPEED}s` }} />
        <div className="absolute inset-0 [clip-path:inset(0_50%_0_0)]">
          <Track layer="vendor" />
        </div>
        <div className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">
          <Track layer="model" />
        </div>
        <div className="pointer-events-none absolute inset-y-0 left-1/2 w-24 -translate-x-full bg-gradient-to-l from-accent/10 to-transparent" aria-hidden />
        <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-accent shadow-[0_0_12px_2px_color-mix(in_srgb,var(--accent)_45%,transparent)]" aria-hidden />
      </div>
      <div className="mx-auto mt-3 flex max-w-[1200px] justify-between px-4 font-mono text-[10px] tracking-[0.08em] text-subtle uppercase sm:px-6">
        <span>Vendor product</span>
        <span className="text-accent">Preflight model</span>
        <span>What gets simulated</span>
      </div>
    </section>
  );
}
