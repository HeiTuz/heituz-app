import { Canvas, Circle, Fill, Rect, Shader, Skia, vec } from "@shopify/react-native-skia";
import { useEffect, useMemo, useState } from "react";
import { runWarpProbe } from "./warpProbe";
import { VisionProbe } from "./VisionProbe";
import { RenderProbe } from "./RenderProbe";
import { ScrollView, StyleSheet, Text } from "react-native";
import { androidCamera, hasNativeCamera } from "../app/androidCamera";
import { iosPhotoLibrary } from "../app/iosPhotoLibrary";
import { PreviewApp } from "../app/PreviewApp";

function pickPhoto() {
  return iosPhotoLibrary().pickPhoto();
}

export default function App() {
  const useEngineHarness =
    process.env.EXPO_PUBLIC_HEITUZ_ENGINE_HARNESS === "1" ||
    process.env.EXPO_PUBLIC_HEITUZ_RENDER_PROBE === "1" ||
    process.env.EXPO_PUBLIC_HEITUZ_PREVIEW === "0";
  if (useEngineHarness) return <EngineHarness />;
  const takePhoto = hasNativeCamera() ? () => androidCamera().takePhoto() : undefined;
  return <PreviewApp pickPhoto={pickPhoto} takePhoto={takePhoto} saveToAlbum={(path) => iosPhotoLibrary().savePhoto(path)}
    sharePhoto={(path) => iosPhotoLibrary().sharePhoto(path)} />;
}

// Skia 2.14 has no `Skia.gpu.isAvailable`; a GPU-backed offscreen surface with a backend texture is the closest probe.
// A surface call that throws counts as unavailable (false) instead of crashing the probe.
function probeGpu() {
  const result = { gpuSurface: false, backendTexture: false, cpuSurface: false };
  try {
    const surface = Skia.Surface.MakeOffscreen(64, 64);
    result.gpuSurface = surface !== null;
    result.backendTexture = surface?.getNativeTextureUnstable() != null;
  } catch {
    // keeps whatever was already true: the surface built, only the texture lookup threw
  }
  try {
    result.cpuSurface = Skia.Surface.Make(64, 64) !== null;
  } catch {
    // no CPU surface
  }
  return result;
}

const effect = Skia.RuntimeEffect.Make(`
uniform float2 size;
half4 main(float2 p) {
  float2 uv = p / size;
  return half4(uv.x, uv.y, 1.0 - uv.x, 1.0);
}`);

function EngineHarness() {
  const [warp, setWarp] = useState("Rust 변형 계산 중");
  useEffect(() => {
    let active = true;
    runWarpProbe().then(result => {
      console.log("[engine-harness] B1", JSON.stringify(result));
      if (active) setWarp(`Rust 변형 골든 일치\n${result.bytes.toLocaleString()}바이트 · 같은 버퍼 3회\n${result.timesMs.map(t => t.toFixed(1)).join(" / ")} ms`);
    }).catch(error => {
      console.error("[engine-harness] B1", String(error));
      if (active) setWarp(String(error));
    });
    return () => { active = false; };
  }, []);
  const probe = useMemo(probeGpu, []);
  const line = `gpuSurface=${probe.gpuSurface} backendTexture=${probe.backendTexture} cpuSurface=${probe.cpuSurface} sksl=${effect !== null}`;
  console.log(`[engine-harness] skia probe ${line}`);
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      {(__DEV__ || process.env.EXPO_PUBLIC_HEITUZ_RENDER_PROBE === "1") && <RenderProbe />}
      <Canvas style={styles.canvas}>
        <Fill color="#202030" />
        <Rect x={20} y={20} width={300} height={200}>
          {effect && <Shader source={effect} uniforms={{ size: vec(300, 200) }} />}
        </Rect>
        <Circle cx={170} cy={340} r={90} color="#ffb347" />
      </Canvas>
      <Text testID="probe" style={styles.text}>{`Skia probe\n${line.split(" ").join("\n")}`}</Text>
      <Text testID="warp" style={styles.text}>{warp}</Text>
      {__DEV__ && <VisionProbe />}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#202030" },
  content: { paddingTop: 70, paddingBottom: 60 },
  canvas: { width: 340, height: 460 },
  text: { color: "#ffffff", padding: 20, fontSize: 16 },
});
