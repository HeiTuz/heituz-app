import type { Locale } from "./index";

const labels = {
  ko: {
    master: "마스터 슬라이더", title: "인물 보정", pending: "준비 중", ready: "조절 가능",
   
    targets: "보정 대상", individual: "개별", allSkin: "모든 피부", skinTexture: "피부 질감", sharpness: "선명도",
    groups: ["피부 결점 제거", "피부 보정", "얼굴 보정", "표정", "치아 보정", "눈 보정", "메이크업", "헤어", "손 보정", "체형 보정", "발"],
    details: [
      "얼굴 잡티·여드름·점, 기름기, 다크서클·눈밑 지방, 주름, 바디 잡티·목 주름·튼살",
      "닷지 앤 번, 매끄러운 질감·주파수 분리, 얼굴 볼륨감, 피부 광택·질감, 피부톤",
      "얼굴 방향, 얼굴형·얼굴 비율·눈썹·눈·코·입, 좌우 대칭",
      "잇몸 노출, 입꼬리, 미소 생성", "치아 가장자리, 뷰티파이·미백·치열·복원",
      "눈 밝기·홍채·흰자·반사광, 안경 반사광, 쌍꺼풀, 캐치라이트",
      "스타일·눈썹·아이섀도·속눈썹·아이라이너·컬러렌즈·애교살·블러셔·립스틱·컨투어·주근깨",
      "헤어 채우기·뿌리/옆 볼륨·헤어라인, 잔머리, 부드러운 머릿결·윤기, 새치·색상·염색",
      "닷지 앤 번 평면화, 손 혈관, 손 보정",
      "AI 몸매, 머리 크기·체형·키높이, 상체·목·어깨·팔·가슴·허리·골반, 다리 두께·길이",
      "발의 정맥",
    ],
  },
  en: {
    master: "Master slider", title: "Portrait retouching", pending: "Coming soon", ready: "Available",
   
    targets: "Retouch target", individual: "Individual", allSkin: "All skin", skinTexture: "Skin texture", sharpness: "Sharpness",
    groups: ["Skin blemish removal", "Skin retouching", "Facial reshape", "Expression", "Teeth retouching", "Eye retouching", "Makeup", "Hair", "Hand retouching", "Body reshape", "Feet"],
    details: ["Facial and body blemishes, shine, dark circles, wrinkles and stretch marks", "Dodge and burn, texture, frequency separation, volume and skin tone", "Face direction, shape, proportions, brows, eyes, nose, mouth and symmetry", "Gum exposure, mouth corners and smile", "Edges, beautification, whitening, alignment and restoration", "Iris, whites, reflections, glasses, eyelids and catchlights", "Style, brows, eyeshadow, lashes, liner, lenses, blush, lipstick, contour and freckles", "Hair fill, volume, hairline, flyaways, smoothness, shine and color", "Dodge and burn, hand veins and retouching", "AI reshape, head size, height, torso, neck, shoulders, arms, chest, waist, hips and legs", "Foot veins"],
  },
  "zh-Hans": {
    master: "主滑块", title: "人像修饰", pending: "开发中", ready: "可调整",
    targets: "修饰对象", individual: "单独", allSkin: "全部皮肤", skinTexture: "皮肤质感", sharpness: "锐度",
    groups: ["皮肤瑕疵去除", "皮肤修饰", "面部调整", "表情", "牙齿修饰", "眼睛修饰", "妆容", "头发", "手部修饰", "身体调整", "脚部"],
    details: ["面部及身体瑕疵、油光、黑眼圈、皱纹及妊娠纹", "双曲线、质感、频率分离、面部立体感及肤色", "面部方向、脸型、比例、眉眼鼻嘴及对称", "露龈、嘴角及微笑", "边缘、美化、美白、排列及修复", "虹膜、眼白、反光、眼镜、双眼皮及眼神光", "风格、眉毛、眼影、睫毛、眼线、美瞳、腮红、唇膏及轮廓", "补发、蓬松、发际线、碎发、柔顺、光泽及发色", "双曲线、手部血管及修饰", "AI塑形、头部、身高、躯干、颈肩、手臂、胸腰臀及腿部", "脚部血管"],
  },
  "zh-Hant": {
    master: "主滑桿", title: "人像修飾", pending: "開發中", ready: "可調整",
    targets: "修飾對象", individual: "個別", allSkin: "全部皮膚", skinTexture: "皮膚質感", sharpness: "銳利度",
    groups: ["皮膚瑕疵去除", "皮膚修飾", "面部調整", "表情", "牙齒修飾", "眼睛修飾", "妝容", "頭髮", "手部修飾", "身體調整", "腳部"],
    details: ["面部及身體瑕疵、油光、黑眼圈、皺紋及妊娠紋", "雙曲線、質感、頻率分離、面部立體感及膚色", "面部方向、臉型、比例、眉眼鼻嘴及對稱", "露齦、嘴角及微笑", "邊緣、美化、美白、排列及修復", "虹膜、眼白、反光、眼鏡、雙眼皮及眼神光", "風格、眉毛、眼影、睫毛、眼線、美瞳、腮紅、唇膏及輪廓", "補髮、蓬鬆、髮際線、碎髮、柔順、光澤及髮色", "雙曲線、手部血管及修飾", "AI塑形、頭部、身高、軀幹、頸肩、手臂、胸腰臀及腿部", "腳部血管"],
  },
} as const;

export const portraitPanelLabels = (locale: Locale) => labels[locale];
