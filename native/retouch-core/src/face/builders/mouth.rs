use super::{Builder, KeyInput, together};
use crate::face::context::{At, FaceContext, HandleGeometry};
use crate::face::handle::Handle;
use crate::tables::generated::MEDIAPIPE_478;

fn landmark(name: &str) -> At {
    At::Landmark(MEDIAPIPE_478.get(name).unwrap().num() as usize)
}

fn pair(name: &str) -> [usize; 2] {
    let items = MEDIAPIPE_478.get(name).unwrap().items();
    [items[0].num() as usize, items[1].num() as usize]
}

fn centre(ctx: &FaceContext<'_>) -> At {
    At::Point(ctx.mid(&[landmark("upperLipInner"), landmark("lowerLipInner")]))
}

fn lip(ctx: &FaceContext<'_>, name: &str, value: f64) -> HandleGeometry {
    ctx.stretch(&landmark(name), std::f64::consts::FRAC_PI_2, 0.3 * value, 0.0, 0.1)
}

pub fn builder(key: &str) -> Option<Builder> {
    let build: Builder = match key {
        "mouthSize" => |ctx, input| vec![ctx.grow(&centre(ctx), 0.15 * input.left, 0.3).into()],
        "mouthWidth" => |ctx, input| corners(ctx, input, false),
        "mouthVertical" => |ctx, input| vec![ctx.translate(&centre(ctx), 0.0, -0.06 * input.left, 0.27).into()],
        "mouthShift" => |ctx, input| vec![ctx.translate(&centre(ctx), 0.05 * input.left, 0.0, 0.27).into()],
        "lipMShape" => |ctx, input| {
            let [right, left] = pair("upperLipPeaks");
            vec![
                ctx.translate(&At::Landmark(right), 0.0, -0.018 * input.left, 0.07).into(),
                ctx.translate(&At::Landmark(left), 0.0, -0.018 * input.left, 0.07).into(),
                ctx.translate(&landmark("upperLipTop"), 0.0, 0.008 * input.left, 0.06).into(),
            ]
        },
        "mouthTilt" => |ctx, input| vec![ctx.spin(&centre(ctx), 0.2 * input.left, 0.3).into()],
        "upperLip" => |ctx, input| vec![lip(ctx, "upperLipInner", input.left).into()],
        "lowerLip" => |ctx, input| vec![lip(ctx, "lowerLipInner", input.left).into()],
        "smile" => |ctx, input| corners(ctx, input, true),
        _ => return None,
    };
    Some(build)
}

fn corners<'a>(ctx: &FaceContext<'a>, input: KeyInput, smile: bool) -> Vec<Handle<'a>> {
    let [right, left] = pair("mouthCorner");
    together(input.left, |side| {
        let at = At::Landmark(side.index(right, left));
        if smile {
            ctx.translate(&at, 0.0, -0.035 * side.value, 0.12)
        } else {
            ctx.translate(&at, side.sx as f64 * 0.04 * side.value, 0.0, 0.2)
        }
    }).map(Handle::from).collect()
}
