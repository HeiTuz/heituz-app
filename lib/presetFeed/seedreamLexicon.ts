/**
 * Original-language words of a layered MPW prompt, in the English the Seedream ModelArk row wants
 * (resources/mpw/.../image/engine-levers.md section 3 and 4: the lexicon rows and the `fixed-lines.md` sentence-word table).
 * A word that is not listed is taken out of the sentence; it is never translated afresh.
 */

/** Look, film and makeup names: the Seedream row keeps these in their own language. */
export const SEEDREAM_KEEP_TOKENS: readonly string[] = [
  "필카 감성", "드림코어 화보", "물광 피부", "애교살", "딸기우유 블러셔", "그라데이션 립", "점막 아이라인", "柔焦", "꾸안꾸 청순",
];

export const SEEDREAM_ENGLISH: Readonly<Record<string, string>> = {
  // photographic terms (fixed-lines.md, words inside sentences)
  "高光": "highlights", "暗部": "shadows", "最暗部": "darkest parts", "过曝": "overexposed", "白飛び": "blown to white",
  "死黑": "crushed blacks", "白平衡": "white balance", "数码噪点": "digital noise", "噪点": "digital noise",
  "디지털 노이즈": "digital noise", "デジタルノイズ": "digital noise", "胶片颗粒": "film grain", "颗粒": "grain",
  "虚化": "background blur", "背景のボケ": "background blur", "大景深": "deep focus", "浅景深": "shallow depth of field",
  "广角": "wide-angle", "广角镜头": "wide-angle", "长焦": "telephoto", "标准至中长焦": "standard-to-moderate telephoto",
  "自然透视": "natural perspective", "暗角": "vignette", "柔光": "soft light", "逆光": "backlight", "直闪": "direct flash",
  "钨丝灯": "tungsten light", "보케": "bokeh", "별빛 보케": "star-like bokeh", "캐치라이트": "catchlight",
  "하이라이트 날림": "highlights blown out", "하이라이트": "highlights", "선예도": "sharpness", "공기감": "airy atmosphere",
  "은은한 광택": "subtle soft sheen", "윤기": "healthy shine", "透明感": "translucent clarity",
  // body proportion words
  "7.5등신": "7.5-head", "등신": "head", "小头": "small head", "작은 머리": "small head", "直角肩": "level shoulders",
  "직각어깨": "level shoulders", "直角肩膀": "level shoulders", "天鹅颈": "long neck", "긴 목": "long neck", "목선": "neckline",
  // face and skin (only reached when a sentence survived the identity cleaning)
  "小脸": "small face", "오똑한 콧대": "defined nose bridge", "턱선": "jawline", "맑고 흰 피부": "clear, fair skin",
  "얼굴형": "face shape", "이목구비": "facial features", "맨얼굴": "bare face", "쌩얼": "bare face", "촉촉피부": "dewy skin",
  // hair and makeup
  "가르마": "part", "가운데 가르마": "center part", "앞머리": "fringe", "앞머리 없음": "no fringe", "잔머리": "fine flyaway strands",
  "긴 생머리": "long straight hair", "긴 머리": "long hair", "흑발 롱헤어": "very long straight black hair",
  "버터옐로 생머리": "long straight butter-yellow hair", "꽃 머리장식": "flower headpiece", "단발머리": "bob",
  "글로시 립": "glossy lip", "립틴트": "lip tint", "립밤": "lip balm", "자연 립": "natural lip", "素爪": "bare natural nails",
  "세미매트 베이스": "semi-matte base", "내추럴 베이스": "natural base", "로즈 블러셔": "rose blush",
  "뮤티드 로즈 블러셔": "muted rose blush", "어두운 네일": "dark nails", "자연 눈썹": "natural brows",
  // expression and pose
  "무표정": "blank expression", "정면 응시": "straight look into the lens", "눈웃음": "crescent-eyed smile",
  "입꼬리 미소": "closed-lip smile", "찐웃음": "real laugh", "뒤돌아보기": "looking back", "턱 괴기": "cheek propped on hand",
  "바닥 앉기": "sitting on the floor", "식탁에 앉기": "sitting at the table", "카메라 응시": "looking into the camera",
  // clothes
  "블랙 니트": "black knit", "블랙 민소매": "black sleeveless", "파스텔 도트 원피스": "pastel dotted dress",
  "노란 스트랩": "yellow strap", "오프숄더 니트": "off-shoulder knit", "골지 니트": "ribbed knit", "청바지": "jeans",
  "치마": "skirt", "카디건": "cardigan", "カーディガン": "cardigan", "ノースリーブ": "sleeveless top", "한복": "hanbok",
  "웨딩드레스": "wedding dress", "선글라스": "sunglasses", "墨镜": "sunglasses", "棒球帽": "baseball cap",
  // props and places
  "나비 날개": "butterfly wings", "분홍 방": "pink room", "분홍 서랍장": "pink chest of drawers", "마네킹": "dress form",
  "노란 카트": "yellow cart", "파스텔 풍선": "pastel balloons", "분홍 탱크": "pink tank", "민트 바닥 소품": "mint floor props",
  "손끝 별빛": "star-shaped light at her fingertips", "무글자": "no lettering", "냉장고": "fridge", "양문형 냉장고": "double-door fridge",
  "냉장고 안": "inside the fridge", "냉장고 불빛": "fridge light", "주방": "kitchen", "유리병 음료": "glass bottled drink",
  "폰 카메라": "", "밤 냉장고 스냅": "night fridge snapshot", "대리석 식탁": "marble table", "식탁": "table",
  "빈 와인잔": "empty wine glass", "물잔": "water glass", "접힌 냅킨": "folded napkin", "가죽 체어백": "leather chair back",
  "천장 램프": "ceiling lamp", "西餐厅": "Western restaurant", "창가": "window side", "창 역광": "window backlight",
  "창광": "window light", "정면 광": "frontal light", "눈높이": "eye level", "눈높이 촬영": "eye-level shot",
  "무릎 위 프레임": "above-the-knee frame", "필름 그레인": "film grain", "저대비 필름": "low-contrast film", "실사": "photographic",
  "실사 촬영": "real photograph", "极致写实": "ultra-realistic", "超写实": "ultra-realistic", "극사실": "ultra-realistic",
  "真人实拍": "real photograph", "实拍": "real photograph", "実写": "real photograph", "雨の夜": "rainy night",
  "눈밭": "snowfield", "바다": "sea", "고궁": "old palace", "꽃가지": "flower branch", "물병": "water bottle", "요가 매트": "yoga mat",
};
