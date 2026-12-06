//! `route` against the measured key -> stage map (tests/fixtures/retouch-golden/face-stage-map.json, made by faceStageMap.mjs from the
//! unmodified TypeScript engine on the `pose` input): for each of the 57 keys, the latest recipe (`DEFAULT_FACE`), the oldest (no version
//! field), each one-version-at-a-time variant, and the left/right set apart, at the slider values the map was measured at, the stages
//! `route` names must be the ones the engine drew with. `route` never asks what is ported, so this is the "all stages ported" check.
//!
//! How the map reads: `keys.<key>.now` / `.legacy` are the stages for the latest / oldest recipe; `.ver.<field>=<value>` and
//! `.side.<right-only|left-only|split>` are listed only where they differ from `now`. A text is stages joined with `+`, `none` or `-`
//! (nothing drawn), or per sign (`-`, `+`) or per slider value.

use std::fs;

use retouch_core::face::recipe::{key_index, FaceRecipe};
use retouch_core::face::route::{face_stages, route, unported, Ported};
use retouch_core::json::{self, Value};
use retouch_core::recipe::FACE_KEYS;
use retouch_core::tables::generated::DEFAULT_FACE;

const MAP: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/fixtures/retouch-golden/face-stage-map.json");

fn set_field(face: &mut FaceRecipe, name: &str, value: Option<f64>) {
    let field = match name {
        "faceSizeVersion" => &mut face.face_size_version,
        "headZoomVersion" => &mut face.head_zoom_version,
        "rigidFeatureVersion" => &mut face.rigid_feature_version,
        "eyeSizeVersion" => &mut face.eye_size_version,
        "eyeSizeRightVersion" => &mut face.eye_size_right_version,
        "faceWidthVersion" => &mut face.face_width_version,
        "faceWidthRightVersion" => &mut face.face_width_right_version,
        "contourVersion" => &mut face.contour_version,
        "featureVersion" => &mut face.feature_version,
        other => panic!("unknown version field {other}"),
    };
    *field = value;
}

/// `DEFAULT_FACE` (faceKeys.ts): the latest version of every field.
fn latest() -> FaceRecipe {
    let mut face = FaceRecipe::blank(0);
    for (name, value) in DEFAULT_FACE.entries() {
        if name.ends_with("Version") {
            set_field(&mut face, name, Some(value.num()));
        }
    }
    face
}

/// `normalizeFace({ values: {} })`: a recipe saved before any version field. normalizeFace writes 1 for the three versions it always writes.
fn legacy() -> FaceRecipe {
    let mut face = FaceRecipe::blank(0);
    for name in ["faceSizeVersion", "eyeSizeVersion", "faceWidthVersion"] {
        set_field(&mut face, name, Some(1.0));
    }
    face
}

/// faceStageCases.mjs `faceWith`: one key set directly; the right side only moves when the key is unlinked.
fn face_with(base: &FaceRecipe, key: &str, value: f64, side: &str) -> FaceRecipe {
    let (i, mut face) = (key_index(key), base.clone());
    if side != "right" {
        face.values[i] = value;
    }
    if side != "left" && face.unlinked[i] {
        face.right[i] = Some(value);
    }
    face
}

/// `withFaceLink(DEFAULT_FACE, key, false)`: the key unlinked, its right value starting at the left one (0).
fn unlinked(key: &str) -> FaceRecipe {
    let mut face = latest();
    face.unlinked[key_index(key)] = true;
    face.right[key_index(key)] = Some(face.values[key_index(key)]);
    face
}

fn text_of(text: &Value, value: i64) -> String {
    match text {
        Value::String(text) => text.clone(),
        Value::Object(entries) if entries.iter().all(|(name, _)| name == "-" || name == "+") => {
            let Some(Value::String(text)) = text.get(if value < 0 { "-" } else { "+" }) else { panic!("no text for sign of {value}") };
            text.clone()
        }
        Value::Object(_) => match text.get(&value.to_string()) {
            Some(Value::String(text)) => text.clone(),
            other => panic!("no text for value {value}: {other:?}"),
        },
        other => panic!("odd stage text {other:?}"),
    }
}

/// The stage numbers of a text: `F2+F7` -> ["F2", "F7"]; `none` and `-` draw nothing.
fn stages_of(text: &str) -> Vec<String> {
    if text == "none" || text == "-" {
        return Vec::new();
    }
    text.split('+').map(str::to_string).collect()
}

fn routed(face: &FaceRecipe, key: &str) -> Vec<String> {
    let stages = route(face, key_index(key));
    // the whole-face answer agrees with the key's, and "all ported" is accepted, "nothing ported" refuses exactly a drawing key
    assert_eq!(face_stages(face), stages, "{key}");
    assert_eq!(unported(face, &Ported::ALL), None, "{key}");
    assert_eq!(unported(face, &Ported::NONE).is_some(), !stages.is_empty(), "{key}");
    let mut numbers: Vec<String> = stages.iter().map(|stage| stage.number().to_string()).collect();
    numbers.sort();
    numbers.dedup();
    numbers
}

fn array(value: &Value) -> &[Value] {
    let Value::Array(items) = value else { panic!("not an array") };
    items
}

fn object(value: &Value) -> &[(String, Value)] {
    let Value::Object(entries) = value else { panic!("not an object") };
    entries
}

fn numbers(value: &Value) -> Vec<i64> {
    array(value).iter().map(|item| match item { Value::Number(n) => *n as i64, other => panic!("not a number {other:?}") }).collect()
}

/// The map, the slider values it was measured at, and the number of combinations checked so far.
struct Check<'a> {
    keys: &'a Value,
    axes: &'a Value,
    bipolar: Vec<i64>,
    unipolar: Vec<i64>,
    checked: usize,
}

impl Check<'_> {
    fn same(&mut self, face: &FaceRecipe, key: &str, value: i64, expected: &Value, what: &str) {
        assert_eq!(routed(face, key), stages_of(&text_of(expected, value)), "{key} {what} at {value}");
        self.checked += 1;
    }

    /// The latest and the oldest recipe, every value.
    fn now_and_legacy(&mut self, key: &str, record: &Value, all: &[i64]) {
        for value in all {
            self.same(&face_with(&latest(), key, *value as f64, "both"), key, *value, record.get("now").unwrap(), "now");
            self.same(&face_with(&legacy(), key, *value as f64, "both"), key, *value, record.get("legacy").unwrap(), "legacy");
        }
    }

    /// One version field at a time, at the values the map measured them at (the ends; every value for contourVersion 2 and 3).
    fn versions(&mut self, key: &str, record: &Value, all: &[i64], ends: &[i64]) {
        for (field, values) in object(self.axes) {
            for version in array(values) {
                let version = match version { Value::Null => None, Value::Number(n) => Some(n.to_owned()), other => panic!("odd axis value {other:?}") };
                let name = format!("{field}={}", version.map_or("none".to_string(), |v| v.to_string()));
                let mut base = latest();
                set_field(&mut base, field, version);
                let measured = if name == "contourVersion=2" || name == "contourVersion=3" { all } else { ends };
                let expected = record.get("ver").and_then(|ver| ver.get(&name)).unwrap_or(record.get("now").unwrap());
                for value in measured {
                    self.same(&face_with(&base, key, *value as f64, "both"), key, *value, expected, &name);
                }
            }
        }
    }

    /// Left and right set apart (paired keys): each alone, and opposite signs on the two sides.
    fn sides(&mut self, key: &str, record: &Value, all: &[i64], ends: &[i64]) {
        let (side, now) = (record.get("side"), record.get("now").unwrap());
        for name in ["right-only", "left-only"] {
            let expected = side.and_then(|side| side.get(name)).unwrap_or(now);
            for value in ends {
                let face = face_with(&unlinked(key), key, *value as f64, if name == "right-only" { "right" } else { "left" });
                self.same(&face, key, *value, expected, name);
            }
        }
        for value in all.iter().filter(|v| **v > 0) {
            let face = face_with(&face_with(&unlinked(key), key, *value as f64, "left"), key, -*value as f64, "right");
            // an unrecorded split is the same as `now` (the map compared it at 100)
            let recorded = side.and_then(|side| side.get("split"));
            self.same(&face, key, if recorded.is_some() { *value } else { 100 }, recorded.unwrap_or(now), "split");
        }
    }
}

#[test]
fn every_key_routes_to_the_stages_the_engine_drew_with() {
    let map = json::parse(&fs::read(MAP).expect("face-stage-map.json")).expect("map JSON");
    let header = map.get("header").unwrap();
    let values = header.get("values").unwrap();
    let mut check = Check {
        keys: map.get("keys").unwrap(),
        axes: header.get("axes").unwrap(),
        bipolar: numbers(values.get("bipolar").unwrap()),
        unipolar: numbers(values.get("unipolar").unwrap()),
        checked: 0,
    };
    for key in FACE_KEYS {
        let record = check.keys.get(key).unwrap_or_else(|| panic!("map has no {key}"));
        let unipolar = matches!(record.get("range"), Some(Value::String(range)) if range == "0..100");
        let all = if unipolar { check.unipolar.clone() } else { check.bipolar.clone() };
        let ends: Vec<i64> = all.iter().copied().filter(|v| v.abs() == 100).collect();
        check.now_and_legacy(key, record, &all);
        check.versions(key, record, &all, &ends);
        if record.get("paired") == Some(&Value::Bool(true)) {
            check.sides(key, record, &all, &ends);
        }
    }
    println!("face_route: {} key x recipe x value combinations match the stage map", check.checked);
    assert!(check.checked > 1000, "{}", check.checked);
}
