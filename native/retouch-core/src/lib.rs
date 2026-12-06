//! HeiTuz retouch warp core: a bit-exact port of the TypeScript warp engine.
//!
//! Number rules (all of them live in `js`):
//! - never use `mul_add` or fast-math options; FMA fusing breaks bit equality with V8 (JS arithmetic is never fused).
//!   The one exception is the `fma` helper in `fdlibm`, which fuses only under the test feature `v8-arm64-fma`;
//! - the reference for `fdlibm` is uncontracted fdlibm, bit-identical on every target. V8's own results differ per build,
//!   so `sin`/`cos`/`atan2`/`pow` are checked within 1 ulp of V8 (`tanh` within 3) and maps bit-for-bit against the TypeScript engine;
//! - never call `f64::hypot`, `f64::min`, `f64::max` or `f64::round` on engine paths;
//! - never call platform libm (`sin`, `cos`, `atan2`, `tanh`, `powf`, `powi`, ...); use `js::js_sin` and friends;
//! - arithmetic is f64, values stored in a `Float32Array` on the TypeScript side are `as f32` here.

pub mod compose;
pub mod detection;
pub mod face;
pub mod fdlibm;
pub mod ffi;
mod frame;
pub mod js;
pub mod json;
pub mod png;
pub mod recipe;
pub mod skin;
pub mod skin_ffi;

pub mod body {
    pub mod blob_geometry;
    pub mod blobs;
    pub mod fold;
    pub mod head_size;
    pub mod mapping;
    pub mod torso;
    pub mod waist;
    pub mod width;
}

pub mod tables {
    pub mod generated;
    mod view;
}

/// Boundary error codes (plan 7.4); the C ABI returns `code()`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// Malformed JSON, a wrong value type, or input past the length or depth cap.
    Json,
    /// A key, lane or v1-excluded field this core does not draw.
    Unsupported,
    /// A face weight grid exceeds the mobile scratch-buffer limit.
    GridLimit,
}

impl Error {
    pub fn code(self) -> i32 {
        match self {
            Error::Json => -3,
            Error::Unsupported => -4,
            Error::GridLimit => ffi::HTR_ERR_GRID_LIMIT,
        }
    }
}
