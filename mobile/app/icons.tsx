import { ImageFormat, Skia } from "@shopify/react-native-skia";
import { Image, PixelRatio, StyleSheet, View, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { phosphorPaths, type PhosphorName } from "../../ui/src/components/icons/phosphorPaths";
import { BRAND_MARK_PATH, BRAND_MARK_VIEWBOX } from "../../ui/src/lib/brandMarkPath";
import { extraIconPaths } from "./extraIconPaths";
import { SpringPressable } from "./motion";
import { radius, touchMin, usePalette } from "./theme";

export type IconName = PhosphorName | keyof typeof extraIconPaths;

function isSupplement(name: IconName): name is keyof typeof extraIconPaths {
  return Object.hasOwn(extraIconPaths, name);
}

const imageCache = new Map<string, string>();

function iconUri(name: IconName, color: string, size: number, bold: boolean) {
  const pixels = PixelRatio.getPixelSizeForLayoutSize(size);
  const key = `${name}:${color}:${pixels}:${bold}`;
  const existing = imageCache.get(key);
  if (existing) return existing;
  const table = isSupplement(name) ? extraIconPaths[name] : phosphorPaths[name];
  const drawing = Skia.Path.MakeFromSVGString(table[bold ? "bold" : "regular"]);
  if (!drawing) return undefined;
  const surface = Skia.Surface.Make(pixels, pixels);
  if (!surface) { drawing.dispose(); return undefined; }
  const paint = Skia.Paint();
  try {
    paint.setColor(Skia.Color(color));
    paint.setAntiAlias(true);
    const canvas = surface.getCanvas();
    canvas.scale(pixels / 256, pixels / 256);
    canvas.drawPath(drawing, paint);
    const image = surface.makeImageSnapshot();
    try {
      const uri = "data:image/png;base64," + image.encodeToBase64(ImageFormat.PNG);
      imageCache.set(key, uri);
      return uri;
    } finally { image.dispose(); }
  } finally {
    surface.dispose();
    paint.dispose();
    drawing.dispose();
  }
}

function brandMarkUri(color: string, size: number) {
  const pixels = PixelRatio.getPixelSizeForLayoutSize(size);
  const key = `brand-rabbit:${color}:${pixels}`;
  const existing = imageCache.get(key);
  if (existing) return existing;
  const drawing = Skia.Path.MakeFromSVGString(BRAND_MARK_PATH);
  if (!drawing) return undefined;
  const surface = Skia.Surface.Make(pixels, pixels);
  if (!surface) { drawing.dispose(); return undefined; }
  const paint = Skia.Paint();
  try {
    paint.setColor(Skia.Color(color));
    paint.setAntiAlias(true);
    const canvas = surface.getCanvas();
    const scale = pixels / Math.max(BRAND_MARK_VIEWBOX.width, BRAND_MARK_VIEWBOX.height);
    canvas.scale(scale, scale);
    canvas.translate(-BRAND_MARK_VIEWBOX.x, -BRAND_MARK_VIEWBOX.y);
    canvas.drawPath(drawing, paint);
    const image = surface.makeImageSnapshot();
    try {
      const uri = "data:image/png;base64," + image.encodeToBase64(ImageFormat.PNG);
      imageCache.set(key, uri);
      return uri;
    } finally { image.dispose(); }
  } finally {
    surface.dispose();
    paint.dispose();
    drawing.dispose();
  }
}

export function BrandRabbitIcon({ color, size = 22 }: { color?: string; size?: number }) {
  const palette = usePalette();
  const uri = brandMarkUri(color ?? palette.accent, size);
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
    {uri && <Image source={{ uri }} resizeMode="contain" style={StyleSheet.absoluteFill} />}
  </View>;
}

export function Icon({ name, color, size = 22, bold = false }: {
  name: IconName; color?: string; size?: number; bold?: boolean;
}) {
  const palette = usePalette();
  const uri = iconUri(name, color ?? palette.text, size, bold);
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
    {uri && <Image source={{ uri }} resizeMode="contain" style={StyleSheet.absoluteFill} />}
  </View>;
}

type IconAction = Pick<PressableProps, "onPress" | "onLongPress" | "onPressIn" | "onPressOut" | "delayLongPress" | "disabled">;

export function IconButton({ name, label, selected, kind = "text", containerStyle, ...actions }: IconAction & {
  name: IconName; label: string; selected?: boolean; kind?: "primary" | "secondary" | "text"; containerStyle?: StyleProp<ViewStyle>;
}) {
  const palette = usePalette();
  const strong = kind === "primary";
  const background = strong ? palette.accent : selected ? palette.surfaceStrong : "transparent";
  const iconColor = strong ? palette.onAccent : palette.text;
  return <SpringPressable {...actions} scaleTo={0.94} containerStyle={containerStyle} accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ selected, disabled: actions.disabled === true }}
    style={[styles.iconButton, {
      backgroundColor: background,
      borderColor: palette.border,
      borderWidth: selected || kind === "secondary" ? StyleSheet.hairlineWidth : 0,
      opacity: actions.disabled ? 0.42 : 1,
    }]}>
    <Icon name={name} color={iconColor} bold={strong || selected} />
  </SpringPressable>;
}

const styles = StyleSheet.create({
  iconButton: { width: touchMin, height: touchMin, alignItems: "center", justifyContent: "center", borderRadius: radius.sm },
});
