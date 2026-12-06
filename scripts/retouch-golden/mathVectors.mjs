// V8 number-rule vectors for the Rust core (native/retouch-core/tests/js_math.rs).
// Prints the sha256 of each Math function over a seeded input set; the Rust test hard-codes the same hashes
// (hypot, and sin/cos/tanh/atan2 under the cargo feature `v8-arm64-fma`, which only matches Node arm64).
// The input rules must stay identical to the generators in tests/common/mod.rs.
// `node mathVectors.mjs --dump <dir>` also writes each input/output set as little-endian f64 (sin, cos, tanh, atan2, pow, hypot);
// the Rust tests in tests/v8_ulp.rs bound the fdlibm port against that dump (<= 1 ulp, tanh <= 3). The dump stays out of git:
//   node scripts/retouch-golden/mathVectors.mjs --dump native/retouch-core/target/v8-dump \
//     && scripts/isolated.sh cargo test --offline --manifest-path native/retouch-core/Cargo.toml --test v8_ulp -- --ignored --nocapture
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const HYPOT_PAIRS = 200000;
const SCALES = [1, 1e-3, 1e10, 1e-200];

function lcg(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function hypotInputs() {
  const next = lcg(0x12345678);
  const pairs = [];
  for (let i = 0; i < HYPOT_PAIRS; i += 1) {
    const scale = SCALES[i % 4];
    const x = (next() - 0.5) * 3000 * scale;
    const y = (next() - 0.5) * 3000 * scale;
    pairs.push([x, y]);
  }
  return pairs;
}

export const TRANSCENDENTAL_SAMPLES = 100000;
// Values every set starts with: zeros, infinities, NaN, the smallest subnormal and normal, the largest finite.
const EDGES = [0, -0, Infinity, -Infinity, NaN, 5e-324, -5e-324, 2.2250738585072014e-308, 1.7976931348623157e308, -1.7976931348623157e308, 1, -1, 0.5, -0.5, 2, -2, 3, -3];
const ANGLE_SCALES = [1e-300, 1e-9, 1e-5, 0.7, 1, 2.4, 4, 7, 10, 100, 1e5, 1e9, 1e20, 1e100, 1e300];
const TANH_SCALES = [1e-300, 1e-9, 1e-5, 0.1, 0.5, 1, 3, 10, 22, 25, 100];
const ATAN_SCALES = [1e-300, 1e-5, 1, 100, 1e10, 1e300];
const POW_BASES = [1e-3, 1, 2, 10, 1e3, 1e100];
const POW_EXPONENTS = [0.5, 1, 4, 30, 300, 1100];

const view = new DataView(new ArrayBuffer(8));
const fromWords = (hi, lo) => {
  view.setUint32(0, hi >>> 0);
  view.setUint32(4, lo >>> 0);
  return view.getFloat64(0);
};
const bitsOf = (x) => {
  view.setFloat64(0, x);
  return (BigInt(view.getUint32(0)) << 32n) | BigInt(view.getUint32(4));
};
const fromBits = (bits) => fromWords(Number(bits >> 32n), Number(bits & 0xffffffffn));

// Every biased exponent 0..=2046 (subnormals to the largest finite) three times (zero, random, random negative mantissa),
// then each single-bit subnormal with both signs. Same rules as exponent_sweep in js_math.rs.
function exponentSweep(seed) {
  const next = lcg(seed);
  const out = [];
  for (let ef = 0; ef <= 2046; ef += 1) {
    for (let v = 0; v < 3; v += 1) {
      let mHi = 0;
      let mLo = 0;
      if (v !== 0) {
        mHi = Math.floor(next() * 1048576);
        mLo = Math.floor(next() * 4294967296);
      }
      out.push(fromWords((v === 2 ? 0x80000000 : 0) | (ef << 20) | mHi, mLo));
    }
  }
  for (let j = 0; j < 52; j += 1) {
    const hi = j >= 32 ? 1 << (j - 32) : 0;
    const lo = j < 32 ? 1 << j : 0;
    out.push(fromWords(hi, lo), fromWords(0x80000000 | hi, lo));
  }
  return out;
}

// k * pi/2 and its two neighbouring doubles for k = 1..256 and k = 2^j, 3 * 2^j (j up to 1023).
function nearMultiples() {
  const out = [];
  const push3 = (x) => out.push(x, fromBits(bitsOf(x) + 1n), fromBits(bitsOf(x) - 1n));
  for (let k = 1; k <= 256; k += 1) push3(k * 1.5707963267948966);
  for (let j = 0; j <= 1023; j += 1) {
    for (const m of [1, 3]) push3(m * fromWords((0x3ff + j) << 20, 0) * 1.5707963267948966);
  }
  return out;
}

// One argument: edges, then pi/2 multiples (k up to 2^20 and beyond), then scaled uniforms,
// then the exponent sweep (every exponent, subnormals) and k * pi/2 neighbours for every size of k.
function unaryInputs(seed, scales) {
  const next = lcg(seed);
  const out = [...EDGES];
  for (let i = 0; i < TRANSCENDENTAL_SAMPLES; i += 1) {
    if (i % 8 === 0) {
      out.push(Math.floor(next() * 4194304) * 1.5707963267948966 * (next() < 0.5 ? -1 : 1));
    } else {
      out.push((next() - 0.5) * 2 * scales[i % scales.length]);
    }
  }
  out.push(...exponentSweep((seed ^ 0x9e3779b9) >>> 0), ...nearMultiples());
  return out;
}

export const sinInputs = () => unaryInputs(0x51a51a, ANGLE_SCALES);
export const cosInputs = () => unaryInputs(0xc05c05, ANGLE_SCALES);
export const tanhInputs = () => unaryInputs(0x7a4a7a, TANH_SCALES);

// Two arguments: the edge grid, then independently scaled uniforms.
export function atan2Inputs() {
  const next = lcg(0xa7a2a7);
  const out = [];
  for (const y of EDGES) for (const x of EDGES) out.push([y, x]);
  for (let i = 0; i < TRANSCENDENTAL_SAMPLES; i += 1) {
    const y = (next() - 0.5) * 2 * ATAN_SCALES[i % 6];
    const x = (next() - 0.5) * 2 * ATAN_SCALES[Math.floor(i / 6) % 6];
    out.push([y, x]);
  }
  const a = exponentSweep((0xa7a2a7 ^ 0x9e3779b9) >>> 0);
  const b = exponentSweep((0xa7a2a7 ^ 0x9e3779b9 ^ 0x55aa55aa) >>> 0);
  for (let i = 0; i < a.length; i += 1) out.push([a[i], b[(i * 37 + 11) % b.length]]);
  return out;
}

// Base and exponent: the edge grid, positive bases with real exponents, negative bases with integer exponents,
// and bases near 1 (the hard case for pow's log).
export function powInputs() {
  const next = lcg(0x90a90a);
  const out = [];
  for (const x of EDGES) for (const y of EDGES) out.push([x, y]);
  for (let i = 0; i < TRANSCENDENTAL_SAMPLES; i += 1) {
    const kind = i % 4;
    if (kind === 0 || kind === 1) {
      out.push([next() * POW_BASES[i % 6], (next() - 0.5) * 2 * POW_EXPONENTS[Math.floor(i / 6) % 6]]);
    } else if (kind === 2) {
      out.push([-next() * 10, Math.floor((next() - 0.5) * 80)]);
    } else {
      out.push([1 + (next() - 0.5) * 1e-6, (next() - 0.5) * 2e7]);
    }
  }
  return out;
}

// NaN payloads are not observable in JS; write the canonical one so the Rust side can match on any CPU.
const sha = (values) =>
  createHash("sha256").update(Buffer.from(Float64Array.from(values, (v) => (Number.isNaN(v) ? NaN : v)).buffer)).digest("hex");

export const SETS = {
  hypot: () => hypotInputs().map(([x, y]) => Math.hypot(x, y)),
  sin: () => sinInputs().map((x) => Math.sin(x)),
  cos: () => cosInputs().map((x) => Math.cos(x)),
  tanh: () => tanhInputs().map((x) => Math.tanh(x)),
  atan2: () => atan2Inputs().map(([y, x]) => Math.atan2(y, x)),
  pow: () => powInputs().map(([x, y]) => x ** y),
};

const INPUTS = {
  hypot: () => hypotInputs().flat(),
  sin: sinInputs,
  cos: cosInputs,
  tanh: tanhInputs,
  atan2: () => atan2Inputs().flat(),
  pow: () => powInputs().flat(),
};

export function hypotHash() {
  return sha(SETS.hypot());
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dumpAt = process.argv.indexOf("--dump");
  const dir = dumpAt > 0 ? process.argv[dumpAt + 1] : null;
  if (dir) mkdirSync(dir, { recursive: true });
  for (const [name, run] of Object.entries(SETS)) {
    const out = run();
    console.log(`${name} ${sha(out)}`);
    if (dir) {
      writeFileSync(join(dir, `${name}.in.f64`), Buffer.from(Float64Array.from(INPUTS[name]()).buffer));
      writeFileSync(join(dir, `${name}.out.f64`), Buffer.from(Float64Array.from(out).buffer));
    }
  }
}
