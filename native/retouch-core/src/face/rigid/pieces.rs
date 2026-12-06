use super::*;

fn end_gain(key: &str, value: f64) -> f64 {
    let gain = match key {
        "philtrum" => [0.57, 0.65],
        "middleSection" => [0.75, 0.62],
        "lowerSection" => [0.74, 0.57],
        "noseShift" => [0.43, 0.37],
        "noseLength" => [1.0, 0.65],
        "noseTip" => [1.0, 0.61],
        "noseSize" => [0.76, 1.0],
        "mouthSize" => [0.78, 0.33],
        "mouthWidth" => [1.0, 0.71],
        "mouthVertical" => [0.67, 0.33],
        "mouthShift" => [0.59, 0.59],
        "browTilt" => [0.69, 1.0],
        "eyeOuter" => [0.4, 0.85],
        "lipMShape" => [1.0, 0.6],
        _ => return value,
    };
    value * gain[usize::from(value >= 0.0)]
}

pub(super) fn pieces_for(key: &str, raw: [f64; 2], g: &Geometry<'_>, frame: &FaceFrame<'_>) -> Vec<Piece> {
    let eyes = g.pair("eyeRing");
    let brows = g.pair("browRing");
    let fixed = [eyes.clone(), brows.clone()].concat();
    if matches!(key, "foreheadHeight" | "foreheadWidth" | "hairline") {
        return vec![forehead_piece(key, g, frame, fixed, raw)];
    }
    let values = raw.map(|v| end_gain(key, v / 100.0));
    if matches!(key, "browPosition" | "browDistance" | "browTilt" | "eyeInner" | "eyeOuter") {
        return eye_pieces(key, values, g, eyes, brows);
    }
    let amount = values[1];
    match key {
        "mouthVertical" | "mouthShift" | "mouthWidth" | "mouthTilt" | "mouthSize" |
        "upperLip" | "lowerLip" | "lipMShape" | "philtrum" => vec![mouth_piece(key, amount, g, fixed)],
        "chinShape" | "chinTaper" | "lowerSection" => chin_pieces(key, amount, g, fixed),
        _ => nose_pieces(key, amount, g, fixed),
    }
}

fn eye_pieces(key: &str, values: [f64; 2], g: &Geometry<'_>, eyes: [Polygon; 2], brows: [Polygon; 2]) -> Vec<Piece> {
    let (fw, down, right) = (g.fw, g.down, g.right);
    values
        .into_iter()
        .enumerate()
        .map(|(side, value)| {
            let out = [-1.0, 1.0][side];
            let brow = &brows[side];
            match key {
                "browPosition" => Piece::new(brow.clone(), 0.11 * fw, eyes.to_vec(), shift(down, -0.022 * fw * value)),
                "browDistance" => Piece::new(brow.clone(), 0.11 * fw, eyes.to_vec(), shift(right, out * 0.03 * fw * value)),
                "browTilt" => Piece::new(brow.clone(), 0.11 * fw, eyes.to_vec(), turn(centroid(brow), -out * 0.15 * value)),
                _ => {
                    let (way, falloff) = if key == "eyeInner" { (-1.0, 0.09) } else { (1.0, 0.065) };
                    let corner = g.ring(key)[side];
                    Piece::new(
                        vec![corner],
                        falloff * fw,
                        brows.to_vec(),
                        shift(right, out * way * 0.02 * fw * value),
                    )
                }
            }
        })
        .collect()
}

fn mouth_piece(key: &str, amount: f64, g: &Geometry<'_>, fixed: Vec<Polygon>) -> Piece {
    let (fw, down, right) = (g.fw, g.down, g.right);
    let nose = g.ring("noseRing");
    let lips = g.ring("lipsOuter");
    let mouth_centre = centroid(&lips);
    let lip_line = centroid(&[g.point("upperLipInner"), g.point("lowerLipInner")]);
    let depth = move |p| dot(sub(p, lip_line), down);
    let mut mouth_still = fixed;
    mouth_still.push(nose.clone());
    macro_rules! mouth {
        ($movement:expr) => {
            Piece::new(lips.clone(), 0.13 * fw, mouth_still.clone(), $movement)
        };
    }
    match key {
        "mouthVertical" => mouth!(shift(down, -0.04 * fw * amount)),
        "mouthShift" => mouth!(shift(right, 0.04 * fw * amount)),
        "mouthWidth" => mouth!(stretch(mouth_centre, right, 1.0 + 0.16 * amount)),
        "mouthTilt" => mouth!(turn(mouth_centre, 0.12 * amount)),
        "mouthSize" => mouth!(stretch_both(g, mouth_centre, 1.0 + 0.1 * amount)),
        "upperLip" => {
            let moved = stretch(lip_line, down, 1.0 + 0.2 * amount);
            mouth!(move |p| if depth(p) < 0.0 { moved(p) } else { p })
        }
        "lowerLip" => {
            let gain = if amount > 0.0 { 0.14 } else { 0.24 };
            let moved = stretch(lip_line, down, 1.0 + gain * amount);
            mouth!(move |p| if depth(p) > 0.0 { moved(p) } else { p })
        }
        "lipMShape" => {
            let peaks = g.ring("upperLipPeaks");
            mouth!(move |p| {
                let d = depth(p);
                if d >= 0.0 {
                    return p;
                }
                let near = peaks
                    .iter()
                    .map(|peak| smooth(1.0 - dot(sub(p, *peak), right).abs() / (0.09 * fw)))
                    .fold(f64::NEG_INFINITY, js_max);
                shift(down, 0.35 * d * amount * near)(p)
            })
        }
        "philtrum" => mouth!(shift(down, 0.05 * fw * amount)),
        _ => unreachable!("unknown rigid feature {key}"),
    }
}

fn chin_pieces(key: &str, amount: f64, g: &Geometry<'_>, fixed: Vec<Polygon>) -> Vec<Piece> {
    let (fw, down, right) = (g.fw, g.down, g.right);
    let nose = g.ring("noseRing");
    let lips = g.ring("lipsOuter");
    let chin_point = g.point("chin");
    let chin = landmark_table("chinSides")
        .items()
        .iter()
        .flat_map(|side| g.pick(side))
        .chain([chin_point])
        .collect::<Polygon>();
    let mut mouth_still = fixed;
    mouth_still.push(nose.clone());
    let mut chin_still = mouth_still.clone();
    chin_still.push(lips.clone());
    macro_rules! mouth {
        ($movement:expr) => {
            Piece::new(lips.clone(), 0.13 * fw, mouth_still.clone(), $movement)
        };
    }
    macro_rules! chin {
        ($movement:expr) => {
            Piece::new(chin.clone(), 0.24 * fw, chin_still.clone(), $movement).masked()
        };
    }
    let piece = match key {
        "chinShape" => chin!(stretch(chin_point, right, 1.0 + 0.22 * amount)),
        "chinTaper" => {
            let start = centroid(&chin);
            let gain = if amount > 0.0 { 0.42 } else { 0.2 };
            chin!(move |p| {
                let t = unit_interval(dot(sub(p, start), down) / (0.12 * fw) + 0.5);
                stretch(chin_point, right, 1.0 - gain * amount * t)(p)
            })
        }
        "lowerSection" => return vec![mouth!(shift(down, 0.035 * fw * amount)), chin!(shift(down, 0.07 * fw * amount))],
        _ => unreachable!("unknown rigid feature {key}"),
    };
    vec![piece]
}

fn nose_tip(g: &Geometry<'_>, amount: f64, mut nose_still: Vec<Polygon>) -> Piece {
    let tip = g.point("noseTipTop");
    nose_still.extend(g.ring("noseWing").into_iter().map(|p| vec![p]));
    Piece::new(
        vec![tip, g.point("noseTip"), g.point("noseBase")],
        0.1 * g.fw,
        nose_still,
        stretch_both(g, tip, 1.0 + 0.15 * amount),
    )
}

fn nose_pieces(key: &str, amount: f64, g: &Geometry<'_>, fixed: Vec<Polygon>) -> Vec<Piece> {
    let (fw, down, right) = (g.fw, g.down, g.right);
    let nose = g.ring("noseRing");
    let lips = g.ring("lipsOuter");
    let nose_centre = centroid(&nose);
    let nose_top = g.point("noseBridgeTop");
    let mut nose_still = fixed.clone();
    nose_still.push(lips.clone());
    macro_rules! nose {
        ($movement:expr) => {
            Piece::new(nose.clone(), 0.1 * fw, nose_still.clone(), $movement)
        };
    }
    let piece = match key {
        "noseBridge" => {
            let centre = g.point("noseBridge");
            let reach = 0.045 * fw;
            Piece::new(vec![nose_top, centre, g.point("noseBridgeLow")], 0.1 * fw, nose_still, move |p| {
                let lateral = dot(sub(p, centre), right);
                shift(right, 0.65 * amount * reach * js_tanh(lateral / reach))(p)
            })
        }
        "noseTip" => nose_tip(g, amount, nose_still),
        "facePitch" => {
            return vec![
                Piece::new(nose, 0.1 * fw, fixed.clone(), shift(down, 0.036 * fw * amount)),
                Piece::new(lips, 0.13 * fw, fixed, shift(down, 0.034 * fw * amount)),
            ]
        }
        "noseShift" => nose!(shift(right, 0.04 * fw * amount)),
        "noseWidth" => nose!(stretch(nose_centre, right, 1.0 + 0.1 * amount)),
        "noseLength" => nose!(stretch(nose_top, down, 1.0 - 0.1 * amount)),
        "noseSize" => nose!(stretch_both(g, nose_centre, 1.0 + 0.12 * amount)),
        "middleSection" => {
            return vec![
                Piece::new(lips, 0.13 * fw, fixed, shift(down, 0.05 * fw * amount)),
                nose!(stretch(nose_top, down, 1.0 + 0.12 * amount)),
            ]
        }
        _ => unreachable!("unknown rigid feature {key}"),
    };
    vec![piece]
}
