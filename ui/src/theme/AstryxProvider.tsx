import { useEffect, useMemo, useState, type ReactNode } from "react";
import "@astryxdesign/core/astryx.css";
import "./built/imggen2.css";
import "../styles/ui-astryx-adapt.css";
import { Theme, ThemeContext } from "@astryxdesign/core/theme";
import { InternationalizationProvider } from "@astryxdesign/core/i18n";
import { LayerProvider } from "@astryxdesign/core/Layer";
import { imggen2Theme } from "./built/imggen2";
import { resolveTheme, useTheme } from "../hooks/useTheme";
import { useIsMobile } from "../hooks/useIsMobile";
import { screenLayoutOf } from "../lib/screenLayout";
import { normalizeUIMode } from "../lib/uiMode";
import { useAppStore } from "../store/useAppStore";
import { toastHostOf } from "./toastHost";
import { ASTRYX_LOCALE, loadAstryxMessages } from "./astryxLocale";

/** The mode and the message catalogue every astryx provider needs: shared by the app's root provider and the detached one. */
function useAstryxEnvironment() {
  const { mode } = useTheme();
  const [resolved, setResolved] = useState(() => resolveTheme(mode));
  const locale = useAppStore((s) => s.locale);
  const [messages, setMessages] = useState<Record<string, unknown> | undefined>(undefined);

  useEffect(() => {
    setResolved(resolveTheme(mode));
    if (mode !== "system" || typeof matchMedia === "undefined") return undefined;
    const query = matchMedia("(prefers-color-scheme: light)");
    const onChange = () => setResolved(resolveTheme("system"));
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [mode]);

  useEffect(() => {
    let live = true;
    // A catalogue chunk that is gone (the app was updated in place) leaves astryx's own strings in English instead of a rejection.
    loadAstryxMessages(locale).then((next) => { if (live) setMessages(next); }, () => { if (live) setMessages(undefined); });
    return () => { live = false; };
  }, [locale]);

  return { resolved, locale, messages };
}

/**
 * Loaded lazily (in the same Promise.all as App) so the sign-in entry chunk does not carry astryx.
 * Mode is always the RESOLVED light|dark, never "system": astryx's root <Theme> removes html[data-theme] for "system",
 * which would strip the app's own marker. The app's useTheme owns the marker; this only mirrors it.
 */
export default function AstryxProvider({ children }: { children: ReactNode }) {
  const { resolved, locale, messages } = useAstryxEnvironment();
  const isMobile = useIsMobile();
  const uiMode = useAppStore((s) => s.uiMode);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const create = screenLayoutOf(normalizeUIMode(uiMode), settingsOpen, isMobile).create;
  const toast = useMemo(() => toastHostOf(isMobile, create), [isMobile, create]);
  return (
    <Theme theme={imggen2Theme} mode={resolved}>
      <InternationalizationProvider locale={ASTRYX_LOCALE[locale]} messages={messages as never}>
        <LayerProvider toast={toast}>{children}</LayerProvider>
      </InternationalizationProvider>
    </Theme>
  );
}

/**
 * The provider for a React root that sits outside the app's tree (the partial edit dialog opens in one of its own). It gives that tree what
 * astryx reads from context, the theme and the messages of the app's language, and nothing that a second root would break:
 * - no <Theme>: a Theme with no parent Theme is the root one and owns html[data-theme] and html[data-astryx-theme], which it deletes when it
 *   unmounts, so a dialog that closed would strip the app's own theme. The tokens reach this tree from those html attributes anyway.
 * - no <LayerProvider>: it would add a second toast viewport next to the app's. Layers work without one, as under the default provider.
 * It renders no element of its own, so wrapping a tree in it changes no pixel.
 */
export function DetachedAstryxProvider({ children }: { children: ReactNode }) {
  const { resolved, locale, messages } = useAstryxEnvironment();
  const theme = useMemo(() => ({ theme: imggen2Theme, mode: resolved }), [resolved]);
  return (
    <ThemeContext value={theme as never}>
      <InternationalizationProvider locale={ASTRYX_LOCALE[locale]} messages={messages as never}>
        {children}
      </InternationalizationProvider>
    </ThemeContext>
  );
}
