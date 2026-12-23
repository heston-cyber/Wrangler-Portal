import "./lib/sentry"; // first: so start-up errors are caught
import React from "react";
import { HoverGlow } from "./ui/HoverGlow"; // Nov 21: the gliding hover highlight, site-wide
import ReactDOM from "react-dom/client";
import { ConvexReactClient } from "convex/react";
import { ConvexAuthProvider } from "@convex-dev/auth/react";
import App, { Loading } from "./App";
import { AskAgain, ErrorBoundary } from "./ErrorBoundary";
import { PreviewTestThrow } from "./lib/sentryTest";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/instrument-serif/latin-400.css";
import "./styles.css";
import "./d1.css";
import "./portal.css";
import "./states.css";
import "./type.css";
import "./newlook.css"; // Phase 9: the new look, loaded last
import "./plan.css"; // MT5 step 4: Settings › Plan and the read-only notices
import "./deviceSetup.css"; // first-time setup in the Mac app: its own few rules, after the new look
import { applyTheme } from "./lib/theme";
import { installChunkReload } from "./lib/chunkReload";
import { carryPlace } from "./lib/place";
import { inDesktopApp, markInApp } from "./lib/inApp";

applyTheme();
if (inDesktopApp()) document.documentElement.dataset.desk = "1"; // C-093: the Mac app's glass (newlook.css)
markInApp(); // App build N2: a page inside the iPhone or Mac app hides the portal's own bars
installChunkReload(); // H4: a tab left open across a deploy reloads once instead of breaking

const url = import.meta.env.VITE_CONVEX_URL as string | undefined;
const convex = new ConvexReactClient(url || "https://handsome-hummingbird-11.convex.cloud");
carryPlace(convex); // MT3: for someone in several businesses, every save says which one its page is showing

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ConvexAuthProvider client={convex}>
      <ErrorBoundary><PreviewTestThrow /><AskAgain waiting={<Loading />}><App /></AskAgain></ErrorBoundary>
      <HoverGlow />
    </ConvexAuthProvider>
  </React.StrictMode>,
);
