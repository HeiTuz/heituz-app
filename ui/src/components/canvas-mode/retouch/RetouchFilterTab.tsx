import { useRef, useState, type ChangeEvent } from "react";
import { useI18n } from "../../../i18n";
import { parseCube, toRgba8LayerArray } from "../../../lib/retouch/filterLut";
import { DEFAULT_FILTER, FILTER_IDS, encodeFilter, type FilterSelection } from "../../../lib/retouch/filterRecipe";
import { advancedLabels } from "../../../i18n/retouchAdvanced";
import { RetouchSlider } from "./RetouchSlider";
import type { RetouchController } from "./useCanvasRetouch";

export function RetouchFilterTab({ retouch }: { retouch: RetouchController }) {
  const { locale } = useI18n();
  const labels = advancedLabels(locale);
  const input = useRef<HTMLInputElement>(null);
  const { filterLibrary: loaded, setFilterLibrary: setLoaded } = retouch;
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const selected = retouch.recipe.filter;
  const filters = selected.id ? { ...loaded, [selected.id]: selected } : loaded;
  const ids = [...new Set([...FILTER_IDS, ...Object.keys(filters)])];
  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (!files.length) return;
    setLoading(true);
    setError(false);
    try {
      const next: Record<string, FilterSelection> = {};
      for (const file of files) {
        if (file.size > 32 * 1024 * 1024) throw new Error("retouch_filter_too_large");
        const rgba = encodeFilter(toRgba8LayerArray(parseCube(await file.text())));
        const id = file.name.replace(/\.cube$/i, "");
        next[id] = { id, rgba, strength: 100 };
      }
      setLoaded((current) => ({ ...current, ...next }));
      const first = Object.values(next)[0];
      if (first) retouch.setRecipe((current) => ({ ...current, filter: first }));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setError(true);
    } finally { setLoading(false); }
  };
  return <div className="canvas-retouch__section">
    <p className="canvas-retouch__hint">{labels.notice}</p>
    <label className="canvas-retouch__row">{labels.filter}
      <select aria-label={labels.filter} value={selected.id ?? ""} disabled={retouch.applying || loading}
        onChange={(event) => {
          const filter = filters[event.currentTarget.value] ?? DEFAULT_FILTER;
          retouch.setRecipe((current) => ({ ...current, filter: { ...filter, strength: current.filter.strength } }));
        }}>
        <option value="">{labels.none}</option>
        {ids.map((id) => <option key={id} value={id} disabled={!filters[id]}>{id}{filters[id] ? "" : ` · ${labels.unavailable}`}</option>)}
      </select>
    </label>
    <button type="button" className="canvas-retouch__chip" disabled={retouch.applying || loading} onClick={() => input.current?.click()}>{labels.load}</button>
    <input ref={input} type="file" accept=".cube" multiple hidden onChange={(event) => void importFile(event)} />
    {error ? <p role="alert" className="canvas-retouch__hint">{labels.failed}</p> : null}
    <RetouchSlider label={labels.strength} value={selected.strength} min={0} max={100} step={1} neutral={100}
      disabled={!selected.id || retouch.applying || loading} onChange={(strength) => retouch.setRecipe((current) => ({ ...current, filter: { ...current.filter, strength } }))} />
  </div>;
}
