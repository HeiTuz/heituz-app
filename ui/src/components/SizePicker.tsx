import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { useAppStore } from "../store/useAppStore";
import { OptionGroup, type OptionItem } from "./OptionGroup";
import { InfoTip } from "./controls/InfoTip";
import type { SizePreset } from "../types";
import {
  CUSTOM_RATIO_PRESETS,
  IMAGE_SIZE_MAX_SQUARE,
  MAX_CUSTOM_SIZE_SLOTS,
  formatSize,
  getSizePresetsRow5,
  listedSizeFor,
  listedSizesFor,
  normalizeCustomSizePairDetailed,
  parseRequestedCustomSide,
  sizeFromRatioPreset,
  type CustomRatioPreset,
} from "../lib/size";
import {
  loadCustomSizeSlots,
  makeCustomSizeSlot,
  replaceCustomSizeSlot,
  saveCustomSizeSlots,
  upsertCustomSizeSlot,
  type CustomSizeSlot,
} from "../lib/customSizeSlots";
import { useI18n } from "../i18n";
import { imageOptionSupport } from "../lib/imageOptionSupport";

function toItems(row: ReadonlyArray<{ value: string; label: string; sub: string }>) {
  return row.map((it) => ({
    value: it.value as SizePreset,
    label: it.label,
    sub: it.sub,
  })) as ReadonlyArray<OptionItem<SizePreset>>;
}

/** `help` explains the size title behind its (i): what the requested size does and does not promise. */
export function SizePicker({ help }: { help?: ReactNode } = {}) {
  const sizePreset = useAppStore((s) => s.sizePreset);
  const setSizePreset = useAppStore((s) => s.setSizePreset);
  const customW = useAppStore((s) => s.customW);
  const customH = useAppStore((s) => s.customH);
  const setCustomSize = useAppStore((s) => s.setCustomSize);
  // A lane with its own ratio list (MiniMax) offers only the listed sizes it takes as labelled; a size it does not shows as the one sent in its place.
  const provider = useAppStore((s) => s.provider);
  const imageModel = useAppStore((s) => s.imageModel);
  const laneRatios = imageOptionSupport(provider, imageModel).spec?.ratios ?? null;
  const { t } = useI18n();
  const [draftW, setDraftW] = useState(String(customW));
  const [draftH, setDraftH] = useState(String(customH));
  const [editorOpen, setEditorOpen] = useState(sizePreset === "custom");
  const [slots, setSlots] = useState<CustomSizeSlot[]>(() => loadCustomSizeSlots());
  const [replaceSlotId, setReplaceSlotId] = useState<string | null>(null);
  const [activeRatio, setActiveRatio] = useState<CustomRatioPreset["id"]>("free");

  const isCustom = sizePreset === "custom";
  const preview = normalizeCustomSizePairDetailed(draftW, draftH, customW, customH);
  const customRow = getSizePresetsRow5().filter((item) => item.value === "auto");

  useEffect(() => {
    setDraftW(String(customW));
    setDraftH(String(customH));
  }, [customW, customH]);

  useEffect(() => {
    if (!isCustom) {
      setEditorOpen(false);
      setReplaceSlotId(null);
    }
  }, [isCustom]);

  function setSlotsAndPersist(next: CustomSizeSlot[]) {
    setSlots(next);
    saveCustomSizeSlots(next);
  }

  function commitCustomSize() {
    const nextW = parseRequestedCustomSide(draftW, customW);
    const nextH = parseRequestedCustomSide(draftH, customH);
    setCustomSize(nextW, nextH);
    setDraftW(String(nextW));
    setDraftH(String(nextH));
  }

  function commitOnEnter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      commitCustomSize();
    }
  }

  function openEditor() {
    setSizePreset("custom");
    setEditorOpen(true);
    setReplaceSlotId(slots.length >= MAX_CUSTOM_SIZE_SLOTS ? slots[0]?.id ?? null : null);
  }

  function selectPreset(nextPreset: SizePreset) {
    setSizePreset(nextPreset);
    if (nextPreset !== "custom") {
      setEditorOpen(false);
      setReplaceSlotId(null);
    }
  }

  function selectSlot(slot: CustomSizeSlot) {
    setSizePreset("custom");
    setCustomSize(slot.w, slot.h);
    setDraftW(String(slot.w));
    setDraftH(String(slot.h));
    setEditorOpen(false);
    setReplaceSlotId(slot.id);
  }

  function applyRatio(ratio: CustomRatioPreset) {
    setActiveRatio(ratio.id);
    const next = sizeFromRatioPreset(ratio);
    if (!next) return;
    setDraftW(String(next.w));
    setDraftH(String(next.h));
  }

  function saveSlot() {
    const normalized = makeCustomSizeSlot(preview.w, preview.h, activeRatio);
    const next =
      slots.length >= MAX_CUSTOM_SIZE_SLOTS && replaceSlotId
        ? replaceCustomSizeSlot(slots, replaceSlotId, normalized)
        : upsertCustomSizeSlot(slots, normalized);
    setSlotsAndPersist(next);
    setSizePreset("custom");
    setCustomSize(preview.w, preview.h);
    setDraftW(String(preview.w));
    setDraftH(String(preview.h));
    setReplaceSlotId(normalized.id);
    setEditorOpen(false);
  }

  const reasonText =
    preview.reasons.length > 0
      ? preview.reasons.map((reason) => t(`size.adjustedReasons.${reason}`)).join(", ")
      : t("size.noAdjustment");
  const squareMaxHint =
    preview.reasons.includes("maxPixels") && preview.requestedW === preview.requestedH && preview.w === preview.h
      ? t("size.squareMaxHint", {
        size: `${IMAGE_SIZE_MAX_SQUARE}×${IMAGE_SIZE_MAX_SQUARE}`,
      })
      : null;

  return (
    <div className="option-group size-picker">
      <OptionGroup<SizePreset> title={t("size.title")} help={help} helpTone="info"
        items={[...toItems([...listedSizesFor(laneRatios), ...customRow]),
          { value: "custom", label: t("size.customPlus"), sub: t("size.customSub") }]}
        value={listedSizeFor(sizePreset, laneRatios) as SizePreset} onChange={next => next === "custom" ? openEditor() : selectPreset(next)} />
      {slots.length > 0 ? <OptionGroup title={t("size.customSlot")}
        items={slots.map(slot => ({ value: slot.id, label: `${slot.w}×${slot.h}`, sub: slot.ratio }))}
        value={isCustom ? slots.find(slot => slot.w === customW && slot.h === customH)?.id ?? "" : ""}
        onChange={id => { const slot = slots.find(slot => slot.id === id); if (slot) selectSlot(slot); }} /> : null}
      {editorOpen ? (
        <>
          <OptionGroup title={t("size.grokAspectTitle")}
            items={CUSTOM_RATIO_PRESETS.map(ratio => ({ value: ratio.id, label: ratio.id === "free" ? t("size.ratioFree") : ratio.label }))}
            value={activeRatio} onChange={id => { const ratio = CUSTOM_RATIO_PRESETS.find(ratio => ratio.id === id); if (ratio) applyRatio(ratio); }} />
          <div className="option-row size-picker__custom-row">
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              className="custom-size-input"
              value={draftW}
              onChange={(e) => setDraftW(e.target.value.replace(/\D/g, ""))}
              onBlur={commitCustomSize}
              onKeyDown={commitOnEnter}
              placeholder={t("size.width")}
            />
            <span className="size-picker__dimension-separator" aria-hidden="true">×</span>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              className="custom-size-input"
              value={draftH}
              onChange={(e) => setDraftH(e.target.value.replace(/\D/g, ""))}
              onBlur={commitCustomSize}
              onKeyDown={commitOnEnter}
              placeholder={t("size.height")}
            />
          </div>
          <div className="size-picker__preview">
            <span>{t("size.normalizedPreview")}</span>
            <strong>{formatSize(preview.w, preview.h)}</strong>
          </div>
          <div className="size-picker__preview size-picker__preview--reason">
            {reasonText}
          </div>
          {squareMaxHint ? (
            <div className="size-picker__preview size-picker__preview--detail">
              <InfoTip label={t("size.title")}>{squareMaxHint}</InfoTip>
            </div>
          ) : null}
          {slots.length >= MAX_CUSTOM_SIZE_SLOTS ? (
            <div className="size-picker__replace-row">
              <span>{t("size.replaceCustomSlot")}</span>
              <OptionGroup items={slots.map(slot => ({ value: slot.id, label: `${slot.w}×${slot.h}` }))}
                value={replaceSlotId ?? ""} onChange={setReplaceSlotId} title={t("size.replaceCustomSlot")} />
            </div>
          ) : null}
          <button type="button" className="size-picker__save" onClick={saveSlot}>
            {slots.length >= MAX_CUSTOM_SIZE_SLOTS ? t("size.replaceCustomSlot") : t("size.saveCustomSlot")}
          </button>
          <div className="size-hint">
            <InfoTip label={t("size.title")}>{t("size.hint")}</InfoTip>
          </div>
        </>
      ) : null}
    </div>
  );
}
