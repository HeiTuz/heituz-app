//! The eye builders of face/eyes.ts: corners, lids and iris of each eye, plus the whole-eye resize the revised
//! `eyeSizeVersion` 2 path uses and the slider maths of `referenceRanges.ts` 49-55.

use crate::face::context::{At, FaceContext, Side, sides};
use crate::face::handle::Handle;
use crate::js::{js_hypot, js_max};

use super::{Builder, KeyInput};

/// `eyeWholeDegree`: + grows the eye 1.3 times faster than - shrinks it.
pub fn eye_whole_degree(slider: f64) -> f64 {
    slider * if slider > 0.0 { 1.3 } else { 1.0 }
}

/// `eyeWholeScale`: the content scale of the whole-eye handle at that degree.
pub fn eye_whole_scale(degree: f64) -> f64 {
    1.0 + 0.05 * degree
}

/// The eye's centre: the average of its corners and lids on one side.
fn eye_centre(ctx: &FaceContext<'_>, side: Side) -> At {
    let topo = &ctx.topo;
    let points = [
        side.index(topo.eye_outer[0], topo.eye_outer[1]),
        side.index(topo.eye_inner[0], topo.eye_inner[1]),
        side.index(topo.eye_lid_upper[0], topo.eye_lid_upper[1]),
        side.index(topo.eye_lid_lower[0], topo.eye_lid_lower[1]),
    ];
    At::Point(ctx.mid(&points.map(At::Landmark)))
}

/// The iris radius in face widths, the average distance of the four ring edge points from the iris centre.
fn iris_radius(ctx: &FaceContext<'_>, side: Side) -> f64 {
    let first = side.index(ctx.topo.iris_edge[0], ctx.topo.iris_edge[1]);
    let iris = side.index(ctx.topo.iris[0], ctx.topo.iris[1]);
    let radii = [0usize, 1, 2, 3].map(|k| {
        let delta = ctx.delta(&At::Landmark(iris), &At::Landmark(first + k));
        js_hypot(delta[0], delta[1])
    });
    radii.iter().sum::<f64>() / 4.0
}

fn with_flat_radius<'a>(geometry: crate::face::context::HandleGeometry, flat_radius: f64) -> Handle<'a> {
    let mut handle = Handle::from(geometry);
    handle.flat_radius = flat_radius;
    handle
}

/// `fullEyeSize`: the revised eye size, one whole-eye handle per side with a flat core.
pub fn full_eye_size<'a>(ctx: &FaceContext<'a>, input: KeyInput) -> Vec<Handle<'a>> {
    sides(input.left, input.right)
        .map(|side| {
            let degree = eye_whole_degree(side.value);
            let inverse_scale = 1.0 - 1.0 / eye_whole_scale(degree);
            with_flat_radius(ctx.grow(&eye_centre(ctx, side), inverse_scale, 0.19), 0.85)
        })
        .collect()
}

pub fn builder(key: &str) -> Option<Builder> {
    let build: Builder = match key {
        "eyeSize" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| Handle::from(ctx.grow(&eye_centre(ctx, side), 0.2 * side.value, 0.19)))
                .collect()
        },
        "eyeballSize" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| {
                    let radius = js_max(0.02, iris_radius(ctx, side));
                    let iris = side.index(ctx.topo.iris[0], ctx.topo.iris[1]);
                    Handle::from(ctx.grow(&At::Landmark(iris), 0.3 * side.value, radius * 2.4))
                })
                .collect()
        },
        "eyeHeight" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| Handle::from(ctx.stretch(&eye_centre(ctx, side), std::f64::consts::FRAC_PI_2, 0.3 * side.value, 0.0, 0.17)))
                .collect()
        },
        "eyeWidth" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| Handle::from(ctx.stretch(&eye_centre(ctx, side), 0.0, 0.2 * side.value, 0.0, 0.19)))
                .collect()
        },
        "eyeDistance" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| Handle::from(ctx.translate(&eye_centre(ctx, side), side.sx as f64 * 0.05 * side.value, 0.0, 0.19)))
                .collect()
        },
        _ => return position_builder(key),
    };
    Some(build)
}

fn position_builder(key: &str) -> Option<Builder> {
    let build: Builder = match key {
        "eyeInner" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| {
                    let inner = side.index(ctx.topo.eye_inner[0], ctx.topo.eye_inner[1]);
                    Handle::from(ctx.translate(&At::Landmark(inner), -side.sx as f64 * 0.04 * side.value, 0.0, 0.09))
                })
                .collect()
        },
        "eyeOuter" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| {
                    let outer = side.index(ctx.topo.eye_outer[0], ctx.topo.eye_outer[1]);
                    Handle::from(ctx.translate(&At::Landmark(outer), side.sx as f64 * 0.04 * side.value, 0.0, 0.09))
                })
                .collect()
        },
        "eyeTilt" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| Handle::from(ctx.spin(&eye_centre(ctx, side), -side.sx as f64 * 0.25 * side.value, 0.19)))
                .collect()
        },
        "eyePosition" => |ctx, input| {
            sides(input.left, input.right)
                .map(|side| Handle::from(ctx.translate(&eye_centre(ctx, side), 0.0, -0.04 * side.value, 0.19)))
                .collect()
        },
        _ => return None,
    };
    Some(build)
}
