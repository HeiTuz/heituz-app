// ED-2 fourSlider 웹 기준 드라이버다. 렌더 골든 드라이버를 재노출하고, 기존 후보와 같은 캔버스
// 축소 입력 위에서 제품 모듈(mobile/modules/render/color)의 fourSlider 후보를 재는 호출을 더한다.
// 여기서 렌더 엔진은 바꾸지 않는다.
export * from "./renderDriver.mjs";

import { autoDownscale } from "./renderDriver.mjs";

import { autoColor } from "../../mobile/modules/render/color/autoColor.ts";
import { colorParamsForSliders } from "../../mobile/modules/render/color/colorParams.ts";

/** The ED-2 four-slider candidate: product-module values on the long-edge-512 canvas downscale (ED-2). */
export async function fourSliderValues({ longSide }) {
  const { data, w, h } = await autoDownscale({ longSide });
  const result = autoColor({ rgba: data, width: w, height: h }, "fourSlider");
  return {
    sliders: result.sliders,
    color: result.color,
    diag: result.diag,
    size: [w, h],
    slidersRecipe: colorParamsForSliders(result.sliders),
  };
}
