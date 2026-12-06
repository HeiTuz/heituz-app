import { useLayoutEffect, useState, type ReactNode } from "react";
import { AccessibilityInfo, ActivityIndicator, StyleSheet, Text, View } from "react-native";
import type { FaceKey } from "../../ui/src/lib/retouch/faceKeys";
import { fieldBlockedReason, panelBlockedReason } from "./editorAvailability";
import { detailWord } from "./detailText";
import { LOOKS, defaultLookSelection, type LookId } from "../modules/render/color/lookCatalog";
import { isFaceLinked, isPairedFaceKey, setFaceLink, withLook, type EditValues, type FaceSide } from "./editModel";
import { applyOneTap } from "./onetapPortrait";
import {
  localizedAutoOptions, localizedGroupsByPanel, localizedIntensityField, localizedLookStrengthField,
  resetFields, valueOf, withValue, type Field, type Panel,
} from "./EditorFields";
import { Choice, ChoiceRow } from "./EditorChoice";
import type { UseEdits, UsePhoto } from "./EditorScreen";
import { adjustSlider, EditorSlider } from "./EditorSlider";
import { photoSideLabels } from "./faceDetail";
import { useLocale } from "./i18n";
import { IconButton, type IconName } from "./icons";
import { fontSize, space, usePalette } from "./theme";

export type ItemsProps = {
  panel: Panel; selected: number; select: (index: number) => void;
  opened: UsePhoto; changes: UseEdits; saving: boolean; showHelp: boolean; setPanel: (panel: Panel) => void;
};

function ItemSlider({ field, label, panel, selected, changes, disabled, trailing, side = "both" }: {
  field: Field; label: string; panel: Panel; selected: number; changes: UseEdits; disabled: boolean; trailing?: ReactNode; side?: FaceSide;
}) {
  const { edit, begin, setLive, commit, gesture, isDragging, bindBenchSlider } = changes;
  const minimum = field.minimum;
  const maximum = field.maximum;
  const current = valueOf(edit, panel, selected, field.key, side === "right" ? "right" : "left");
  useLayoutEffect(() => {
    if (disabled) {
      changes.bindSlider.current = null;
      return;
    }
    changes.bindSlider.current = (step) => adjustSlider(current, step, minimum ?? -100, maximum ?? 100, begin, (value) => {
      commit(withValue(gesture.current, panel, selected, field.key, value, side), gesture.current);
    });
    return () => { changes.bindSlider.current = null; };
  }, [disabled, current, minimum, maximum, begin, commit, gesture, panel, selected, field.key, side, changes.bindSlider]);
  return <EditorSlider label={label} value={current}
    minimum={field.minimum} maximum={field.maximum} neutral={field.neutral} disabled={disabled} isDragging={isDragging}
    bindBench={bindBenchSlider} trailing={trailing} begin={begin} cancel={changes.cancel}
    set={(value) => setLive(withValue(gesture.current, panel, selected, field.key, value, side))}
    commit={(value) => commit(withValue(gesture.current, panel, selected, field.key, value, side), gesture.current)} />;
}

/** 좌우가 있는 얼굴 항목은 연결을 풀면 사진 왼쪽(인물의 오른쪽)과 사진 오른쪽(인물의 왼쪽)을 따로 조절한다. */
function FaceSliders({ field, selected, changes, disabled, trailing }: {
  field: Field; selected: number; changes: UseEdits; disabled: boolean; trailing?: ReactNode;
}) {
  const [side, setSide] = useState<"left" | "right">("right");
  const { locale } = useLocale();
  const sideLabels = photoSideLabels(locale);
  const { edit, commit, isDragging } = changes;
  const key = field.key as FaceKey;
  const props = { field, panel: "face" as const, selected, changes, disabled, trailing };
  if (!isPairedFaceKey(key)) return <ItemSlider {...props} label={field.label} />;
  const linked = isFaceLinked(edit, selected, key);
  return <View style={styles.gap}>
    <ChoiceRow>
      <Choice compact label={detailWord(locale, "linkSides")} selected={linked} disabled={disabled}
        onPress={() => { if (!isDragging()) commit(setFaceLink(edit, selected, key, !linked)); }} />
      {!linked && <Choice compact label={sideLabels.right} selected={side === "right"} disabled={disabled}
        onPress={() => { if (!isDragging()) setSide("right"); }} />}
      {!linked && <Choice compact label={sideLabels.left} selected={side === "left"} disabled={disabled}
        onPress={() => { if (!isDragging()) setSide("left"); }} />}
    </ChoiceRow>
    <ItemSlider {...props} label={linked ? field.label : `${field.label} · ${sideLabels[side]}`}
      side={linked ? "both" : side} />
  </View>;
}

function AutoCandidates({ changes, disabled }: { changes: UseEdits; disabled: boolean }) {
  const { t } = useLocale();
  const { edit, commit, isDragging } = changes;
  return <View style={styles.gap}>
    <IconButton name="sparkles" kind="secondary" selected={Boolean(edit.auto)} disabled={disabled}
      label={t(edit.auto ? "editor.autoOff" : "editor.autoOn")}
      onPress={() => { if (!isDragging()) commit({ ...edit, auto: edit.auto ? null : "fourSlider" }); }} />
    <ChoiceRow>{localizedAutoOptions(t).map(({ id, label, icon }) =>
      <Choice key={id} icon={icon} label={label} selected={edit.auto === id} disabled={disabled}
        onPress={() => { if (!isDragging()) commit({ ...edit, auto: id }); }} />)}</ChoiceRow>
  </View>;
}

/** 룩 줄: "없음"과 룩 10개 칩, 고른 룩이 있으면 강도 슬라이더. 같은 룩을 다시 누르면 강도를 지키고, 다른 룩을 고르면 그 룩의 기본 강도로 시작한다. */
function LookControls({ selected, changes, disabled }: { selected: number; changes: UseEdits; disabled: boolean }) {
  const { t } = useLocale();
  const { edit, commit, isDragging } = changes;
  const choose = (id: LookId | null) => {
    if (isDragging() || edit.look?.id === id) return;
    commit(withLook(edit, id ? defaultLookSelection(id) : null));
  };
  return <View style={styles.gap}>
    <ChoiceRow testID="look-choices">
      <Choice compact label={t("editor.lookNone")} selected={!edit.look} disabled={disabled} onPress={() => choose(null)} />
      {LOOKS.map(({ id }) => <Choice compact key={id} label={t(`look.${id}`)} selected={edit.look?.id === id}
        disabled={disabled} onPress={() => choose(id)} />)}
    </ChoiceRow>
    {edit.look && <ItemSlider field={localizedLookStrengthField(t, edit.look)} label={t("editor.lookStrength")} panel="color"
      selected={selected} changes={changes} disabled={disabled} />}
  </View>;
}

function FieldControls({ field, panel, selected, changes, disabled, showHelp, trailing }: {
  field: Field; panel: Panel; selected: number; changes: UseEdits; disabled: boolean; showHelp: boolean; trailing?: ReactNode;
}) {
  const palette = usePalette();
  if (field.key === "auto") return <AutoCandidates changes={changes} disabled={disabled} />;
  if (field.key === "look") return <LookControls selected={selected} changes={changes} disabled={disabled} />;
  return <View style={styles.gap}>
    {panel === "face" || field.faceKey
      ? <FaceSliders field={field} selected={selected} changes={changes} disabled={disabled} trailing={trailing} />
      : <ItemSlider field={field} label={field.label} panel={panel} selected={selected} changes={changes} disabled={disabled} trailing={trailing} />}
    {showHelp && field.help && <Text style={[styles.help, { color: palette.textSecondary }]}>{field.help}</Text>}
  </View>;
}

function Resets({ panel, selected, changes, field, groupFields, disabled }: {
  panel: Panel; selected: number; changes: UseEdits; field?: Field; groupFields: Field[]; disabled: boolean;
}) {
  const { t } = useLocale();
  const { edit, commit, isDragging } = changes;
  const reset = (fields: Field[]) => {
    if (!isDragging()) commit(resetFields(edit, panel, selected, fields.map(({ key }) => key)));
  };
  return <View style={styles.resets}>
    {field && field.key !== "intensity" && <IconButton name="arrow-counter-clockwise" kind="text" disabled={disabled}
      label={t("editor.resetField", { label: field.label })} onPress={() => reset([field])} />}
    {groupFields.length > 1 && <IconButton name="clock-counter-clockwise" kind="text" disabled={disabled}
      label={t("editor.resetGroup")} onPress={() => reset(groupFields)} />}
  </View>;
}

const groupIcons: Partial<Record<string, IconName>> = {
  shape: "user", ratio: "arrows-out", brows: "eye", eyes: "eye", nose: "arrows-left-right",
  mouth: "arrows-left-right", portrait: "sparkles", skin: "drop", blemish: "sparkles",
  lips: "drop", length: "person-simple", upper: "person", lower: "arrows-left-right",
};

const portraitPanels = ["face", "skin", "body"] as const;

function PortraitGroups({ panel, selected, choose, disabled }: {
  panel: Panel; selected?: string; choose: (panel: Panel, id: string) => void; disabled: boolean;
}) {
  const { t, locale } = useLocale();
  const groups = localizedGroupsByPanel(t, locale);
  const skinLabel = t("editor.skin");
  const bodyLabel = t("editor.body");
  return <ChoiceRow testID="portrait-groups">
    {portraitPanels.flatMap((section) => groups[section].map(({ id, label }, index) => {
      const title = section === "face" ? label : section === "skin"
        ? (index === 0 ? skinLabel : id === "skin" ? t("editor.skinTexture") : `${skinLabel} · ${label}`)
        : (index === 0 ? bodyLabel : `${bodyLabel} · ${label}`);
      return <Choice compact key={`${section}.${id}`} icon={groupIcons[id]} label={title}
        selected={section === panel && id === selected} disabled={disabled} onPress={() => choose(section, id)} />;
    }))}
  </ChoiceRow>;
}

/** 원탭 인물 보정 버튼. 누른 결과 편집값이 그대로 남아 있는 동안만 안내를 보인다(되돌리기·다른 조절로 값이 바뀌면 사라진다). */
function OneTap({ faces, selected, changes, disabled }: { faces: number; selected: number; changes: UseEdits; disabled: boolean }) {
  const palette = usePalette();
  const { t } = useLocale();
  const [applied, setApplied] = useState<{ edit: EditValues; withFace: boolean } | null>(null);
  const press = () => {
    if (changes.isDragging()) return;
    const result = applyOneTap(changes.edit, faces, selected);
    setApplied(result);
    changes.commit(result.edit);
    // accessibilityLiveRegion은 Android 전용이라 iOS VoiceOver는 안내 문구를 읽지 않는다.
    AccessibilityInfo.announceForAccessibility(t(result.withFace ? "editor.onetapDone" : "editor.onetapNoFace"));
  };
  return <View style={styles.gap}>
    <View style={styles.start}>
      <Choice compact icon="sparkles" label={t("editor.onetap")} disabled={disabled} onPress={press} />
    </View>
    {applied?.edit === changes.edit && <Text accessibilityLiveRegion="polite" style={[styles.notice, { color: palette.textSecondary }]}>
      {t(applied.withFace ? "editor.onetapDone" : "editor.onetapNoFace")}
    </Text>}
  </View>;
}

function ItemsStatus({ blocked, waiting, showUpperHint }: { blocked: string; waiting: boolean; showUpperHint: boolean }) {
  const palette = usePalette();
  const { t } = useLocale();
  return <>
    {blocked !== "" && <View style={styles.status}>
      {waiting && <ActivityIndicator style={styles.statusSpinner} color={palette.textSecondary} />}
      <Text style={[styles.notice, styles.statusNotice, { color: palette.textSecondary }]}>{blocked}</Text>
    </View>}
    {showUpperHint && <Text style={[styles.notice, { color: palette.textSecondary }]}>{t("editor.upperBodyHint")}</Text>}
  </>;
}

export function Items({ panel, setPanel, selected, select, opened, changes, saving, showHelp }: ItemsProps) {
  const palette = usePalette();
  const { t, locale } = useLocale();
  const info = opened.detection?.info;
  const blocked = panelBlockedReason(panel, info, opened.waiting, t);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  useLayoutEffect(() => {
    changes.bindBenchField.current = (targetPanel, key) => setChosen((prev) => ({
      ...prev, [`${targetPanel}.group`]: targetPanel === "color" ? "color" : "shape", [`${targetPanel}.field`]: key,
    }));
    return () => { changes.bindBenchField.current = null; };
  }, [changes.bindBenchField]);
  const faces = opened.detection?.info.faces ?? 0;
  const panelGroups = localizedGroupsByPanel(t, locale)[panel];
  const group = panelGroups.find(({ id }) => id === chosen[`${panel}.group`]) ?? panelGroups[0];
  const showIntensity = panel !== "color" && !opened.waiting;
  const fields = [...(group?.fields ?? []), ...(showIntensity ? [localizedIntensityField(t)] : [])];
  const active = fields.find(({ key }) => key === chosen[`${panel}.field`]) ?? fields[0];
  const reason = active && !blocked ? fieldBlockedReason(active, panel, info, t) : "";
  const disabled = saving || !opened.photo || blocked !== "" || reason !== "";
  const choicesDisabled = saving;
  const choose = (name: string, value: string) => {
    if (!changes.isDragging()) setChosen({ ...chosen, [`${panel}.${name}`]: value });
  };
  return <View style={styles.gap}>
    <OneTap faces={faces} selected={selected} changes={changes} disabled={saving || !opened.photo || opened.waiting} />
    <ItemsStatus blocked={blocked} waiting={opened.waiting} showUpperHint={panel === "body" && !blocked && !info?.boundaries} />
    {(panel === "face" || panel === "skin") && faces > 1 && <ChoiceRow>{Array.from({ length: faces }, (_, index) =>
      <Choice compact key={index} icon="user" label={t("editor.faceIndex", { n: index + 1 })} selected={index === selected}
        disabled={choicesDisabled} onPress={() => { if (!changes.isDragging()) select(index); }} />)}</ChoiceRow>}
    {panel !== "color" && <PortraitGroups panel={panel} selected={group?.id} disabled={choicesDisabled} choose={(section, id) => {
      if (changes.isDragging()) return;
      setPanel(section);
      setChosen({ ...chosen, [`${section}.group`]: id });
    }} />}
    <ChoiceRow testID="editor-fields">{fields.map((field) =>
      <Choice key={field.key} icon={field.icon ?? groupIcons[group?.id ?? ""] ?? "sliders-horizontal"} label={field.label}
      selected={field.key === active?.key} muted={blocked !== "" || fieldBlockedReason(field, panel, info, t) !== ""}
      changed={changedField(changes.edit, panel, selected, field.key)}
      onPress={() => choose("field", field.key)} disabled={choicesDisabled} />)}</ChoiceRow>
    {reason !== "" && <Text style={[styles.notice, { color: palette.textSecondary }]}>{reason}</Text>}
    {active && <FieldControls field={active} panel={panel} selected={selected} changes={changes} disabled={disabled} showHelp={showHelp}
      trailing={panel !== "color" ? <Resets panel={panel} selected={selected} changes={changes} field={active}
        groupFields={group?.fields ?? []} disabled={choicesDisabled || !opened.photo || blocked !== ""} /> : undefined} />}
  </View>;
}

function changedField(edit: UseEdits["edit"], panel: Panel, selected: number, key: string) {
  if (key === "auto") return Boolean(edit.auto);
  if (key === "look") return Boolean(edit.look);
  if (key === "intensity") return edit.intensity !== 100;
  return valueOf(edit, panel, selected, key) !== 0 ||
    ((panel === "face" || panel === "body") && valueOf(edit, panel, selected, key, "right") !== 0);
}

const styles = StyleSheet.create({
  gap: { gap: space.xs },
  start: { alignSelf: "flex-start" },
  status: { flexDirection: "row", alignItems: "flex-start", gap: space.sm },
  statusSpinner: { marginTop: 2 },
  statusNotice: { flex: 1 },
  resets: { flexDirection: "row", alignItems: "center" },
  notice: { flexShrink: 1, fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.5), includeFontPadding: false },
  help: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.45), includeFontPadding: false },
});
