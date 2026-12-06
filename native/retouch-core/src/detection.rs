//! The detection the warp reads, after the C ABI checked it (ffi.rs). Only the parts a ported lane reads are kept. The face crop
//! segmentation (`faceSegmentations`, ABI 2) is carried for the face lanes; none reads it yet (F3 will).

/// One pose landmark. `visibility` is `None` where TypeScript has `undefined` (NaN at the boundary, plan 7.1).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
    pub visibility: Option<f64>,
}

/// Number of `SEGMENT_CLASSES` planes (background, hair, bodySkin, faceSkin, clothes, others).
pub const SEGMENT_CLASS_COUNT: usize = 6;

/// `6 * width * height`, or `None` when the product does not fit a `usize`.
pub fn mask_len(width: usize, height: usize) -> Option<usize> {
    SEGMENT_CLASS_COUNT.checked_mul(width)?.checked_mul(height)
}

/// The segmentation mask, borrowed: `SEGMENT_CLASS_COUNT` row-major planes of `width * height` f32 one after the other, in
/// `SEGMENT_CLASSES` order (detectTypes.ts). The data belongs to the caller (the C ABI buffer) for the length of one call.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Segmentation<'a> {
    pub width: usize,
    pub height: usize,
    planes: &'a [f32],
}

impl<'a> Segmentation<'a> {
    /// `None` unless `planes` holds exactly `6 * width * height` values.
    pub fn new(width: usize, height: usize, planes: &'a [f32]) -> Option<Self> {
        (mask_len(width, height)? == planes.len()).then_some(Segmentation { width, height, planes })
    }

    /// The plane of class `class` (0..6), `width * height` values.
    pub fn plane(&self, class: usize) -> &'a [f32] {
        let size = self.width * self.height;
        &self.planes[class * size..(class + 1) * size]
    }

    pub(crate) fn raw_planes(&self) -> &'a [f32] {
        self.planes
    }
}

/// The part of the image around one small face, segmented again (`FaceSegmentation`, detectTypes.ts): `masks` covers the rectangle
/// (`left`, `top`, `width`, `height` in normalized image coordinates), not the whole image.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FaceCrop<'a> {
    /// Index into `Detection::faces` of the face this crop belongs to.
    pub face_index: u32,
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
    pub masks: Segmentation<'a>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Detection<'a> {
    /// The image size in pixels after orientation (`DetectionResult.original`); the blobs work in pixels.
    pub original_w: u32,
    pub original_h: u32,
    /// 478 (x, y) landmarks per face, detector order. Empty when faces were not requested or none was found.
    pub faces: Vec<Vec<[f64; 2]>>,
    /// 33 points per person, detector order. Empty when poses were not requested or none was found: no lane tells them apart.
    pub poses: Vec<Vec<Point>>,
    /// `None` when segmentation was not requested (`DetectionResult.segmentation` null). An all-zero mask is a mask.
    pub segmentation: Option<Segmentation<'a>>,
    /// The crop segmentations in detector order, borrowed from the caller; empty when no face needed one. More than one crop may name the
    /// same face: `face_crop` takes the first, like `faceSegmentations?.find` does.
    pub face_crops: Vec<FaceCrop<'a>>,
}

impl<'a> Detection<'a> {
    /// The crop of one face (`faceSegmentations?.find((entry) => entry.faceIndex === index)`, rigidFeatures.ts).
    pub fn face_crop(&self, face_index: u32) -> Option<&FaceCrop<'a>> {
        self.face_crops.iter().find(|crop| crop.face_index == face_index)
    }
}
