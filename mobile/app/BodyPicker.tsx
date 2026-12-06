import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import {
  BODIES, BODY_SEXES, bodyHintKey, bodyLabelKey, bodySexKey, bodySexOf,
  keepBodyForSex, syncBodyPickerSex, toggleBodyChoice, type BodyId,
} from './faceModel';
import type { EnrollmentBodySex } from '../../shared/cloud/enrollment';
import { faceStyles } from './faceParts';
import { useLocale } from './i18n';
import { Icon } from './icons';
import { SpringPressable } from './motion';
import { SegmentedControl } from './shell';
import { fontSize, radius, space, usePalette } from './theme';

function BodyOption(props: { label: string; hint: string; selected: boolean; onPress: () => void }) {
  const palette = usePalette();
  return (
    <SpringPressable
      scaleTo={0.985}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint={props.hint}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      style={[styles.option, { backgroundColor: props.selected ? palette.surfaceStrong : palette.surface, borderColor: props.selected ? palette.accent : palette.border },
        props.selected && styles.optionSelected]}
    >
      <View style={styles.text}>
        <Text style={[faceStyles.rowValue, { color: palette.text }, props.selected && styles.bold]}>{props.label}</Text>
        <Text style={[styles.hint, { color: palette.textSecondary }]}>{props.hint}</Text>
      </View>
      {props.selected ? <Icon name="check-circle" color={palette.accent} size={28} /> : null}
    </SpringPressable>
  );
}

/** 여성/남성을 고른 뒤 그 성별의 체형 8종을 보여 준다. 체형은 고르기 전까지 null이다. */
export function BodyPicker({ value, onChange }: { value: BodyId | null; onChange: (body: BodyId | null) => void }) {
  const { t } = useLocale();
  const [sex, setSex] = useState<EnrollmentBodySex>(() => (value ? bodySexOf(value) : 'f'));
  const prevValueRef = useRef<BodyId | null>(value);
  const clearedByPickerRef = useRef(false);

  useEffect(() => {
    const prevValue = prevValueRef.current;
    prevValueRef.current = value;
    const clearedByPicker = clearedByPickerRef.current;
    clearedByPickerRef.current = false;
    setSex((currentSex) => syncBodyPickerSex(currentSex, prevValue, value, clearedByPicker));
  }, [value]);

  const sexOptions = BODY_SEXES.map((option) => ({ value: option, label: t(bodySexKey(option)) }));
  const onSelectSex = (next: EnrollmentBodySex) => {
    if (next === sex) return;
    const nextBody = keepBodyForSex(value, next);
    clearedByPickerRef.current = value !== null && nextBody === null;
    setSex(next);
    if (nextBody !== value) onChange(nextBody);
  };
  const onSelectBody = (picked: BodyId) => {
    const nextBody = toggleBodyChoice(value, picked);
    clearedByPickerRef.current = value !== null && nextBody === null;
    onChange(nextBody);
  };
  return (
    <View style={styles.group}>
      <SegmentedControl options={sexOptions} value={sex} onChange={onSelectSex} />
      {BODIES.filter((body) => bodySexOf(body.value) === sex).map((body) => (
        <BodyOption
          key={body.value}
          label={t(bodyLabelKey(body.value))}
          hint={t(bodyHintKey(body.value))}
          selected={value === body.value}
          onPress={() => onSelectBody(body.value)}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  bold: { fontWeight: '600' },
  group: { gap: space.md },
  hint: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.45), includeFontPadding: false },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, padding: space.md },
  optionSelected: { borderWidth: 1.5 },
  text: { flex: 1, gap: 2 },
});
