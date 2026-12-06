// 생성 파일: scripts/mobile-looks/bake-looks.mjs. 직접 고치지 않는다.
// sha256은 해당 룩 표의 RGB8 바이트(레이어 = B, 행 = G, 열 = R)의 해시이고, 레시피 look.sha256에 그대로 들어간다.
export type LookId = "clear" | "peach" | "cream" | "dew" | "film" | "matte" | "cool" | "golden" | "cinema" | "mono";

export const LOOK_SHA256: Readonly<Record<LookId, string>> = {
  clear: "973c29561c4fe9990f91222a002714d31f21052ac26e6d0b44bcaad68098839e",
  peach: "f29afc321a7c497c8125bb895d11ec12e65b8d0c8a8f785b7e2c90e833a7417d",
  cream: "148d03a36fbd523c9d4787d453fddcdf4375e21cceff55eb1ccf45c74dd08df4",
  dew: "b1ed0fdbc6b51dfddf430b574e23cb1ef40c83995c63346ac364b95d19d91652",
  film: "134204cdc9196f89b97cec885459dc5c82dbdcdc23f70b5ecbf820acc5385517",
  matte: "24e6cabcc87579a8d71539fcf9dd8dd9830b8269c2bb1a00119acfb1795ab5c9",
  cool: "5b311731b5adbb8917c520103eee470ab950d75e72b9e2a1698f36a450cd9706",
  golden: "6fa64bed19418f2e33006b15cb8b616958321d126ac2e08a90a6825750d6c6f2",
  cinema: "ee69f54861316f4c9b2bf2bd40d57fba54de98daea103e6f039954bb740718f7",
  mono: "1b3ea0058617eda3026a2bd9012e7f30e426e90d75fa5d7640700b62c0f40bd6",
};

/** 룩 하나의 base64 표를 처음 부를 때만 모듈을 읽는다(앱은 룩을 쓰기 전에는 데이터를 올리지 않는다). */
export const LOOK_DATA_LOADERS: Readonly<Record<LookId, () => Promise<string>>> = {
  clear: () => import("./clear").then((module) => module.default),
  peach: () => import("./peach").then((module) => module.default),
  cream: () => import("./cream").then((module) => module.default),
  dew: () => import("./dew").then((module) => module.default),
  film: () => import("./film").then((module) => module.default),
  matte: () => import("./matte").then((module) => module.default),
  cool: () => import("./cool").then((module) => module.default),
  golden: () => import("./golden").then((module) => module.default),
  cinema: () => import("./cinema").then((module) => module.default),
  mono: () => import("./mono").then((module) => module.default),
};
