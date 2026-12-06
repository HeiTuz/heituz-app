//! The face warp (faceWarp.ts `applyFaceWarp`): the gate, the person support, the stages in the order of the TypeScript and the fold
//! relaxation. The recipe reader (`recipe`) and the router (`route`) decide which stage draws a key and refuse the keys whose stage is not
//! ported (-4). Every stage file has `pub fn apply(data, frame)` and a `PORTED` switch: a lane fills its own `apply` and flips its switch,
//! `apply_face_warp` is not touched again. A stage that is not ported has an empty `apply`; it is called anyway, so the order is fixed here.
//!
//! What a stage needs beyond the map is in `FaceFrame`. The face context (`createFaceCtx`, face/context.ts) is not in it: TypeScript
//! builds it inside the stage that needs it (head contour, handle registry), from `frame.points` and `frame.detection`, and so do these.

pub mod blobs;
pub mod builders;
pub mod context;
pub mod contour;
pub mod contour_rule;
pub mod debug;
pub mod fold_guard;
pub mod handle;
pub mod handles;
pub mod head;
pub mod locality;
pub mod mask;
pub mod protection;
pub mod recipe;
pub mod rigid;
pub mod route;
pub mod size;
pub mod topology;
pub mod weights;

use std::sync::{Mutex, OnceLock};

use crate::detection::{Detection, Segmentation};
use crate::js::js_hypot;
use fold_guard::relax_folds;
use recipe::FaceRecipe;
use topology::Topology;
use weights::{build_motion_weights, WeightGrid};

/// Face widths the person support is dilated by, so silhouette moves still reach the background beside the head.
const PERSON_REACH: f64 = 0.08;
/// Face widths around a visible wrist or finger joint where body skin counts as a hand when it lies outside the face outline.
const HAND_REACH: f64 = 0.45;
/// Wrist 15/16, pinky 17/18, index 19/20 (MediaPipe pose).
const HAND_JOINTS: [usize; 6] = [15, 16, 17, 18, 19, 20];

/// What every stage of one face reads: the map size, the face and the detection it is drawn from, the face's landmarks and the
/// segmentation (both present: the gate checked), the landmark numbering and the person support grid.
pub struct FaceFrame<'a> {
    pub width: usize,
    pub height: usize,
    pub face: &'a FaceRecipe,
    pub detection: &'a Detection<'a>,
    /// The 478 landmarks of `detection.faces[face.selected]`.
    pub points: &'a [[f64; 2]],
    pub mask: Segmentation<'a>,
    pub topo: &'a Topology,
    /// `buildMotionWeights`: the person support for the keys that are not handles.
    pub person: &'a WeightGrid,
    /// Face width in pixels: landmark 234 to 454.
    pub face_width_px: f64,
}

#[derive(Clone)]
struct PersonSupportEntry {
    original_w: u32,
    original_h: u32,
    width_ends: [[u64; 2]; 2],
    oval: Vec<[u64; 2]>,
    hands: Vec<[u64; 2]>,
    mask_width: usize,
    mask_height: usize,
    mask_len: usize,
    mask_hash: (u64, u64),
    grid: WeightGrid,
    face_width_px: f64,
}

#[inline]
fn mix64(mut x: u64) -> u64 {
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58476d1ce4e5b9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94d049bb133111eb);
    x ^ (x >> 31)
}

fn hash_mask_planes(planes: &[f32]) -> (u64, u64) {
    let len = planes.len() as u64;
    let mut lo = 0x9e3779b97f4a7c15u64 ^ len;
    let mut hi = 0xc2b2ae3d27d4eb4fu64 ^ len.wrapping_mul(0x9e3779b185ebca87);
    let mut chunks = planes.chunks_exact(4);
    for chunk in &mut chunks {
        let w0 = (chunk[0].to_bits() as u64) | ((chunk[1].to_bits() as u64) << 32);
        let w1 = (chunk[2].to_bits() as u64) | ((chunk[3].to_bits() as u64) << 32);
        lo = (lo ^ w0).wrapping_mul(0xbf58476d1ce4e5b9);
        hi = (hi ^ w1).wrapping_mul(0x94d049bb133111eb);
        lo ^= hi >> 29;
        hi ^= lo >> 31;
    }
    for (i, &v) in chunks.remainder().iter().enumerate() {
        let word = (v.to_bits() as u64).wrapping_mul(0x9e3779b97f4a7c15);
        if i % 2 == 0 {
            lo = (lo ^ word).wrapping_mul(0xbf58476d1ce4e5b9);
        } else {
            hi = (hi ^ word).wrapping_mul(0x94d049bb133111eb);
        }
    }
    (mix64(lo), mix64(hi))
}

fn points_bits(points: &[[f64; 2]]) -> Vec<[u64; 2]> {
    points.iter().map(|p| [p[0].to_bits(), p[1].to_bits()]).collect()
}

fn person_support_cache() -> &'static Mutex<[Option<PersonSupportEntry>; 2]> {
    static CACHE: OnceLock<Mutex<[Option<PersonSupportEntry>; 2]>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new([None, None]))
}

fn matches_entry(
    entry: &PersonSupportEntry,
    original_w: u32,
    original_h: u32,
    width_ends: [[u64; 2]; 2],
    oval: &[[f64; 2]],
    hands: &[[f64; 2]],
    mask: &Segmentation,
    mask_hash: (u64, u64),
) -> bool {
    entry.original_w == original_w
        && entry.original_h == original_h
        && entry.mask_width == mask.width
        && entry.mask_height == mask.height
        && entry.mask_len == mask.raw_planes().len()
        && entry.mask_hash == mask_hash
        && entry.width_ends == width_ends
        && entry.oval.len() == oval.len()
        && entry.hands.len() == hands.len()
        && entry.oval.iter().zip(oval).all(|(a, b)| a[0] == b[0].to_bits() && a[1] == b[1].to_bits())
        && entry.hands.iter().zip(hands).all(|(a, b)| a[0] == b[0].to_bits() && a[1] == b[1].to_bits())
}

/// The person support of one face and its width in pixels (faceWarp.ts 42-48): the person dilated by `PERSON_REACH` face widths, the face
/// outline and the visible hand joints of every pose for the hand test.
pub(crate) fn person_support(detection: &Detection, mask: &Segmentation, points: &[[f64; 2]], topo: &Topology) -> (WeightGrid, f64) {
    let [a, b] = topo.width_ends.map(|index| points[index]);
    let (w, h) = (detection.original_w as f64, detection.original_h as f64);
    let reach = PERSON_REACH * js_hypot((b[0] - a[0]) * w, (b[1] - a[1]) * h);
    let hands: Vec<[f64; 2]> = detection
        .poses
        .iter()
        .flat_map(|pose| HAND_JOINTS.iter().filter_map(|&joint| pose.get(joint)))
        .filter(|joint| joint.visibility.unwrap_or(0.0) > 0.5)
        .map(|joint| [joint.x, joint.y])
        .collect();
    let face_width_px = js_hypot((b[0] - a[0]) * w, (b[1] - a[1]) * h);
    let oval: Vec<[f64; 2]> = topo.face_oval.iter().map(|&index| points[index]).collect();
    let width_ends = [[a[0].to_bits(), a[1].to_bits()], [b[0].to_bits(), b[1].to_bits()]];
    let mask_hash = hash_mask_planes(mask.raw_planes());
    let cache = person_support_cache();
    {
        let mut slots = cache.lock().unwrap_or_else(|e| e.into_inner());
        for idx in 0..slots.len() {
            if let Some(hit) = slots[idx].as_ref().filter(|e| {
                matches_entry(e, detection.original_w, detection.original_h, width_ends, &oval, &hands, mask, mask_hash)
            }) {
                let result = (hit.grid.clone(), hit.face_width_px);
                if idx != 0 {
                    slots.swap(0, idx);
                }
                return result;
            }
        }
    }
    let person = build_motion_weights(mask, [reach / w, reach / h], &oval, &hands, [HAND_REACH * face_width_px / w, HAND_REACH * face_width_px / h]);
    let entry = PersonSupportEntry {
        original_w: detection.original_w,
        original_h: detection.original_h,
        width_ends,
        oval: points_bits(&oval),
        hands: points_bits(&hands),
        mask_width: mask.width,
        mask_height: mask.height,
        mask_len: mask.raw_planes().len(),
        mask_hash,
        grid: person.clone(),
        face_width_px,
    };
    let mut slots = cache.lock().unwrap_or_else(|e| e.into_inner());
    if !slots.iter().flatten().any(|e| {
        matches_entry(e, detection.original_w, detection.original_h, width_ends, &oval, &hands, mask, mask_hash)
    }) {
        slots[1] = slots[0].take();
        slots[0] = Some(entry);
    }
    (person, face_width_px)
}

/// Writes the face displacement into a backward map (normalized x, y per cell); `data` is changed in place. Returns the fold-relaxation
/// gain: 1 when the face edit went in at full strength or there was nothing to draw, below 1 when it was eased, 0 when none of it could
/// be kept (faceWarp.ts 28-65).
pub fn apply_face_warp(data: &mut [f32], width: usize, height: usize, face: &FaceRecipe, detection: Option<&Detection>) -> Result<f64, crate::Error> {
    let Some(detection) = detection else { return Ok(1.0) };
    let (Some(points), Some(mask)) = (detection.faces.get(face.selected as usize), detection.segmentation) else { return Ok(1.0) };
    if !face.active() {
        return Ok(1.0);
    }
    let before = data.to_vec();
    let topo = Topology::mediapipe_478();
    let (person, face_width_px) = person_support(detection, &mask, points, topo);
    let frame = FaceFrame { width, height, face, detection, points, mask, topo, person: &person, face_width_px };
    if face.face_size_version.unwrap_or(1.0) >= 2.0 {
        size::apply(data, &frame)?;
    }
    if topo.reference_tables {
        contour_rule::apply(data, &frame);
        blobs::apply(data, &frame);
    }
    handles::apply(data, &frame)?;
    if face.rigid_feature_version == Some(1.0) {
        rigid::apply(data, &frame)?;
    }
    if face.head_zoom_version == Some(2.0) {
        head::apply(data, &frame)?;
    }
    Ok(relax_folds(data, &before, width, height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn person_support_cache_hits_and_invalidates_on_single_float_change() {
        let topo = Topology::mediapipe_478();
        let mut points = vec![[0.5, 0.5]; 478];
        points[topo.width_ends[0]] = [0.3, 0.5];
        points[topo.width_ends[1]] = [0.7, 0.5];
        for (i, &idx) in topo.face_oval.iter().enumerate() {
            let angle = i as f64 / topo.face_oval.len() as f64 * std::f64::consts::TAU;
            points[idx] = [0.5 + 0.2 * crate::fdlibm::cos(angle), 0.5 + 0.2 * crate::fdlibm::sin(angle)];
        }
        let mut planes = vec![0.0f32; 6 * 16];
        planes[3 * 16..4 * 16].fill(0.8);
        let mask1 = Segmentation::new(4, 4, &planes).unwrap();
        let det = Detection { original_w: 1000, original_h: 1000, faces: vec![points.clone()], segmentation: Some(mask1), ..Detection::default() };
        let first = person_support(&det, &mask1, &points, topo);
        let second = person_support(&det, &mask1, &points, topo);
        assert_eq!(first.0.w.iter().map(|v| v.to_bits()).collect::<Vec<_>>(), second.0.w.iter().map(|v| v.to_bits()).collect::<Vec<_>>());
        assert_eq!(first.1.to_bits(), second.1.to_bits());

        let mut planes2 = planes.clone();
        planes2[3 * 16 + 5] = 0.2;
        let mask2 = Segmentation::new(4, 4, &planes2).unwrap();
        let det2 = Detection { original_w: 1000, original_h: 1000, faces: vec![points.clone()], segmentation: Some(mask2), ..Detection::default() };
        let third = person_support(&det2, &mask2, &points, topo);
        assert_ne!(first.0.w, third.0.w);
    }
}
