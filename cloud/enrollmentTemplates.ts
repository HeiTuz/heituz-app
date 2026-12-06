import { hashCanonical, sha256Base64 } from '../lib/engine/hash.js';
import {
  BODY_SHEET_TEMPLATE_ID,
  BODY_SHEET_TEMPLATE_VERSION,
  bodySheetOptionsSchema,
  ENROLLMENT_BODY_SHEET_SIZE,
  ENROLLMENT_MAX_REFERENCE_IMAGES,
  ENROLLMENT_SHEET_ACCEPTED_SIZES,
  ENROLLMENT_SHEET_SIZE,
  FACE_SHEET_TEMPLATE_ID,
  FACE_SHEET_TEMPLATE_VERSION,
  faceSheetOptionsSchema,
  STYLE_WITH_SHEET_TEMPLATE_ID,
  STYLE_WITH_SHEET_TEMPLATE_VERSION,
  TEMPLATE_ID_BY_KIND,
  TEMPLATE_VERSION_BY_KIND,
  type BodySheetOptions,
  enrollmentBodySex,
  type EnrollmentBodySex,
  type EnrollmentBeauty,
  type EnrollmentBodyType,
  type EnrollmentImageRef,
  type EnrollmentMakeup,
  type EnrollmentSheetKind,
  type EnrollmentTemplateId,
  type EnrollmentTemplateKind,
  type FaceSheetOptions,
} from '../shared/cloud/enrollment.js';
import { CloudError } from './errors.js';

const MAX_KIE_PROMPT_CHARS = 5_000;
const MIN_KIE_PROMPT_CHARS = 5;
const SHEET_TEST_OUTFIT = 'a plain fitted white spaghetti-strap cropped camisole showing a bare waist and midriff, plain fitted white low-rise shorts, and plain white low-top sneakers with no logos (pure white matte stretch fabric, 哑光 무광, no off-white or gray shift)';

// 문장 정본: ~/results/heituz-body-prompts/body-v3.mjs (E1, 시험 생성 확인본, 다듬지 않는다)
const BODY_TYPE_SENTENCES: Readonly<Record<EnrollmentBodyType, string>> = {
  f_skinny: 'A skinny, shredded build with extremely low body fat and no muscle bulk: narrow shoulders with sharply visible collarbones, a small flat chest, and a narrow, flat bare stomach with clearly visible abdominal lines, a distinct vertical centre line and the lower ribs showing under the skin; narrow straight hips; thin arms with clearly visible lines between the shoulder, biceps and triceps and a visible forearm tendon; thin legs with a visible line down the front of each thigh and a clearly outlined calf muscle. Thin skin lies tight over small, lean muscles everywhere, so every muscle shows as a line rather than as volume; skinny and wiry, with no softness.',
  f_slim: 'A slender build: slim shoulders, a modest bust, a narrow waist with a gentle inward curve, slim hips about as wide as the shoulders, and slender arms and legs.',
  f_average: 'An average, ordinary build with a little softness: shoulders and hips of similar width, a medium bust, a soft, mostly flat stomach, a waist slightly narrower than the hips, and upper arms and thighs of ordinary fullness with a thin layer of softness, clearly fuller than a slim build and clearly lighter than a chubby one.',
  f_athletic: 'A lean, toned athletic build: straight shoulders with a visible rounded shoulder cap, toned upper arms bare to the shoulder, a medium bust, a flat, firm bare stomach with a faint centre line, a straight waist only slightly narrower than the shoulders and hips so the side outline runs mostly straight, and lightly muscled legs; strong rather than bulky.',
  f_glamour: 'A bombshell hourglass figure on a slim, lean frame: slim, straight shoulders; a very large, full, round bust that clearly fills and stretches the front of the camisole, its outline standing out beyond the ribcage on both sides; a very small waist deeply indented on both sides, about two-thirds of the hip width; from the waist the side outline flares strongly outward into large, round hips that extend clearly past the shoulder line on both sides, filling the shorts at the hips before narrowing down slim thighs. The stomach stays flat and the upper arms and legs stay slim, so the curves read as shape rather than weight.',
  f_pear: 'A pear-shaped build: a slim upper body with narrow shoulders, a small flat bust and a narrow waist; below the waist the outline curves outward into full, round hips that extend past the shoulder line on both sides, and thick, full upper thighs that touch from the top to mid-thigh and fill the shorts; the legs taper to slim calves. The stomach stays flat and the arms stay slim; the lower body is clearly fuller than the upper body.',
  f_chubby: 'A soft, chubby build: rounded shoulders, a full bust, a soft waist only slightly narrower than the hips, soft rolls at the sides of the waist above the shorts, wide soft hips, and full, soft upper arms and thighs; a soft build with weight above average.',
  f_plus: 'A plus-size, full-figured build: rounded, soft shoulders, a full bust, a waist about as wide as the hips, so the sides of the torso run straight down or bulge slightly outward; the stomach rounds over the waistband in a visible fold at the front; wide, heavy hips and thighs and full, heavy upper arms; a full, heavy body carried naturally and evenly.',
  m_skinny: 'A naturally thin, light frame: narrow shoulders, a flat narrow chest, a straight narrow waist, narrow hips, thin arms with little muscle, and thin thighs and calves; thin, with visible collarbones.',
  m_slim: 'A slim, lean build: straight slim shoulders, a flat lean chest, a narrow waist, slim hips, and slim arms and legs with light, natural muscle tone.',
  m_average: 'An average build: medium shoulders a little wider than the hips, a flat chest with ordinary muscle, a flat stomach and a straight waist, and arms and legs of ordinary thickness, neither lean nor heavy.',
  m_athletic: 'A fit athletic build of ordinary proportions: broad shoulders with a rounded outline at the top of the arms; a chest with a clear pectoral outline; moderately muscular upper arms with a clear outline and defined forearms; a flat stomach with light abdominal definition, a waist clearly narrower than the chest, slim hips, and firm thighs; visibly muscled but moderate rather than bulky.',
  m_muscular: 'A muscular V-shaped build: very broad shoulders with a rounded outline at the top of the arms, about one and a half times the waist width, a thick, full chest, large upper arms with a clear outline, the torso tapering in a clear V from the armpits to a narrow, flat waist when seen from the front, slim hips, and strong thighs that fill the shorts.',
  m_sturdy: 'A big, sturdy, powerfully built frame: a thick, wide neck, very broad, thick shoulders, a deep, thick barrel chest, a broad, thick, straight-sided torso with no taper and a firm, flat stomach with no belly, thick forearms and heavy upper arms, and thick, strong thighs and calves; heavy-boned and solid like a rugby forward, clearly bigger than an average build, with dense bulk rather than sharp muscle definition and without soft fat.',
  m_chubby: 'A soft, chubby build: rounded shoulders, a soft chest, torso sides running straight from chest to hips with no taper, a soft, rounded belly, wide hips, and full, soft arms and thighs; a soft build with weight above average.',
  m_heavy: 'A heavy, full build: broad, heavy shoulders, a soft, full chest, a waist wider than the chest with the torso sides bulging outward above the waistband, the belly hanging over the waistband in front, wide hips, and thick, heavy arms and legs; a full, heavy body carried naturally and evenly.',
};
const BODY_OUTFITS: Readonly<Record<EnrollmentBodySex, string>> = {
  f: 'OUTFIT: Pure white matte stretch fabric (no off-white or gray shift): a plain fitted white spaghetti-strap cropped camisole showing a bare waist and midriff, plain fitted white low-rise shorts and plain white low-top sneakers, identical in both views, with no logos.',
  m: 'OUTFIT: Bare-chested, wearing only pure white matte stretch plain fitted white mid-thigh shorts (no off-white or gray shift) and plain white low-top sneakers, identical in both views, with no logos.',
};
// 시트 조명은 다듬기·메이크업·체형과 상관없이 하나다. 얼굴은 그림자를 거의 없애고, 몸은 근육 선·배 주름이 읽히도록 낮은 대비의 음영만 남긴다.
const SHEET_LIGHT = 'LIGHT: Flat, even, soft frontal studio key light with broad fill (柔和漫射光); virtually shadowless on the face with natural catchlights, soft やわらかい影 body shading (高光·暗部 balance) so collarbones, torso shape and muscle lines read clearly, neutral daylight 白平衡, true skin colour, crisp 선예도.';
const BODY_SHEET_LAYOUT = 'Create a 16:9 character sheet of one real person with two side-by-side straight-front views on a single continuous muted mid-gray studio background, without dividers, borders or gaps: on the left, a standing neck-down body view with no head, taking 40% of the width; on the right, a head-and-shoulders portrait taking the remaining 60%.';
const BODY_SHEET_IDENTITY = 'IDENTITY: The attached face sheet is the sole identity source. Keep 参考人物の顔・肤色・年龄 as-is (原貌、无美颜、不再额外修图); take no 服装・背景・姿势・光 from it. Copy the hair exactly from the sheet in both views (原发际线与额前发丝遮挡比例不变): how hair falls over or away from the forehead, whether locks cover the brow or leave it bare, parting side, length, colour, volume, texture and loose or gathered shape; never brush, part or tuck hair away from the face.';
const BODY_COMMON = 'Show this build at its described degree, neither toned down toward an average body nor exaggerated beyond it. The fitted top and shorts show the overall silhouette of the shoulders, waist, hips and legs. Match the neck width, skin tone and undertone of the portrait.';
const BODY_VIEW = 'BODY VIEW: The left view is cropped at the neck. It shows the body only, from the base of the neck down to both feet, and the head, hair above the shoulders and face are outside the frame; nothing above the middle of the neck is visible, not even the chin. The neck stump touches the top edge and the soles sit just above the bottom edge, so the body fills the full panel height. Face the camera squarely, never turned or angled: weight on both feet, feet about hip-width apart, level shoulders and hips, arms hanging relaxed at the sides with a small gap between each arm and the waist so the waist outline shows on both sides, never an A-pose or T-pose. Keep both arms, wrists, hands, fingers, legs and feet intact and visible.';
const BODY_PORTRAIT = 'PORTRAIT: A large head-and-shoulders portrait facing straight toward the camera, eyes looking into the lens, cropped just below the collarbones so the face fills most of the panel height, staying within the right 60% of the width. A neutral, relaxed expression; the face is in sharp focus.';
const BODY_PROPORTIONS = 'PROPORTIONS: Seen straight on with the camera at chest height and a natural 50mm perspective, so the body keeps its true proportions; the height and leg length come from the body described above, not from the lens. The figure stands on one ground line and fills the height of its panel.';
const BODY_FINAL = 'FINISH: Real studio photograph (실사) showing one person in two views only, face appearing only in the right portrait; authentic 피부결 and matte fabric weave; not an illustration, anime, 3D render or plastic CGI, with no on-screen text, labels, watermarks, logos or extra fingers.';

// 얼굴 시트의 전신 칸: 체형을 고르지 않았으면 성별을 가정하지 않는 평균 체형과 성별 조건부 의상 문장을 쓴다.
const FACE_SHEET_DEFAULT_BUILD = 'A balanced average build with natural shoulder-to-hip proportion, moderate torso width and proportional limbs.';
const FACE_SHEET_MALE_OUTFIT = 'plain fitted white mid-thigh shorts and plain white low-top sneakers, bare-chested, with no logos (pure white matte stretch fabric, 哑光 무광, no off-white or gray shift)';
const FACE_SHEET_DEFAULT_OUTFIT = 'plain fitted white shorts and plain white low-top sneakers, no logos, pure white matte stretch fabric (哑光 무광) with no off-white or gray shift (if male: bare-chested, mid-thigh shorts; if female: fitted white spaghetti-strap cropped camisole, bare midriff, low-rise shorts)';
const faceSheetBuild = (build?: EnrollmentBodyType): string => (build ? BODY_TYPE_SENTENCES[build] : FACE_SHEET_DEFAULT_BUILD);
const faceSheetOutfit = (build?: EnrollmentBodyType): string => {
  if (!build) return FACE_SHEET_DEFAULT_OUTFIT;
  return enrollmentBodySex(build) === 'm' ? FACE_SHEET_MALE_OUTFIT : SHEET_TEST_OUTFIT;
};

const TEMPLATE_INPUT_ALIAS: Readonly<Record<string, EnrollmentTemplateKind>> = {
  face_sheet: 'face_sheet',
  [FACE_SHEET_TEMPLATE_ID]: 'face_sheet',
  body_sheet: 'body_sheet',
  [BODY_SHEET_TEMPLATE_ID]: 'body_sheet',
  style_with_sheet: 'style_with_sheet',
  [STYLE_WITH_SHEET_TEMPLATE_ID]: 'style_with_sheet',
};

export interface BuiltEnrollmentTemplate {
  readonly kind: EnrollmentTemplateKind;
  readonly templateId: EnrollmentTemplateId;
  readonly templateVersion: string;
  readonly prompt: string;
  readonly size: string;
  readonly quality: 'low' | 'medium' | 'high';
  readonly format: 'png' | 'jpeg' | 'webp';
  readonly sheetTemplateVersion?: string;
}

export function resolveEnrollmentTemplateKind(idOrKind: string): EnrollmentTemplateKind {
  const resolved = TEMPLATE_INPUT_ALIAS[idOrKind];
  if (!resolved) throw new CloudError('CLOUD_TEMPLATE_UNKNOWN', 400);
  return resolved;
}

export function resolveEnrollmentTemplateVersion(kind: EnrollmentTemplateKind): string {
  return TEMPLATE_VERSION_BY_KIND[kind];
}

function assertPromptLength(prompt: string): string {
  const trimmed = prompt.trim();
  if (trimmed.length < MIN_KIE_PROMPT_CHARS || trimmed.length > MAX_KIE_PROMPT_CHARS) {
    throw new CloudError('CLOUD_TEMPLATE_PROMPT_INVALID', 400);
  }
  return trimmed;
}

function assertSheetReferenceCount(imageCount: number): void {
  if (!Number.isInteger(imageCount) || imageCount < 1 || imageCount > ENROLLMENT_MAX_REFERENCE_IMAGES) {
    throw new CloudError('CLOUD_TEMPLATE_IMAGE_COUNT_INVALID', 400);
  }
}

function assertSheetDimensions(size?: string, quality?: string, format?: string): void {
  if (size !== undefined && !(ENROLLMENT_SHEET_ACCEPTED_SIZES as readonly string[]).includes(size)) {
    throw new CloudError('CLOUD_TEMPLATE_OPTION_INVALID', 400);
  }
  if (quality !== undefined && quality !== 'high') throw new CloudError('CLOUD_TEMPLATE_OPTION_INVALID', 400);
  if (format !== undefined && format !== 'png') throw new CloudError('CLOUD_TEMPLATE_OPTION_INVALID', 400);
}

// 다듬기 정도(외모 미화) 원본 < 자연스럽게 < 예쁘게. 예쁘게는 자연스럽게가 하는 일을 모두 하고 더한다.
// 얼굴 모양(뼈대·윤곽·이목구비 크기)은 어느 단계·충실도에서도 바꾸지 않는다. 화장은 MAKEUP 줄, 머리는 HAIR 줄 한 곳에서만 다루고
// 두 축은 서로의 줄을 건드리지 않는다.
function faceBeautyBlock(beauty: EnrollmentBeauty, photoNoun: 'photo' | 'photos'): string {
  if (beauty === 'original') {
    return `RETOUCH: None (原图直出、无磨皮、无美颜). Raw unretouched ${photoNoun} reproduction: keep skin tone, 真实毛孔, surface grain, slight oil shine, passing blemishes, redness, under-eye shadows and fine lines untouched.`;
  }
  if (beauty === 'natural') {
    return 'RETOUCH: Natural clean-up (轻度自然修图、保留真实毛孔). Clear passing blemishes, T-zone shine, patchy redness and dark under-eye circles, evening rough patches within the same skin tone while keeping pores, freckles, moles, fine lines and structure intact.';
  }
  return 'RETOUCH: Polished beauty finish (精致清透修图、保留真实肤质). Clear blemishes, shine, redness and under-eye shadows; refine and brighten complexion with luminous 透明感 while keeping fine pores, soften fine lines, brighten sclera and neatly groom brows in shape.';
}

function faceMakeupBlock(makeup: EnrollmentMakeup, photoNoun: 'photo' | 'photos'): string {
  if (makeup === 'keep') {
    return `MAKEUP: Keep 参考人物の妆容 from the ${photoNoun} at 100% original colour, saturation and placement (原妆容色号、浓淡不变): exact lip shade, blush placement, eyeshadow, eyeliner, mascara and base; never fade or wash out, add none.`;
  }
  if (makeup === 'remove') {
    return `MAKEUP: Bare face (纯素颜、素肌感): remove lip colour, blush, eyeshadow, eyeliner, mascara, styled lashes and tinted base from the ${photoNoun}, revealing bare lips, lids and cheeks; brows keep their shape.`;
  }
  return `MAKEUP: Light natural makeup (清透日常淡妆): sheer lip tint (シアーリップ) near natural lip colour, soft cheek flush and thin breathable base keeping skin texture visible; any makeup in the ${photoNoun} stays.`;
}

function faceIdentitySource(imageCount: number): string {
  if (imageCount === 1) {
    return 'The attached photo is the sole identity source; project left and right 3/4 turns preserving true 3D geometry, moles and 자연스러운 비대칭.';
  }
  if (imageCount === 2) {
    return 'The attached photos show the same person as the sole identity source: Image 1 anchors front proportions; Image 2 adds side depth and 턱선.';
  }
  return 'The attached photos show the same person as the sole identity source: Image 1 anchors front, Image 2 informs left 3/4, Image 3 informs right 3/4.';
}

// 머리 보존은 이 한 줄뿐이다. 머리 모양 이름(앞머리·묶음 이름)은 부르지 않는다.
// 사진이 여럿이면 옆 사진에만 보이는 머리(묶은 뒷머리 등)도 출처에 들도록 사진 전체를 가리킨다.
function faceHairBlock(imageCount: number): string {
  const src = imageCount === 1 ? 'the photo' : 'the photos';
  return `HAIR: In all three portrait views, copy the hair from ${src} exactly (原发际线、额前发丝遮挡比例不变): forehead coverage, temple wisps, brow locks, cheek pieces, ear coverage, parting, volume, length, colour, 髪のツヤ·윤기 texture and back silhouette across front and 3/4 turns; never sweep, brush, part or tuck locks away from the face. Retouching and makeup never touch it.`;
}

const FACE_LOOK = 'LOOK: Closed lips, calm 눈빛 open eyes looking straight into the lens in front view, toward the left edge in the left-side angle view and toward the right edge in the right-side angle view. No glasses, hats, earrings or jewellery.';

export function buildFaceSheetPrompt(
  rawOptions: unknown,
  imageCount: number,
  spec?: { size?: string; quality?: string; format?: string },
): BuiltEnrollmentTemplate {
  const parsed = faceSheetOptionsSchema.safeParse(rawOptions);
  if (!parsed.success) throw new CloudError('CLOUD_TEMPLATE_OPTION_INVALID', 400);
  assertSheetReferenceCount(imageCount);
  assertSheetDimensions(spec?.size, spec?.quality, spec?.format);
  // 옛 retouch 값은 스키마가 대응표(LEGACY_RETOUCH_AXES)로 두 축으로 바꿔 둔다.
  const { beauty, makeup, fidelity = 'standard', build }: FaceSheetOptions = parsed.data;
  const photoNoun = imageCount === 1 ? 'photo' : 'photos';
  const strict = fidelity === 'strict';
  const turnAngle = strict ? '~25 degrees' : '~35 degrees';
  const anchor = imageCount === 1 ? 'the attached photo' : 'Image 1';
  const faceGeometryLock = 'Match nose bridge/tip, cheekbones, 턱선/chin, eye spacing, lid crease, brow arch, lip fullness and ear height in 3D.';
  const identityBlock = strict
    ? `IDENTITY LOCK: Keep 参考人物の顔・肤色・年龄 as-is (原貌、不改骨相五官、禁止瘦脸大眼垫鼻丰唇、保留痣与自然不对称); take no 服装・背景・姿势・光 from it. ${faceIdentitySource(imageCount)} Exact faithful likeness of ${anchor} on left front; derive middle 3/4 views strictly from it without slimming the jaw into a V-line, enlarging eyes, reshaping nose, plumping lips or de-aging. ${faceGeometryLock}`
    : `IDENTITY: Keep 参考人物の顔・肤色・年龄 as-is (原貌、不改骨相五官、保留痣与自然不对称); take no 服装・背景・姿势・光 from it. ${faceIdentitySource(imageCount)} Derive left front and middle 3/4 views from this person. ${faceGeometryLock}`;
  const prompt = assertPromptLength([
    `Create a horizontal three-column character sheet of one real person on a seamless neutral mid-gray studio backdrop (균일한 톤, no dividers or borders). LEFT COLUMN (50% width, full height vertical portrait): Large 정면 초상 head-and-neck anchor, level head, square shoulders, calm 표정이 담담하다 expression. MIDDLE COLUMN (25% width, full height, two equal stacked head-and-neck portraits): 좌우 반측면 — Top turned ${turnAngle} to image-left (nose toward image-left); Bottom turned ${turnAngle} to image-right (nose toward image-right), keeping 자연스러운 비대칭 without mirroring. RIGHT COLUMN (25% width, full height): Straight-front standing 목 아래 전신 neck-down body view with no head, mid-neck down to soles (head, chin, face and hair are outside the frame; neck stump touches top edge, soles sit just above bottom edge), relaxed stance, arms at sides with waist gap (never A-pose or T-pose), BUILD: ${faceSheetBuild(build)} Show this 전신 실루엣 faithfully in ${faceSheetOutfit(build)}, matching portrait neck width and skin undertone.`,
    identityBlock,
    faceHairBlock(imageCount),
    faceBeautyBlock(beauty, photoNoun),
    faceMakeupBlock(makeup, photoNoun),
    'FRAMING: Tight バストアップ crop (~75% height, crown to collarbones) on left; matched head scale, 눈높이 촬영 eye-line and visible far eye on middle 3/4 views; neck-to-soles on right with no head, 标准至中长焦 自然透视 50mm lens (no 广角 stretch), arms, hands and feet intact.',
    FACE_LOOK,
    SHEET_LIGHT,
    'FINISH: Real studio photograph (実写·실사·真人实拍) with authentic 피부결, 自然な肌, real skin pores, natural hair texture and matte fabric weave, リアルな質感; one person in four views only, face appearing only in the left and middle portraits and never in the right body column; not an illustration, anime, 3D render or plastic CGI, no on-screen text, labels, watermarks, borders, logos or extra fingers.',
  ].join('\n'));
  return {
    kind: 'face_sheet',
    templateId: TEMPLATE_ID_BY_KIND.face_sheet,
    templateVersion: FACE_SHEET_TEMPLATE_VERSION,
    prompt,
    size: ENROLLMENT_SHEET_SIZE,
    quality: 'high',
    format: 'png',
  };
}

export function buildBodySheetPrompt(
  rawOptions: unknown,
  imageCount = 1,
  spec?: { size?: string; quality?: string; format?: string },
): BuiltEnrollmentTemplate {
  const parsed = bodySheetOptionsSchema.safeParse(rawOptions);
  if (!parsed.success) throw new CloudError('CLOUD_TEMPLATE_OPTION_INVALID', 400);
  assertSheetReferenceCount(imageCount);
  assertSheetDimensions(spec?.size, spec?.quality, spec?.format);
  const { build }: BodySheetOptions = parsed.data;
  const prompt = assertPromptLength([
    BODY_SHEET_LAYOUT, BODY_SHEET_IDENTITY, `BODY: ${BODY_TYPE_SENTENCES[build]} ${BODY_COMMON}`,
    BODY_OUTFITS[enrollmentBodySex(build)], BODY_VIEW, BODY_PORTRAIT, BODY_PROPORTIONS, SHEET_LIGHT, BODY_FINAL,
  ].join('\n'));
  return {
    kind: 'body_sheet',
    templateId: TEMPLATE_ID_BY_KIND.body_sheet,
    templateVersion: BODY_SHEET_TEMPLATE_VERSION,
    prompt,
    size: ENROLLMENT_BODY_SHEET_SIZE,
    quality: 'high',
    format: 'png',
  };
}

export interface StyleWithSheetBuildInput {
  readonly stylePrompt: string;
  readonly sheetKind: EnrollmentSheetKind;
  readonly sheetTemplateVersion?: string;
  readonly imageCount?: number;
  readonly size?: string;
  readonly quality?: 'low' | 'medium' | 'high';
  readonly format?: 'png' | 'jpeg' | 'webp';
}

const STYLE_IDENTITY_LOCK = "IDENTITY LOCK: Image 1 (character sheet: front, 3/4, body) overrides face/skin/age/build text below. Keep 参考人物の顔・肤色・年龄・体型 as-is (原貌、无美颜); take no 服装・髪型・背景・姿势・光 from it. Render one single photo of this one person in the look below (no panels, splits, gray backdrop, studio light or white test outfit).";
const STYLE_IDENTITY_LOCK_BODY_V3 = "IDENTITY LOCK: Image 1 (neck-down body and portrait sheet) overrides face/skin/age/build text below. Keep 参考人物の顔・肤色・年龄・体型 as-is (原貌、无美颜); take no 服装・髪型・背景・姿势・光 from it. Render one single photo of this one person in the look below (no panels, splits, gray backdrop, studio light or white test outfit).";

// 목 아래 몸 + 얼굴 초상 2칸 시트 버전. 이미 저장된 v3·v4 시트가 버전을 올린 뒤에도 같은 문장을 받게 집합으로 둔다.
// 옛 v1·v2(3칸 전신 시트)와 알 수 없는 버전은 옛 문장이다.
const NECK_DOWN_BODY_SHEET_VERSIONS: ReadonlySet<string> = new Set(['body-sheet-v3', 'body-sheet-v4', 'body-sheet-v5', BODY_SHEET_TEMPLATE_VERSION]);
const sheetReferenceLine = (input: StyleWithSheetBuildInput): string =>
  input.sheetKind === 'body_sheet' && NECK_DOWN_BODY_SHEET_VERSIONS.has(input.sheetTemplateVersion ?? '')
    ? STYLE_IDENTITY_LOCK_BODY_V3 : STYLE_IDENTITY_LOCK;

export function buildStyleWithSheetPrompt(input: StyleWithSheetBuildInput): BuiltEnrollmentTemplate {
  const stylePrompt = input.stylePrompt.trim();
  if (!stylePrompt) throw new CloudError('CLOUD_TEMPLATE_OPTION_INVALID', 400);
  if (input.sheetKind !== 'face_sheet' && input.sheetKind !== 'body_sheet') {
    throw new CloudError('CLOUD_TEMPLATE_OPTION_INVALID', 400);
  }
  const imageCount = input.imageCount ?? 1;
  if (!Number.isInteger(imageCount) || imageCount !== 1) {
    throw new CloudError('CLOUD_TEMPLATE_IMAGE_COUNT_INVALID', 400);
  }
  const prompt = assertPromptLength([
    sheetReferenceLine(input),
    `LOOK TO APPLY: ${stylePrompt}`,
  ].join('\n'));
  return {
    kind: 'style_with_sheet',
    templateId: TEMPLATE_ID_BY_KIND.style_with_sheet,
    templateVersion: STYLE_WITH_SHEET_TEMPLATE_VERSION,
    ...(input.sheetTemplateVersion ? { sheetTemplateVersion: input.sheetTemplateVersion } : {}),
    prompt,
    size: input.size ?? 'fal:3:4:1.5K',
    quality: input.quality ?? 'high',
    format: input.format ?? 'png',
  };
}

export interface EnrollmentDigestParams {
  readonly kind: EnrollmentTemplateKind;
  readonly templateVersion: string;
  readonly sheetTemplateVersion?: string | undefined;
  readonly options?: Record<string, unknown> | undefined;
  readonly styleId?: string | undefined;
  readonly stylePrompt?: string | undefined;
  readonly sheetId?: string | undefined;
  readonly sourceSheetId?: string | undefined;
  readonly size: string;
  readonly quality: string;
  readonly format: string;
  readonly modelId?: string | undefined;
  readonly images: readonly EnrollmentImageRef[];
}

export function enrollmentTemplateDigest(params: EnrollmentDigestParams): string {
  return hashCanonical({
    kind: params.kind,
    templateId: TEMPLATE_ID_BY_KIND[params.kind],
    templateVersion: params.templateVersion,
    ...(params.sheetTemplateVersion ? { sheetTemplateVersion: params.sheetTemplateVersion } : {}),
    ...(params.options ? { options: params.options } : {}),
    ...(params.styleId ? { styleId: params.styleId } : {}),
    ...(params.stylePrompt ? { stylePrompt: params.stylePrompt } : {}),
    ...(params.sheetId ? { sheetId: params.sheetId } : {}),
    ...(params.sourceSheetId ? { sourceSheetId: params.sourceSheetId } : {}),
    modelId: params.modelId ?? 'seedream-5-5',
    size: params.size,
    quality: params.quality,
    format: params.format,
    imageHashes: params.images.map(image => sha256Base64(image.b64)),
  });
}

export function enrollmentPolicyVersion(baseVersion: string, templateVersion: string): string {
  return `${baseVersion}+${templateVersion}`;
}
