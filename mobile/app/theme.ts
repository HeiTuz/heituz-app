import { useColorScheme, useWindowDimensions, type ViewStyle } from 'react-native';
import { desktopTokens } from './desktopTokens';
import { layoutForViewport } from './layout';

export const touchMin = 44;
export const { space } = desktopTokens;

/** 순수 모노크롬 스튜디오의 단정한 곡선과 알약 모서리 체계. */
export const radius = { sm: 10, md: 14, lg: 18, card: 22, page: 26, pill: 999 } as const;

/** 본문 16pt, 하한 15pt (Apple HIG Dynamic Type 기준). 시스템 글자 크기를 따른다. */
export const fontSize = {
  ...desktopTokens.type,
  caption: Math.max(15, desktopTokens.type.caption),
  body: Math.max(16, desktopTokens.type.body),
} as const;

export type Palette = {
  background: string;
  surface: string;
  surfaceStrong: string;
  surfaceTint: string;
  border: string;
  controlBorder: string;
  text: string;
  textSecondary: string;
  accent: string;
  accentSoft: string;
  accentGold: string;
  onAccent: string;
  danger: string;
  scrim: string;
  shadow: string;
  glassSurface: string;
  glassBorder: string;
  glassOnPhoto: string;
  glassOnPhotoText: string;
};

/** Pure White Studio (Light) */
export const lightPalette: Palette = {
  background: '#FFFFFF',
  surface: '#FFFFFF',
  surfaceStrong: '#F5F5F7',
  surfaceTint: '#FAFAFB',
  border: 'rgba(17, 17, 19, 0.08)',
  controlBorder: 'rgba(17, 17, 19, 0.16)',
  text: '#111113',
  textSecondary: '#6E6E73',
  accent: '#111113',
  accentSoft: '#EFEFF2',
  accentGold: '#8E8E93',
  onAccent: '#FFFFFF',
  danger: '#C62828',
  scrim: 'rgba(10, 10, 12, 0.42)',
  shadow: '#000000',
  glassSurface: 'rgba(255, 255, 255, 0.88)',
  glassBorder: 'rgba(17, 17, 19, 0.08)',
  glassOnPhoto: 'rgba(255, 255, 255, 0.86)',
  glassOnPhotoText: '#111113',
};

/** Studio Darkroom (Dark) */
export const darkPalette: Palette = {
  background: '#0A0A0C',
  surface: '#161618',
  surfaceStrong: '#222226',
  surfaceTint: '#1C1C1F',
  border: 'rgba(255, 255, 255, 0.10)',
  controlBorder: 'rgba(255, 255, 255, 0.22)',
  text: '#F5F5F7',
  textSecondary: '#98989F',
  accent: '#F5F5F7',
  accentSoft: '#242428',
  accentGold: '#8E8E93',
  onAccent: '#0A0A0C',
  danger: '#FF5A52',
  scrim: 'rgba(0, 0, 0, 0.64)',
  shadow: '#000000',
  glassSurface: 'rgba(22, 22, 24, 0.86)',
  glassBorder: 'rgba(255, 255, 255, 0.12)',
  glassOnPhoto: 'rgba(22, 22, 24, 0.78)',
  glassOnPhotoText: '#F5F5F7',
};

export function cardShadow(palette: Palette, level: 'soft' | 'glow' = 'soft'): ViewStyle {
  if (level === 'glow') {
    return {
      shadowColor: palette.shadow,
      shadowOpacity: 0.14,
      shadowRadius: 16,
      shadowOffset: { width: 0, height: 8 },
      elevation: 4,
    };
  }
  return {};
}

/** 시스템 외관을 따른다. 앱 안 외관 설정은 없다 (11.3절). */
export function usePalette(): Palette {
  return useColorScheme() === 'dark' ? darkPalette : lightPalette;
}

export function useAppLayout(bounds?: { width: number; height: number }) {
  const { width, height, fontScale } = useWindowDimensions();
  return layoutForViewport({ width, height, ...bounds, fontScale });
}

export function useTightLayout(): boolean {
  return useAppLayout().tight;
}
