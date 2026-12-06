//! W2, upper body, neck and waist length: `applyTorsoLength` from torsoLength.ts. Expressions keep the TypeScript order
//! (`a * b * c` is `(a * b) * c`); the map is f32, read `as f64` and stored `as f32`.

use crate::detection::{Detection, Point};
use crate::js::{js_max, js_min};
use crate::recipe::Body;

const TORSO_SHIFT: f64 = 0.06;
const ABOVE_HEAD: [f64; 2] = [0.21, 0.42];
const COLUMN: [f64; 2] = [1.2, 2.2];
const VISIBILITY_MIN: f64 = 0.6;
const NECK_SHIFT_NEGATIVE: f64 = 0.032;
const NECK_SHIFT_POSITIVE: f64 = 0.063;
const NECK_RAMP: [f64; 2] = [0.3, 0.75];
const NECK_COLUMN: [f64; 2] = [0.8, 1.2];
const WAIST_LENGTH_SHIFT: f64 = 0.044;
const WAIST_LENGTH_RAMP: [f64; 2] = [0.4, 0.8];
const TORSO_HEAD: [f64; 2] = [1.5, 2.4];
const TORSO_BODY: [f64; 2] = [1.0, 1.8];
const TORSO_BLEND: [f64; 2] = [0.0, 0.2];
const NECK_V1_RAMP: [f64; 2] = [0.35, 0.75];
const NECK_V1_BELOW_ROWS: [f64; 2] = [-0.3, 0.5];
const NECK_V1_BELOW_COLUMN: [f64; 2] = [0.3, 0.9];
const NECK_V1_ABOVE_ROWS: [f64; 2] = [0.6, 1.8];
const NECK_V1_ABOVE_COLUMN: [f64; 2] = [0.1, 0.8];

/// JS `a || 1` for a number: 0, -0 and NaN are falsy.
fn or_one(value: f64) -> f64 {
    if value == 0.0 || value.is_nan() { 1.0 } else { value }
}

pub(crate) fn smooth(edge0: f64, edge1: f64, value: f64) -> f64 {
    let t = js_max(0.0, js_min(1.0, (value - edge0) / or_one(edge1 - edge0)));
    t * t * (3.0 - 2.0 * t)
}

pub(crate) fn seen(point: Option<&Point>) -> Option<&Point> {
    point.filter(|point| point.visibility.unwrap_or(1.0) >= VISIBILITY_MIN)
}

fn column_shift(y: f64, shoulder: f64, top: f64, bottom: f64, amount: f64) -> f64 {
    if amount == 0.0 || y >= bottom {
        return 0.0;
    }
    if y >= top {
        return amount * (1.0 - (y - top) / (bottom - top));
    }
    amount * smooth(shoulder * ABOVE_HEAD[0], shoulder * ABOVE_HEAD[1], y)
}

fn unit(value: Option<f64>) -> f64 {
    js_max(-1.0, js_min(1.0, value.unwrap_or(0.0)))
}

fn lerp_band(a: [f64; 2], b: [f64; 2], k: f64) -> [f64; 2] {
    [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]
}

fn neck_column_band(version1: bool, t: f64) -> [f64; 2] {
    if !version1 {
        return NECK_COLUMN;
    }
    let below = lerp_band(NECK_COLUMN, NECK_V1_BELOW_COLUMN, smooth(NECK_V1_BELOW_ROWS[0], NECK_V1_BELOW_ROWS[1], t));
    lerp_band(below, NECK_V1_ABOVE_COLUMN, smooth(NECK_V1_ABOVE_ROWS[0], NECK_V1_ABOVE_ROWS[1], -t))
}

fn torso_column_v1(distance: f64, half: f64, y: f64, shoulder: f64, span: f64) -> f64 {
    if half <= 0.0 {
        return 1.0;
    }
    let k = smooth(shoulder + span * TORSO_BLEND[0], shoulder + span * TORSO_BLEND[1], y);
    let upper = 1.0 - smooth(half * TORSO_HEAD[0], half * TORSO_HEAD[1], distance);
    let lower = 1.0 - smooth(half * TORSO_BODY[0], half * TORSO_BODY[1], distance);
    upper * (1.0 - k) + lower * k
}

/// `bodyShiftActive` without `height` (compose.rs tests that): true when torso, neck length or waist length is non-zero.
pub fn torso_active(body: &Body) -> bool {
    body.torso != 0.0 || body.neck_length.unwrap_or(0.0) != 0.0 || body.waist_length.unwrap_or(0.0) != 0.0
}

/// Pose-derived geometry of one call: the shoulder line, waist, head height, and the torso axis and half width.
struct Geometry {
    shoulder: f64,
    waist: f64,
    span: f64,
    head: f64,
    axis: f64,
    half: f64,
}

/// One row's shifts: `wide` and `narrow` weigh the torso and neck columns, `torso_own` is the v1 torso part.
struct Row {
    y: f64,
    wide: f64,
    torso_own: f64,
    narrow: f64,
    neck_band: [f64; 2],
}

/// None when the shoulder-to-waist span is too short to move anything.
fn geometry(body: &Body, detection: Option<&Detection>) -> Option<Geometry> {
    let pose = detection.and_then(|detection| detection.poses.first());
    let point = |index: usize| pose.and_then(|pose| pose.get(index));
    let shoulders = seen(point(11)).zip(seen(point(12)));
    let shoulder = shoulders.map_or(body.neck, |(left, right)| (left.y + right.y) / 2.0);
    let waist = body.waist;
    let span = waist - shoulder;
    if !(span > 0.02) {
        return None;
    }
    let head = match (shoulders, seen(point(0))) {
        (Some(_), Some(nose)) if nose.y < shoulder => shoulder - nose.y,
        _ => 0.0,
    };
    let axis = shoulders.map_or(0.5, |(left, right)| (left.x + right.x) / 2.0);
    let half = shoulders.map_or(0.0, |(left, right)| (left.x - right.x).abs() / 2.0);
    Some(Geometry { shoulder, waist, span, head, axis, half })
}

/// The column loop of one row: `cells` is that row's `width * 2` cells, only the y of each is shifted.
fn shift_columns(cells: &mut [f32], width: usize, g: &Geometry, row: &Row) {
    let Row { y, wide, torso_own, narrow, neck_band } = *row;
    for x in 0..width {
        let distance = ((x as f64 + 0.5) / width as f64 - g.axis).abs();
        let column = if g.half > 0.0 { 1.0 - smooth(g.half * COLUMN[0], g.half * COLUMN[1], distance) } else { 1.0 };
        let neck_column = 1.0 - smooth(g.half * neck_band[0], g.half * neck_band[1], distance);
        let own = if torso_own == 0.0 { 0.0 } else { torso_own * torso_column_v1(distance, g.half, y, g.shoulder, g.span) };
        let shift = if own == 0.0 {
            wide * column + narrow * neck_column
        } else {
            own + wide * column + narrow * neck_column
        };
        if shift == 0.0 {
            continue;
        }
        let offset = x * 2 + 1;
        cells[offset] = js_max(0.0, js_min(1.0, cells[offset] as f64 + shift)) as f32;
    }
}

/// `applyTorsoLength`: `data` is the full-width row remap of `body_displacement`, so each row's source height is its first cell's y.
pub fn apply_torso_length(data: &mut [f32], width: usize, height: usize, body: &Body, detection: Option<&Detection>) {
    let (torso, neck, waist_length) = (unit(Some(body.torso)), unit(body.neck_length), unit(body.waist_length));
    if torso == 0.0 && neck == 0.0 && waist_length == 0.0 {
        return;
    }
    let Some(g) = geometry(body, detection) else { return };
    let (shoulder, waist, span, head) = (g.shoulder, g.waist, g.span, g.head);
    let neck_amount = if head > 0.0 { neck * (if neck < 0.0 { NECK_SHIFT_NEGATIVE } else { NECK_SHIFT_POSITIVE }) * span } else { 0.0 };
    let neck_v1 = body.neck_length_version == Some(1.0);
    let torso_v1 = body.torso_version == Some(1.0);
    let neck_ramp = if neck_v1 { NECK_V1_RAMP } else { NECK_RAMP };
    for row in 0..height {
        let y = data[row * width * 2 + 1] as f64;
        let torso_row = column_shift(y, shoulder, shoulder, waist, torso * TORSO_SHIFT * span);
        let waist_row = column_shift(
            y,
            shoulder,
            shoulder + span * WAIST_LENGTH_RAMP[0],
            shoulder + span * WAIST_LENGTH_RAMP[1],
            waist_length * WAIST_LENGTH_SHIFT * span,
        );
        let wide = if torso_v1 { waist_row } else { torso_row + waist_row };
        let narrow = if neck_amount == 0.0 {
            0.0
        } else {
            column_shift(y, shoulder, shoulder - head * (1.0 - neck_ramp[0]), shoulder - head * (1.0 - neck_ramp[1]), neck_amount)
        };
        let torso_own = if torso_v1 { torso_row } else { 0.0 };
        if wide == 0.0 && torso_own == 0.0 && narrow == 0.0 {
            continue;
        }
        let neck_band = if narrow == 0.0 { NECK_COLUMN } else { neck_column_band(neck_v1, (y - (shoulder - head)) / or_one(head)) };
        shift_columns(&mut data[row * width * 2..(row + 1) * width * 2], width, &g, &Row { y, wide, torso_own, narrow, neck_band });
    }
}
