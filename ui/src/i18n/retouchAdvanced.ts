const labels = {
  ko: { grade: "색감 심화", filter: "필터", locals: "부분 조정", none: "없음", load: "LUT 불러오기", strength: "필터 강도", unavailable: "미설치", notice: "64³ .cube 파일을 불러와 사용하세요. 기본 필터는 아직 포함되지 않았어요.", failed: "64³ RGB LUT 파일을 읽을 수 없어요." },
  en: { grade: "Advanced color", filter: "Filters", locals: "Local adjustments", none: "None", load: "Import LUT", strength: "Filter intensity", unavailable: "Not installed", notice: "Import a 64³ .cube file. Default filters are not included yet.", failed: "Cannot read this 64³ RGB LUT file." },
  "zh-Hans": { grade: "高级色彩", filter: "滤镜", locals: "局部调整", none: "无", load: "导入 LUT", strength: "滤镜强度", unavailable: "未安装", notice: "导入 64³ .cube 文件。默认滤镜尚未包含。", failed: "无法读取此 64³ RGB LUT 文件。" },
  "zh-Hant": { grade: "進階色彩", filter: "濾鏡", locals: "局部調整", none: "無", load: "匯入 LUT", strength: "濾鏡強度", unavailable: "未安裝", notice: "匯入 64³ .cube 檔案。尚未包含預設濾鏡。", failed: "無法讀取此 64³ RGB LUT 檔案。" },
};
export const advancedLabels = (locale: keyof typeof labels) => labels[locale];
