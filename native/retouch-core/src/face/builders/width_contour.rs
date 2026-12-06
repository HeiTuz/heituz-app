use super::{pair, table, KeyInput};
use crate::face::context::{sides, At, FaceContext};
use crate::face::handle::{FeatureRegion, Handle, MaskKind};

pub fn build<'a>(ctx: &FaceContext<'a>, input: KeyInput) -> Vec<Handle<'a>> {
    let pairs = [pair(table("temple")), ctx.topo.width_ends, pair(&table("jawAngle").items()[1]),
        pair(&table("jaw").items()[0]), pair(&table("jaw").items()[2])];
    sides(input.left, input.right).flat_map(|side| {
        let gain = if side.value > 0.0 { 0.006 } else { 0.012 };
        let feather = 0.025 * ctx.face_width / ctx.width;
        let (left, right, group) = if side.sx > 0 {
            (ctx.centre_x + feather, 1.0, "faceWidth-contour-left")
        } else {
            (0.0, ctx.centre_x - feather, "faceWidth-contour-right")
        };
        let region = FeatureRegion {
            centre: [(left + right) / 2.0, 0.5], axes: [[1.0, 0.0], [0.0, 1.0]],
            half_size: [(right - left) / 2.0, 0.5], feather,
        };
        pairs.into_iter().zip([0.7, 1.0, 1.0, 0.85, 0.45]).map(move |([r, l], weight)| {
            let mut handle = Handle::from(ctx.translate(&At::Landmark(side.index(r, l)), side.sx as f64 * side.value * gain * weight, 0.0, 0.19));
            handle.region = Some(region);
            handle.group = Some(group);
            handle.mask_kind = Some(MaskKind::Head);
            handle
        })
    }).collect()
}
