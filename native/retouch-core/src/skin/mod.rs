//! S1 skin-analysis CPU candidate: a direct port of the TypeScript skin-analysis core
//! (ui/src/lib/retouch/skinMask.ts, skinGeometry.ts, skinRegions.ts, skinSpots.ts, plus the
//! skinPack.ts base pass) so its time and code size can be measured against a
//! react-native-webgpu compute port (plan 8.2 S1).
//!
//! This module is self-contained on purpose so the S1 bench can compile it with a path include
//! without touching lib.rs; wiring it into the library only needs "pub mod skin;" there.
//! Number rules follow the crate head (lib.rs): f64 arithmetic, "as f32" where TypeScript writes a
//! Float32Array, Math.* re-implemented locally (js_round/js_hypot), no mul_add.
//! WHAT THIS CANDIDATE DOES NOT COVER YET (S1 must adopt with these, not around them; none of it is
//! dropped silently):
//! - face-crop blended sampling (faceSegmentation.ts createClassSampler): the candidate samples the
//!   global 256-grid map only. Both fixed-detection golden cases carry crops (juri-frontal 1, A6 2),
//!   so the recorded mask bytes were produced WITH crop blending; the golden comparison therefore
//!   quantifies exactly this gap.
//! - the crop-selection side (selectFaceCrops / isSmallFace / faceCropRect): which faces need a crop
//!   pass and with which rect. The product owns this in the detector wiring, the analysis must accept
//!   its output.
//! - the product input contract is the full DetectionResult (detectTypes.ts): faces, poses,
//!   segmentation, faceSegmentations (crop list), original size, detector id. The candidate takes the
//!   three fields the analysis reads (faces, segmentation, original ratio); wiring it into
//!   htr_-style ABI must pass HtrDetection's faces + segmentation + faceSegmentations + original
//!   unchanged and keep scope/selected handling in the caller (buildSkinBase(detection, raw, selected,
//!   scope)).
//! - the per-slider compose pass (skinPack.ts composeSkinPack): autoFixSpots/manualFixSpots/rasterFix
//!   and the fix.rgba plane.
//! - the texture pack (skinTexturePack.ts), gloss set (skinGloss*.ts) and skinMath.ts per-pixel
//!   functions (they mirror into Skia shaders as reference semantics, plan 3.2).

// S1 candidate surface: some pieces (smoothstep, SEGMENT_CLASSES, Outline::Legacy, lip topology
// fields) are exposed for the port's completeness but not yet reached by the measured paths.
#[allow(dead_code)]
pub mod geometry;
#[allow(dead_code)]
pub mod mask;
#[allow(dead_code)]
pub mod pack;
#[allow(dead_code)]
pub mod regions;
#[allow(dead_code)]
pub mod sampler;
#[allow(dead_code)]
pub mod spots;

// The number rules come from the crate's own js module (and fdlibm for cos/sin): this path resolves
// through the crate root when skin is wired into lib.rs, and through the bench file's use-imports
// (retouch_core::js / retouch_core::fdlibm) while skin is compiled standalone by tests/s1_skin_bench.rs.
pub(crate) use super::fdlibm;
pub(crate) use super::js;
pub(crate) use super::tables;

/// SEGMENT_CLASSES order from detectTypes.ts.
// Names documented for the port; the candidate indexes planes by position (sampler.rs constants).
#[allow(dead_code)]
pub const SEGMENT_CLASSES: [&str; 6] = ["background", "hair", "bodySkin", "faceSkin", "clothes", "others"];

pub const FACE_SKIN: usize = 3;
pub const BODY_SKIN: usize = 2;
pub const HAIR: usize = 1;
pub const CLOTHES: usize = 4;
pub const OTHERS: usize = 5;

/// The shared smooth = t => { x = clamp(t); return x * x * (3 - 2 * x) } of skinMask.ts.
pub(crate) fn smooth(t: f64) -> f64 {
    let x = t.clamp(0.0, 1.0);
    x * x * (3.0 - 2.0 * x)
}

/// skinMath.ts smoothstep(low, high, x).
// skinMath.ts's smoothstep: unused by the measured paths (autoFixSpots is compose-side, not ported).
#[allow(dead_code)]
pub(crate) fn smoothstep(low: f64, high: f64, x: f64) -> f64 {
    let t = ((x - low) / (high - low)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
