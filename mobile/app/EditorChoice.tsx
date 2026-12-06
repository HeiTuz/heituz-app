import type { ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Icon, type IconName } from "./icons";
import { useLocale } from "./i18n";
import { SpringPressable } from "./motion";
import { fontSize, radius, space, touchMin, usePalette } from "./theme";

type ChoiceProps = {
  icon?: IconName; label: string; selected?: boolean; disabled?: boolean;
  /** 눌러서 이유를 볼 수 있지만 지금은 쓸 수 없는 항목 */
  muted?: boolean; changed?: boolean; compact?: boolean; onPress: () => void;
};

export function Choice({ icon, label, selected, disabled, muted, changed, compact, onPress }: ChoiceProps) {
  const palette = usePalette();
  const { t } = useLocale();
  const color = selected ? palette.onAccent : palette.text;
  return <SpringPressable onPress={onPress} disabled={disabled} scaleTo={0.97} accessibilityRole="button"
    accessibilityLabel={label} accessibilityState={{ selected, disabled }}
    accessibilityValue={changed ? { text: t("editor.adjusted") } : undefined}
    style={[styles.choice, compact && styles.compact, {
      backgroundColor: selected ? palette.accent : palette.surfaceStrong,
      borderColor: selected ? palette.accent : palette.border,
      opacity: disabled || muted ? 0.42 : 1,
    }]}>
    {changed && <View style={[styles.dot, { backgroundColor: color }]} />}
    {icon && <Icon name={icon} color={color} size={compact ? 17 : 22} />}
    <Text style={[styles.label, { color }]}>{label}</Text>
  </SpringPressable>;
}

export function ChoiceRow({ children, testID, flex }: { children: ReactNode; testID?: string; flex?: boolean }) {
  const scroll = <ScrollView horizontal testID={testID} showsHorizontalScrollIndicator={false}
    style={styles.rowScroll} contentContainerStyle={styles.choices}>
    {children}
  </ScrollView>;
  return flex ? <View style={styles.rowFlex}>{scroll}</View> : scroll;
}

const styles = StyleSheet.create({
  rowScroll: { flexGrow: 0, flexShrink: 1, minWidth: 0 },
  rowFlex: { flex: 1, minWidth: 0 },
  choices: { gap: space.sm, paddingVertical: space.xs / 2 },
  dot: { position: "absolute", top: space.xs, right: space.xs, width: 6, height: 6, borderRadius: 3 },
  choice: {
    minHeight: 48, minWidth: 68, paddingHorizontal: space.md, paddingVertical: 6,
    borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center", gap: 2,
  },
  compact: { flexDirection: "row", minHeight: touchMin, paddingHorizontal: space.md, paddingVertical: space.xs, gap: space.xs },
  label: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.3), textAlign: "center", flexShrink: 1, includeFontPadding: false },
});
