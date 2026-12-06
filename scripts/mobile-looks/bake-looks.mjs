// 모바일 룩 10개의 재생성 도구. 룩 정의(톤·채도·틴트 변수)와 색 수학이 이 파일에 있고, 앱에 들어가는 표는 전부 여기서 나온다.
//   scripts/isolated.sh node --import tsx scripts/mobile-looks/bake-looks.mjs            표를 다시 구워 덮어쓴다
//   scripts/isolated.sh node --import tsx scripts/mobile-looks/bake-looks.mjs --check    저장소의 표와 같은지만 본다(다르면 종료 코드 1)
//   ... --cube-dir <폴더>                                                                 디자이너 점검용 .cube(64³)도 함께 쓴다(저장소에는 넣지 않는다. 한 개 약 7MB)
// 룩은 sRGB 부호화 값 입력 -> OKLab에서 톤·채도·틴트 -> sRGB 출력이다(앱 SkSL의 look 단계와 같은 도메인).
// 출력: mobile/modules/render/color/looks/<id>.ts (64³ RGB8 base64, 레이어 = B, 행 = G, 열 = R)와 generated.ts(sha256과 느린 로더).
// .cube를 거치는 길과 같은 값이 나온다: 소수 6자리로 굳힌 뒤 앱 로더(lookLut.ts)의 toRgba8LayerArray로 8비트 반올림한다.
// 출처: 직접 만든 절차 생성 표라 외부 라이선스가 없다. 실제 사진 비교 시트와 피부 지표는 이 도구가 만들지 않는다(룩 변수를 바꿀 때 따로 잰다).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toRgba8LayerArray } from "../../mobile/modules/render/color/lookLut.ts";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const OUT_DIR = join(REPO, "mobile/modules/render/color/looks");
const SIZE = 64;

// ---- 색 수학 (OKLab, Ottosson 2020) ----
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
function rgbToLab(r, g, b) {
  const lr = toLin(r), lg = toLin(g), lb = toLin(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function labToLin(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
const inGamut = (v) => v[0] >= -5e-4 && v[1] >= -5e-4 && v[2] >= -5e-4 && v[0] <= 1.0005 && v[1] <= 1.0005 && v[2] <= 1.0005;
/** 게이트 밖이면 같은 L·hue에서 채도만 줄인다(채널 단위 클램프는 hue를 틀어 버린다). 반환 [r,g,b,압축여부]. */
function labToSrgbMapped(L, a, b) {
  L = Math.min(1, Math.max(0, L));
  let lin = labToLin(L, a, b), mapped = 0;
  if (!inGamut(lin)) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 12; i += 1) { const mid = (lo + hi) / 2; if (inGamut(labToLin(L, a * mid, b * mid))) lo = mid; else hi = mid; }
    lin = labToLin(L, a * lo, b * lo);
    mapped = 1;
  }
  return [toSrgb(Math.min(1, Math.max(0, lin[0]))), toSrgb(Math.min(1, Math.max(0, lin[1]))), toSrgb(Math.min(1, Math.max(0, lin[2]))), mapped];
}
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const hueDeg = (a, b) => ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
/** 피부색 영역 가중(OKLCh hue 20~80°, 채도 0.03~0.17, 밝기 0.35~0.97), 0..1. */
const skinWeight = (L, C, h) => smooth(12, 28, h) * (1 - smooth(78, 95, h)) * smooth(0.02, 0.045, C) * (1 - smooth(0.15, 0.2, C)) * smooth(0.3, 0.42, L) * (1 - smooth(0.96, 0.99, L));

// ---- 룩 정의 ----
// tone: c 대비(-1..1, 0.5 부근 S곡선), gamma(<1 밝게), lift 검은 점 들어올림, top 흰 점 상한, knee 상한이 시작되는 L
// sat 전체 채도 배율, vib 저채도 쪽 추가 배율, greens/blues 초록·파랑 hue 채도 배율
// wb 전체 a/b 이동, sh 그림자 틴트, hi 하이라이트 틴트(모두 OKLab a,b), protect 피부 영역에서 틴트를 얼마나 줄일지(0..1)
const LOOKS = [
  { id: "clear", ko: "맑음", en: "Clear", intent: "깨끗하고 밝은 기본 셀카 톤. 노란 기를 살짝 빼 흰 피부를 맑게, 중간톤을 밝힘.",
    tone: { c: 0.15, gamma: 0.93, lift: 0.01, top: 1, knee: 0.9 }, sat: 1.05, vib: 0.1, greens: 0.95, blues: 1.05, wb: [-0.002, -0.006], sh: [-0.002, -0.004], hi: [0, -0.002], protect: 0.8 },
  { id: "peach", ko: "복숭아", en: "Peach", intent: "화사한 핑크·피치 기운. 하이라이트에 연한 분홍, 피부 혈색을 살림.",
    tone: { c: 0.1, gamma: 0.95, lift: 0.02, top: 0.99, knee: 0.88 }, sat: 1.04, vib: 0.1, greens: 0.9, blues: 0.95, wb: [0.006, 0.003], sh: [0.004, -0.004], hi: [0.012, 0.004], protect: 0.55 },
  { id: "cream", ko: "크림", en: "Cream", intent: "따뜻하고 부드러운 아이보리 톤. 채도를 낮추고 흰색을 크림색으로.",
    tone: { c: 0, gamma: 0.97, lift: 0.03, top: 0.98, knee: 0.85 }, sat: 0.88, vib: 0, greens: 0.8, blues: 0.9, wb: [0.003, 0.010], sh: [0.002, 0.005], hi: [0.002, 0.008], protect: 0.75 },
  { id: "dew", ko: "이슬", en: "Dew", intent: "하이키 파스텔. 전체를 밝히고 대비를 풀고, 하이라이트는 민트·그림자는 라일락 쪽.",
    tone: { c: -0.1, gamma: 0.88, lift: 0.02, top: 1, knee: 0.92 }, sat: 0.92, vib: 0.05, greens: 0.85, blues: 0.95, wb: [0, -0.002], sh: [0.005, -0.008], hi: [-0.005, -0.003], protect: 0.8 },
  { id: "film", ko: "필름", en: "Film", intent: "필름 사진 느낌. 검은 점을 띄우고 대비를 주며 그림자는 청록, 하이라이트는 따뜻하게.",
    tone: { c: 0.3, gamma: 1, lift: 0.035, top: 0.965, knee: 0.85 }, sat: 0.92, vib: 0, greens: 0.95, blues: 0.95, wb: [0.001, 0.003], sh: [-0.009, -0.002], hi: [0.006, 0.014], protect: 0.65 },
  { id: "matte", ko: "매트", en: "Matte", intent: "탁하게 가라앉힌 무광. 검정·흰색을 모두 눌러 부드럽고 차분한 인상.",
    tone: { c: -0.1, gamma: 1, lift: 0.07, top: 0.94, knee: 0.8 }, sat: 0.85, vib: 0, greens: 0.9, blues: 0.9, wb: [0.002, 0.004], sh: [0, 0], hi: [0, 0], protect: 0.8 },
  { id: "cool", ko: "쿨", en: "Cool", intent: "시원한 푸른 기. 흰색은 차갑게, 피부는 회색빛이 되지 않도록 틴트를 줄임.",
    tone: { c: 0.15, gamma: 1, lift: 0.005, top: 1, knee: 0.9 }, sat: 0.95, vib: 0, greens: 0.95, blues: 1.1, wb: [-0.006, -0.014], sh: [-0.004, -0.016], hi: [-0.003, -0.006], protect: 0.85 },
  { id: "golden", ko: "골든", en: "Golden", intent: "해 질 무렵의 황금빛. 전체를 따뜻하게 밀고 채도를 올림.",
    tone: { c: 0.15, gamma: 0.97, lift: 0.01, top: 1, knee: 0.9 }, sat: 1.08, vib: 0.05, greens: 1, blues: 0.9, wb: [0.01, 0.022], sh: [0.006, 0.006], hi: [0.008, 0.022], protect: 0.55 },
  { id: "cinema", ko: "시네마", en: "Cinema", intent: "영화 같은 대비. 어둡고 묵직하게, 그림자 청록·하이라이트 주황, 피부는 지킴.",
    tone: { c: 0.55, gamma: 1.05, lift: 0.02, top: 0.97, knee: 0.85 }, sat: 0.95, vib: 0, greens: 0.9, blues: 1, wb: [0, 0], sh: [-0.02, -0.012], hi: [0.012, 0.02], protect: 0.85 },
  { id: "mono", ko: "모노", en: "Mono", intent: "부드러운 흑백. 약한 웜 틴트와 완만한 대비로 인물 윤곽을 살림.",
    tone: { c: 0.35, gamma: 0.98, lift: 0.015, top: 0.98, knee: 0.9 }, mono: [0.003, 0.008] },
];

/** 한 점의 룩 적용. 반환 [r,g,b,gamut압축여부], 입력·출력 모두 sRGB 부호화 0..1. */
function applyLook(look, r, g, b) {
  const [L0, a0, b0] = rgbToLab(r, g, b);
  const { c, gamma, lift, top, knee } = look.tone;
  // 톤은 sRGB 부호화 밝기(Y의 감마 도메인)에서 만진다: lift·top이 8비트 레벨과 직관적으로 맞는다(0.035 ≈ 검정 9/255).
  let t = toSrgb(Math.max(0, L0) ** 3);
  t += c * t * (1 - t) * (2 * t - 1);
  t = lift + t * (1 - lift);
  if (t > knee) t = knee + (t - knee) * ((top - knee) / (1 - knee));
  t = Math.min(1, Math.max(0, t)) ** gamma;
  const L = Math.cbrt(toLin(t));
  if (look.mono) return labToSrgbMapped(L, look.mono[0], look.mono[1]);
  const C0 = Math.hypot(a0, b0), h = hueDeg(a0, b0);
  let scale = look.sat + look.vib * (1 - Math.min(C0 / 0.15, 1));
  scale *= 1 + (look.greens - 1) * smooth(95, 125, h) * (1 - smooth(165, 195, h));
  scale *= 1 + (look.blues - 1) * smooth(215, 245, h) * (1 - smooth(285, 315, h));
  const rad = (h * Math.PI) / 180;
  let a = C0 * scale * Math.cos(rad), bb = C0 * scale * Math.sin(rad);
  const sh = Math.min(1, Math.max(0, (0.6 - L) / 0.5)), hi = Math.min(1, Math.max(0, (L - 0.45) / 0.5));
  const keep = 1 - look.protect * skinWeight(L0, C0, h);
  a += (look.wb[0] + look.sh[0] * sh + look.hi[0] * hi) * keep;
  bb += (look.wb[1] + look.sh[1] * sh + look.hi[1] * hi) * keep;
  return labToSrgbMapped(L, a, bb);
}

// ---- 굽기 ----
/** 노드마다 부동소수 표. 순서는 B 바깥, G, R 안쪽. */
function bakeValues(look) {
  const values = new Float32Array(SIZE ** 3 * 3);
  let i = 0;
  for (let bi = 0; bi < SIZE; bi += 1) for (let gi = 0; gi < SIZE; gi += 1) for (let ri = 0; ri < SIZE; ri += 1) {
    const out = applyLook(look, ri / (SIZE - 1), gi / (SIZE - 1), bi / (SIZE - 1));
    values[i] = out[0]; values[i + 1] = out[1]; values[i + 2] = out[2];
    i += 3;
  }
  return values;
}

function cubeText(look, values) {
  const rows = [];
  for (let i = 0; i < values.length; i += 3) rows.push(`${values[i].toFixed(6)} ${values[i + 1].toFixed(6)} ${values[i + 2].toFixed(6)}`);
  return `# HeiTuz mobile look: ${look.ko} ${look.en} (${SIZE}^3, generated by bake-looks.mjs)\nTITLE "${look.ko} ${look.en}"\nLUT_3D_SIZE ${SIZE}\nDOMAIN_MIN 0.0 0.0 0.0\nDOMAIN_MAX 1.0 1.0 1.0\n${rows.join("\n")}\n`;
}

/** 앱 로더가 읽는 RGBA8 계층에서 알파를 뺀 RGB8 바이트. 앱은 이 바이트를 풀어 RGBA8로 되돌린다. */
function packRgb8(values) {
  // .cube 텍스트(소수 6자리)를 앱 로더가 읽은 것과 같은 값으로 맞춘다.
  const parsed = Float32Array.from(values, (value) => Number(value.toFixed(6)));
  const rgba = toRgba8LayerArray({ size: SIZE, values: parsed });
  const out = Buffer.alloc(SIZE ** 3 * 3);
  for (let i = 0; i < SIZE ** 3; i += 1) { out[i * 3] = rgba[i * 4]; out[i * 3 + 1] = rgba[i * 4 + 1]; out[i * 3 + 2] = rgba[i * 4 + 2]; }
  return out;
}

const dataModule = (look, base64) => `// 생성 파일: scripts/mobile-looks/bake-looks.mjs (${look.ko} ${look.en}). 직접 고치지 않는다.\nexport default "${base64}";\n`;

function generatedModule(baked) {
  const ids = baked.map(({ look }) => look.id);
  const shas = baked.map(({ look, sha256 }) => `  ${look.id}: "${sha256}",`).join("\n");
  const loaders = ids.map((id) => `  ${id}: () => import("./${id}").then((module) => module.default),`).join("\n");
  return `// 생성 파일: scripts/mobile-looks/bake-looks.mjs. 직접 고치지 않는다.
// sha256은 해당 룩 표의 RGB8 바이트(레이어 = B, 행 = G, 열 = R)의 해시이고, 레시피 look.sha256에 그대로 들어간다.
export type LookId = ${ids.map((id) => `"${id}"`).join(" | ")};

export const LOOK_SHA256: Readonly<Record<LookId, string>> = {
${shas}
};

/** 룩 하나의 base64 표를 처음 부를 때만 모듈을 읽는다(앱은 룩을 쓰기 전에는 데이터를 올리지 않는다). */
export const LOOK_DATA_LOADERS: Readonly<Record<LookId, () => Promise<string>>> = {
${loaders}
};
`;
}

const args = process.argv.slice(2);
const check = args.includes("--check");
const cubeDir = args.includes("--cube-dir") ? args[args.indexOf("--cube-dir") + 1] : null;
if (args.includes("--cube-dir") && !cubeDir) throw new Error("--cube-dir 뒤에 폴더가 필요하다");

const baked = LOOKS.map((look) => {
  const values = bakeValues(look);
  const bytes = packRgb8(values);
  if (cubeDir) { mkdirSync(cubeDir, { recursive: true }); writeFileSync(join(cubeDir, `${look.id}.64.cube`), cubeText(look, values)); }
  return { look, bytes, sha256: createHash("sha256").update(bytes).digest("hex"), base64: bytes.toString("base64") };
});

const files = new Map(baked.map((entry) => [`${entry.look.id}.ts`, dataModule(entry.look, entry.base64)]));
files.set("generated.ts", generatedModule(baked));
const stale = [];
for (const [name, text] of files) {
  const path = join(OUT_DIR, name);
  if (check) {
    let current = null;
    try { current = readFileSync(path, "utf8"); } catch { /* 없으면 다르다 */ }
    if (current !== text) stale.push(name);
  } else {
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(path, text);
  }
}
if (check && stale.length > 0) { console.error(`룩 표가 생성기와 다르다: ${stale.join(", ")}`); process.exit(1); }
console.log(check ? "룩 표가 생성기와 같다" : `룩 ${baked.length}개를 ${OUT_DIR}에 썼다`);
for (const { look, sha256 } of baked) console.log(`${look.id} ${sha256}`);
