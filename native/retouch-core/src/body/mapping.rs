//! W1, legs and height: `bodyMapping` and `bodyDisplacement` from bodyWarp.ts, with `legLengthStretchFromSlider` from
//! referenceRanges.ts. Expressions keep the TypeScript order; `Float32Array` slots are stored `as f32` and read back `as f64`.
//! `keepHeight` is a v1-excluded field (plan 3.5) refused by the recipe reader, so its compensation term is always 0 here.

use crate::js::{js_max, js_min};
use crate::recipe::Body;

const TRANSITION: f64 = 0.012;
const SAMPLES: usize = 2048;
const LEG_THIGH_START: f64 = 0.122;
const LEG_KNEE: f64 = 0.611;
const LEG_ANKLE: f64 = 0.939;
const LEG_THIGH_GAIN: f64 = 0.33;
const LEG_CALF_GAIN: f64 = 1.39;
const HEIGHT_STRETCH: f64 = 0.101;
/// REFERENCE_FLAG_RANGES[407] (referenceRanges.ts): params [0, 1], degrees [1, 1.255].
const FLAG_407_DEGREES: [f64; 2] = [1.0, 1.255];

fn smooth(a: f64, b: f64, y: f64) -> f64 {
    let t = js_max(0.0, js_min(1.0, (y - a) / (b - a)));
    t * t * (3.0 - 2.0 * t)
}

fn weight(y: f64, start: f64, end: f64) -> f64 {
    smooth(start - TRANSITION, start + TRANSITION, y) * (1.0 - smooth(end - TRANSITION, end + TRANSITION, y))
}

/// `legLengthStretchFromSlider`: clamp to 0..1, `piecewiseDegree` over flag 407, then `Math.max(degree, 1) - 1`.
fn leg_length_stretch_from_slider(slider: f64) -> f64 {
    let param = js_max(0.0, js_min(1.0, slider));
    // piecewiseDegree with params [0, 1]: span 1, so t = (param - 0) / 1.
    let degree = if 0.0 <= param && param <= 1.0 {
        let t = (param - 0.0) / (1.0 - 0.0);
        FLAG_407_DEGREES[0] + (FLAG_407_DEGREES[1] - FLAG_407_DEGREES[0]) * t
    } else {
        param
    };
    js_max(degree, 1.0) - 1.0
}

struct LegZones {
    thigh: f64,
    calf: f64,
    start: f64,
    knee: f64,
    ankle: f64,
}

fn leg_zones(body: &Body) -> LegZones {
    let span = body.feet - body.waist;
    // The legSegment/legReference gate is not here: both fields are refused by the recipe reader (plan 3.5).
    let stretch = leg_length_stretch_from_slider(body.legs);
    LegZones {
        start: body.waist + span * LEG_THIGH_START,
        knee: body.waist + span * LEG_KNEE,
        ankle: body.waist + span * LEG_ANKLE,
        thigh: stretch * LEG_THIGH_GAIN * body.leg_thigh.unwrap_or(1.0),
        calf: stretch * LEG_CALF_GAIN * body.leg_shin.unwrap_or(1.0),
    }
}

pub struct BodyMapping {
    pub inverse: Vec<f32>,
    pub forward: Vec<f32>,
    pub height_scale: f32,
}

pub fn body_mapping(body: &Body) -> BodyMapping {
    let mut forward = vec![0.0_f32; SAMPLES + 1];
    let legs = leg_zones(body);
    let height = HEIGHT_STRETCH * js_max(0.0, js_min(1.0, body.height.unwrap_or(0.0)));
    let samples = SAMPLES as f64;
    let compensation = 0.0_f64;
    let strength = 1.0_f64;
    let derivative = |y: f64| {
        1.0 + legs.thigh * strength * weight(y, legs.start, legs.knee)
            + legs.calf * strength * weight(y, legs.knee, legs.ankle)
            + compensation * strength * weight(y, body.feet, 1.0)
            + height * smooth(legs.start - TRANSITION, legs.start + TRANSITION, y)
    };
    for i in 1..=SAMPLES {
        let a = (i - 1) as f64 / samples;
        let b = i as f64 / samples;
        forward[i] = (forward[i - 1] as f64 + (derivative(a) + derivative(b)) / (2.0 * samples)) as f32;
    }
    if height > 0.0 {
        // The bottom edge stays: shift by everything the height term added, so the top rows leave the canvas.
        let term = |y: f64| height * smooth(legs.start - TRANSITION, legs.start + TRANSITION, y);
        let mut crop = 0.0_f64;
        for i in 1..=SAMPLES {
            crop += (term((i - 1) as f64 / samples) + term(i as f64 / samples)) / (2.0 * samples);
        }
        for slot in forward.iter_mut() {
            *slot = (*slot as f64 - crop) as f32;
        }
    }
    let height_scale = forward[SAMPLES];
    let mut inverse = vec![0.0_f32; SAMPLES + 1];
    let mut source = 0usize;
    while source < SAMPLES - 1 && (forward[source + 1] as f64) < 0.0 {
        source += 1;
    }
    for (i, slot) in inverse.iter_mut().enumerate() {
        let output = i as f64 * height_scale as f64 / samples;
        while source < SAMPLES - 1 && (forward[source + 1] as f64) < output {
            source += 1;
        }
        let span = forward[source + 1] as f64 - forward[source] as f64;
        *slot = js_min(1.0, (source as f64 + (output - forward[source] as f64) / span) / samples) as f32;
    }
    BodyMapping { inverse, forward, height_scale }
}

/// Pixel-centre backward coordinates (x, y) per cell, rows from the top.
pub fn body_displacement(body: &Body, width: usize, height: usize) -> (Vec<f32>, f32) {
    let BodyMapping { inverse, height_scale, .. } = body_mapping(body);
    let mut data = vec![0.0_f32; width * height * 2];
    let last = (inverse.len() - 1) as f64;
    for y in 0..height {
        let row = (y as f64 + 0.5) * last / height as f64;
        let first = js_min((inverse.len() - 2) as f64, row.floor()) as usize;
        let (lo, hi) = (inverse[first] as f64, inverse[first + 1] as f64);
        let source_y = (lo + (hi - lo) * (row - first as f64)) as f32;
        for x in 0..width {
            let offset = (y * width + x) * 2;
            data[offset] = ((x as f64 + 0.5) / width as f64) as f32;
            data[offset + 1] = source_y;
        }
    }
    (data, height_scale)
}
