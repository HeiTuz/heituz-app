//! `composeWarp` (warpMap.ts) for the lanes ported so far. Order: skip test, body displacement, torso length, body blobs, body head size, then
//! the faces (lowest index first), then body width, then the waist contour (and later the brush strokes).

use crate::body::blobs::{apply_body_blobs, blobs_active};
use crate::body::head_size::apply_body_head_size;
use crate::body::mapping::body_displacement;
use crate::body::torso::{apply_torso_length, torso_active};
use crate::body::waist::apply_waist_contour;
use crate::body::width::{apply_body_width, body_width_active};
use crate::detection::Detection;
use crate::face::apply_face_warp;
use crate::recipe::{parse_recipe, Recipe};
use crate::Error;

pub const MAP_WIDTH: usize = 256;
pub const MAP_HEIGHT: usize = 512;

pub struct WarpMap {
    /// MAP_WIDTH * MAP_HEIGHT * 2 floats: the source (x, y) in normalised coordinates for each output cell centre.
    pub data: Vec<f32>,
    pub width: usize,
    pub height: usize,
    pub height_scale: f32,
    /// Face index -> the gain the fold guard kept, only for faces it eased (warpMap.ts `faceRelax`); lowest face first. The gain stays f64.
    pub face_relax: Vec<(u32, f64)>,
}

/// 체형과 얼굴 형상 중 어느 쪽도 활성 상태가 아니면 맵이 없다. 활성 레시피는 검출이 없어도 기본 맵을 만든다.
pub fn compose_warp(recipe: &Recipe, detection: Option<&Detection>) -> Result<Option<WarpMap>, Error> {
    let body = &recipe.body;
    let faces = recipe.warp_faces();
    let shape = faces.iter().any(|face| face.shape_active());
    let head_size = body.head_size.unwrap_or(0.0);
    if head_size == 0.0 && !torso_active(body) && body.height.unwrap_or(0.0) == 0.0
        && !blobs_active(body) && body.legs == 0.0 && !body_width_active(body) && !shape
    {
        return Ok(None);
    }
    let (mut data, height_scale) = body_displacement(body, MAP_WIDTH, MAP_HEIGHT);
    apply_torso_length(&mut data, MAP_WIDTH, MAP_HEIGHT, body, detection);
    apply_body_blobs(&mut data, MAP_WIDTH, MAP_HEIGHT, body, detection);
    apply_body_head_size(&mut data, head_size, body.head_size_face.unwrap_or(recipe.face.selected as usize), detection);
    let mut face_relax = Vec::new();
    for face in faces {
        // A face with only tone values draws nothing into the map; skipping it saves the fold check (warpMap.ts 52-54).
        if !face.shape_active() {
            continue;
        }
        let gain = apply_face_warp(&mut data, MAP_WIDTH, MAP_HEIGHT, face, detection)?;
        if gain < 1.0 {
            face_relax.push((face.selected, gain));
        }
    }
    apply_body_width(&mut data, body, detection);
    apply_waist_contour(&mut data, body, detection);
    Ok(Some(WarpMap { data, width: MAP_WIDTH, height: MAP_HEIGHT, height_scale, face_relax }))
}

pub fn compose_recipe_json(recipe_json: &[u8], detection: Option<&Detection>) -> Result<Option<WarpMap>, Error> {
    compose_warp(&parse_recipe(recipe_json)?, detection)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::face::route::Ported;
    use crate::recipe::fixtures::{body, face, recipe};
    use crate::recipe::parse_recipe_with;

    fn face_zero() -> String {
        face(0, &[("jaw", "0")], "{}")
    }

    #[test]
    fn empty_recipe_has_no_map() {
        let json = recipe(&[("height", "0")], &face_zero(), "");
        assert!(compose_recipe_json(&json, None).unwrap().is_none());
    }

    /// warpMap.ts: a face (the selected one or another) with a shape value makes a map even with nothing else active, a tone-only one does
    /// not; no face stage is ported yet, so the face draws nothing into it and the fold guard has nothing to ease.
    #[test]
    fn a_face_with_a_shape_value_makes_a_map() {
        let all = |json: Vec<u8>| parse_recipe_with(&json, &Ported::ALL).unwrap();
        let drawn = |recipe: &Recipe| compose_warp(recipe, None).unwrap();
        let jaw = all(recipe(&[], &face(0, &[("jaw", "20")], "{}"), ""));
        assert!(drawn(&jaw).is_some_and(|map| map.face_relax.is_empty()));
        let other = format!(r#""2":{}"#, face(2, &[("eyeSize", "-20")], "{}"));
        assert!(drawn(&all(recipe(&[], &face_zero(), &other))).is_some());
        assert!(drawn(&all(recipe(&[], &face(0, &[("faceHighlight", "20")], "{}"), ""))).is_none());
        // the detection is not needed to get here, and a detection without the face's points or mask leaves the map as it is
        let det = Detection { original_w: 100, original_h: 100, ..Detection::default() };
        assert_eq!(compose_warp(&jaw, Some(&det)).unwrap().map(|map| map.data), drawn(&jaw).map(|map| map.data));
    }

    #[test]
    fn legs_draw_a_full_map() {
        let map = compose_recipe_json(&recipe(&[("legs", "1")], &face_zero(), ""), None).unwrap().unwrap();
        assert_eq!(map.data.len(), MAP_WIDTH * MAP_HEIGHT * 2);
        // plan 11: bodyDisplacement({...DEFAULT_BODY, legs: 1}).heightScale is 1.0629603862762451 (f32).
        assert_eq!(map.height_scale.to_bits(), 0x3f880f16);
        assert!(map.data.iter().all(|value| value.is_finite()));
    }

    #[test]
    fn bad_input_is_a_json_error() {
        let deep = format!("{}{}", "[".repeat(100), "]".repeat(100));
        let long = format!(r#"{{"body":{},"face":{},"pad":"{}"}}"#, body(&[("legs", "1")]), face_zero(), "a".repeat(crate::json::MAX_LEN));
        for input in [&b"{\"body\":"[..], b"not json", deep.as_bytes(), long.as_bytes()] {
            assert_eq!(compose_recipe_json(input, None).err(), Some(Error::Json));
        }
    }

    #[test]
    fn refused_recipes_are_unsupported() {
        for over in [("waistLeft", "0.5"), ("keepHeight", "true"), ("bodyWidth", "1"), ("thigh", "0.5")] {
            let json = recipe(&[("legs", "1"), over], &face_zero(), "");
            assert_eq!(compose_recipe_json(&json, None).err(), Some(Error::Unsupported), "{over:?}");
        }
    }
}
