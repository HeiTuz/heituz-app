import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { initTheme } from "./hooks/useTheme";
import "./styles/canvas-mode.css";
import "./styles/canvas-annotations.css";
import "./styles/canvas-background-cleanup.css";
import "./styles/canvas-retouch.css";
import "./styles/canvas-retouch-tools.css";
import "./styles/canvas-retouch-groups.css";
import "./styles/canvas-retouch-portrait.css";
import "./styles/classic-workspace.css";
import "./styles/composer-flow.css";
import "./styles/prompt-builder.css";
import "./styles/prompt-builder-messages.css";
import "./styles/settings-controls.css";
import "./styles/credit-plan.css";
import "./styles/about-settings.css";
import "./styles/desktop-settings.css";
import "./styles/viewer-workflow.css";
import "./styles/result-preview.css";
import "./styles/agent-workspace.css";
import "./styles/agent-workspace-panels.css";
import "./styles/agent-panels-composer.css";
import "./styles/agent-tool-calls.css";
import "./styles/agent-stage.css";
import "./styles/agent-cards.css";
import "./styles/agent-settings.css";
import "./styles/agent-viewer.css";
import "./styles/agent-first-run.css";
import "./styles/agent-compact.css";
import "./styles/library-workspace.css";
import "./styles/library-viewer.css";
import "./styles/assets-workspace.css";
import "./styles/assetgen-workspace.css";
import "./styles/photo-edit.css";
import "./styles/styles-studio.css";
import "./styles/home-workspace.css";
import "./styles/composer-panes.css";
import "./styles/quota-card.css";
import "./styles/favorite-star.css";
import "./styles/library-mobile-grid.css";
import "./styles/workspace-shell.css";
import "./styles/canvas-workspace-shell.css";
import "./styles/canvas-retouch-sidebar.css";
import "./styles/segments-panel.css";
import { LanConnecting, LanSignIn } from "./components/LanSignIn";
import { AstryxHost, installAstryxProvider } from "./theme/AstryxHost";
import { bootstrapLanSession, createLanAuthError, getLanSessionState,
  LAN_AUTH_REQUIRED_EVENT, refreshLanSession } from "./lib/lanSession";

function canonicalizeLocalhostOrigin(): boolean {
  if (window.location.protocol !== "http:" || window.location.hostname !== "localhost") {
    return false;
  }
  const next = new URL(window.location.href);
  next.hostname = "127.0.0.1";
  window.location.replace(next.toString());
  return true;
}

const root = createRoot(document.getElementById("root")!);
let renderRevision = 0;
let themeInitialized = false;

function showSignIn(error?: unknown) {
  const revision = ++renderRevision;
  root.render(<StrictMode><AstryxHost><LanSignIn key={revision} error={error}
    onConnected={showAuthenticatedApp} onRetry={boot} /></AstryxHost></StrictMode>);
}

async function showAuthenticatedApp(): Promise<void> {
  const revision = ++renderRevision;
  const status = getLanSessionState();
  if (!status?.authenticated) { showSignIn(); return; }
  if (status.mode === "local" && canonicalizeLocalhostOrigin()) return;
  try {
    if (!themeInitialized) { initTheme(); themeInitialized = true; }
    const health = await (await fetch('/api/health', {credentials:'same-origin'})).json();
    // The boundary is loaded with the app, not with this entry: it reads the dictionaries, which the sign-in screen must not wait for.
    // The astryx provider is loaded here too, not with the entry: the sign-in screen carries no astryx code. Once installed it stays mounted.
    const [{ default: App }, { RenderBoundary }, { default: AstryxProvider, DetachedAstryxProvider }] = await Promise.all([
      health.creditFixture === true ? import('./components/credit-fixture/CreditFixtureWorkspace') : import("./App"),
      import("./components/RenderBoundary"),
      import("./theme/AstryxProvider"),
    ]);
    if (revision !== renderRevision || !getLanSessionState()?.authenticated) return;
    // Installed only once this render is the one that goes on screen: installing swaps the host's tree type and remounts whatever is
    // showing, so doing it before the check would wipe a token being typed into a sign-in screen that has taken over meanwhile.
    installAstryxProvider(AstryxProvider, DetachedAstryxProvider);
    // A render error anywhere below leaves a card with a way to try again instead of a blank page (the parts of the screen have boundaries of their own, so this is the last one).
    root.render(<StrictMode><AstryxHost><RenderBoundary scope="app"><App /></RenderBoundary></AstryxHost></StrictMode>);
  } catch (error) { if (revision === renderRevision) showSignIn(error); }
}

async function boot(): Promise<void> {
  const revision = ++renderRevision;
  root.render(<StrictMode><AstryxHost><LanConnecting /></AstryxHost></StrictMode>);
  try {
    const status = await bootstrapLanSession();
    if (revision !== renderRevision) return;
    if (!status.authenticated) showSignIn();
    else await showAuthenticatedApp();
  } catch (error) { if (revision === renderRevision) showSignIn(error); }
}

window.addEventListener(LAN_AUTH_REQUIRED_EVENT, () => showSignIn(createLanAuthError()));
window.addEventListener("error", (event) => {
  if (getLanSessionState()?.mode !== "lan" || !getLanSessionState()?.authenticated) return;
  const element = event.target;
  if (!(element instanceof HTMLImageElement) && !(element instanceof HTMLVideoElement)) return;
  try {
    const url = new URL(element.currentSrc || element.src, window.location.href);
    if (url.origin !== window.location.origin || !/^\/generated(?:\/|$)/i.test(url.pathname)) return;
    void refreshLanSession().catch(() => { /* A media/network error alone is not proof of expired auth. */ });
  } catch { /* An invalid media URL is not an authentication observation. */ }
}, true);
void boot();
