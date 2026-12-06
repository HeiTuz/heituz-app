use super::{landmark, pair, table, Builder, KeyInput};
use crate::face::context::{sides, At, FaceContext};
use crate::face::handle::Handle;
use crate::js::js_hypot;

fn midpoint(ctx: &FaceContext<'_>, names: &[&str]) -> At {
    At::Point(ctx.mid(&names.iter().map(|name| landmark(name)).collect::<Vec<_>>()))
}

fn lips(ctx: &FaceContext<'_>) -> At {
    midpoint(ctx, &["upperLipTop", "upperLipInner", "lowerLipInner", "lowerLipBottom"])
}

fn pairs(name: &str) -> Vec<[usize; 2]> {
    table(name).items().iter().map(pair).collect()
}

#[derive(Clone, Copy)]
enum Motion { Out, In, Down }

fn moves<'a>(ctx: &FaceContext<'a>, input: KeyInput, pairs: &[[usize; 2]], motion: Motion, amount: f64, radius: f64) -> Vec<Handle<'a>> {
    sides(input.left, input.right).flat_map(|side| pairs.iter().map(move |&[right, left]| {
        let at = At::Landmark(side.index(right, left));
        let [u, v] = match motion {
            Motion::Out => [side.sx as f64 * amount * side.value, 0.0],
            Motion::In => {
                let centre = At::Point([ctx.centre_x, ctx.at(&at)[1]]);
                [ctx.delta(&at, &centre)[0] * amount * side.value, 0.0]
            }
            Motion::Down => [0.0, amount * side.value],
        };
        ctx.translate(&at, u, v, radius).into()
    })).collect()
}

fn linked(input: KeyInput) -> KeyInput {
    KeyInput { right: input.left, ..input }
}

fn unit_length([u, v]: [f64; 2]) -> f64 {
    let length = js_hypot(u, v);
    if length == 0.0 || length.is_nan() { 1.0 } else { length }
}

pub fn builder(key: &str) -> Option<Builder> {
    use Motion::*;
    let make: Builder = match key {
        "faceSize" => |ctx, input| {
            let [a, b] = ctx.topo.width_ends.map(At::Landmark);
            let centre = At::Point(ctx.mid(&[landmark("foreheadTop"), landmark("chin"), a, b]));
            table("faceSizeRing").items().iter().map(|index| {
                let at = At::Landmark(index.num() as usize);
                let p @ [u, v] = ctx.delta(&centre, &at);
                let length = unit_length(p);
                ctx.translate(&at, u / length * 0.06 * input.left, v / length * 0.06 * input.left, 0.24).into()
            }).collect()
        },
        "faceWidth" => |ctx, input| moves(ctx, input, &[ctx.topo.width_ends], Out, 0.0926, 0.22),
        "temple" => |ctx, input| moves(ctx, input, &[pair(table("temple")), pair(table("templeUpper"))], Out, 0.07, 0.2),
        "cheekbone" => |ctx, input| moves(ctx, input, &pairs("cheekbone"), Out, 0.05, 0.2),
        "jaw" => |ctx, input| moves(ctx, input, &pairs("jaw"), In, 0.1, 0.198),
        "vShape" => |ctx, input| moves(ctx, input, &pairs("vLine"), Out, -0.05, 0.2),
        "jawlineLength" => |ctx, input| moves(ctx, linked(input), &pairs("jawAngle"), Down, 0.06, 0.2),
        "hairline" => |ctx, input| vec![ctx.translate(&landmark("foreheadTop"), 0.0, -0.09 * input.left, 0.42).into()],
        "foreheadHeight" => |ctx, input| vec![ctx.stretch(&midpoint(ctx, &["foreheadTop", "noseBridgeTop"]), std::f64::consts::FRAC_PI_2, 0.22 * input.left, 0.0, 0.36).into()],
        "foreheadWidth" => forehead_width,
        "philtrum" => |ctx, input| vec![ctx.translate(&lips(ctx), 0.0, 0.05 * input.left, 0.26).into()],
        "middleSection" => |ctx, input| {
            let [a, b] = pair(table("noseWing")).map(At::Landmark);
            vec![
                ctx.translate(&At::Point(ctx.mid(&[landmark("noseBase"), a, b])), 0.0, 0.05 * input.left, 0.2).into(),
                ctx.translate(&landmark("noseBridgeTop"), 0.0, -0.025 * input.left, 0.18).into(),
            ]
        },
        "lowerSection" => |ctx, input| vec![
            ctx.translate(&landmark("chin"), 0.0, 0.07 * input.left, 0.22).into(),
            ctx.translate(&lips(ctx), 0.0, 0.035 * input.left, 0.26).into(),
        ],
        "chinTaper" => |ctx, input| moves(ctx, linked(input), &pairs("chinSides"), Out, -0.045, 0.16),
        "chinLength" => |ctx, input| vec![ctx.translate(&landmark("chin"), 0.0, 0.065 * input.left, 0.22).into()],
        "chinShape" => |ctx, input| vec![ctx.stretch(&landmark("chin"), 0.0, 0.25 * input.left, 0.0, 0.2).into()],
        "faceLift" => face_lift,
        "facePitch" => |ctx, input| vec![
            ctx.translate(&landmark("noseTip"), 0.0, 0.036 * input.left, 0.26).into(),
            ctx.translate(&landmark("noseBridgeTop"), 0.0, 0.041 * input.left, 0.26).into(),
            ctx.translate(&midpoint(ctx, &["upperLipInner", "lowerLipInner"]), 0.0, 0.034 * input.left, 0.26).into(),
            ctx.translate(&midpoint(ctx, &["noseBase"]), 0.0, 0.028 * input.left, 0.22).into(),
        ],
        _ => return None,
    };
    Some(make)
}

fn forehead_width<'a>(ctx: &FaceContext<'a>, input: KeyInput) -> Vec<Handle<'a>> {
    let shared = (input.left + input.right) / 2.0;
    let delta = (input.left - input.right) / 2.0;
    let [right, left] = pair(table("foreheadSide"));
    let mut handles = vec![ctx.stretch(&midpoint(ctx, &["foreheadTop", "noseBridgeTop"]), 0.0, 0.18 * shared, 0.0, 0.4).into()];
    handles.extend(sides(delta, -delta).map(|side| {
        let centre = ctx.mid(&[landmark("foreheadTop"), landmark("noseBridgeTop"), At::Landmark(side.index(right, left))]);
        ctx.stretch(&At::Point(centre), 0.0, 0.18 * side.value, 0.0, 0.4).into()
    }));
    handles.extend(moves(ctx, input, &[[right, left], pair(table("foreheadSideUpper"))], Motion::Out, 0.05, 0.2));
    handles
}

fn face_lift<'a>(ctx: &FaceContext<'a>, input: KeyInput) -> Vec<Handle<'a>> {
    let outer = pair(table("eyeOuter"));
    let inner = pair(table("eyeInner"));
    let [a, b] = [0, 1].map(|i| At::Point(ctx.mid(&[At::Landmark(outer[i]), At::Landmark(inner[i])])));
    let e @ [u, v] = ctx.delta(&a, &b);
    let length = unit_length(e);
    let mut handles = Vec::new();
    for side in sides(input.left, input.right) {
        let gain = if side.value > 0.0 { 1.5 } else { 1.0 };
        for row in table("faceLiftRows").items() {
            let amount = side.sx as f64 * row.get("strength").unwrap().num() * gain * side.value;
            for indices in row.get("pairs").unwrap().items() {
                let [right, left] = pair(indices);
                handles.push(ctx.translate(&At::Landmark(side.index(right, left)), amount * u / length, amount * v / length, 0.22).into());
            }
        }
    }
    handles
}
