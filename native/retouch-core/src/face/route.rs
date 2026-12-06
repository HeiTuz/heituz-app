//! Which stage of `applyFaceWarp` draws a face key: the routing of faceWarp.ts (lines 48-65) and face/registry.ts (53-71), with the
//! tests of each stage's entry (`usesContourRule`/`drawn` of face/referenceContourRule.ts, `blobTemplate`/`usesFeatureBlobs` of
//! face/featureBlobs.ts) read from the generated tables. `route` does not depend on what is ported; `unported` and
//! `parse_recipe_with` take the set of ported stages, so a test can say "everything is ported" without waiting for the lanes.
//! `tests/face_route.rs` checks `route` against the measured key -> stage map (tests/fixtures/retouch-golden/face-stage-map.json).
//!
//! A key that has a value takes every stage that draws it, and the stages are independent tests (they are in TypeScript):
//! - F4 for `faceSize` from `faceSizeVersion` 2 (`?? 1`), F5 for `headZoom` at `headZoomVersion` 2, F3 for a `RIGID_FEATURE_KEYS` key
//!   at `rigidFeatureVersion` 1; the registry skips those three cases and so do the contour rule and the blobs (`drawn`, `blobTemplate`);
//! - F6 / F7 for each side whose value is not 0 when the rule / the blobs draw that side's value;
//! - F2 (handles, by group) when a side with a value is drawn by neither rule, evaluated with `ruled` of both sides (a side whose
//!   value is 0 still has `ruled`, registry.ts 61-64).

use std::collections::BTreeSet;

use crate::face::recipe::{FaceRecipe, Side};
use crate::face::{blobs, contour_rule, handles, head, rigid, size};
use crate::recipe::FACE_KEYS;
use crate::tables::generated::{
    Value, FACE_BLOB_SPECS, FACE_BLOB_SPECS_V4, FACE_GROUPS, REFERENCE_CONTOUR_TEMPLATES, REFERENCE_FEATURE_BLOBS, REFERENCE_FEATURE_BLOBS_V4,
    RIGID_FEATURE_KEYS,
};

/// The one key without a handle builder (`FACE_SUPPORTED_KEYS` of registry.ts is `FACE_KEYS` without it): it only tones, no stage draws it.
const TONE_ONLY_KEY: &str = "faceHighlight";

/// A stage that draws keys into the map. F2 carries its `FACE_GROUPS` group (`neck` counts as `portrait`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Stage {
    F2(&'static str),
    F3,
    F4,
    F5,
    F6,
    F7,
}

impl Stage {
    /// The plan's name of the stage (the face stage map's `F2`..`F7`).
    pub fn number(self) -> &'static str {
        match self {
            Stage::F2(_) => "F2",
            Stage::F3 => "F3",
            Stage::F4 => "F4",
            Stage::F5 => "F5",
            Stage::F6 => "F6",
            Stage::F7 => "F7",
        }
    }
}

/// The stages whose port is done.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ported {
    pub f3: bool,
    pub f4: bool,
    pub f5: bool,
    pub f6: bool,
    pub f7: bool,
    pub f2_groups: &'static [&'static str],
}

/// The groups the F2 stage is split into (`FACE_GROUPS` with `neck` counted in `portrait`).
pub const HANDLE_GROUPS: [&str; 7] = ["shape", "brows", "eyes", "nose", "mouth", "symmetry", "portrait"];

impl Ported {
    pub const NONE: Ported = Ported { f3: false, f4: false, f5: false, f6: false, f7: false, f2_groups: &[] };
    pub const ALL: Ported = Ported { f3: true, f4: true, f5: true, f6: true, f7: true, f2_groups: &HANDLE_GROUPS };

    /// What the stage files say today.
    pub const fn current() -> Ported {
        Ported { f3: rigid::PORTED, f4: size::PORTED, f5: head::PORTED, f6: contour_rule::PORTED, f7: blobs::PORTED, f2_groups: handles::PORTED_GROUPS }
    }

    pub fn has(&self, stage: Stage) -> bool {
        match stage {
            Stage::F2(group) => self.f2_groups.contains(&group),
            Stage::F3 => self.f3,
            Stage::F4 => self.f4,
            Stage::F5 => self.f5,
            Stage::F6 => self.f6,
            Stage::F7 => self.f7,
        }
    }
}

fn is_rigid(key: &str) -> bool {
    RIGID_FEATURE_KEYS.items().iter().any(|rigid| rigid.text() == key)
}

/// `faceKeys.ts` group of a key, with `neck` counted in `portrait`.
pub fn handle_group(key: &str) -> &'static str {
    let (group, _) = FACE_GROUPS
        .entries()
        .iter()
        .find(|(_, keys)| keys.items().iter().any(|name| name.text() == key))
        .unwrap_or_else(|| panic!("face key {key} is in no group"));
    if *group == "neck" { "portrait" } else { group }
}

/// `face.rigidFeatureVersion === 1 && RIGID_FEATURE_KEYS.includes(key)`: the rigid stage owns the key and every other stage skips it.
fn rigid_owned(face: &FaceRecipe, key: &str) -> bool {
    face.rigid_feature_version == Some(1.0) && is_rigid(key)
}

/// `drawn` (referenceContourRule.ts): the contour template that draws this key at this contourVersion.
fn contour_template(face: &FaceRecipe, key: &str) -> Option<&'static Value> {
    if rigid_owned(face, key) {
        return None;
    }
    let template = REFERENCE_CONTOUR_TEMPLATES.get(key)?;
    let since = template.get("since").map_or(1.0, Value::num);
    (face.contour_version.unwrap_or(0.0) >= since).then_some(template)
}

/// `usesContourRule`: the rule draws this key at this slider value (-1..1); a key with one fitted end keeps its handle at the other.
pub fn uses_contour_rule(face: &FaceRecipe, key: &str, value: f64) -> bool {
    let Some(template) = contour_template(face, key) else { return false };
    let sign = template.get("sign").expect("contour template sign").num();
    template.get(if sign * value > 0.0 { "plus" } else { "minus" }).is_some()
}

/// `blobTemplate` (featureBlobs.ts): the fitted ends that draw `key` at this featureVersion, if blobs draw it at all (the spec's
/// `since` and the version 4 override included). `None` template: the key has a spec but no fit.
fn blob_template(face: &FaceRecipe, key: &str) -> Option<Option<&'static Value>> {
    if rigid_owned(face, key) {
        return None;
    }
    let version = face.feature_version.unwrap_or(0.0);
    if version >= 4.0 && FACE_BLOB_SPECS_V4.get(key).is_some() {
        return Some(REFERENCE_FEATURE_BLOBS_V4.get(key));
    }
    let spec = FACE_BLOB_SPECS.get(key)?;
    if version < spec.get("since").map_or(2.0, Value::num) {
        return None;
    }
    Some(REFERENCE_FEATURE_BLOBS.get(key))
}

/// `usesFeatureBlobs`: blobs draw this key at this slider value (-1..1).
pub fn uses_feature_blobs(face: &FaceRecipe, key: &str, value: f64) -> bool {
    let Some(Some(template)) = blob_template(face, key) else { return false };
    template.get(if value < 0.0 { "negative" } else { "positive" }).is_some()
}

/// `FEATURE_KEYS` (featureBlobs.ts): every key either blob table fits, version 2 keys first, each key once. The blob stage walks it in this order.
pub fn feature_keys() -> Vec<&'static str> {
    let mut keys: Vec<&'static str> = Vec::new();
    for table in [&REFERENCE_FEATURE_BLOBS, &REFERENCE_FEATURE_BLOBS_V4] {
        for (key, _) in table.entries() {
            if !keys.contains(key) {
                keys.push(key);
            }
        }
    }
    keys
}

/// The stages that draw one face key (`FACE_KEYS` position `key`) in this recipe; empty when the key has no value.
pub fn route(face: &FaceRecipe, key: usize) -> BTreeSet<Stage> {
    let name = FACE_KEYS[key];
    if name == TONE_ONLY_KEY {
        return BTreeSet::new();
    }
    let sides = [face.value(key, Side::Left) / 100.0, face.value(key, Side::Right) / 100.0];
    let mut stages = BTreeSet::new();
    if sides == [0.0, 0.0] {
        return stages;
    }
    let sized = name == "faceSize" && face.face_size_version.unwrap_or(1.0) >= 2.0;
    let zoomed = name == "headZoom" && face.head_zoom_version == Some(2.0);
    if sized {
        stages.insert(Stage::F4);
    }
    if zoomed {
        stages.insert(Stage::F5);
    }
    if rigid_owned(face, name) {
        stages.insert(Stage::F3);
    }
    for value in sides.into_iter().filter(|value| *value != 0.0) {
        if uses_contour_rule(face, name, value) {
            stages.insert(Stage::F6);
        }
        if uses_feature_blobs(face, name, value) {
            stages.insert(Stage::F7);
        }
    }
    let ruled = |value: f64| uses_contour_rule(face, name, value) || uses_feature_blobs(face, name, value);
    let handled = sides.into_iter().any(|value| value != 0.0 && !ruled(value));
    if handled && !sized && !zoomed && !rigid_owned(face, name) {
        stages.insert(Stage::F2(handle_group(name)));
    }
    stages
}

/// Every stage some key of the face is drawn by.
pub fn face_stages(face: &FaceRecipe) -> BTreeSet<Stage> {
    (0..FACE_KEYS.len()).flat_map(|key| route(face, key)).collect()
}

/// The first stage the face needs that is not ported, if any; the reader turns it into -4.
pub fn unported(face: &FaceRecipe, ported: &Ported) -> Option<Stage> {
    face_stages(face).into_iter().find(|stage| !ported.has(*stage))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::face::recipe::key_index;

    fn with(values: &[(&str, f64)], edit: impl FnOnce(&mut FaceRecipe)) -> FaceRecipe {
        let mut face = FaceRecipe::blank(0);
        for (key, value) in values {
            face.values[key_index(key)] = *value;
        }
        edit(&mut face);
        face
    }

    fn numbers(face: &FaceRecipe, key: &str) -> Vec<&'static str> {
        route(face, key_index(key)).into_iter().map(Stage::number).collect()
    }

    #[test]
    fn a_key_without_a_value_has_no_stage() {
        assert!(face_stages(&FaceRecipe::blank(0)).is_empty());
        assert!(face_stages(&with(&[("faceHighlight", 80.0)], |_| {})).is_empty());
    }

    /// The oldest recipe has no version field: every key goes to its handles.
    #[test]
    fn a_recipe_without_versions_is_all_handles() {
        let face = with(&[("jaw", 50.0), ("noseSize", -20.0), ("smile", 10.0)], |_| {});
        assert_eq!(face_stages(&face), BTreeSet::from([Stage::F2("shape"), Stage::F2("nose"), Stage::F2("mouth")]));
        // faceSize reads a missing version as 1 (`?? 1`), headZoom needs exactly 2
        assert_eq!(numbers(&with(&[("faceSize", 30.0), ("headZoom", 30.0)], |_| {}), "faceSize"), ["F2"]);
        assert_eq!(numbers(&with(&[("headZoom", 30.0)], |face| face.head_zoom_version = Some(1.0)), "headZoom"), ["F2"]);
        assert_eq!(unported(&face, &Ported::NONE), Some(Stage::F2("mouth")));
        assert_eq!(unported(&face, &Ported::ALL), None);
    }

    #[test]
    fn versions_move_a_key_to_its_stage() {
        let versions = |face: &mut FaceRecipe| {
            face.face_size_version = Some(3.0);
            face.head_zoom_version = Some(2.0);
            face.rigid_feature_version = Some(1.0);
            face.contour_version = Some(5.0);
            face.feature_version = Some(4.0);
        };
        let face = with(&[("faceSize", 10.0), ("headZoom", 10.0), ("noseSize", 10.0), ("jaw", 10.0), ("browArch", 10.0), ("eyeSize", 10.0)], versions);
        assert_eq!(numbers(&face, "faceSize"), ["F4"]);
        assert_eq!(numbers(&face, "headZoom"), ["F5"]);
        assert_eq!(numbers(&face, "noseSize"), ["F3"]);
        assert_eq!(numbers(&face, "jaw"), ["F6"]);
        assert_eq!(numbers(&face, "browArch"), ["F7"]);
        assert_eq!(numbers(&face, "eyeSize"), ["F2"]);
    }

    /// chinTaper's template has only the slimming end (`minus`), so its other end keeps the handles (the face stage map's `-: F6, +: F2`
    /// for the rigid keys seen with `rigidFeatureVersion` none).
    #[test]
    fn a_key_with_one_fitted_end_keeps_its_handles_at_the_other() {
        let face = |value| with(&[("chinTaper", value)], |face| face.contour_version = Some(2.0));
        assert_eq!(numbers(&face(-50.0), "chinTaper"), ["F6"]);
        assert_eq!(numbers(&face(50.0), "chinTaper"), ["F2"]);
        // `since: 2`: contourVersion 1 does not draw it
        assert_eq!(numbers(&with(&[("chinTaper", -50.0)], |face| face.contour_version = Some(1.0)), "chinTaper"), ["F2"]);
    }

    /// An unlinked key has a value per side and each side meets its own stage, so opposite sides can need two stages.
    /// A zero slider value takes the key's minus end: chinTaper has only that one, so the rule "draws" its zero (registry.ts `ruled` is
    /// computed for a side without a value too), and a key with no template or too low a contourVersion does not.
    #[test]
    fn a_zero_value_is_judged_at_the_minus_end() {
        let face = with(&[], |face| face.contour_version = Some(2.0));
        assert!(uses_contour_rule(&face, "chinTaper", 0.0));
        assert!(!uses_contour_rule(&face, "chinTaper", 0.5));
        assert!(!uses_contour_rule(&face, "noseSize", 0.0));
        assert!(!uses_contour_rule(&with(&[], |face| face.contour_version = Some(1.0)), "chinTaper", 0.0));
    }

    #[test]
    fn the_two_sides_of_an_unlinked_key_are_routed_apart() {
        let split = |left: f64, right: f64| {
            with(&[("chinTaper", left)], |face| {
                face.contour_version = Some(2.0);
                face.unlinked[key_index("chinTaper")] = true;
                face.right[key_index("chinTaper")] = Some(right);
            })
        };
        assert_eq!(numbers(&split(-50.0, 50.0), "chinTaper"), ["F2", "F6"]);
        assert_eq!(numbers(&split(-50.0, 0.0), "chinTaper"), ["F6"]);
    }

    #[test]
    fn feature_keys_list_every_fitted_key_once() {
        let keys = feature_keys();
        assert_eq!(keys.len(), keys.iter().collect::<BTreeSet<_>>().len());
        for table in [&REFERENCE_FEATURE_BLOBS, &REFERENCE_FEATURE_BLOBS_V4] {
            assert!(table.entries().iter().all(|(key, _)| keys.contains(key)));
        }
        assert_eq!(keys[0], REFERENCE_FEATURE_BLOBS.entries()[0].0);
    }

    #[test]
    fn handle_groups_count_neck_with_portrait() {
        assert_eq!(handle_group("neckLeft"), "portrait");
        assert_eq!(handle_group("doubleChin"), "portrait");
        assert_eq!(handle_group("smile"), "mouth");
        assert_eq!(handle_group("faceSymmetry"), "symmetry");
        for key in FACE_KEYS {
            assert!(HANDLE_GROUPS.contains(&handle_group(key)), "{key}");
        }
    }
}
