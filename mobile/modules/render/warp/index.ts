/**
 * mobile/modules/render/warp — M1 V2 변형 렌더(plan 8.2 V2, 제품 기본 채택판).
 * 같은 실제 W 맵으로 SkSL(f32 비트 수송 3평면 + 수동 밉 트라이리니어)과
 * 메시(Skia Vertices, 비교 진입점)를 그린다.
 *
 * 호출 예시(하니스 진입점에서):
 *
 *   import { renderWarpWithSksl, renderWarpWithMesh } from "../../modules/render/warp";
 *   const sksl = renderWarpWithSksl({ map, source, outputWidth, outputHeight });
 *   const mesh = renderWarpWithMesh({ map, source, outputWidth, outputHeight });
 *   // pixels는 RGBA_8888 Unpremul 행 우선, error는 실패 이유.
 */
export * from "./sourceUv";
export * from "./mesh";
export * from "./mipDepth";
export * from "./sksl";
export * from "./mapEncode";
export * from "./mapImage";
export * from "./sourceMips";
export * from "./renderWarp";
export * from "./verifyWarp";
