import { useCallback, useEffect, useRef, useState } from "react";
import { addMyPhoto, listMyPhotos, loadStylesStudioPrefs, removeMyPhoto, saveStylesStudioPrefs, type MyPhoto, type StylesStudioPrefs } from "../../lib/myPhotos";
import { FEED_STYLE_PREFIX } from "../../lib/photoStyles";

export type MyPhotosError = "load" | "add" | "remove";

/** The default photo and the picked style, written through one ref so neither save carries a stale copy of the other. */
function usePrefs() {
  const [prefs, setPrefs] = useState<StylesStudioPrefs>(() => {
    const stored = loadStylesStudioPrefs();
    // Keep only a Threads look. Older built-in picks are cleared; the first visible feed look is selected after loading.
    const styleId = stored.styleId?.startsWith(FEED_STYLE_PREFIX) ? stored.styleId : null;
    return { ...stored, styleId };
  });
  const ref = useRef(prefs);
  const update = useCallback((patch: Partial<StylesStudioPrefs>) => {
    ref.current = { ...ref.current, ...patch };
    saveStylesStudioPrefs(ref.current);
    setPrefs(ref.current);
  }, []);
  return { prefs, prefsRef: ref, update };
}

/** Loads the saved photos once and picks the default one, unless something was added or picked meanwhile. */
function usePhotoList(
  prefsRef: { readonly current: StylesStudioPrefs },
  onErrorRef: { readonly current: (kind: MyPhotosError) => void },
  initialPhotoId: string | null,
) {
  const [photos, setPhotos] = useState<MyPhoto[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(initialPhotoId);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    listMyPhotos().then((list) => {
      if (!live) return;
      // A photo added while the list was loading stays in front of it.
      setPhotos((current) => {
        const merged = [...(current ?? []), ...list.filter((photo) => !current?.some((added) => added.id === photo.id))];
        setSelectedId((picked) => merged.some((photo) => photo.id === picked) ? picked
          : merged.find((photo) => photo.id === prefsRef.current.defaultPhotoId)?.id ?? merged[0]?.id ?? null);
        return merged;
      });
      setLoadError(false);
    }).catch(() => { if (live) { setLoadError(true); onErrorRef.current("load"); } });
    return () => { live = false; };
  }, [loadAttempt, prefsRef, onErrorRef]);
  const retryLoad = useCallback(() => {
    setLoadError(false);
    setLoadAttempt((value) => value + 1);
  }, []);
  return { photos, setPhotos, selectedId, setSelectedId, loadError, retryLoad };
}

/** The saved photos, the picked one, the default one and the picked style; the last two survive a relaunch. */
export function useMyPhotos(onErrorProp: (kind: MyPhotosError) => void, initialPhotoId: string | null = null) {
  // The caller's callback changes with the locale; the photo list must load once, not again on every new callback.
  const onErrorRef = useRef(onErrorProp);
  onErrorRef.current = onErrorProp;
  const { prefs, prefsRef, update } = usePrefs();
  const { photos, setPhotos, selectedId, setSelectedId, loadError, retryLoad } = usePhotoList(prefsRef, onErrorRef, initialPhotoId);
  const [adding, setAdding] = useState(false);

  const add = useCallback(async (file: File) => {
    setAdding(true);
    try {
      const photo = await addMyPhoto(file);
      setPhotos((current) => [photo, ...(current ?? [])]);
      setSelectedId(photo.id);
      // The first photo someone saves is the one they mean: it becomes the default without a second step.
      if (!prefsRef.current.defaultPhotoId) update({ defaultPhotoId: photo.id });
    } catch {
      onErrorRef.current("add");
    } finally {
      setAdding(false);
    }
  }, [prefsRef, setPhotos, setSelectedId, update]);

  const remove = useCallback(async (id: string) => {
    try {
      await removeMyPhoto(id);
    } catch {
      onErrorRef.current("remove");
      return;
    }
    setPhotos((current) => {
      const rest = (current ?? []).filter((photo) => photo.id !== id);
      setSelectedId((picked) => (picked === id ? rest[0]?.id ?? null : picked));
      return rest;
    });
    if (prefsRef.current.defaultPhotoId === id) update({ defaultPhotoId: null });
    if (prefsRef.current.companionIds.includes(id)) update({ companionIds: prefsRef.current.companionIds.filter((other) => other !== id) });
  }, [prefsRef, setPhotos, setSelectedId, update]);

  const selected = photos?.find((photo) => photo.id === selectedId) ?? null;
  return {
    photos, selected, selectedId, setSelectedId, adding, add, remove, loadError, retryLoad,
    defaultId: prefs.defaultPhotoId, styleId: prefs.styleId,
    setDefaultId: (id: string | null) => update({ defaultPhotoId: id }),
    setStyleId: (id: string | null) => update({ styleId: id }),
    companionIds: prefs.companionIds,
    toggleCompanion: (id: string) => update({ companionIds: prefsRef.current.companionIds.includes(id)
      ? prefsRef.current.companionIds.filter((other) => other !== id) : [...prefsRef.current.companionIds, id] }),
  };
}
