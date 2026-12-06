import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useEditSession } from "../../store/storeEditSession";
import type { GenerateItem } from "../../types";
import { PhotoEditEditor } from "./PhotoEditEditor";
import { PhotoEditPicker } from "./PhotoEditPicker";

/** The photo-edit screen: a screen of its own on the rail. It always opens on picking a photo; the editor comes after. */
export function PhotoEditWorkspace() {
  // The chosen photo is held here, not read from the store, so a background generation that changes the store's current
  // image cannot swap what is being edited (or reset its unapplied retouch).
  // A photo session (opened from the rail, a style, a result, the agent) comes in on its editor; the picker is where there is none.
  const sessionPhoto = useEditSession((state) => (state.session?.surface === "photo" ? state.session.target : null));
  const [photo, setPhoto] = useState<GenerateItem | null>(sessionPhoto);
  useEffect(() => {
    if (sessionPhoto) setPhoto(sessionPhoto);
  }, [sessionPhoto]);
  const sectionRef = useRef<HTMLElement>(null);
  const shownStep = useRef(false);
  // A photo removed while it is edited empties the current image: the picker comes back, as it did before the photo was held.
  const hasPhoto = useAppStore((state) => state.currentImage !== null);
  const showEditor = photo !== null && hasPhoto;
  useEffect(() => {
    if (hasPhoto) return;
    setPhoto(null);
    useEditSession.getState().close("removed");
  }, [hasPhoto]);
  const pick = (item: GenerateItem): void => {
    setPhoto(item);
    void useEditSession.getState().open(item, { surface: "photo", origin: "rail" });
  };
  const chooseOther = (): void => {
    useEditSession.getState().close("done");
    setPhoto(null);
  };
  // The step that was focused unmounts with the switch, so the keyboard would fall to the page; hand it to the new step: the editor's first
  // button, or the picker's heading (a heading takes the focus only by script, so it gets a tabindex of -1 first).
  useEffect(() => {
    if (shownStep.current === showEditor) return;
    shownStep.current = showEditor;
    const target = sectionRef.current?.querySelector<HTMLElement>(showEditor ? "[data-photo-edit-focus]" : "h1");
    if (!target) return;
    if (!showEditor) target.tabIndex = -1;
    target.focus();
  }, [showEditor]);
  return (
    <section ref={sectionRef} className="photo-edit" aria-labelledby="photo-edit-title">
      {showEditor && photo
        ? <PhotoEditEditor photo={photo} onOther={chooseOther} />
        : <PhotoEditPicker onPicked={pick} />}
    </section>
  );
}
