//! The nose builders of face/nose.ts.

use crate::face::context::{At, FaceContext, Side};
use crate::face::handle::Handle;

use super::{Builder, together};

fn wing(ctx: &FaceContext<'_>, side: Side) -> At {
    At::Landmark(side.index(ctx.topo.nose_wing[0], ctx.topo.nose_wing[1]))
}

pub fn builder(key: &str) -> Option<Builder> {
    let build: Builder = match key {
        "noseSize" => |ctx, input| {
            let centre = At::Point(ctx.mid(&[
                At::Landmark(ctx.topo.nose_tip),
                At::Landmark(ctx.topo.nose_bridge),
                wing(ctx, Side { sx: -1, value: 0.0 }),
                wing(ctx, Side { sx: 1, value: 0.0 }),
            ]));
            vec![Handle::from(ctx.grow(&centre, 0.15 * input.left, 0.3))]
        },
        "noseLength" => |ctx, input| {
            let base = At::Point(ctx.mid(&[At::Landmark(ctx.topo.nose_base), At::Landmark(ctx.topo.nose_under)]));
            vec![
                Handle::from(ctx.translate(&At::Landmark(ctx.topo.nose_tip), 0.0, -0.05 * input.left, 0.16)),
                Handle::from(ctx.translate(&base, 0.0, -0.02 * input.left, 0.14)),
            ]
        },
        "noseShift" => |ctx, input| {
            [
                At::Landmark(ctx.topo.nose_tip),
                At::Landmark(ctx.topo.nose_bridge_low),
                wing(ctx, Side { sx: -1, value: 0.0 }),
                wing(ctx, Side { sx: 1, value: 0.0 }),
            ]
            .map(|at| Handle::from(ctx.translate(&at, 0.045 * input.left, 0.0, 0.17)))
            .into_iter()
            .collect()
        },
        "noseBridge" => |ctx, input| {
            let centre = At::Point(ctx.mid(&[
                At::Landmark(ctx.topo.nose_bridge_top),
                At::Landmark(ctx.topo.nose_bridge),
                At::Landmark(ctx.topo.nose_bridge_low),
            ]));
            vec![Handle::from(ctx.stretch(&centre, 0.0, 0.25 * input.left, 0.0, 0.1))]
        },
        "noseWidth" => |ctx, input| {
            together(input.left, |side| Handle::from(ctx.translate(&wing(ctx, side), side.sx as f64 * 0.035 * side.value, 0.0, 0.2)))
                .collect()
        },
        "noseTip" => |ctx, input| vec![Handle::from(ctx.grow(&At::Landmark(ctx.topo.nose_tip), 0.25 * input.left, 0.1))],
        _ => return None,
    };
    Some(build)
}
