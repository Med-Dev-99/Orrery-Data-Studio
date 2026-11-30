import { logoFill } from "../color";

/** Brand logo as inline SVG (landing copy of icons.tsx's LogoSvg, without the catalog imports icons.tsx pulls in). */
export function LogoSvg({ logo, className }: { logo: { viewBox: string; body: string; hex?: string }; className?: string }) {
  return <svg viewBox={logo.viewBox} className={className} fill={logo.hex ? logoFill(logo.hex) : undefined} aria-hidden dangerouslySetInnerHTML={{ __html: logo.body }} />;
}
