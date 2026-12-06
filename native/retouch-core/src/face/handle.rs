//! Local inverse deformations in normalized image coordinates.

use crate::detection::Segmentation;
use crate::face::context::HandleGeometry;
use crate::face::mask::{probability, smooth};
use crate::js::{js_hypot, js_max};

#[derive(Clone, Copy)]
pub struct FeatureRegion {
    pub centre: [f64; 2],
    pub axes: [[f64; 2]; 2],
    pub half_size: [f64; 2],
    pub feather: f64,
}

impl FeatureRegion {
    fn weight(&self, x: f64, y: f64) -> f64 {
        let [dx, dy] = [x - self.centre[0], y - self.centre[1]];
        let [u, v] = [0, 1].map(|axis| {
            (dx * self.axes[axis][0] + dy * self.axes[axis][1]).abs() - self.half_size[axis]
        });
        1.0 - smooth(js_hypot(js_max(0.0, u), js_max(0.0, v)) / self.feather)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum MaskKind {
    Head,
    Skin,
}

#[derive(Clone)]
pub struct Handle<'a> {
    pub geometry: HandleGeometry,
    pub group: Option<&'static str>,
    pub mask_kind: Option<MaskKind>,
    pub flat_radius: f64,
    pub skin_mask: Option<Segmentation<'a>>,
    pub region: Option<FeatureRegion>,
    pub core_region: Option<FeatureRegion>,
    pub protected_regions: Vec<FeatureRegion>,
}

impl<'a> From<HandleGeometry> for Handle<'a> {
    fn from(geometry: HandleGeometry) -> Self {
        Self { geometry, group: None, mask_kind: None, flat_radius: 0.0, skin_mask: None, region: None,
            core_region: None, protected_regions: Vec::new() }
    }
}

impl Handle<'_> {
    pub fn moves(&self) -> bool {
        let g = &self.geometry;
        g.translation != [0.0; 2] || g.scale != 0.0 || g.matrix.is_some_and(|m| m != [0.0; 4])
    }

    pub fn scaled(&self, gain: f64) -> Self {
        let mut handle = self.clone();
        let g = &mut handle.geometry;
        g.translation = g.translation.map(|value| value * gain);
        g.scale *= gain;
        g.matrix = g.matrix.map(|m| m.map(|value| value * gain));
        handle
    }

    fn influence(&self, x: f64, y: f64, [ox, oy]: [f64; 2]) -> f64 {
        let distance = js_hypot(ox, oy);
        if distance >= 1.0 {
            return 0.0;
        }
        let local = self.region.map_or(1.0, |region| region.weight(x, y));
        let protected = self.protected_regions.iter().fold(0.0, |weight, region| js_max(weight, region.weight(x, y)));
        let skin = self.skin_mask.map_or(1.0, |mask| {
            smooth((probability(&mask, 3, x, y) - probability(&mask, 1, x, y) - 0.05) / 0.5)
        });
        let core = self.flat_radius;
        let core_protection = self.core_region.map_or(1.0, |region| 1.0 - region.weight(x, y));
        (1.0 - smooth((distance - core) / (1.0 - core))) * self.geometry.confidence * local * (1.0 - protected * core_protection) * skin
    }

    fn offset(&self, x: f64, y: f64) -> [f64; 2] {
        [(x - self.geometry.centre[0]) / self.geometry.radius[0], (y - self.geometry.centre[1]) / self.geometry.radius[1]]
    }

    pub fn shift(&self, x: f64, y: f64) -> [f64; 2] {
        let g = &self.geometry;
        let [px, py] = [x - g.centre[0], y - g.centre[1]];
        let [ox, oy] = self.offset(x, y);
        if ox >= 1.0 || ox <= -1.0 || oy >= 1.0 || oy <= -1.0 || (ox * ox + oy * oy).sqrt() >= 1.0 {
            return [x, y];
        }
        let strength = self.influence(x, y, [ox, oy]);
        let mut mx = g.translation[0] + px * g.scale;
        let mut my = g.translation[1] + py * g.scale;
        if let Some([a, b, c, d]) = g.matrix {
            mx += a * px + b * py;
            my += c * px + d * py;
        }
        [x - mx * strength, y - my * strength]
    }
}

pub fn compose_handles(mut x: f64, mut y: f64, mut handles: &[Handle<'_>]) -> [f64; 2] {
    while let Some(handle) = handles.first() {
        let Some(group) = handle.group else {
            [x, y] = handle.shift(x, y);
            handles = &handles[1..];
            continue;
        };
        let mut dx = 0.0;
        let mut dy = 0.0;
        let mut weight = 0.0;
        while let Some(handle) = handles.first().filter(|handle| handle.group == Some(group)) {
            let [sx, sy] = handle.shift(x, y);
            dx += sx - x;
            dy += sy - y;
            weight += handle.influence(x, y, handle.offset(x, y));
            handles = &handles[1..];
        }
        let divisor = js_max(1.0, weight);
        x += dx / divisor;
        y += dy / divisor;
    }
    [x, y]
}
