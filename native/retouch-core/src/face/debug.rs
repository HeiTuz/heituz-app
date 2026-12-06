//! Intermediate results for the golden runners, outside the C ABI (the library is linked as an rlib by `golden_dump`; nothing here is exported
//! through `ffi.rs` or the header).

use crate::detection::Detection;
use crate::face::recipe::FaceRecipe;
use crate::face::topology::Topology;
use crate::face::person_support;

/// The person support grid `applyFaceWarp` builds for the face `face.selected` (`buildMotionWeights`' `grid.w`): its width, its height
/// and the f32 cells, row by row. `None` when the detection has no such face or no segmentation (where `applyFaceWarp` returns 1 first).
/// The `faceActive` part of that gate is the caller's, since the grid does not depend on the recipe's values.
pub fn person_weights(face: &FaceRecipe, detection: &Detection) -> Option<(usize, usize, Vec<f32>)> {
    let points = detection.faces.get(face.selected as usize)?;
    let mask = detection.segmentation?;
    let (grid, _) = person_support(detection, &mask, points, Topology::mediapipe_478());
    Some((grid.nx, grid.ny, grid.w))
}
