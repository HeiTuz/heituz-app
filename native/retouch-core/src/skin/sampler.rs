//! Port of the segmentation reading of skinMask.ts (segmentSkin, visibleFeatures, hairFreePlane)
//! and the global-map path of faceSegmentation.ts sampleClass.

use crate::skin::geometry::Plane;
use crate::skin::smooth;

/// detectTypes.ts SegmentationMasks: one f32 0..1 plane per SEGMENT_CLASSES entry, row-major.
pub struct Segmentation<'a> {
    pub width: usize,
    pub height: usize,
    /// Six planes in SEGMENT_CLASSES order, borrowed from the detection buffer for one call.
    pub classes: Vec<&'a [f32]>,
}

/// faceSegmentation.ts sampleClass: bilinear read of one class at normalized (x, y), clamped at the map edge.
pub fn sample_class(mask: &Segmentation, kind: usize, x: f64, y: f64) -> f64 {
    sample_class_planes(&mask.classes, mask.width, mask.height, kind, x, y)
}

/// The bilinear read behind sampleClass on raw class planes, so the crop-blended closure can read
/// the borrowed crop view without rebuilding a Segmentation for it.
fn sample_class_planes(classes: &[&[f32]], width: usize, height: usize, kind: usize, x: f64, y: f64) -> f64 {
    let px = (x * width as f64 - 0.5).clamp(0.0, width as f64 - 1.0);
    let py = (y * height as f64 - 0.5).clamp(0.0, height as f64 - 1.0);
    let x0 = px.floor();
    let y0 = py.floor();
    let x1 = (x0 as usize + 1).min(width - 1);
    let y1 = (y0 as usize + 1).min(height - 1);
    let d = &classes[kind];
    let tx = px - x0;
    let ty = py - y0;
    let read = |x: usize, y: usize| d[y * width + x] as f64;
    let a = read(x0 as usize, y0 as usize) * (1.0 - tx) + read(x1, y0 as usize) * tx;
    let b = read(x0 as usize, y1) * (1.0 - tx) + read(x1, y1) * tx;
    a * (1.0 - ty) + b * ty
}

/// faceSegmentation.ts ClassSampler: kind, normalized x, y -> class probability. The S1 bench scenario
/// has a single face with no crop pass, which makes this the global map; a full port would blend face
/// crops over the interior edges (cropWeight), counted separately in the port estimate.
pub type ClassSampler<'a> = Box<dyn Fn(usize, f64, f64) -> f64 + 'a>;

pub fn global_sampler<'a>(mask: &'a Segmentation) -> ClassSampler<'a> {
    Box::new(move |kind, x, y| sample_class(mask, kind, x, y))
}

/// detectTypes.ts FaceSegmentation / detection.rs FaceCrop: a crop rect in normalized image
/// coordinates plus its own re-segmented map (own grid size, 6 planes).
pub struct CropSegmentation<'a> {
    pub face_index: u32,
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
    pub masks_width: usize,
    pub masks_height: usize,
    /// Six borrowed planes in SEGMENT_CLASSES order over masks_width * masks_height cells.
    pub masks: Vec<&'a [f32]>,
}

/// faceSegmentation.ts cropWeight: 0 outside, 1 inside the blend band, fading over interior edges
/// only (an image-touching edge is exempt from the fade).
pub fn crop_weight(crop: &CropSegmentation, u: f64, v: f64) -> f64 {
    const FACE_CROP_BLEND: f64 = 0.1;
    const EDGE: f64 = 1e-6;
    let (left, top, width, height) = (crop.left as f64, crop.top as f64, crop.width as f64, crop.height as f64);
    let cu = (u - left) / width;
    let cv = (v - top) / height;
    if cu <= 0.0 || cu >= 1.0 || cv <= 0.0 || cv >= 1.0 {
        return 0.0;
    }
    let gap = |t: f64, at_start: bool, at_end: bool| {
        let from_start = if at_start { f64::INFINITY } else { t };
        let from_end = if at_end { f64::INFINITY } else { 1.0 - t };
        from_start.min(from_end)
    };
    let d = gap(cu, left <= EDGE, left + width >= 1.0 - EDGE)
        .min(gap(cv, top <= EDGE, top + height >= 1.0 - EDGE));
    if d == f64::INFINITY { 1.0 } else { smooth(d / FACE_CROP_BLEND) }
}

/// faceSegmentation.ts createClassSampler: inside the selected face's crop the crop probability,
/// fading to the global map over the crop's interior edges, and the global map unchanged everywhere
/// else or when the face has no crop. Passing no crops gives exactly the global sampler.
pub fn blended_sampler<'a>(
    mask: &'a Segmentation<'a>,
    crops: &'a [CropSegmentation<'a>],
    face_index: usize,
) -> ClassSampler<'a> {
    let entry = match crops.iter().find(|crop| crop.face_index as usize == face_index) {
        Some(entry) => entry,
        None => return global_sampler(mask),
    };
    let rect = (entry.left, entry.top, entry.width, entry.height);
    let (crop_width, crop_height) = (entry.masks_width, entry.masks_height);
    let crop_classes: &[&[f32]] = &entry.masks;
    Box::new(move |kind, u, v| {
        let (left, top, width, height) = rect;
        let w = crop_weight(entry, u, v);
        if w == 0.0 {
            return sample_class(mask, kind, u, v);
        }
        let inner = sample_class_planes(crop_classes, crop_width, crop_height, kind, (u - left as f64) / width as f64, (v - top as f64) / height as f64);
        if w == 1.0 {
            inner
        } else {
            sample_class(mask, kind, u, v) * (1.0 - w) + inner * w
        }
    })
}

/// skinMask.ts segmentSkin: skin probability from the segmentation, minus hair. Face and hair come from
/// the selected face's sampler; the body reads the global map directly (like sampleClass in TS).
pub fn segment_skin(sample: &ClassSampler, mask: &Segmentation, plane: &mut Plane, include_body: bool) {
    let (width, height) = (plane.width, plane.height);
    for y in 0..height {
        for x in 0..width {
            let u = (x as f64 + 0.5) / width as f64;
            let v = (y as f64 + 0.5) / height as f64;
            let face = sample(crate::skin::FACE_SKIN, u, v);
            let skin = if include_body { face.max(sample_class(mask, crate::skin::BODY_SKIN, u, v)) } else { face };
            let hair = sample(crate::skin::HAIR, u, v);
            plane.data[y * width + x] = (smooth((skin - 0.3) / 0.4) * (1.0 - smooth((hair - 0.25) / 0.4))) as f32;
        }
    }
}

/// skinMask.ts visibleFeatures: 1 where no other class (hair, body skin, clothes, others) covers the pixel.
pub fn visible_features(sample: &ClassSampler, width: usize, height: usize) -> Plane {
    let mut plane = Plane::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let u = (x as f64 + 0.5) / width as f64;
            let v = (y as f64 + 0.5) / height as f64;
            let covered = sample(crate::skin::HAIR, u, v)
                .max(sample(crate::skin::BODY_SKIN, u, v))
                .max(sample(crate::skin::CLOTHES, u, v))
                .max(sample(crate::skin::OTHERS, u, v));
            plane.data[y * width + x] = (1.0 - smooth((covered - 0.3) / 0.4)) as f32;
        }
    }
    plane
}

/// skinMask.ts hairFreePlane: 1 where there is no hair, falling to 0 as soon as the segmentation shows some.
pub fn hair_free_plane(sample: &ClassSampler, width: usize, height: usize) -> Plane {
    let mut plane = Plane::new(width, height);
    for y in 0..height {
        for x in 0..width {
            let u = (x as f64 + 0.5) / width as f64;
            let v = (y as f64 + 0.5) / height as f64;
            let hair = sample(crate::skin::HAIR, u, v);
            plane.data[y * width + x] = (1.0 - smooth((hair - 0.1) / 0.3)) as f32;
        }
    }
    plane
}
