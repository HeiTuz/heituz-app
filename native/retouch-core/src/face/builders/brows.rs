//! The brow builders of face/brows.ts.

use crate::face::context::{At, FaceContext, Side, sides};
use crate::face::handle::Handle;

use super::Builder;

fn brow_centre(ctx: &FaceContext<'_>, side: Side) -> At {
    let topo = &ctx.topo;
    let points = [
        side.index(topo.brow_outer[0], topo.brow_outer[1]),
        side.index(topo.brow_peak[0], topo.brow_peak[1]),
        side.index(topo.brow_inner[0], topo.brow_inner[1]),
        side.index(topo.brow_mid[0], topo.brow_mid[1]),
    ];
    At::Point(ctx.mid(&points.map(At::Landmark)))
}

pub fn builder(key: &str) -> Option<Builder> {
    let build: Builder = match key {
        "browThickness" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| Handle::from(ctx.stretch(&brow_centre(ctx, side), std::f64::consts::FRAC_PI_2, 0.25 * side.value, 0.0, 0.14)))
                .collect()
        },
        "browDistance" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| Handle::from(ctx.translate(&brow_centre(ctx, side), side.sx as f64 * 0.05 * side.value, 0.0, 0.18)))
                .collect()
        },
        "browTilt" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| Handle::from(ctx.spin(&brow_centre(ctx, side), -side.sx as f64 * 0.3 * side.value, 0.22)))
                .collect()
        },
        "browArch" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| {
                    let peak = side.index(ctx.topo.brow_peak[0], ctx.topo.brow_peak[1]);
                    Handle::from(ctx.translate(&At::Landmark(peak), 0.0, -0.035 * side.value, 0.12))
                })
                .collect()
        },
        "browPosition" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| Handle::from(ctx.translate(&brow_centre(ctx, side), 0.0, -0.06 * side.value, 0.2)))
                .collect()
        },
        _ => return None,
    };
    Some(build)
}
