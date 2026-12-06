//! Placement of the local body blobs: bodyBlobGeometry.ts (`blobFrame`, `kernel`) with the fitted values of
//! referenceBodyBlobs.ts, both read from the generated tables (`BODY_BLOB_SPECS`, `REFERENCE_BODY_BLOBS`). Expressions keep the
//! TypeScript order. `seen` is bodyBlobGeometry.ts `seen`: visibility `?? 1` at least 0.6, the same test as torso.rs.

use crate::body::torso::seen;
use crate::detection::Point;
use crate::js::js_hypot;
use crate::tables::generated::{Value, BODY_BLOB_SPECS, REFERENCE_BODY_BLOBS};

/// A pose joint named by anatomy; `index` gives its MediaPipe pose index on one photo side.
#[derive(Clone, Copy)]
pub enum Joint {
    Shoulder,
    Elbow,
    Wrist,
    Hip,
    Knee,
    Ankle,
}

impl Joint {
    fn from_name(name: &str) -> Joint {
        match name {
            "shoulder" => Joint::Shoulder,
            "elbow" => Joint::Elbow,
            "wrist" => Joint::Wrist,
            "hip" => Joint::Hip,
            "knee" => Joint::Knee,
            "ankle" => Joint::Ankle,
            _ => panic!("unknown blob joint {name}"),
        }
    }

    /// `JOINT_NAMES[joint][side < 0 ? 1 : 0]`: the `left*` joint for side 1, the `right*` one for side -1.
    fn index(self, side: f64) -> usize {
        let [left, right] = match self {
            Joint::Shoulder => [11, 12],
            Joint::Elbow => [13, 14],
            Joint::Wrist => [15, 16],
            Joint::Hip => [23, 24],
            Joint::Knee => [25, 26],
            Joint::Ankle => [27, 28],
        };
        if side < 0.0 { right } else { left }
    }
}

/// `BlobSpec`: a blob at a joint, or along the segment `from`..`to` at fraction `t`.
pub enum Spec {
    At(Joint),
    Along { from: Joint, to: Joint, t: f64 },
}

/// `FittedBlob`: centre offset (`ou`, `ov`), kernel radius `r`, backward translation `t` and linear part `m`.
#[derive(Clone, Copy)]
pub struct Fitted {
    pub ou: f64,
    pub ov: f64,
    pub r: f64,
    pub t: [f64; 2],
    pub m: [f64; 4],
}

/// The blob frame in pixels: centre, unit `h` (half the shoulder span) and the unit vectors `eu` (away from the body) and `ev`.
pub struct Frame {
    pub cx: f64,
    pub cy: f64,
    pub h: f64,
    pub eu: [f64; 2],
    pub ev: [f64; 2],
}

/// `BODY_BLOB_SPECS[key].blobs`.
pub fn specs(key: &str) -> Vec<Spec> {
    let blobs = BODY_BLOB_SPECS.get(key).and_then(|spec| spec.get("blobs")).expect("blob spec");
    blobs
        .items()
        .iter()
        .map(|blob| match blob.get("at") {
            Some(at) => Spec::At(Joint::from_name(at.text())),
            None => Spec::Along {
                from: Joint::from_name(blob.get("from").expect("from").text()),
                to: Joint::from_name(blob.get("to").expect("to").text()),
                t: blob.get("t").expect("t").num(),
            },
        })
        .collect()
}

fn numbers(value: Option<&Value>) -> Vec<f64> {
    value.expect("fitted list").items().iter().map(Value::num).collect()
}

/// `REFERENCE_BODY_BLOBS[key][end]`, or `None` where the key has no fit for that end (the TypeScript record has no entry).
pub fn fitted(key: &str, negative: bool) -> Option<Vec<Fitted>> {
    let blobs = REFERENCE_BODY_BLOBS.get(key)?.get(if negative { "negative" } else { "positive" })?;
    let read = |blob: &Value| {
        let (t, m) = (numbers(blob.get("t")), numbers(blob.get("m")));
        Fitted {
            ou: blob.get("ou").expect("ou").num(),
            ov: blob.get("ov").expect("ov").num(),
            r: blob.get("r").expect("r").num(),
            t: [t[0], t[1]],
            m: [m[0], m[1], m[2], m[3]],
        }
    };
    Some(blobs.items().iter().map(read).collect())
}

/// Compact kernel (1 - d^2)^2 of a distance in radii.
pub fn kernel(distance: f64) -> f64 {
    if distance >= 1.0 {
        return 0.0;
    }
    let a = 1.0 - distance * distance;
    a * a
}

/// The frame of one blob on one side (-1 photo left, 1 photo right), in pixels; `None` when a joint is not visible.
pub fn blob_frame(pose: &[Point], spec: &Spec, side: f64, ou: f64, ov: f64) -> Option<Frame> {
    let left = seen(pose.get(12))?;
    let right = seen(pose.get(11))?;
    let h = js_hypot(right.x - left.x, right.y - left.y) / 2.0;
    if !(h > 1.0) {
        return None;
    }
    let pick = |joint: Joint| seen(pose.get(joint.index(side)));
    let (base, eu, ev) = match spec {
        Spec::At(joint) => {
            let point = pick(*joint)?;
            let e = [(right.x - left.x) / (2.0 * h), (right.y - left.y) / (2.0 * h)];
            ([point.x, point.y], [side * e[0], side * e[1]], [-e[1], e[0]])
        }
        Spec::Along { from, to, t } => {
            let (a, b) = (pick(*from)?, pick(*to)?);
            let length = js_hypot(b.x - a.x, b.y - a.y);
            if !(length > 1.0) {
                return None;
            }
            let ev = [(b.x - a.x) / length, (b.y - a.y) / length];
            let mut eu = [ev[1], -ev[0]];
            if eu[0] * side < 0.0 {
                eu = [-eu[0], -eu[1]];
            }
            ([a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t], eu, ev)
        }
    };
    Some(Frame { cx: base[0] + h * (ou * eu[0] + ov * ev[0]), cy: base[1] + h * (ou * eu[1] + ov * ev[1]), h, eu, ev })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pose(shoulder_x: [f64; 2], elbow: Point) -> Vec<Point> {
        let mut points = vec![Point { x: 0.0, y: 0.0, visibility: Some(0.0) }; 33];
        points[11] = Point { x: shoulder_x[0], y: 200.0, visibility: Some(0.9) };
        points[12] = Point { x: shoulder_x[1], y: 200.0, visibility: Some(0.9) };
        points[13] = elbow;
        points
    }

    #[test]
    fn the_generated_tables_have_every_blob_a_spec() {
        for key in ["shoulder", "trapezius", "neckWidth", "chest", "pelvis", "arm", "thigh", "shank"] {
            for negative in [false, true] {
                if let Some(list) = fitted(key, negative) {
                    assert_eq!(list.len(), specs(key).len(), "{key} {negative}");
                }
            }
        }
        assert!(fitted("shoulder", true).is_none());
        assert_eq!(fitted("arm", true).unwrap().len(), 3);
    }

    /// The shoulder span and a limb segment must be longer than 1 px; exactly 1 draws nothing, and a seen joint is at least 0.6.
    #[test]
    fn frames_need_more_than_one_pixel_and_a_seen_joint() {
        let elbow = Point { x: 300.0, y: 201.0, visibility: Some(0.6) };
        let arm = Spec::Along { from: Joint::Shoulder, to: Joint::Elbow, t: 0.5 };
        assert!(blob_frame(&pose([300.0, 100.0], elbow), &arm, 1.0, 0.0, 0.0).is_none(), "length exactly 1");
        let elbow = Point { x: 300.0, y: 201.5, visibility: Some(0.6) };
        assert!(blob_frame(&pose([300.0, 100.0], elbow), &arm, 1.0, 0.0, 0.0).is_some());
        let hidden = Point { visibility: Some(0.5), ..elbow };
        assert!(blob_frame(&pose([300.0, 100.0], hidden), &arm, 1.0, 0.0, 0.0).is_none());
        let at = Spec::At(Joint::Shoulder);
        assert!(blob_frame(&pose([102.0, 100.0], elbow), &at, 1.0, 0.0, 0.0).is_none(), "shoulder span 2 gives h exactly 1");
        assert!(blob_frame(&pose([102.5, 100.0], elbow), &at, 1.0, 0.0, 0.0).is_some());
    }
}
