import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useLocale } from "./i18n";
import { useAndroidBack } from "./useAndroidBack";
import { usePalette } from "./theme";

/** 내 작업을 편집기로 다시 여는 동안 화면 위에 띄우는 진행 표시. 금방 끝나면 깜박이지 않게 0.3초 뒤에 보인다. */
export function OpeningOverlay() {
  const palette = usePalette();
  const { t } = useLocale();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 300);
    return () => clearTimeout(timer);
  }, []);
  // 보이지 않는 동안에도 터치는 막는다(원본을 확인하는 사이 다른 화면으로 가지 않게). 탭바 뒤가 아니라 위에 그리고, 안드로이드 뒤로 버튼도 삼킨다.
  useAndroidBack(true, () => true);
  return <View style={[styles.overlay, slow && { backgroundColor: palette.surface + "99" }]}>
    {slow && <ActivityIndicator size="large" color={palette.textSecondary} accessibilityLabel={t("viewer.loadingA11y")} />}
  </View>;
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
});
