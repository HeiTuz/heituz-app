import { useEffect, useMemo, useState } from "react";
import { t as translate } from "../../i18n";
import { promptForPhotos, type PhotoStyle } from "../../lib/photoStyles";
import type { MyPhoto } from "../../lib/myPhotos";
import { loadStyleCandidates, styleCandidates, styleInputPrefix } from "../../lib/styleCandidates";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { useStyleRun } from "./styleRunStore";

export type CandidatesStatus = "idle" | "loading" | "ready" | "failed";

export interface StyleCandidates {
  readonly candidates: readonly GenerateItem[];
  readonly status: CandidatesStatus;
  /** The picked candidate (the newest when none is picked) and the one it is compared with. */
  readonly result: GenerateItem | null;
  readonly compared: GenerateItem | null;
  readonly select: (filename: string) => void;
  readonly toggleCompare: (filename: string) => void;
}

/**
 * The saved generations of this exact photo(s)/style input, newest first, plus this session's own (`useStyleRun.items`). Changing the photo or the
 * style starts over: the list is read again under the new input's key, and the pick and the comparison are dropped. A finished run picks its own result.
 */
export function useStyleCandidates(style: PhotoStyle | null, sent: readonly MyPhoto[]): StyleCandidates {
  const showToast = useAppStore((s) => s.showToast);
  const sessionItems = useStyleRun((s) => s.items);
  const state = useStyleRun((s) => s.state);
  const [loaded, setLoaded] = useState<{ prefix: string; items: GenerateItem[] } | null>(null);
  const [prefix, setPrefix] = useState<string | null>(null);
  const [status, setStatus] = useState<CandidatesStatus>("idle");
  const [selectedFilename, setSelectedFilename] = useState<string | null>(null);
  const [compareFilename, setCompareFilename] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setPrefix(null);
    setLoaded(null);
    setStatus("idle");
    setSelectedFilename(null);
    setCompareFilename(null);
    if (style && sent.length) {
      setStatus("loading");
      void styleInputPrefix(sent.map((photo) => photo.id), style.id, promptForPhotos(style, sent.length)).then(async (key) => {
        if (!live) return;
        setPrefix(key);
        const items = await loadStyleCandidates(key);
        if (live) { setLoaded({ prefix: key, items }); setStatus("ready"); }
      }).catch(() => {
        if (!live) return;
        setStatus("failed");
        showToast(translate("gallery.loadOlderFailed"), true);
      });
    }
    return () => { live = false; };
  }, [style, sent, showToast]);
  useEffect(() => {
    if (state.kind === "done" && state.filename) setSelectedFilename(state.filename);
  }, [state]);
  const candidates = useMemo(() => prefix ? styleCandidates([...sessionItems, ...(loaded?.prefix === prefix ? loaded.items : [])], prefix) : [], [sessionItems, loaded, prefix]);
  const result = candidates.find((item) => item.filename === selectedFilename) ?? candidates[0] ?? null;
  const compared = candidates.find((item) => item.filename === compareFilename && item.filename !== result?.filename) ?? null;
  return {
    candidates, status, result, compared,
    select: (filename) => { setSelectedFilename(filename); setCompareFilename((current) => current === filename ? null : current); },
    toggleCompare: (filename) => setCompareFilename((current) => current === filename ? null : filename),
  };
}
