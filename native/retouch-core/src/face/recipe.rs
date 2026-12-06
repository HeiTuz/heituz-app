//! The face part of the recipe JSON: what `normalizeFace` writes (faceKeys.ts `FaceAdjustment`) plus the value functions the
//! warp reads (`faceValue`, `faceGeometryVersion`, `faceActive`, warpMap.ts `shapeActive` and `warpFaces`).
//!
//! Version fields stay `Option<f64>` and their tests are written like the TypeScript ones (`?? 1`, `=== 2`, `(?? 0) >= n`), so a
//! recipe from before a field existed takes the older path exactly as it does there. The boundary takes only what `normalizeFace`
//! writes: a missing or mistyped field is -3 (TypeScript would read a hole as "active" or throw), a face key this struct does not
//! know is -4 like an unknown body key, and a key of `values` or `right` outside `FACE_KEYS` is ignored.

use crate::json::Value;
use crate::recipe::{number, FACE_KEYS};
use crate::tables::generated::PAIRED_FACE_KEYS;
use crate::Error;

pub const KEY_COUNT: usize = FACE_KEYS.len();
/// Every key of a normalized face object. Anything else is a field this core does not know (-4).
const FACE_FIELDS: [&str; 14] = [
    "selected", "values", "right", "unlinked", "faceSizeVersion", "headZoomVersion", "rigidFeatureVersion", "eyeSizeVersion",
    "eyeSizeRightVersion", "faceWidthVersion", "faceWidthRightVersion", "faceWidthBaseline", "contourVersion", "featureVersion",
];
/// Tone only (warpMap.ts shapeActive): never moves the map.
const TONE_ONLY_FACE_KEY: &str = "faceHighlight";

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WidthBaselineSide {
    pub value: f64,
    pub version: f64,
}

/// `faceWidthBaseline`: the left and right width the recipe had before one side was upgraded (faceKeys.ts `FaceWidthBaseline`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WidthBaseline {
    pub left: WidthBaselineSide,
    pub right: WidthBaselineSide,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
}

/// The keys with their own geometry versions (faceKeys.ts `PAIRED_GEOMETRY`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PairedGeometry {
    EyeSize,
    FaceWidth,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FaceRecipe {
    /// Index into the detected faces; for an `otherFaces` entry the key of the entry (warpMap.ts `warpFaces`).
    pub selected: u32,
    /// Linked value, and the person's left side when the key is unlinked; one slot per `FACE_KEYS` entry.
    pub values: [f64; KEY_COUNT],
    /// The person's right side; `None` where the recipe has no entry (`right[key] ?? ...`).
    pub right: [Option<f64>; KEY_COUNT],
    pub unlinked: [bool; KEY_COUNT],
    pub face_size_version: Option<f64>,
    pub head_zoom_version: Option<f64>,
    pub rigid_feature_version: Option<f64>,
    pub eye_size_version: Option<f64>,
    pub eye_size_right_version: Option<f64>,
    pub face_width_version: Option<f64>,
    pub face_width_right_version: Option<f64>,
    pub face_width_baseline: Option<WidthBaseline>,
    pub contour_version: Option<f64>,
    pub feature_version: Option<f64>,
}

impl FaceRecipe {
    /// All values 0, no version field (the oldest recipe).
    pub fn blank(selected: u32) -> Self {
        FaceRecipe {
            selected,
            values: [0.0; KEY_COUNT],
            right: [None; KEY_COUNT],
            unlinked: [false; KEY_COUNT],
            face_size_version: None,
            head_zoom_version: None,
            rigid_feature_version: None,
            eye_size_version: None,
            eye_size_right_version: None,
            face_width_version: None,
            face_width_right_version: None,
            face_width_baseline: None,
            contour_version: None,
            feature_version: None,
        }
    }

    /// `faceValue`: the value on one side; unpaired and linked keys give the same value on both.
    pub fn value(&self, key: usize, side: Side) -> f64 {
        if side == Side::Right && self.unlinked[key] {
            return self.right[key].unwrap_or(self.values[key]);
        }
        self.values[key]
    }

    /// `faceGeometryVersion`: `(side is right and unlinked ? right field : undefined) ?? main field ?? 1`.
    pub fn geometry_version(&self, key: PairedGeometry, side: Side) -> f64 {
        let (name, main, right) = match key {
            PairedGeometry::EyeSize => ("eyeSize", self.eye_size_version, self.eye_size_right_version),
            PairedGeometry::FaceWidth => ("faceWidth", self.face_width_version, self.face_width_right_version),
        };
        let own = if side == Side::Right && self.unlinked[key_index(name)] { right } else { None };
        own.or(main).unwrap_or(1.0)
    }

    fn has_value(&self, skip_tone: bool) -> bool {
        FACE_KEYS.iter().enumerate().any(|(i, key)| {
            !(skip_tone && *key == TONE_ONLY_FACE_KEY) && (self.values[i] != 0.0 || self.right[i].unwrap_or(0.0) != 0.0)
        })
    }

    /// `faceActive` (faceKeys.ts): any value, on either side, of any key.
    pub fn active(&self) -> bool {
        self.has_value(false)
    }

    /// `shapeActive` (warpMap.ts): the same without `faceHighlight`, which only tones.
    pub fn shape_active(&self) -> bool {
        self.has_value(true)
    }
}

/// Position of a face key in `FACE_KEYS`. Only the engine's own key names go through here, so a miss is a bug.
pub fn key_index(name: &str) -> usize {
    FACE_KEYS.iter().position(|key| *key == name).unwrap_or_else(|| panic!("unknown face key {name}"))
}

/// `warpFaces` (warpMap.ts): the selected face and every face of `otherFaces`, lowest index first. An entry at the selected index
/// is ignored there (`face` owns the index); the reader refuses such a recipe before it gets here.
pub fn warp_faces<'a>(face: &'a FaceRecipe, others: &'a [FaceRecipe]) -> Vec<&'a FaceRecipe> {
    let mut faces = vec![face];
    faces.extend(others.iter().filter(|other| other.selected != face.selected));
    faces.sort_by_key(|face| face.selected);
    faces
}

fn read_side(side: Option<&Value>) -> Result<WidthBaselineSide, Error> {
    match side {
        Some(entry @ Value::Object(_)) => match (entry.get("value"), entry.get("version")) {
            (Some(Value::Number(value)), Some(Value::Number(version))) => Ok(WidthBaselineSide { value: *value, version: *version }),
            _ => Err(Error::Json),
        },
        _ => Err(Error::Json),
    }
}

fn read_baseline(raw: Option<&Value>) -> Result<Option<WidthBaseline>, Error> {
    let Some(raw) = raw else { return Ok(None) };
    let Value::Object(_) = raw else { return Err(Error::Json) };
    Ok(Some(WidthBaseline { left: read_side(raw.get("left"))?, right: read_side(raw.get("right"))? }))
}

fn read_unlinked(raw: Option<&Value>) -> Result<[bool; KEY_COUNT], Error> {
    let Some(Value::Array(items)) = raw else { return Err(Error::Json) };
    let mut unlinked = [false; KEY_COUNT];
    for item in items {
        // normalizeFace keeps only PAIRED_FACE_KEYS here
        let Value::String(name) = item else { return Err(Error::Json) };
        if !PAIRED_FACE_KEYS.items().iter().any(|key| key.text() == name) {
            return Err(Error::Json);
        }
        unlinked[key_index(name)] = true;
    }
    Ok(unlinked)
}

/// One face of a normalized recipe. A `selected` that is no u32 is -3; the caller overrides it for an `otherFaces` entry.
pub fn read_face(face: &Value) -> Result<FaceRecipe, Error> {
    let Value::Object(entries) = face else { return Err(Error::Json) };
    if entries.iter().any(|(name, _)| !FACE_FIELDS.contains(&name.as_str())) {
        return Err(Error::Unsupported);
    }
    let Some(Value::Number(selected)) = face.get("selected") else { return Err(Error::Json) };
    if selected.fract() != 0.0 || *selected < 0.0 || *selected > u32::MAX as f64 {
        return Err(Error::Json);
    }
    let (Some(values @ Value::Object(_)), Some(right @ Value::Object(_))) = (face.get("values"), face.get("right")) else {
        return Err(Error::Json);
    };
    let mut out = FaceRecipe::blank(*selected as u32);
    for (i, key) in FACE_KEYS.iter().enumerate() {
        let Some(Value::Number(value)) = values.get(key) else { return Err(Error::Json) };
        out.values[i] = *value;
        out.right[i] = match right.get(key) {
            None => None,
            Some(Value::Number(value)) => Some(*value),
            Some(_) => return Err(Error::Json),
        };
    }
    out.unlinked = read_unlinked(face.get("unlinked"))?;
    out.face_size_version = number(face, "faceSizeVersion")?;
    out.head_zoom_version = number(face, "headZoomVersion")?;
    out.rigid_feature_version = number(face, "rigidFeatureVersion")?;
    out.eye_size_version = number(face, "eyeSizeVersion")?;
    out.eye_size_right_version = number(face, "eyeSizeRightVersion")?;
    out.face_width_version = number(face, "faceWidthVersion")?;
    out.face_width_right_version = number(face, "faceWidthRightVersion")?;
    out.face_width_baseline = read_baseline(face.get("faceWidthBaseline"))?;
    out.contour_version = number(face, "contourVersion")?;
    out.feature_version = number(face, "featureVersion")?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(edit: impl FnOnce(&mut FaceRecipe)) -> FaceRecipe {
        let mut face = FaceRecipe::blank(0);
        edit(&mut face);
        face
    }

    /// `faceValue`: only an unlinked key has a right side, and it falls back to the left value where the recipe has none.
    #[test]
    fn the_right_value_is_the_left_one_unless_the_key_is_unlinked_and_has_one() {
        let jaw = key_index("jaw");
        let linked = with(|face| (face.values[jaw], face.right[jaw]) = (30.0, Some(-30.0)));
        assert_eq!((linked.value(jaw, Side::Left), linked.value(jaw, Side::Right)), (30.0, 30.0));
        let apart = with(|face| (face.values[jaw], face.right[jaw], face.unlinked[jaw]) = (30.0, Some(-30.0), true));
        assert_eq!((apart.value(jaw, Side::Left), apart.value(jaw, Side::Right)), (30.0, -30.0));
        let missing = with(|face| (face.values[jaw], face.unlinked[jaw]) = (30.0, true));
        assert_eq!(missing.value(jaw, Side::Right), 30.0);
    }

    /// `faceGeometryVersion`: the right field only for an unlinked key's right side, then the main field, then 1.
    #[test]
    fn geometry_version_falls_back_from_the_right_field_to_the_main_one_to_1() {
        let eye = key_index("eyeSize");
        let face = with(|face| (face.eye_size_version, face.eye_size_right_version, face.unlinked[eye]) = (Some(2.0), Some(1.0), true));
        assert_eq!((face.geometry_version(PairedGeometry::EyeSize, Side::Left), face.geometry_version(PairedGeometry::EyeSize, Side::Right)), (2.0, 1.0));
        let linked = with(|face| (face.eye_size_version, face.eye_size_right_version) = (Some(2.0), Some(1.0)));
        assert_eq!(linked.geometry_version(PairedGeometry::EyeSize, Side::Right), 2.0);
        assert_eq!(FaceRecipe::blank(0).geometry_version(PairedGeometry::FaceWidth, Side::Right), 1.0);
        let only_right = with(|face| (face.face_width_right_version, face.unlinked[key_index("faceWidth")]) = (Some(3.0), true));
        assert_eq!((only_right.geometry_version(PairedGeometry::FaceWidth, Side::Left), only_right.geometry_version(PairedGeometry::FaceWidth, Side::Right)), (1.0, 3.0));
    }

    /// `faceActive` counts every key and the raw right value (unlinked or not); `shapeActive` leaves out the tone-only key.
    #[test]
    fn active_and_shape_active() {
        assert!(!FaceRecipe::blank(0).active());
        let tone = with(|face| face.values[key_index("faceHighlight")] = 5.0);
        assert!(tone.active() && !tone.shape_active());
        let right = with(|face| face.right[key_index("jaw")] = Some(-1.0));
        assert!(right.active() && right.shape_active());
        assert!(!with(|face| face.right[key_index("jaw")] = Some(0.0)).active());
    }

    #[test]
    fn warp_faces_skip_the_selected_index_in_other_faces() {
        let face = FaceRecipe::blank(2);
        let others = [FaceRecipe::blank(3), FaceRecipe::blank(2), FaceRecipe::blank(0)];
        assert_eq!(warp_faces(&face, &others).iter().map(|face| face.selected).collect::<Vec<_>>(), [0, 2, 3]);
    }
}
