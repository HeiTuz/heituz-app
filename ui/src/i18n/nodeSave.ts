import type { Locale } from "./locale";

export const nodeDownloadFailure = {
  ko: "이미지를 내려받지 못했습니다. 다시 시도해 주세요.",
  en: "Couldn't download the image. Please try again.",
  "zh-Hans": "无法下载图片，请重试。",
  "zh-Hant": "無法下載圖片，請重試。",
} satisfies Record<Locale, string>;
