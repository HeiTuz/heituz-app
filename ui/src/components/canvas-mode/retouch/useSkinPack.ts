import { useEffect, useMemo, useState, type RefObject } from "react";
import type { DetectionResult } from "../../../lib/retouch/detectTypes";
import type { PixelBuffer } from "../../../lib/retouch/renderer";
import { composeSkinPack, type SkinBase, type SkinPack } from "../../../lib/retouch/skinPack";
import { skinActive, type SkinAdjustment } from "../../../lib/retouch/skinRecipe";
import { disposeSkinBaseClient, getSkinBaseClient, SkinBaseError } from "../../../lib/retouch/skinBaseWorker";
import { buildSkinTexturePack } from "../../../lib/retouch/skinTexturePack";

/**
 * The analysis planes the skin pass reads. The expensive part (masks, blemish search) depends on the face, the scope and the
 * picture, so it runs in the skin worker and not on the page thread; moving a slider only redraws the blemish fills. The
 * worker starts with the first analysis that is wanted and stops when the skin is no longer wanted or the panel unmounts.
 *
 * A newer analysis replaces the one before it, and that replacement is not a failure: only a real failure is reported, through
 * `onFailed`, so the panel can say the face could not be analysed. Until a base arrives there is no skin pack, which draws as
 * the picture without skin work: `pending` says so, so that nothing is applied from a picture that has none.
 *
 * `skin` is what the person set, not what the view shows: holding the original over the picture swaps the recipe the renderer is given
 * for the neutral one, and the analysis must not restart for that (the renderer reads no skin pack for a neutral skin anyway).
 */
export interface SkinPackState {
  readonly pack: SkinPack | null;
  /** The skin is wanted and its analysis has neither arrived nor failed. */
  readonly pending: boolean;
}

export function useSkinPack(
  open: boolean, skinTab: boolean, skin: SkinAdjustment, detection: DetectionResult | null,
  rawRef: RefObject<PixelBuffer | null>, sourceVersion: number, onFailed?: (failed: boolean) => void,
): SkinPackState {
  const wanted = open && (skinTab || skinActive(skin));
  const { selected, scope } = skin;
  // The analysis belongs to the face, the scope and the picture it was made for: after any of them changes it is not used (and `pending`
  // says so) from that very render, not from the effect that asks for the next one.
  const [built, setBuilt] = useState<{ base: SkinBase; selected: number; scope: SkinAdjustment["scope"]; detection: DetectionResult | null; sourceVersion: number } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const raw = rawRef.current;
    setFailed(false);
    if (!wanted || !raw || sourceVersion === 0) {
      setBuilt(null);
      onFailed?.(false);
      return undefined;
    }
    let current = true;
    getSkinBaseClient().build({ detection, raw, selected, scope }).then(
      (base) => {
        if (!current) return;
        setBuilt({ base, selected, scope, detection, sourceVersion });
        onFailed?.(false);
      },
      (error: unknown) => {
        // cancelled: a newer request took over. disposed: the worker was stopped on purpose. Neither shows anything.
        const kind = error instanceof SkinBaseError ? error.kind : "failed";
        if (current && kind === "failed") { setFailed(true); onFailed?.(true); }
      },
    );
    return () => { current = false; };
  }, [wanted, rawRef, sourceVersion, detection, selected, scope, onFailed]);
  const base = built && built.selected === selected && built.scope === scope && built.detection === detection && built.sourceVersion === sourceVersion ? built.base : null;
  // Runs its cleanup when the skin stops being wanted and when the panel goes away.
  useEffect(() => (wanted ? () => disposeSkinBaseClient() : undefined), [wanted]);
  const textureActive = skin.texture !== 0;
  const texture = useMemo(() => wanted && textureActive ? buildSkinTexturePack(detection, selected, scope) : null,
    [wanted, textureActive, detection, selected, scope]);
  const pack = useMemo(() => (base ? composeSkinPack(base, skin, texture) : null), [base, skin, texture]);
  return { pack, pending: wanted && base === null && !failed };
}
