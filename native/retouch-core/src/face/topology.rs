//! The face landmark numbering the engine reads (face/topology.ts `MEDIAPIPE_478`), unpacked once from the generated table
//! into plain fields. Only what the ported stages read is here; a lane that needs another entry adds a field and one line in `read`.

use std::sync::OnceLock;

use crate::tables::generated::{Value, MEDIAPIPE_478};

#[derive(Debug, Clone, PartialEq)]
pub struct Topology {
    /// True when the reference-measured tables were fitted to this numbering (the contour rule and the blobs run only then).
    pub reference_tables: bool,
    /// Landmark pair spanning the face width: person's right, person's left.
    pub width_ends: [usize; 2],
    pub forehead_top: usize,
    pub forehead_mid: usize,
    pub face_size_anchor_alt: usize,
    pub face_oval: Vec<usize>,
    pub min_points: usize,
    pub eyes_and_brows: Vec<usize>,
    pub nose_and_mouth: Vec<usize>,
    pub chin: usize,
    pub nose_tip: usize,
    pub nose_bridge: usize,
    pub nose_bridge_top: usize,
    pub nose_bridge_low: usize,
    pub nose_base: usize,
    pub nose_under: usize,
    pub nose_wing: [usize; 2],
    pub eye_outer: [usize; 2],
    pub eye_inner: [usize; 2],
    pub eye_lid_upper: [usize; 2],
    pub eye_lid_lower: [usize; 2],
    pub iris: [usize; 2],
    pub iris_edge: [usize; 2],
    pub brow_outer: [usize; 2],
    pub brow_peak: [usize; 2],
    pub brow_inner: [usize; 2],
    pub brow_mid: [usize; 2],
    pub mirror_pairs: Vec<[usize; 2]>,
}

fn index(table: &Value, name: &str) -> usize {
    table.get(name).unwrap_or_else(|| panic!("MEDIAPIPE_478 has no {name}")).num() as usize
}

fn pair(table: &Value, name: &str) -> [usize; 2] {
    let items = table.get(name).unwrap_or_else(|| panic!("MEDIAPIPE_478 has no {name}")).items();
    [items[0].num() as usize, items[1].num() as usize]
}

fn list(table: &Value, name: &str) -> Vec<usize> {
    table.get(name).unwrap_or_else(|| panic!("MEDIAPIPE_478 has no {name}")).items().iter().map(|entry| entry.num() as usize).collect()
}

impl Topology {
    /// `topologyOf(detection)`: the one numbering there is.
    pub fn mediapipe_478() -> &'static Self {
        static TOPOLOGY: OnceLock<Topology> = OnceLock::new();
        TOPOLOGY.get_or_init(Self::build_mediapipe_478)
    }

    fn build_mediapipe_478() -> Self {
        let table = &MEDIAPIPE_478;
        let ends = list(table, "widthEnds");
        let Some(Value::Bool(reference_tables)) = table.get("referenceTables") else { panic!("MEDIAPIPE_478.referenceTables is not a boolean") };
        Topology {
            reference_tables: *reference_tables,
            width_ends: [ends[0], ends[1]],
            forehead_top: index(table, "foreheadTop"),
            forehead_mid: index(table, "foreheadMid"),
            face_size_anchor_alt: index(table, "faceSizeAnchorAlt"),
            face_oval: list(table, "faceOval"),
            min_points: index(table, "minPoints"),
            eyes_and_brows: list(table, "eyesAndBrows"),
            nose_and_mouth: list(table, "noseAndMouth"),
            chin: index(table, "chin"),
            nose_tip: index(table, "noseTip"),
            nose_bridge: index(table, "noseBridge"),
            nose_bridge_top: index(table, "noseBridgeTop"),
            nose_bridge_low: index(table, "noseBridgeLow"),
            nose_base: index(table, "noseBase"),
            nose_under: index(table, "noseUnder"),
            nose_wing: pair(table, "noseWing"),
            eye_outer: pair(table, "eyeOuter"),
            eye_inner: pair(table, "eyeInner"),
            eye_lid_upper: pair(table, "eyeLidUpper"),
            eye_lid_lower: pair(table, "eyeLidLower"),
            iris: pair(table, "iris"),
            iris_edge: pair(table, "irisEdge"),
            brow_outer: pair(table, "browOuter"),
            brow_peak: pair(table, "browPeak"),
            brow_inner: pair(table, "browInner"),
            brow_mid: pair(table, "browMid"),
            mirror_pairs: table.get("mirrorPairs").unwrap().items().iter().map(|entry| {
                let pair = entry.items();
                [pair[0].num() as usize, pair[1].num() as usize]
            }).collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// face/topology.ts: width ends 234 and 454, forehead 10 and 151, anchor 8, a 36-point oval that starts at 10 and ends at 109.
    #[test]
    fn the_table_unpacks_into_the_fields() {
        let topo = Topology::mediapipe_478();
        assert!(topo.reference_tables);
        assert_eq!((topo.width_ends, topo.forehead_top, topo.forehead_mid, topo.face_size_anchor_alt), ([234, 454], 10, 151, 8));
        assert_eq!((topo.face_oval.len(), topo.face_oval[0], topo.face_oval[35]), (36, 10, 109));
        assert_eq!((topo.eye_outer, topo.iris, topo.brow_peak, topo.nose_wing), ([33, 263], [468, 473], [105, 334], [129, 358]));
        assert_eq!((topo.chin, topo.nose_tip, topo.nose_bridge, topo.nose_under), (152, 1, 6, 94));
        assert_eq!((topo.mirror_pairs[0], topo.mirror_pairs.len()), ([127, 356], 19));
    }
}
