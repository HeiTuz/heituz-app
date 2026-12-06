// Spot checks on the generated tables (scripts/retouch-golden/genTables.mjs): counts the plan names, and a few exact values.
use retouch_core::tables::generated::{Value, DEFAULT_BODY, DEFAULT_FACE, FACE_KEYS, FACE_RANGES, MASK_SIZE, RIGID_FEATURE_KEYS, SEGMENT_CLASSES};

fn len(v: &Value) -> usize {
    match v {
        Value::Arr(a) => a.len(),
        Value::Obj(o) => o.len(),
        _ => panic!("not a container"),
    }
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    match v {
        Value::Obj(o) => &o.iter().find(|(k, _)| *k == key).expect("key").1,
        _ => panic!("not an object"),
    }
}

#[test]
fn counts_and_defaults() {
    assert_eq!(len(&FACE_KEYS), 57);
    assert_eq!(len(&RIGID_FEATURE_KEYS), 28);
    assert_eq!(len(&FACE_RANGES), 57);
    assert_eq!(len(&SEGMENT_CLASSES), 6);
    assert_eq!(MASK_SIZE, Value::Num(256.0));
    assert_eq!(*get(&DEFAULT_BODY, "waist"), Value::Num(0.5));
    assert_eq!(*get(&DEFAULT_BODY, "manual"), Value::Bool(false));
    assert_eq!(*get(&DEFAULT_FACE, "faceWidthVersion"), Value::Num(4.0));
    assert_eq!(len(get(&DEFAULT_FACE, "values")), 57);
}
