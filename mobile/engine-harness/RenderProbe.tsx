import { useEffect, useState } from "react";
import { Button, Image, Text, View } from "react-native";
import { Directory, File } from "expo-file-system";
import { inputFile, renderRoot } from "./renderFiles";
import { drawWarpCase, type WarpRenderCase } from "./warpRenderProbe";
import { drawColorCase, type ColorRenderCase } from "./colorRenderProbe";
import { drawAutoCase } from "./autoRenderProbe";
import { drawAnalysisCase, type AnalysisCase } from "./skinAnalysisProbe";
import { drawSkinCase, type SkinRenderCase } from "./skinRenderProbe";
import { drawSaveCase, type SaveRenderCase } from "./saveRenderProbe";
import { drawRecipeCase, type RecipeRenderCase } from "./recipeRenderProbe";
import { drawResolutionCase, type ResolutionCase } from "./resolutionProbe";

async function runProbeSamples<T extends { id: string }>(
  lane: string,
  label: string,
  draw: (sample: T, output: Directory) => void,
  onProgress: (status: string) => void,
  previewDir?: string,
): Promise<{ preview: string; count: number }> {
  const samples: T[] = JSON.parse(await inputFile(`${lane}-cases.json`).text());
  if (!samples.length) throw new Error(`준비된 ${label} 사례가 없습니다`);
  const output = new Directory(renderRoot, `${lane}-results`);
  output.create({ idempotent: true });
  for (const [i, sample] of samples.entries()) {
    onProgress(`${label} 비교 ${i + 1} / ${samples.length}`);
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await draw(sample, output);
  }
  const dir = previewDir ? new Directory(output, previewDir) : output;
  return {
    preview: new File(dir, samples[0].id + (lane === "save" ? ".save.png" : ".render.png")).uri,
    count: samples.length,
  };
}

export function RenderProbe() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [preview, setPreview] = useState("");
  useEffect(() => {
    // 반복 측정에서는 앱을 열기 전에 준비한 실행 요청을 한 번만 소비한다.
    const request = inputFile("run-on-launch.json");
    if (request.exists) {
      const lane: string = JSON.parse(request.textSync());
      request.delete();
      if (lane === "warp") void run<WarpRenderCase>("warp", "변형", drawWarpCase, "sksl");
      if (lane === "color") void run<ColorRenderCase>("color", "색감", drawColorCase);
      if (lane === "auto") void run("auto", "자동 색감", drawAutoCase);
      if (lane === "analysis") void run<AnalysisCase>("analysis", "피부 분석", drawAnalysisCase);
      if (lane === "skin") void run<SkinRenderCase>("skin", "피부 보정", drawSkinCase);
      if (lane === "save") void run<SaveRenderCase>("save", "저장", drawSaveCase);
      if (lane === "recipe") void run<RecipeRenderCase>("recipe", "레시피", drawRecipeCase, "app");
      if (lane === "resolution") void run<ResolutionCase>("resolution", "해상도", drawResolutionCase);
    }
  }, []);
  async function run<T extends { id: string }>(
    lane: string, label: string, draw: (sample: T, output: Directory) => void, previewDir?: string,
  ) {
    setBusy(true);
    setPreview("");
    try {
      const result = await runProbeSamples(lane, label, draw, setStatus, previewDir);
      setPreview(result.preview);
      setStatus(`${label} 렌더 완료 · ${result.count}장`);
    } catch (error) {
      setStatus(String(error));
      console.log(`[${lane}-render-failed]`, String(error));
    } finally {
      setBusy(false);
    }
  }
  return <View>
    <Button title="변형 렌더 비교" disabled={busy} onPress={() => run<WarpRenderCase>("warp", "변형", drawWarpCase, "sksl")} />
    <Button title="색감과 룩 비교" disabled={busy} onPress={() => run<ColorRenderCase>("color", "색감", drawColorCase)} />
    <Button title="자동 색감 비교" disabled={busy} onPress={() => run("auto", "자동 색감", drawAutoCase)} />
    <Button title="피부 분석 비교" disabled={busy} onPress={() => run<AnalysisCase>("analysis", "피부 분석", drawAnalysisCase)} />
    <Button title="피부 보정 비교" disabled={busy} onPress={() => run<SkinRenderCase>("skin", "피부 보정", drawSkinCase)} />
    <Button title="저장 파일 비교" disabled={busy} onPress={() => run<SaveRenderCase>("save", "저장", drawSaveCase)} />
    <Button title="레시피 사다리 비교" disabled={busy} onPress={() => run<RecipeRenderCase>("recipe", "레시피", drawRecipeCase, "app")} />
    <Button title="해상도 한계" disabled={busy} onPress={() => run<ResolutionCase>("resolution", "해상도", drawResolutionCase)} />
    <Text style={{ color: "white", textAlign: "center" }}>{status}</Text>
    {preview && <Image source={{ uri: preview }} resizeMode="contain" style={{ width: "100%", height: 200 }} />}
  </View>;
}
