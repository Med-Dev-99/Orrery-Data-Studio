import "./storageMigration";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/ibm-plex-sans";
import "@fontsource-variable/ibm-plex-sans/wght-italic.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-serif/400-italic.css";
import "./styles.css";
import "./theme";
import { useLocation } from "./router";
import { Landing } from "./landing/Landing";

const Studio = lazy(() => import("./Studio"));

// Share links from before the landing page existed pointed at "/#spec=…".
if (location.pathname === "/" && location.hash.startsWith("#spec=")) history.replaceState(null, "", `/studio${location.hash}`);

function Booting() {
  return (
    <div className="grid h-screen place-items-center bg-background">
      <div className="flex items-center gap-3 font-mono text-[11px] tracking-widest text-subtle uppercase">
        <span className="spinner text-accent" /> Preparing the studio
      </div>
    </div>
  );
}

function Root() {
  const loc = useLocation();
  if (loc.startsWith("/studio")) {
    return (
      <Suspense fallback={<Booting />}>
        <Studio />
      </Suspense>
    );
  }
  return <Landing />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
