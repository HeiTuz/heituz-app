const labels = {
  ko: { tab: "인물보정", group: "인물보정", ratio: "비율", expression: "표정", parts: "얼굴 세부 항목", photoLeft: "사진 왼쪽", photoRight: "사진 오른쪽" },
  en: { tab: "Portrait", group: "Portrait", ratio: "Ratio", expression: "Expression", parts: "Face areas", photoLeft: "photo left", photoRight: "photo right" },
  "zh-Hans": { tab: "人像修饰", group: "人像修饰", ratio: "比例", expression: "表情", parts: "面部项目", photoLeft: "照片左侧", photoRight: "照片右侧" },
  "zh-Hant": { tab: "人像修飾", group: "人像修飾", ratio: "比例", expression: "表情", parts: "面部項目", photoLeft: "照片左側", photoRight: "照片右側" },
};
export const portraitLabels = (locale: keyof typeof labels) => labels[locale];

