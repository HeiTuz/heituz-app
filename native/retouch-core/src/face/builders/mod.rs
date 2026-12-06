//! Builders return handles in the order in which their control contributes to the inverse map.

mod brows;
mod eyes;
mod mouth;
mod nose;
mod symmetry;

use super::context::{FaceContext, Side, sides};
use super::handle::Handle;

pub type Builder = for<'a> fn(&FaceContext<'a>, KeyInput) -> Vec<Handle<'a>>;

#[derive(Clone, Copy)]
pub struct KeyInput {
    pub left: f64,
    pub right: f64,
}

pub fn together<T>(left: f64, make: impl FnMut(Side) -> T) -> impl Iterator<Item = T> {
    sides(left, left).map(make)
}

pub use eyes::full_eye_size;

pub fn builder(key: &str) -> Option<Builder> {
    mouth::builder(key)
        .or_else(|| eyes::builder(key))
        .or_else(|| brows::builder(key))
        .or_else(|| nose::builder(key))
        .or_else(|| symmetry::builder(key))
        .or_else(|| shape::builder(key))
        .or_else(|| portrait::builder(key))
}

mod portrait;
mod shape;
pub(super) mod width_contour;

use super::context::At;
use crate::tables::generated::{MEDIAPIPE_478, Value};

fn table(name: &str) -> &'static Value {
    MEDIAPIPE_478.get(name).unwrap()
}

fn landmark(name: &str) -> At {
    At::Landmark(table(name).num() as usize)
}

fn pair(value: &Value) -> [usize; 2] {
    let indices = value.items();
    [indices[0].num() as usize, indices[1].num() as usize]
}
