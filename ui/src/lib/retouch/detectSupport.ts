import type { SupportEnv, SupportProbe } from "./detectTypes";

// Order matters: the first missing piece is the one reported, cheapest explanation first.
const CHECKS: [keyof SupportEnv, Extract<SupportProbe, { supported: false }>["reason"]][] = [
  ["worker", "worker"],
  ["webAssembly", "webassembly"],
  ["wasmSimd", "wasm-simd"],
  ["offscreenCanvas", "offscreen-canvas"],
  ["createImageBitmap", "image-bitmap"],
  ["webgl2", "webgl2"],
];

export function probeSupport(env: SupportEnv): SupportProbe {
  for (const [key, reason] of CHECKS) if (!env[key]) return { supported: false, reason };
  return { supported: true };
}

// A minimal module that only validates when the engine supports WebAssembly SIMD (v128.const).
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

/** Reads the real capabilities of the current global scope (a worker or the page). */
export function detectSupportEnv(scope: typeof globalThis = globalThis): SupportEnv {
  const webAssembly = typeof scope.WebAssembly === "object";
  return {
    worker: typeof scope.Worker === "function" || typeof (scope as { importScripts?: unknown }).importScripts === "function",
    webAssembly,
    wasmSimd: webAssembly && scope.WebAssembly.validate(SIMD_PROBE),
    offscreenCanvas: typeof scope.OffscreenCanvas === "function",
    createImageBitmap: typeof scope.createImageBitmap === "function",
    webgl2: hasWebgl2(scope),
  };
}

// The probe context is given back at once: Chromium loses its oldest live WebGL context once too many are open, and that is a
// MediaPipe task's, which then keeps answering from the last image it uploaded.
function hasWebgl2(scope: typeof globalThis): boolean {
  if (typeof scope.OffscreenCanvas !== "function") return false;
  try {
    const gl = new scope.OffscreenCanvas(1, 1).getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}
