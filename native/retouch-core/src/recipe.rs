//! The recipe JSON (`{"body":…,"face":…,"otherFaces":…}`, the TypeScript `BodyAdjustment`/`FaceAdjustment`/`OtherFaces`
//! after `normalizeFace` and `JSON.stringify`) read into what the ported lanes need (plan 7.1).
//! A key this core does not draw yet, or a v1-excluded field (plan 3.5), is `Error::Unsupported` (-4) instead of being dropped.
//! The face half (the `FaceAdjustment` fields, which stage draws which key) is in `face/recipe.rs` and `face/route.rs`.
//! `waistContourLinked` is read as a boolean and dropped: it only links the two waist sliders in the panel (waistContour.ts and
//! warpMap.ts never read it).

use crate::face::recipe::{read_face, warp_faces, FaceRecipe};
use crate::face::route::{unported, Ported};
use crate::json::{self, Value};
use crate::Error;

/// The body fields the ported lanes read: W1 (legs and height), W2 (torso, neck and waist length), W3 (body width), W4 (the
/// local blob keys) and W5 (the waist contour; `None` is a key a recipe from before it existed does not have).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Body {
    pub head_size: Option<f64>,
    pub head_size_face: Option<usize>,
    pub neck: f64,
    pub torso: f64,
    pub neck_length: Option<f64>,
    pub neck_length_version: Option<f64>,
    pub torso_version: Option<f64>,
    pub waist_length: Option<f64>,
    pub legs: f64,
    pub waist: f64,
    pub feet: f64,
    pub height: Option<f64>,
    pub body_width: f64,
    pub leg_thigh: Option<f64>,
    pub leg_shin: Option<f64>,
    pub shoulder: Option<f64>,
    pub trapezius: Option<f64>,
    pub neck_width: Option<f64>,
    pub chest: Option<f64>,
    pub pelvis: Option<f64>,
    pub arm: Option<f64>,
    pub leg_width_version: Option<f64>,
    pub thigh: f64,
    pub shank: f64,
    pub waist_contour_left: Option<f64>,
    pub waist_contour_right: Option<f64>,
    /// `waistContourVersion`: only the exact value 1 selects the lower, shorter bulge (`version === 1`).
    pub waist_contour_version: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Recipe {
    pub body: Body,
    /// The selected face (`recipe.face`).
    pub face: FaceRecipe,
    /// `recipe.otherFaces`, in recipe order, each with `selected` set to its key.
    pub other_faces: Vec<FaceRecipe>,
}

impl Recipe {
    /// warpMap.ts `warpFaces`: the selected face and the other faces, lowest index first.
    pub fn warp_faces(&self) -> Vec<&FaceRecipe> {
        warp_faces(&self.face, &self.other_faces)
    }
}

/// Every `BodyAdjustment` key (bodyWarp.ts). Anything else is a key this core does not know.
const BODY_KEYS: [&str; 35] = [
    "headSize", "headSizeFace",
    "neck", "waist", "feet", "torso", "neckLength", "neckLengthVersion", "torsoVersion", "waistLength", "height",
    "shoulder", "trapezius", "neckWidth", "chest", "pelvis", "arm", "legWidthVersion", "legs", "bodyWidth",
    "bodyWidthVersion", "waistLeft", "waistRight", "thigh", "shank", "legThigh", "legShin", "legSegment", "legReference",
    "waistContourLeft", "waistContourRight", "waistContourLinked", "waistContourVersion", "keepHeight", "manual",
];
const BOOL_KEYS: [&str; 3] = ["keepHeight", "manual", "waistContourLinked"];
/// v1-excluded old fields (plan 3.5): a non-zero value is refused.
const EXCLUDED_NONZERO: [&str; 4] = ["waistLeft", "waistRight", "legThigh", "legShin"];
/// v1-excluded fields refused whenever present.
const EXCLUDED_PRESENT: [&str; 2] = ["legSegment", "legReference"];
/// `legWidthVersion` 1 draws `thigh` and `shank` with the W4 blobs. Any other version (a recipe from before it existed has none)
/// draws them with the old leg path of bodyWidth.ts, which is never ported (plan 3.5): a non-zero value there is refused.
const LEG_WIDTH_VERSION: f64 = 1.0;
/// The only `bodyWidthVersion` whose path is ported (plan 3.5); another one with a non-zero `bodyWidth` is refused.
const BODY_WIDTH_VERSION: f64 = 2.0;
/// Keys `normalizeBody` always writes (`BodyAdjustment` fields that are not optional). Their absence means the recipe was not normalized: -3.
const BODY_REQUIRED_NUMBERS: [&str; 10] = ["neck", "waist", "feet", "torso", "legs", "bodyWidth", "waistLeft", "waistRight", "thigh", "shank"];
const BODY_REQUIRED_BOOLS: [&str; 2] = ["keepHeight", "manual"];
/// Highest face index a recipe may carry (faceKeys.ts MAX_FACE_INDEX).
const MAX_FACE_INDEX: u32 = 64;
// FACE_KEYS_BEGIN (tests/retouch-golden-manifest.test.ts compares this list with faceKeys.ts FACE_KEYS, in order)
/// Every `FACE_KEYS` entry; `normalizeFace` always writes all of them into `values`.
pub const FACE_KEYS: [&str; 57] = [
    "faceSize", "faceWidth", "temple", "cheekbone", "jaw", "vShape", "jawlineLength", "hairline",
    "foreheadHeight", "foreheadWidth", "philtrum", "middleSection", "lowerSection", "chinTaper", "chinLength", "chinShape",
    "faceLift", "facePitch",
    "browThickness", "browDistance", "browTilt", "browArch", "browPosition",
    "eyeSize", "eyeballSize", "eyeHeight", "eyeWidth", "eyeDistance", "eyeInner", "eyeOuter", "eyeTilt", "eyePosition",
    "noseSize", "noseLength", "noseShift", "noseBridge", "noseWidth", "noseTip",
    "mouthSize", "mouthWidth", "mouthVertical", "mouthShift", "lipMShape", "mouthTilt", "upperLip", "lowerLip", "smile",
    "faceSymmetry", "eyeLevel", "eyeBalance",
    "neckLeft", "neckRight",
    "doubleChin", "cheekPlump", "foreheadPlump", "headZoom", "faceHighlight",
];
// FACE_KEYS_END

pub(crate) fn number(body: &Value, key: &str) -> Result<Option<f64>, Error> {
    match body.get(key) {
        None => Ok(None),
        Some(Value::Number(value)) => Ok(Some(*value)),
        Some(_) => Err(Error::Json),
    }
}

fn required(body: &Value, key: &str) -> Result<f64, Error> {
    number(body, key)?.ok_or(Error::Json)
}

/// The v1 refusals (plan 3.5), on a body whose types are already checked.
fn refuse_excluded(body: &Value) -> Result<(), Error> {
    if body.get("keepHeight") == Some(&Value::Bool(true)) {
        return Err(Error::Unsupported);
    }
    for key in EXCLUDED_NONZERO {
        if number(body, key)?.is_some_and(|value| value != 0.0) {
            return Err(Error::Unsupported);
        }
    }
    if EXCLUDED_PRESENT.iter().any(|key| body.get(key).is_some()) {
        return Err(Error::Unsupported);
    }
    if (required(body, "thigh")? != 0.0 || required(body, "shank")? != 0.0) && number(body, "legWidthVersion")? != Some(LEG_WIDTH_VERSION) {
        return Err(Error::Unsupported);
    }
    // At 0 the shape draws nothing in any version, so only a drawing slider needs the ported version.
    if required(body, "bodyWidth")? != 0.0 && number(body, "bodyWidthVersion")? != Some(BODY_WIDTH_VERSION) {
        return Err(Error::Unsupported);
    }
    Ok(())
}

fn read_head_size(body: &Value) -> Result<(Option<f64>, Option<usize>), Error> {
    let head_size = number(body, "headSize")?.filter(|size| *size != 0.0).map(|size| size.clamp(-1.0, 1.0));
    let owner = number(body, "headSizeFace")?
        .filter(|index| head_size.is_some() && *index >= 0.0 && index.fract() == 0.0)
        // 표현 범위 밖 번호도 소유자가 있는 상태다. None이면 선택한 얼굴로 잘못 대체된다.
        .map(|index| index as usize);
    Ok((head_size, owner))
}

fn read_body(body: &Value) -> Result<Body, Error> {
    let Value::Object(entries) = body else { return Err(Error::Json) };
    for (key, value) in entries {
        if !BODY_KEYS.contains(&key.as_str()) {
            return Err(Error::Unsupported);
        }
        let typed = if BOOL_KEYS.contains(&key.as_str()) { matches!(value, Value::Bool(_)) } else { matches!(value, Value::Number(_)) };
        if !typed {
            return Err(Error::Json);
        }
    }
    if BODY_REQUIRED_NUMBERS.iter().any(|key| number(body, key).ok().flatten().is_none())
        || BODY_REQUIRED_BOOLS.iter().any(|key| !matches!(body.get(key), Some(Value::Bool(_))))
    {
        return Err(Error::Json);
    }
    refuse_excluded(body)?;
    let (head_size, head_size_face) = read_head_size(body)?;
    Ok(Body {
        head_size,
        head_size_face,
        neck: required(body, "neck")?,
        torso: required(body, "torso")?,
        neck_length: number(body, "neckLength")?,
        neck_length_version: number(body, "neckLengthVersion")?,
        torso_version: number(body, "torsoVersion")?,
        waist_length: number(body, "waistLength")?,
        legs: required(body, "legs")?,
        waist: required(body, "waist")?,
        feet: required(body, "feet")?,
        height: number(body, "height")?,
        body_width: required(body, "bodyWidth")?,
        leg_thigh: number(body, "legThigh")?,
        leg_shin: number(body, "legShin")?,
        shoulder: number(body, "shoulder")?,
        trapezius: number(body, "trapezius")?,
        neck_width: number(body, "neckWidth")?,
        chest: number(body, "chest")?,
        pelvis: number(body, "pelvis")?,
        arm: number(body, "arm")?,
        leg_width_version: number(body, "legWidthVersion")?,
        thigh: required(body, "thigh")?,
        shank: required(body, "shank")?,
        waist_contour_left: number(body, "waistContourLeft")?,
        waist_contour_right: number(body, "waistContourRight")?,
        waist_contour_version: number(body, "waistContourVersion")?,
    })
}

/// `parse_recipe_with` for the stages that are ported today (the stage files' `PORTED` switches).
pub fn parse_recipe(input: &[u8]) -> Result<Recipe, Error> {
    parse_recipe_with(input, &Ported::current())
}

/// A face whose keys reach a stage that is not in `ported` is refused with -4 (plan 7.1: a half-ported core must not drop a key
/// silently). The tone-only `faceHighlight` and a face with no value reach no stage.
fn read_checked_face(face: &Value, ported: &Ported) -> Result<FaceRecipe, Error> {
    let face = read_face(face)?;
    match unported(&face, ported) {
        Some(_) => Err(Error::Unsupported),
        None => Ok(face),
    }
}

pub fn parse_recipe_with(input: &[u8], ported: &Ported) -> Result<Recipe, Error> {
    let root = json::parse(input).map_err(|_| Error::Json)?;
    let Value::Object(_) = root else { return Err(Error::Json) };
    let body = read_body(root.get("body").ok_or(Error::Json)?)?;
    let face = read_checked_face(root.get("face").ok_or(Error::Json)?, ported)?;
    let mut other_faces = Vec::new();
    match root.get("otherFaces") {
        None => {}
        Some(Value::Object(faces)) => {
            // A name that is not a canonical index 0..=64, or the selected index, never appears in a normalized recipe.
            for (name, entry) in faces {
                let index = name.parse::<u32>().ok().filter(|index| index.to_string() == *name && *index <= MAX_FACE_INDEX);
                let Some(index) = index.filter(|index| *index != face.selected) else { return Err(Error::Json) };
                // `warpFaces` gives an entry the index of its key, whatever its own `selected` says.
                other_faces.push(FaceRecipe { selected: index, ..read_checked_face(entry, ported)? });
            }
        }
        Some(_) => return Err(Error::Json),
    }
    Ok(Recipe { body, face, other_faces })
}

/// Normalized recipe text for the unit tests here and in compose.rs. An override value of "-" removes that key.
#[cfg(test)]
pub(crate) mod fixtures {
    use super::FACE_KEYS;

    fn object(defaults: Vec<(String, String)>, over: &[(&str, &str)]) -> String {
        let mut entries = defaults;
        for (key, value) in over {
            entries.retain(|(name, _)| name != key);
            if *value != "-" {
                entries.push((key.to_string(), value.to_string()));
            }
        }
        format!("{{{}}}", entries.iter().map(|(key, value)| format!("\"{key}\":{value}")).collect::<Vec<_>>().join(","))
    }

    pub fn body(over: &[(&str, &str)]) -> String {
        let defaults = [
            ("neck", "0.2"), ("waist", "0.5"), ("feet", "0.9"), ("torso", "0"), ("legs", "0"), ("bodyWidth", "0"),
            ("waistLeft", "0"), ("waistRight", "0"), ("thigh", "0"), ("shank", "0"), ("keepHeight", "false"), ("manual", "false"),
        ];
        object(defaults.iter().map(|(key, value)| (key.to_string(), value.to_string())).collect(), over)
    }

    pub fn face(selected: u32, over: &[(&str, &str)], right: &str) -> String {
        let values = object(FACE_KEYS.iter().map(|key| (key.to_string(), "0".to_string())).collect(), over);
        format!(r#"{{"selected":{selected},"values":{values},"right":{right},"unlinked":[]}}"#)
    }

    pub fn recipe(body_over: &[(&str, &str)], face: &str, other: &str) -> Vec<u8> {
        format!(r#"{{"body":{},"face":{face},"otherFaces":{{{other}}}}}"#, body(body_over)).into_bytes()
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::{body, face, recipe};
    use super::*;

    fn face0(over: &[(&str, &str)]) -> String {
        face(0, over, "{}")
    }

    #[test]
    fn normalizes_head_size_and_owner() {
        for (size, owner, expected_size, expected_owner) in [
            ("-", "7", None, None), ("-0", "7", None, None),
            ("2", "0", Some(1.0), Some(0)), ("-2", "7", Some(-1.0), Some(7)),
            ("0.25", "-", Some(0.25), None), ("0.25", "-1", Some(0.25), None),
            ("0.25", "1.5", Some(0.25), None), ("1", "1e100", Some(1.0), Some(usize::MAX)),
        ] {
            let body = parse_recipe(&recipe(&[("headSize", size), ("headSizeFace", owner)], &face0(&[]), "")).unwrap().body;
            assert_eq!((body.head_size, body.head_size_face), (expected_size, expected_owner), "{size}, {owner}");
        }
        for key in ["headSize", "headSizeFace"] {
            assert_eq!(parse_recipe(&recipe(&[(key, r#""1""#)], &face0(&[]), "")), Err(Error::Json));
        }
    }

    #[test]
    fn reads_w1_to_w5_fields() {
        let over = [
            ("height", "0.5"), ("legThigh", "0"), ("torso", "-0.5"), ("neckLength", "1"), ("torsoVersion", "1"), ("bodyWidth", "-1"),
            ("bodyWidthVersion", "2"), ("shoulder", "0.5"), ("chest", "-1"), ("arm", "0"), ("legWidthVersion", "1"), ("thigh", "-0.25"),
            ("waistContourLeft", "0.5"), ("waistContourRight", "-1"), ("waistContourLinked", "false"), ("waistContourVersion", "1"),
        ];
        let parsed = parse_recipe(&recipe(&over, &face0(&[]), "")).unwrap();
        let expected = Body {
            neck: 0.2, torso: -0.5, neck_length: Some(1.0), torso_version: Some(1.0), waist: 0.5, feet: 0.9, height: Some(0.5),
            body_width: -1.0, leg_thigh: Some(0.0), shoulder: Some(0.5), chest: Some(-1.0), arm: Some(0.0), leg_width_version: Some(1.0),
            thigh: -0.25, waist_contour_left: Some(0.5), waist_contour_right: Some(-1.0), waist_contour_version: Some(1.0), ..Body::default()
        };
        assert_eq!(parsed.body, expected);
    }

    #[test]
    fn refuses_unported_and_excluded_fields() {
        for over in [("waistLeft", "0.5"), ("waistRight", "-1"), ("keepHeight", "true"), ("legThigh", "1"), ("legSegment", "0"), ("brand", "1")] {
            assert_eq!(parse_recipe(&recipe(&[over], &face0(&[]), "")), Err(Error::Unsupported), "{over:?}");
        }
    }

    /// A face key is refused while no stage that draws it is ported, wherever it sits (a value, an unlinked right value, another face).
    #[test]
    fn a_face_key_is_refused_until_its_stage_is_ported() {
        let none = |json: Vec<u8>| parse_recipe_with(&json, &Ported::NONE);
        assert_eq!(none(recipe(&[], &face0(&[("jaw", "0.5")]), "")), Err(Error::Unsupported));
        let right_only = face(0, &[], r#"{"jaw":0.5}"#).replace(r#""unlinked":[]"#, r#""unlinked":["jaw"]"#);
        assert_eq!(none(recipe(&[], &right_only, "")), Err(Error::Unsupported));
        // a right value on a key that is not unlinked is never read by a stage (faceValue ignores it): the map is drawn without it
        assert!(none(recipe(&[], &face(0, &[], r#"{"jaw":0.5}"#), "")).is_ok());
        let other = format!(r#""1":{}"#, face(1, &[("jaw", "0.5")], "{}"));
        assert_eq!(none(recipe(&[], &face0(&[]), &other)), Err(Error::Unsupported));
        // the oldest recipe draws jaw with handles; a ported set that holds that group accepts it
        let handles = Ported { f2_groups: &["shape"], ..Ported::NONE };
        assert!(parse_recipe_with(&recipe(&[], &face0(&[("jaw", "0.5")]), ""), &handles).is_ok());
        assert_eq!(parse_recipe_with(&recipe(&[], &face0(&[("noseSize", "0.5")]), ""), &handles), Err(Error::Unsupported));
        // with a contourVersion jaw moves to F6
        let ruled = face0(&[("jaw", "0.5")]).replace(r#""unlinked":[]"#, r#""unlinked":[],"contourVersion":5"#);
        assert_eq!(parse_recipe_with(&recipe(&[], &ruled, ""), &handles), Err(Error::Unsupported));
        assert!(parse_recipe_with(&recipe(&[], &ruled, ""), &Ported { f6: true, ..Ported::NONE }).is_ok());
        assert!(parse_recipe_with(&recipe(&[], &ruled, ""), &Ported::ALL).is_ok());
    }

    #[test]
    fn reads_the_face_fields() {
        let version_fields = r#""unlinked":["jaw","eyeSize"],"faceSizeVersion":3,"headZoomVersion":2,"rigidFeatureVersion":1,"eyeSizeVersion":2,"eyeSizeRightVersion":1,"faceWidthVersion":4,"faceWidthRightVersion":3,"contourVersion":5,"featureVersion":4,"faceWidthBaseline":{"left":{"value":-30,"version":3},"right":{"value":20,"version":2}}"#;
        let text = face(2, &[("jaw", "-30"), ("faceHighlight", "7")], r#"{"jaw":40,"unknownKey":1}"#).replace(r#""unlinked":[]"#, version_fields);
        let parsed = parse_recipe_with(&recipe(&[], &text, ""), &Ported::ALL).unwrap().face;
        let jaw = crate::face::recipe::key_index("jaw");
        assert_eq!((parsed.selected, parsed.values[jaw], parsed.right[jaw]), (2, -30.0, Some(40.0)));
        assert!(parsed.unlinked[jaw] && parsed.unlinked[crate::face::recipe::key_index("eyeSize")] && !parsed.unlinked[0]);
        let versions = [parsed.face_size_version, parsed.head_zoom_version, parsed.rigid_feature_version, parsed.eye_size_version, parsed.eye_size_right_version,
            parsed.face_width_version, parsed.face_width_right_version, parsed.contour_version, parsed.feature_version];
        assert_eq!(versions, [3.0, 2.0, 1.0, 2.0, 1.0, 4.0, 3.0, 5.0, 4.0].map(Some));
        let baseline = parsed.face_width_baseline.unwrap();
        assert_eq!((baseline.left.value, baseline.left.version, baseline.right.value, baseline.right.version), (-30.0, 3.0, 20.0, 2.0));
        // a field the recipe lacks stays absent: that is the older code path
        let plain = parse_recipe(&recipe(&[], &face0(&[]), "")).unwrap().face;
        assert_eq!((plain.face_size_version, plain.contour_version, plain.face_width_baseline), (None, None, None));
    }

    #[test]
    fn unknown_or_mistyped_face_fields() {
        let with_field = |field: &str| recipe(&[], &face0(&[]).replace(r#""unlinked":[]"#, &format!(r#""unlinked":[],{field}"#)), "");
        // a face field this core does not know is refused like an unknown body key
        assert_eq!(parse_recipe(&with_field(r#""brush":[]"#)), Err(Error::Unsupported));
        for field in [r#""contourVersion":"5""#, r#""featureVersion":null"#, r#""faceWidthBaseline":1"#, r#""faceWidthBaseline":{"left":{"value":1,"version":1}}"#,
            r#""faceWidthBaseline":{"left":{"value":1,"version":1},"right":{"value":"1","version":1}}"#] {
            assert_eq!(parse_recipe(&with_field(field)), Err(Error::Json), "{field}");
        }
        for unlinked in [r#""unlinked":"jaw""#, r#""unlinked":[1]"#, r#""unlinked":["noseSize"]"#, r#""unlinked":["nope"]"#] {
            let text = face0(&[]).replace(r#""unlinked":[]"#, unlinked);
            assert_eq!(parse_recipe(&recipe(&[], &text, "")), Err(Error::Json), "{unlinked}");
        }
        let no_unlinked = face0(&[]).replace(r#","unlinked":[]"#, "");
        assert_eq!(parse_recipe(&recipe(&[], &no_unlinked, "")), Err(Error::Json));
    }

    /// warpMap.ts `warpFaces`: lowest index first, the key of an entry is its index, the selected face keeps its place by number.
    #[test]
    fn warp_faces_are_sorted_by_index() {
        let entry = |key: u32, own: u32| format!(r#""{key}":{}"#, face(own, &[("faceHighlight", "1")], "{}"));
        let others = [entry(3, 9), entry(0, 0), entry(1, 1)].join(",");
        let recipe = parse_recipe(&recipe(&[], &face(2, &[], "{}"), &others)).unwrap();
        assert_eq!(recipe.warp_faces().iter().map(|face| face.selected).collect::<Vec<_>>(), [0, 1, 2, 3]);
        assert_eq!(recipe.other_faces.iter().map(|face| face.selected).collect::<Vec<_>>(), [3, 0, 1]);
    }

    /// bodyWidth draws only on the ported version 2 (plan 3.5); at 0 the version does not matter.
    #[test]
    fn body_width_needs_version_two_while_it_draws() {
        for over in [&[("bodyWidth", "0.5")][..], &[("bodyWidth", "-1"), ("bodyWidthVersion", "1")], &[("bodyWidth", "1"), ("bodyWidthVersion", "3")]] {
            assert_eq!(parse_recipe(&recipe(over, &face0(&[]), "")), Err(Error::Unsupported), "{over:?}");
        }
        for over in [&[("bodyWidth", "0.5"), ("bodyWidthVersion", "2")][..], &[("bodyWidthVersion", "1")], &[]] {
            assert!(parse_recipe(&recipe(over, &face0(&[]), "")).is_ok(), "{over:?}");
        }
        assert_eq!(parse_recipe(&recipe(&[("bodyWidth", "1"), ("bodyWidthVersion", r#""2""#)], &face0(&[]), "")), Err(Error::Json));
    }

    /// The W4 blob keys draw in any recipe; `thigh` and `shank` draw only with `legWidthVersion` 1, and a non-zero value on the
    /// old leg path (no version, or another one) stays a refusal. At 0 the version does not matter.
    #[test]
    fn leg_blobs_need_leg_width_version_one() {
        for key in ["thigh", "shank"] {
            for over in [&[(key, "0.2")][..], &[(key, "-1"), ("legWidthVersion", "2")], &[(key, "0.5"), ("legWidthVersion", "0")]] {
                assert_eq!(parse_recipe(&recipe(over, &face0(&[]), "")), Err(Error::Unsupported), "{over:?}");
            }
            for over in [&[(key, "0.2"), ("legWidthVersion", "1")][..], &[(key, "0")], &[(key, "0"), ("legWidthVersion", "2")]] {
                assert!(parse_recipe(&recipe(over, &face0(&[]), "")).is_ok(), "{over:?}");
            }
        }
        for key in ["shoulder", "trapezius", "neckWidth", "chest", "pelvis", "arm"] {
            assert!(parse_recipe(&recipe(&[(key, "-0.5")], &face0(&[]), "")).is_ok(), "{key}");
        }
        assert_eq!(parse_recipe(&recipe(&[("thigh", "0.2"), ("legWidthVersion", r#""1""#)], &face0(&[]), "")), Err(Error::Json));
    }

    #[test]
    fn tone_only_face_key_is_not_a_refusal() {
        assert!(parse_recipe(&recipe(&[], &face0(&[("faceHighlight", "0.5")]), "")).is_ok());
        assert!(parse_recipe(&recipe(&[], &face(0, &[], r#"{"faceHighlight":1}"#), "")).is_ok());
        let other = format!(r#""2":{}"#, face(2, &[("faceHighlight", "1")], "{}"));
        assert!(parse_recipe(&recipe(&[], &face0(&[]), &other)).is_ok());
    }

    #[test]
    fn wrong_shapes_are_json_errors() {
        assert_eq!(parse_recipe(&recipe(&[("height", r#""1""#)], &face0(&[]), "")), Err(Error::Json));
        assert_eq!(parse_recipe(&recipe(&[("keepHeight", "0")], &face0(&[]), "")), Err(Error::Json));
        assert_eq!(parse_recipe(format!(r#"{{"body":{}}}"#, body(&[])).as_bytes()), Err(Error::Json));
        assert_eq!(parse_recipe(br#"[1]"#), Err(Error::Json));
        assert_eq!(parse_recipe(b"{\"body\":"), Err(Error::Json));
    }

    /// The boundary takes only what normalizeBody and normalizeFace write: TypeScript reads a missing value as active, so a
    /// recipe with a hole must not get a different answer here.
    #[test]
    fn recipes_that_were_not_normalized_are_json_errors() {
        for key in ["neck", "waist", "feet", "torso", "legs", "bodyWidth", "waistLeft", "waistRight", "thigh", "shank", "keepHeight", "manual"] {
            assert_eq!(parse_recipe(&recipe(&[(key, "-")], &face0(&[]), "")), Err(Error::Json), "body without {key}");
        }
        assert_eq!(parse_recipe(&recipe(&[], &face0(&[("jaw", "-")]), "")), Err(Error::Json));
        assert_eq!(parse_recipe(&recipe(&[], &face0(&[("jaw", "null")]), "")), Err(Error::Json));
        assert_eq!(parse_recipe(&recipe(&[], &face(0, &[], r#"{"jaw":"1"}"#), "")), Err(Error::Json));
        let no_right = face0(&[]).replace(r#","right":{}"#, "");
        assert_eq!(parse_recipe(&recipe(&[], &no_right, "")), Err(Error::Json));
        let no_selected = face0(&[]).replace(r#""selected":0,"#, "");
        assert_eq!(parse_recipe(&recipe(&[], &no_selected, "")), Err(Error::Json));
        for selected in ["-1", "1.5", r#""0""#] {
            let odd = face0(&[]).replace(r#""selected":0"#, &format!(r#""selected":{selected}"#));
            assert_eq!(parse_recipe(&recipe(&[], &odd, "")), Err(Error::Json), "selected {selected}");
        }
    }

    #[test]
    fn other_face_names_must_be_normalized_indices() {
        let entry = |index: u32| face(index, &[], "{}");
        for name in ["0", "65", "01", "+1", "-1", "1.0", "two", ""] {
            let other = format!(r#""{name}":{}"#, entry(1));
            assert_eq!(parse_recipe(&recipe(&[], &face0(&[]), &other)), Err(Error::Json), "name {name:?}");
        }
        let other = format!(r#""1":{},"64":{}"#, entry(1), entry(64));
        assert!(parse_recipe(&recipe(&[], &face0(&[]), &other)).is_ok());
        assert!(parse_recipe(&recipe(&[], &face(3, &[], "{}"), &format!(r#""1":{}"#, entry(1)))).is_ok());
    }

    /// 64 other faces with long number text stay under the length cap: the 180 KB of a full 65-face recipe is measured on one whose values are
    /// all 0, each written with 22 characters. It is that recipe's size, not a bound for every recipe (`JSON.stringify` writes a double with
    /// up to 24 characters), but the cap has a wide margin for what `normalizeFace` produces.
    #[test]
    fn a_recipe_with_the_most_faces_fits_the_length_cap() {
        let zero = "0.00000000000000000000";
        let over: Vec<(&str, &str)> = FACE_KEYS.iter().map(|key| (*key, zero)).collect();
        let others: Vec<String> = (1..=64).map(|index| format!(r#""{index}":{}"#, face(index, &over, "{}"))).collect();
        let bytes = recipe(&[], &face(0, &over, "{}"), &others.join(","));
        assert!(bytes.len() > 64 * 1024 && bytes.len() < json::MAX_LEN, "{} bytes", bytes.len());
        assert!(parse_recipe(&bytes).is_ok());
    }
}
