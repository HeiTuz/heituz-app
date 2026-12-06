//! Port of ui/src/lib/retouch/skinSpots.ts: the blemish detector and its colour helpers.
//! cos/sin go through the crate's fdlibm (V8-shaped), round through js (tests/js_math.rs rules).

use super::js::{js_hypot, js_round};
use crate::skin::geometry::{blur_plane, Plane};

/// skinSpots.ts RgbaImage.
pub struct RgbaImage<'a> {
    pub data: &'a [u8],
    pub width: usize,
    pub height: usize,
}

/// skinSpots.ts SpotCandidate (kind is acne/freckle/mole).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SpotCandidate {
    pub x: f64,
    pub y: f64,
    pub r: f64,
    pub score: f64,
    pub kind: &'static str,
}

/// Blob radii as fractions of the face width (plan: 0.3 to 1.5 percent).
const RADII: [f64; 4] = [0.004, 0.008, 0.014, 0.022];
const MAX_SPOTS: usize = 120;
/// Below this red-to-green loss ratio a dot is acne.
const ACNE_RATIO: f64 = 0.45;
/// A dot at least this wide (face width fraction) and this much darker than its ring is a mole.
const MOLE_RADIUS: f64 = 0.0105;
const MOLE_DARKNESS: f64 = 0.1;

/// Rec.709 weights (colorMath.ts LUMA).
const LUMA: [f64; 3] = [0.2126, 0.7152, 0.0722];

fn green_plane(image: &RgbaImage) -> Plane {
    let mut plane = Plane::new(image.width, image.height);
    for i in 0..plane.data.len() {
        plane.data[i] = (image.data[i * 4 + 1] as f64 / 255.0) as f32;
    }
    plane
}

fn ring_min(skin: &Plane, x: f64, y: f64, radius: f64) -> f64 {
    let mut low = 1.0f64;
    for k in 0..8 {
        let angle = (k as f64) * std::f64::consts::PI / 4.0;
        let px = js_round(x + super::fdlibm::cos(angle) * radius) as i64;
        let py = js_round(y + super::fdlibm::sin(angle) * radius) as i64;
        let value = if px < 0 || py < 0 || px >= skin.width as i64 || py >= skin.height as i64 {
            0.0
        } else {
            skin.data[py as usize * skin.width + px as usize] as f64
        };
        low = low.min(value);
    }
    low
}

/// Spread of the green channel on a ring around the dot: a real blemish sits on flat skin.
fn ring_spread(image: &Plane, x: f64, y: f64, radius: f64) -> f64 {
    let mut low = 1.0f64;
    let mut high = 0.0f64;
    for k in 0..12 {
        let angle = (k as f64) * std::f64::consts::PI / 6.0;
        let px = (js_round(x + super::fdlibm::cos(angle) * radius) as i64).clamp(0, image.width as i64 - 1) as usize;
        let py = (js_round(y + super::fdlibm::sin(angle) * radius) as i64).clamp(0, image.height as i64 - 1) as usize;
        let v = image.data[py * image.width + px] as f64;
        low = low.min(v);
        high = high.max(v);
    }
    high - low
}

fn scan(image: &Plane, skin: &Plane, radius: f64, floor: f64) -> Vec<SpotCandidate> {
    let mut inner = image.clone();
    let mut outer = image.clone();
    blur_plane(&mut inner, radius * 0.6);
    blur_plane(&mut outer, radius * 2.2);
    let (width, height) = (image.width, image.height);
    let mut out = Vec::new();
    let step = (radius / 2.0).floor().max(1.0) as i64;
    let win = js_round(radius * 1.5).max(1.0) as i64;
    let win_u = win as usize;
    // skinSpots.ts visits candidate centres every step = floor(radius / 2) px (y += step,
    // x += step), so peaks between visited pixels stay undetected.
    for y in (win_u..height.saturating_sub(win_u)).step_by(step as usize) {
        for x in (win_u..width.saturating_sub(win_u)).step_by(step as usize) {
            let i = y * width + x;
            let response = outer.data[i] as f64 - inner.data[i] as f64;
            if response < floor || (skin.data[i] as f64) < 0.8 || ring_min(skin, x as f64, y as f64, radius * 2.5) < 0.5 {
                continue;
            }
            let mut peak = true;
            let mut dy = -win;
            'peak_check: while dy <= win {
                let mut dx = -win;
                while dx <= win {
                    let j = (i as i64 + dy * width as i64 + dx) as usize;
                    if outer.data[j] as f64 - inner.data[j] as f64 > response {
                        peak = false;
                        break 'peak_check;
                    }
                    dx += step;
                }
                dy += step;
            }
            if peak && ring_spread(image, x as f64, y as f64, radius * 2.2) <= (0.06f64).max(response * 1.5) {
                out.push(SpotCandidate { x: x as f64, y: y as f64, r: radius, score: response, kind: "freckle" });
            }
        }
    }
    out
}

fn centre_colour(image: &RgbaImage, x: usize, y: usize) -> [f64; 3] {
    let mut sum = [0.0f64; 3];
    for dy in -1i64..=1 {
        for dx in -1i64..=1 {
            let px = (x as i64 + dx).clamp(0, image.width as i64 - 1) as usize;
            let py = (y as i64 + dy).clamp(0, image.height as i64 - 1) as usize;
            for (c, s) in sum.iter_mut().enumerate() {
                *s += image.data[(py * image.width + px) * 4 + c] as f64 / 255.0 / 9.0;
            }
        }
    }
    sum
}

/// skinSpots.ts classifySpot: red is acne, big dark brown is a mole, the rest is a freckle.
pub fn classify_spot(image: &RgbaImage, spot: &SpotCandidate, face_width_px: f64) -> &'static str {
    let ring = ring_fill(image, spot.x, spot.y, spot.r);
    let centre = centre_colour(image, spot.x as usize, spot.y as usize);
    let loss_r = ring[0] - centre[0];
    let loss_g = ring[1] - centre[1];
    if loss_g > 0.01 && loss_r / loss_g < ACNE_RATIO {
        return "acne";
    }
    let darkness = ring[1] - centre[1];
    if spot.r >= MOLE_RADIUS * face_width_px && darkness >= MOLE_DARKNESS {
        "mole"
    } else {
        "freckle"
    }
}

/// skinSpots.ts ringFill: fill colour from a ring of neighbours; the middle half by brightness.
pub fn ring_fill(image: &RgbaImage, x: f64, y: f64, radius: f64) -> [f64; 3] {
    let mut samples: Vec<(f64, [f64; 3])> = Vec::new();
    for k in 0..16 {
        let a = (k as f64) * std::f64::consts::PI / 8.0;
        let px = (js_round(x + super::fdlibm::cos(a) * radius * 1.7) as i64).clamp(0, image.width as i64 - 1) as usize;
        let py = (js_round(y + super::fdlibm::sin(a) * radius * 1.7) as i64).clamp(0, image.height as i64 - 1) as usize;
        let i = (py * image.width + px) * 4;
        let rgb = [image.data[i] as f64 / 255.0, image.data[i + 1] as f64 / 255.0, image.data[i + 2] as f64 / 255.0];
        let luma = rgb[0] * LUMA[0] + rgb[1] * LUMA[1] + rgb[2] * LUMA[2];
        samples.push((luma, rgb));
    }
    samples.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    let middle = &samples[4..12];
    let mut fill = [0.0f64; 3];
    for (_, rgb) in middle {
        for c in 0..3 {
            fill[c] += rgb[c];
        }
    }
    [fill[0] / middle.len() as f64, fill[1] / middle.len() as f64, fill[2] / middle.len() as f64]
}

/// Finds small dark or red dots on skin: the difference of two blurs of the green channel at the
/// RADII radii, kept only well inside the skin mask and where no neighbour is stronger.
pub fn detect_blemishes(image: &RgbaImage, skin: &Plane, face_width_px: f64, floor: f64) -> Vec<SpotCandidate> {
    if face_width_px <= 0.0 {
        return Vec::new();
    }
    let green = green_plane(image);
    let mut found = Vec::new();
    for fraction in RADII {
        found.extend(scan(&green, skin, (fraction * face_width_px).max(1.2), floor));
    }
    found.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap());
    let mut kept: Vec<SpotCandidate> = Vec::new();
    for spot in found {
        if kept.len() >= MAX_SPOTS {
            break;
        }
        let separated = kept.iter().all(|other| js_hypot(other.x - spot.x, other.y - spot.y) > (other.r + spot.r) * 1.5);
        if separated {
            let mut spot = spot;
            spot.kind = classify_spot(image, &spot, face_width_px);
            kept.push(spot);
        }
    }
    kept
}
