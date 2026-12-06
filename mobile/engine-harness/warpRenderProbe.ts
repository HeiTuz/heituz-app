import { Directory, File } from "expo-file-system";
import { sha256 } from "js-sha256";
import { renderWarpWithMesh, renderWarpWithSksl } from "../modules/render/warp/renderWarp";
import { inputFile, readImage, writePixels } from "./renderFiles";

export interface WarpRenderCase {
  id: string;
  imagePath: string;
  mapPath: string;
  mapSha256: string;
  heightScale: number;
}

export function drawWarpCase(sample: WarpRenderCase, output: Directory) {
  if (!/^[a-zA-Z0-9_-]+$/.test(sample.id)) throw new Error("잘못된 사례 이름");
  const bytes = inputFile(sample.mapPath).bytesSync();
  if (bytes.length !== 256 * 512 * 8 || sha256(bytes) !== sample.mapSha256) {
    throw new Error(`변형 맵 불일치 (${sample.id})`);
  }
  const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const source = readImage(sample.imagePath);
  try {
    const width = source.width();
    const height = Math.round(source.height() * sample.heightScale);
    const map = { width: 256, height: 512, data, heightScale: sample.heightScale };
    const input = { source, map, outputWidth: width, outputHeight: height };
    for (const name of ["sksl", "mesh"] as const) {
      const started = performance.now();
      const result = name === "sksl" ? renderWarpWithSksl(input) : renderWarpWithMesh(input);
      if (!result.pixels) throw new Error(`${sample.id} (${name}) ${result.error}`);
      const elapsed = performance.now() - started;
      const methodDir = new Directory(output, name);
      methodDir.create({ idempotent: true });
      writePixels(new File(methodDir, `${sample.id}.render.png`), result.pixels, width, height);
      console.log("[warp-render]", JSON.stringify({ id: sample.id, name, width, height, elapsed }));
    }
  } finally {
    source.dispose();
  }
}
