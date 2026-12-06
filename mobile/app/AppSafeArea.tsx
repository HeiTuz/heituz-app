import type { ReactNode } from "react";
import { Platform, StatusBar, UIManager, View, useColorScheme } from "react-native";
import { SafeAreaProvider, SafeAreaView, initialWindowMetrics, useSafeAreaInsets } from "react-native-safe-area-context";
import { usePalette } from "./theme";

function hasNativeSafeArea(): boolean {
  const getConfig = UIManager.getViewManagerConfig?.bind(UIManager);
  if (!getConfig) return false;
  return Boolean(getConfig("RNCSafeAreaProvider") || getConfig("RCTRNCSafeAreaProvider"));
}

function SafeFrame({ children }: { children: ReactNode }) {
  const palette = usePalette();
  const dark = useColorScheme() === "dark";
  const insets = useSafeAreaInsets();
  const minBottom = Platform.OS === "android" ? 16 : 12;
  const bottomPad = Math.max(insets.bottom, minBottom) + 8;
  return (
    <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1, backgroundColor: palette.background }}>
      <StatusBar barStyle={dark ? "light-content" : "dark-content"} />
      <View style={{ flex: 1, paddingBottom: bottomPad, backgroundColor: palette.background }}>
        {children}
      </View>
    </SafeAreaView>
  );
}

function FallbackSafeFrame({ children }: { children: ReactNode }) {
  const palette = usePalette();
  const dark = useColorScheme() === "dark";
  const topPad = Platform.OS === "android" ? (StatusBar.currentHeight ?? 24) : 44;
  const bottomPad = (Platform.OS === "android" ? 16 : 12) + 8;
  return (
    <View style={{ flex: 1, paddingTop: topPad, paddingBottom: bottomPad, backgroundColor: palette.background }}>
      <StatusBar barStyle={dark ? "light-content" : "dark-content"} />
      {children}
    </View>
  );
}

export function AppSafeArea({ children }: { children: ReactNode }) {
  if (!hasNativeSafeArea()) return <FallbackSafeFrame>{children}</FallbackSafeFrame>;
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <SafeFrame>{children}</SafeFrame>
    </SafeAreaProvider>
  );
}
