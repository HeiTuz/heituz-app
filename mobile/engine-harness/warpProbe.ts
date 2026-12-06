import { sha256 } from "js-sha256";
import { NitroModules, type HybridObject } from "react-native-nitro-modules";
import recipe from "./warpProbeRecipe.json";

interface RetouchBridge extends HybridObject<{ ios: "c++"; android: "c++" }> {
  createBuffer(): ArrayBuffer;
  compose(recipe: string, output: ArrayBuffer): Promise<number>;
  sample(output: ArrayBuffer, index: number): number;
}

const goldenHash = "f65e91e7583e84b275b9a31a997df33067021df2378b9b7c26b51c78861d109d";

export async function runWarpProbe() {
  const bridge = NitroModules.createHybridObject<RetouchBridge>("RetouchBridge");
  const output = bridge.createBuffer();
  if (output.byteLength !== 256 * 512 * 2 * 4) throw new Error("출력 버퍼 크기 불일치");
  const view = new Float32Array(output);
  const json = JSON.stringify(recipe);
  const times: number[] = [];
  for (let run = 0; run < 3; run++) {
    // JS에서 쓴 값을 네이티브가 읽고, 같은 버퍼를 Rust가 덮어쓴다.
    view[0] = -21 - run;
    if (bridge.sample(output, 0) !== view[0]) throw new Error("네이티브 버퍼 읽기 불일치");
    const start = performance.now();
    const status = await bridge.compose(json, output);
    times.push(performance.now() - start);
    if (status !== 1) throw new Error("Rust 합성 반환값 " + status);
    if (sha256(new Uint8Array(output)) !== goldenHash) throw new Error("w1-legs-025 골든 해시 불일치");
  }
  if (await bridge.compose("{", output) !== -3) throw new Error("잘못된 레시피의 오류 코드 불일치");
  const neutral = JSON.stringify({ ...recipe, body: { ...recipe.body, legs: 0 } });
  if (await bridge.compose(neutral, output) !== 0) throw new Error("기본 레시피에 변형 맵이 반환됨");
  return { bytes: output.byteLength, sha256: goldenHash, timesMs: times };
}
