import { SkinGlossComposite } from "../../ui/src/lib/retouch/skinGlossComposite.ts";

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const TRANSFORM = [0.83, 0.1, 0.3, -0.07, 1.12, -0.2, 0.11, -0.04, 1];
const FULL = { left: 0, top: 0, width: 1, height: 1 };

function upload(gl, texture, width, height, bytes, red = false) {
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, red ? gl.R8 : gl.RGBA8, width, height, 0, red ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.LINEAR);
  for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE);
}

function read(context, texture, width, height) {
  const { gl, framebuffer } = context;
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  const bytes = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  return bytes;
}

function sample(bytes, width, height, u, v, channel = 0) {
  const x = Math.max(0, Math.min(width - 1, u * width - 0.5));
  const y = Math.max(0, Math.min(height - 1, v * height - 0.5));
  const left = Math.floor(x), top = Math.floor(y), tx = x - left, ty = y - top;
  const value = (a, b) => bytes[(b * width + a) * 4 + channel] / 255;
  return (value(left, top) * (1 - tx) + value(Math.min(width - 1, left + 1), top) * tx) * (1 - ty)
    + (value(left, Math.min(height - 1, top + 1)) * (1 - tx)
      + value(Math.min(width - 1, left + 1), Math.min(height - 1, top + 1)) * tx) * ty;
}

function pixels(width, height, generate) {
  return Uint8Array.from({ length: width * height * 4 }, (_, index) => generate(index >> 2, index % 4));
}

function* specifications() {
  for (const [width, height] of [[17, 13], [9, 7]]) {
    for (const [left, top, rw, rh] of [[0, 0, width, height], [2, 1, width - 4, height - 2], [width - 4, 0, 4, 3]]) {
      for (const curveKind of ["ramp", "invert", "square", "white"]) for (const maskKind of ["zero", "full", "ramp", "checker"]) {
        for (const extraKind of ["absent", "full", "ramp", "transform"]) for (const amount of [0, 0.0039, 0.01, 0.49, 1]) {
          yield { width, height, left, top, rw, rh, curveKind, maskKind, extraKind, amount };
        }
      }
    }
  }
}

function prepare(context, spec) {
  const { gl, textures } = context;
  const { width, height, left, top, rw, rh, curveKind, maskKind, extraKind, amount } = spec;
  const source = pixels(width, height, (index, c) => (index * [13, 31, 73, 47][c] + c * 27) % 256);
  const curve = pixels(256, 1, (i, c) => c === 3 ? 0 : curveKind === "invert" ? 255 - i
    : curveKind === "square" ? Math.round(i * i / 255) : curveKind === "white" ? 255 : i);
  const mask = pixels(rw, rh, (i, c) => c !== 0 ? 255 : maskKind === "zero" ? 0 : maskKind === "full" ? 255
    : maskKind === "checker" ? (i % 2) * 255 : (i * 37) % 256);
  const extra = pixels(width, height, (i, c) => c !== 0 || extraKind === "absent" || extraKind === "full" ? 255 : (i * 19) % 256);
  const region = { left: left / width, top: top / height, width: rw / width, height: rh / height };
  const transform = extraKind === "transform" ? TRANSFORM : IDENTITY;
  const red = maskKind === "ramp" || maskKind === "checker";
  upload(gl, textures[0], width, height, source);
  upload(gl, textures[1], 256, 1, curve);
  upload(gl, textures[2], rw, rh, mask);
  upload(gl, textures[3], width, height, extra);
  if (red) upload(gl, textures[4], 256, 1, Uint8Array.from({ length: 256 }, (_, i) => curve[i * 4]), true);
  const input = { source: textures[0], curve: textures[red ? 4 : 1], mask: textures[2], width, height, region, amount,
    ...(extraKind === "absent" ? {} : { extraMask: textures[3] }),
    ...(extraKind === "transform" ? { extraMaskTransform: transform } : {}) };
  return { input, source, curve, mask, extra, transform, region, curveFormat: red ? "r8" : "rgba8" };
}

function compare(spec, prepared, actual) {
  const { width, height, left, top, rw, rh, amount, extraKind } = spec;
  const { source, curve, mask, extra, transform, region } = prepared;
  let maxByteError = 0, alphaError = 0, outsideError = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 4, u = (x + 0.5) / width, v = (y + 0.5) / height;
    const inside = x >= left && x < left + rw && y >= top && y < top + rh;
    const eu = transform[0] * u + transform[3] * v + transform[6];
    const ev = transform[1] * u + transform[4] * v + transform[7];
    const weight = inside ? sample(mask, rw, rh, (u - region.left) / region.width, (v - region.top) / region.height)
      * (extraKind === "absent" ? 1 : sample(extra, width, height, eu, ev)) : 0;
    for (let channel = 0; channel < 4; channel++) {
      const value = source[offset + channel] / 255;
      const mapped = sample(curve, 256, 1, value, 0.5);
      const expected = channel === 3 ? source[offset + channel] : Math.round((value + (mapped - value) * amount * weight) * 255);
      maxByteError = Math.max(maxByteError, Math.abs(actual[offset + channel] - expected));
      if (channel === 3) alphaError = Math.max(alphaError, Math.abs(actual[offset + channel] - source[offset + channel]));
      if (!inside) outsideError = Math.max(outsideError, Math.abs(actual[offset + channel] - source[offset + channel]));
    }
  }
  return { maxByteError, alphaError, outsideError };
}

function checkCases(context) {
  const rows = [];
  for (const spec of specifications()) {
    const prepared = prepare(context, spec), output = context.kernel.apply(prepared.input);
    if (spec.amount === 0 && output !== prepared.input.source) throw new Error("강도0 객체 항등 실패");
    const actual = read(context, output, spec.width, spec.height);
    const source = read(context, prepared.input.source, spec.width, spec.height);
    const sourceError = Math.max(...source.map((value, index) => Math.abs(value - prepared.source[index])));
    rows.push({ ...spec, curveFormat: prepared.curveFormat, ...compare(spec, prepared, actual), sourceError });
  }
  return rows;
}

function checkChain(context) {
  const { gl, textures, kernel } = context;
  let width = 17, height = 13, source = textures[0];
  let bytes = pixels(width, height, (index, channel) => (index * 37 + channel * 41) % 256);
  const curve = pixels(256, 1, (i, c) => c === 3 ? 0 : Math.round(i * i / 255));
  upload(gl, source, width, height, bytes); upload(gl, textures[1], 256, 1, curve);
  upload(gl, textures[2], 1, 1, Uint8Array.of(255, 255, 255, 255));
  upload(gl, textures[3], 1, 1, Uint8Array.of(128, 255, 255, 255));
  const frame = { curve: textures[1], mask: textures[2], extraMask: textures[3], region: FULL, amount: 0.83 };
  const rows = [];
  for (let step = 0; step < 12; step++) {
    const [nextWidth, nextHeight] = [[9, 7], [17, 13], [23, 19]][step % 3];
    const output = kernel.apply({ ...frame, source, width: nextWidth, height: nextHeight });
    const actual = read(context, output, nextWidth, nextHeight), previous = read(context, source, width, height);
    if (previous.some((value, index) => value !== bytes[index])) throw new Error("연속 합성 입력 변경");
    let maxByteError = 0;
    for (let y = 0; y < nextHeight; y++) for (let x = 0; x < nextWidth; x++) for (let c = 0; c < 4; c++) {
      const value = sample(bytes, width, height, (x + 0.5) / nextWidth, (y + 0.5) / nextHeight, c);
      const mapped = sample(curve, 256, 1, value, 0.5);
      const expected = Math.round((c === 3 ? value : value + (mapped - value) * 0.83 * 128 / 255) * 255);
      maxByteError = Math.max(maxByteError, Math.abs(actual[(y * nextWidth + x) * 4 + c] - expected));
    }
    rows.push({ step, maxByteError });
    source = output; width = nextWidth; height = nextHeight; bytes = actual;
  }
  return { rows, frame };
}

function rejected(action, pattern) {
  try { action(); } catch (error) { return String(error).includes(pattern); }
  return false;
}

function checkGuards(context, frame) {
  const { kernel, textures } = context, source = textures[0];
  const first = kernel.apply({ ...frame, source, width: 17, height: 13 });
  const second = kernel.apply({ ...frame, source: first, width: 9, height: 7 });
  const feedback = rejected(() => kernel.apply({ ...frame, source: second, mask: first, width: 9, height: 7 }), "feedback_inputs");
  const input = { ...frame, source, width: 17, height: 13 };
  const plain = read(context, kernel.apply(input), 17, 13);
  const extra = kernel.apply({ ...input, materialQuad: [[0, 0], [0, 0], [0, 0], [0, 0]] });
  const unexposedQuadIgnored = read(context, extra, 17, 13).every((value, index) => value === plain[index]);
  const invalid = [{ amount: NaN }, { amount: Infinity }, { amount: -1 },
    { region: { left: -0.1, top: 0, width: 1, height: 1 } },
    { region: { left: 0, top: 0, width: 0, height: 1 } },
    { extraMaskTransform: [1e300, 0, 0, 0, 1, 0, 0, 0, 1] }];
  const invalidNoop = invalid.every(value => kernel.apply({ ...input, ...value }) === source);
  const invalidSize = rejected(() => kernel.apply({ ...input, width: 0 }), "invalid_size");
  kernel.dispose(); kernel.dispose();
  const disposed = rejected(() => kernel.apply(input), "disposed");
  return { feedback, unexposedQuadIgnored, invalidNoop, invalidNoopCases: invalid.length, invalidSize, disposed };
}

export function runSkinGlossGpuChecks(canvas) {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: false, antialias: false });
  if (!gl) throw new Error("WebGL2 없음");
  for (const flag of [gl.DITHER, gl.BLEND, gl.DEPTH_TEST, gl.SCISSOR_TEST]) gl.disable(flag);
  const context = { gl, kernel: new SkinGlossComposite(gl), framebuffer: gl.createFramebuffer(),
    textures: Array.from({ length: 5 }, () => gl.createTexture()) };
  try {
    const rows = checkCases(context), chain = checkChain(context), guards = checkGuards(context, chain.frame);
    const failures = rows.filter(row => row.maxByteError > 1 || row.alphaError || row.outsideError || row.sourceError);
    const chainPass = chain.rows.every(row => row.maxByteError <= 1);
    const guardsPass = guards.feedback && guards.unexposedQuadIgnored && guards.invalidNoop && guards.invalidSize && guards.disposed;
    const error = gl.getError();
    return { pass: rows.length === 1920 && failures.length === 0 && chainPass && guardsPass && error === 0,
      cases: rows.length, cpuMaxByteError: Math.max(...rows.map(row => row.maxByteError)),
      alphaError: Math.max(...rows.map(row => row.alphaError)), outsideError: Math.max(...rows.map(row => row.outsideError)),
      curveFormats: { r8: rows.filter(row => row.curveFormat === "r8").length, rgba8: rows.filter(row => row.curveFormat === "rgba8").length },
      failures: failures.slice(0, 12), chain: chain.rows, guards, glError: error, rows };
  } finally {
    context.kernel.dispose(); context.textures.forEach(texture => gl.deleteTexture(texture));
    gl.deleteFramebuffer(context.framebuffer);
  }
}
