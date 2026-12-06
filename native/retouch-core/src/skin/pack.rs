//! Port of ui/src/lib/retouch/skinPack.ts buildSkinBase: the byte mask planes and the reference tone
//! that do not change while a slider moves. rasterFix stays in the per-slider compose pass and is
//! counted in the port estimate only.

use crate::skin::geometry::Plane;
use crate::skin::mask::SkinMasks;
use crate::skin::sampler::CropSegmentation;
use crate::skin::spots::{detect_blemishes, RgbaImage, SpotCandidate};
use super::js::js_round;

pub const LUMA: [f64; 3] = [0.2126, 0.7152, 0.0722];

/// skinPack.ts SkinBase (the planes the GPU skin pass reads).
pub struct SkinBase {
    pub mask: Vec<u8>,
    pub mask2: Vec<u8>,
    pub mask3: Vec<u8>,
    pub candidates: Vec<SpotCandidate>,
    pub mean: [f64; 3],
    pub circle_ratio: f64,
    /// The masks' metadata, passed through so the ABI layer does not have to run the analysis again.
    pub face_width: f64,
    pub mouth_open: bool,
}

fn luma(r: f64, g: f64, b: f64) -> f64 {
    r * LUMA[0] + g * LUMA[1] + b * LUMA[2]
}

/// skinPack.ts referenceTone: skin mean colour and the circle band ratio.
fn reference_tone(raw: &RgbaImage, masks: &SkinMasks) -> ([f64; 3], f64) {
    let mut sum = [0.0f64; 3];
    let mut weight = 0.0f64;
    let mut band = 0.0f64;
    let mut band_weight = 0.0f64;
    for i in 0..masks.skin.data.len() {
        let r = raw.data[i * 4] as f64 / 255.0;
        let g = raw.data[i * 4 + 1] as f64 / 255.0;
        let b = raw.data[i * 4 + 2] as f64 / 255.0;
        let s = masks.skin.data[i] as f64;
        if s > 0.6 {
            sum[0] += r;
            sum[1] += g;
            sum[2] += b;
            weight += 1.0;
        }
        let c = masks.circles.data[i] as f64;
        if c > 0.3 {
            band += luma(r, g, b) * c;
            band_weight += c;
        }
    }
    let mean = if weight > 0.0 { [sum[0] / weight, sum[1] / weight, sum[2] / weight] } else { [0.5, 0.5, 0.5] };
    let band_luma = if band_weight > 0.0 { band / band_weight } else { luma(mean[0], mean[1], mean[2]) };
    let circle_ratio = (luma(mean[0], mean[1], mean[2]) / band_luma.max(0.05) - 1.0).clamp(0.06, 0.6);
    (mean, circle_ratio)
}

/// skinPack.ts packPlanes: packs up to four planes into RGBA bytes.
fn pack_planes(planes: &[&Plane], count: usize) -> Vec<u8> {
    let mut out = vec![0u8; count * 4];
    for (i, cell) in out.chunks_exact_mut(4).enumerate() {
        for (k, plane) in planes.iter().enumerate() {
            cell[k] = js_round(plane.data[i] as f64 * 255.0) as u8;
        }
    }
    out
}

/// skinPack.ts buildSkinBase. candidates stay empty when the face width is zero.
pub fn build_skin_base<'a>(
    faces: &[Vec<[f64; 2]>],
    segmentation: Option<&'a crate::skin::sampler::Segmentation<'a>>,
    face_crops: &'a [CropSegmentation<'a>],
    raw: &RgbaImage,
    selected: usize,
    scope_all: bool,
    original_ratio: f64,
) -> SkinBase {
    build_skin_base_run(faces, segmentation, face_crops, raw, selected, scope_all, original_ratio, true)
}

/// The render path's base pass: the same planes and reference tone as buildSkinBase with the
/// blemish candidates left empty. The product's seven keys never read candidates (autoFixSpots is
/// the analysis pass), so the render base skips detectBlemishes entirely.
pub fn build_skin_base_for_render<'a>(
    faces: &[Vec<[f64; 2]>],
    segmentation: Option<&'a crate::skin::sampler::Segmentation<'a>>,
    face_crops: &'a [CropSegmentation<'a>],
    raw: &RgbaImage,
    selected: usize,
    scope_all: bool,
    original_ratio: f64,
) -> SkinBase {
    build_skin_base_run(faces, segmentation, face_crops, raw, selected, scope_all, original_ratio, false)
}

#[allow(clippy::too_many_arguments)]
fn build_skin_base_run<'a>(
    faces: &[Vec<[f64; 2]>],
    segmentation: Option<&'a crate::skin::sampler::Segmentation<'a>>,
    face_crops: &'a [CropSegmentation<'a>],
    raw: &RgbaImage,
    selected: usize,
    scope_all: bool,
    original_ratio: f64,
    with_candidates: bool,
) -> SkinBase {
    let (width, height) = (raw.width, raw.height);
    let masks = crate::skin::mask::build_skin_masks(
        faces, segmentation, face_crops, selected, scope_all, width, height, original_ratio, true,
        crate::skin::mask::Outline::Wide,
    );
    let count = width * height;
    let mask = pack_planes(&[&masks.skin, &masks.eye, &masks.circles, &masks.teeth], count);
    let mask2 = pack_planes(&[&masks.forehead, &masks.glabella, &masks.crow, &masks.smile], count);
    let mask3 = pack_planes(&[&masks.marionette, &masks.lips, &masks.iris, &masks.whites], count);
    let candidates = if with_candidates && masks.face_width > 0.0 {
        detect_blemishes(raw, &masks.skin, masks.face_width * width as f64, 0.012)
    } else {
        Vec::new()
    };
    let (mean, circle_ratio) = reference_tone(raw, &masks);
    SkinBase { mask, mask2, mask3, candidates, mean, circle_ratio, face_width: masks.face_width, mouth_open: masks.mouth_open }
}
