//! Reading helpers for the generated reference tables. The tables are checked by `tests/tables.rs` and the golden run, so a
//! shape mismatch here is a bug in the generator or the caller: it panics (the C ABI turns a panic into -7) instead of guessing.

use super::generated::Value;

impl Value {
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Obj(entries) => entries.iter().find(|(name, _)| *name == key).map(|(_, value)| value),
            _ => None,
        }
    }

    pub fn items(&self) -> &'static [Value] {
        match self {
            Value::Arr(items) => *items,
            _ => panic!("table value is not an array"),
        }
    }

    pub fn entries(&self) -> &'static [(&'static str, Value)] {
        match self {
            Value::Obj(entries) => *entries,
            _ => panic!("table value is not an object"),
        }
    }

    pub fn num(&self) -> f64 {
        match self {
            Value::Num(value) => *value,
            _ => panic!("table value is not a number"),
        }
    }

    pub fn text(&self) -> &'static str {
        match self {
            Value::Str(text) => *text,
            _ => panic!("table value is not a string"),
        }
    }
}
