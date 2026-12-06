import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { hasEdits, neutralEdit } from "./editModel";
import { localizedGuide, type Panel } from "./EditorFields";
import { Choice, ChoiceRow } from "./EditorChoice";
import { Items } from "./EditorItems";
import type { UseEdits, UsePhoto } from "./EditorScreen";
import { IconButton } from "./icons";
import { useLocale } from "./i18n";
import { fontSize, space, useAppLayout, usePalette } from "./theme";

type Props = {
  panel: Panel; setPanel: (panel: Panel) => void; selected: number; select: (index: number) => void;
  opened: UsePhoto; changes: UseEdits; saving: boolean; renderError: string;
  sideWidth?: number;
};

export function EditorPanel(props: Props) {
  const { panel, setPanel, saving, changes, opened, renderError, sideWidth } = props;
  const palette = usePalette();
  const layout = useAppLayout();
  const { t } = useLocale();
  const [guide, showGuide] = useState(false);
  const dims = opened.photo?.dimensions;
  const shrunk = dims && (dims.originalWidth > dims.width || dims.originalHeight > dims.height);
  const error = opened.error || renderError;
  const controlsDisabled = saving;
  const guard = (action: () => void) => () => { if (!changes.isDragging()) action(); };
  const notices = (guide || error !== "" || shrunk) ? <ScrollView style={styles.noticeScroll} contentContainerStyle={styles.notices}>
    {shrunk && <Text style={[styles.notice, { color: palette.textSecondary }]}>
      {t("editor.saveSize", { width: dims.width, height: dims.height, originalWidth: dims.originalWidth, originalHeight: dims.originalHeight })}
    </Text>}
    {guide && <Text style={[styles.notice, { color: palette.textSecondary }]}>
      {localizedGuide(panel, t)}{shrunk ? ` ${t("editor.highResNote")}` : ""}
    </Text>}
    {error !== "" && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.notice, { color: palette.danger }]}>{error}</Text>}
  </ScrollView> : null;
  const content = <Items panel={panel} setPanel={setPanel} selected={props.selected} select={props.select}
    opened={opened} changes={changes} saving={saving} showHelp={guide} />;
  return <View style={[styles.panel, { backgroundColor: palette.surface, borderColor: palette.border },
    sideWidth !== undefined ? [styles.panelSide, { width: sideWidth }] : [styles.panelPortrait, layout.compactHeight && styles.panelCompact]]}>
    <View style={styles.top}>
      <ChoiceRow flex>
        <Choice compact icon="palette" label={t("editor.colorTab")} selected={panel === "color"} disabled={controlsDisabled} onPress={guard(() => setPanel("color"))} />
        <Choice compact icon="user" label={t("editor.portraitTab")} selected={panel !== "color"} disabled={controlsDisabled} onPress={guard(() => setPanel("face"))} />
      </ChoiceRow>
      <IconButton name="arrow-counter-clockwise" label={t("editor.resetAll")} kind="text"
        disabled={!hasEdits(changes.edit) || controlsDisabled} onPress={guard(() => changes.commit(neutralEdit))} />
      <IconButton name="info" label={t("editor.help")} kind="text" selected={guide} disabled={controlsDisabled} onPress={guard(() => showGuide(!guide))} />
    </View>
    {notices}
    {layout.compactHeight
      ? <ScrollView contentContainerStyle={styles.bodyCompact}>{content}</ScrollView>
      : <View style={styles.body}>{content}</View>}
  </View>;
}

const styles = StyleSheet.create({
  panel: { paddingHorizontal: space.md, paddingTop: space.xs, paddingBottom: space.xs },
  panelPortrait: { borderTopWidth: StyleSheet.hairlineWidth },
  panelCompact: { maxHeight: "55%" },
  panelSide: { flexShrink: 0, maxHeight: "100%", borderLeftWidth: StyleSheet.hairlineWidth },
  top: { flexDirection: "row", alignItems: "center", gap: space.xs },
  noticeScroll: { maxHeight: 88 },
  notices: { gap: space.xs, paddingVertical: space.xs },
  body: { gap: space.xs, paddingTop: space.xs, paddingBottom: space.xs },
  bodyCompact: { gap: space.xs, paddingVertical: space.xs },
  notice: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.55), includeFontPadding: false },
});
