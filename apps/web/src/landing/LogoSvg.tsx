import { COLOR_LOGO_TILE, logoFill, logoTileStyle } from "../color";

/** A landing logo from facts.json: an SVG mark, or a vendor avatar image under public/brand/. */
export type LandingLogo = { viewBox: string; body: string; hex?: string } | { image: string };

export const landingImageUrl = (image: string) => `${import.meta.env.BASE_URL}${image}`;

/** Tile colours for a logo: brand tint for single-colour marks, light paper for full-colour logos and avatars. */
export const landingTileStyle = (logo: LandingLogo) => ("hex" in logo && logo.hex ? logoTileStyle(logo.hex) : COLOR_LOGO_TILE);

/** Brand logo (landing copy of icons.tsx's LogoSvg, without the catalog imports icons.tsx pulls in). */
export function LogoSvg({ logo, className }: { logo: LandingLogo; className?: string }) {
  if ("image" in logo) return <img src={landingImageUrl(logo.image)} alt="" className={className} loading="lazy" decoding="async" aria-hidden />;
  return <svg viewBox={logo.viewBox} className={className} fill={logo.hex ? logoFill(logo.hex) : undefined} aria-hidden dangerouslySetInnerHTML={{ __html: logo.body }} />;
}
