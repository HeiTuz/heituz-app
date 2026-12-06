import type { ReactNode } from 'react';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { Platform, Settings, StyleSheet, Text, View } from 'react-native';
import { File, Paths } from 'expo-file-system';

import {
  LOCALE_OPTIONS,
  formatNumber,
  isRtlLocale,
  pickDeviceLocale,
  resolveLocale,
  translate,
  type AppLocale,
  type LocalePreference,
  type TranslationKey,
  type TranslationParams,
} from './i18nCore';
import { SpringPressable } from './motion';
import { fontSize, radius, space, touchMin, usePalette } from './theme';

export {
  LOCALE_OPTIONS,
  formatNumber,
  isRtlLocale,
  resolveLocale,
  translate,
  type AppLocale,
  type LocalePreference,
  type TranslationKey,
  type TranslationParams,
};

const VALID_PREFERENCES = new Set<string>(['auto', 'en', 'ko', 'ja', 'es', 'ar']);

function localeFile() {
  return new File(Paths.document, 'app-locale.json');
}

export function detectDeviceLocale(): string {
  let intlLocale = 'en';
  try {
    intlLocale = Intl.DateTimeFormat().resolvedOptions().locale || 'en';
  } catch {
    // Intl이 없으면 영어로 둔다.
  }
  try {
    return pickDeviceLocale(Platform.OS === 'ios' ? Settings.get('AppleLanguages') : null, intlLocale);
  } catch {
    return intlLocale;
  }
}

export function readLocalePreference(): LocalePreference {
  try {
    const file = localeFile();
    if (!file.exists) return 'auto';
    const parsed: unknown = JSON.parse(file.textSync());
    if (parsed !== null && typeof parsed === 'object' && 'preference' in parsed) {
      const value = (parsed as { preference?: unknown }).preference;
      if (typeof value === 'string' && VALID_PREFERENCES.has(value)) {
        return value as LocalePreference;
      }
    }
    return 'auto';
  } catch {
    return 'auto';
  }
}

export function writeLocalePreference(preference: LocalePreference): void {
  try {
    localeFile().writeSync(JSON.stringify({ preference }));
  } catch {
    // Ignore storage failures so UI language switching still works in-memory.
  }
}

export type LocaleContextValue = {
  preference: LocalePreference;
  locale: AppLocale;
  rtl: boolean;
  setPreference: (next: LocalePreference) => void;
  t: (key: TranslationKey, params?: TranslationParams) => string;
  formatNum: (value: number) => string;
};

const defaultContext: LocaleContextValue = {
  preference: 'auto',
  locale: 'en',
  rtl: false,
  setPreference: () => undefined,
  t: (key, params) => translate('en', key, params),
  formatNum: (value) => formatNumber('en', value),
};

const LocaleContext = createContext<LocaleContextValue>(defaultContext);

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<LocalePreference>(readLocalePreference);
  const deviceLocale = useMemo(detectDeviceLocale, []);
  const locale = resolveLocale(preference, deviceLocale);
  const rtl = isRtlLocale(locale);
  const setPreference = useCallback((next: LocalePreference) => {
    setPreferenceState(next);
    writeLocalePreference(next);
  }, []);
  const t = useCallback((key: TranslationKey, params?: TranslationParams) => translate(locale, key, params), [locale]);
  const formatNum = useCallback((value: number) => formatNumber(locale, value), [locale]);
  const value = useMemo<LocaleContextValue>(
    () => ({ preference, locale, rtl, setPreference, t, formatNum }),
    [preference, locale, rtl, setPreference, t, formatNum],
  );
  return (
    <LocaleContext.Provider value={value}>
      <View style={[styles.root, rtl && styles.rtl]}>{children}</View>
    </LocaleContext.Provider>
  );
}

export function useLocale(): LocaleContextValue {
  return useContext(LocaleContext);
}

export function LanguageSelector() {
  const palette = usePalette();
  const { preference, setPreference, t } = useLocale();
  return (
    <View style={styles.section}>
      <View style={styles.header}>
        <Text style={[styles.eyebrow, { color: palette.textSecondary }]}>{t('settings.languageEyebrow')}</Text>
        <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{t('settings.language')}</Text>
      </View>
      <View style={styles.grid}>
        {LOCALE_OPTIONS.map((option) => {
          const selected = option.value === preference;
          const label = option.value === 'auto' ? t('settings.autoOption') : option.label;
          return (
            <SpringPressable
              key={option.value}
              scaleTo={0.96}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected }}
              onPress={() => setPreference(option.value)}
              style={[styles.chip, {
                backgroundColor: selected ? palette.accent : palette.surface,
                borderColor: selected ? palette.accent : palette.border,
              }]}
            >
              <Text style={[styles.chipText, { color: selected ? palette.onAccent : palette.text }]}>{label}</Text>
            </SpringPressable>
          );
        })}
      </View>
      <Text style={[styles.note, { color: palette.textSecondary }]}>{t('settings.languageNote')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  rtl: { direction: 'rtl' },
  section: { gap: space.sm },
  header: { gap: 3 },
  eyebrow: { fontSize: 11, lineHeight: 15, fontWeight: '600', letterSpacing: 2.0, includeFontPadding: false },
  title: {
    fontSize: fontSize.title, lineHeight: Math.round(fontSize.title * 1.3),
    fontWeight: '600', letterSpacing: -0.2, includeFontPadding: false,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    minHeight: touchMin, justifyContent: 'center', alignItems: 'center',
    paddingHorizontal: space.md, paddingVertical: space.xs,
    borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth,
  },
  chipText: {
    fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.35),
    fontWeight: '600', letterSpacing: 0.3, textAlign: 'center', includeFontPadding: false,
  },
  note: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.4), includeFontPadding: false },
});
