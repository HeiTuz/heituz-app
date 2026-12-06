import type { DetectionResult } from "./detectTypes";
import { PORTRAIT_SOURCE } from "./portraitShaders";
import { buildPortraitMask, packPortraitMasks, portraitGrid, type PortraitToneParams } from "./portraitTone";
import { VERTEX_SOURCE } from "./shaders";

const UNIT = { input: 4, mask: 5, warp: 9 } as const;
const NAMES = ["uIn", "uMask", "uWarp", "uWarpEnabled", "uHasSkin", "uAmount", "uFlip"] as const;

/** One render target of the ping-pong pair that chains the face passes. */
interface Target {
  texture: WebGLTexture;
  width: number;
  height: number;
}

/**
 * Independent portrait tone pass (cheek/forehead volume, smile light, face highlight), one pass per face that has a tone
 * value, lowest face index first. The first pass reads the skin result (or the source through the warp map); each next pass
 * reads the previous pass's picture, so the faces stack and a face without a value costs nothing. Uses texture units 4, 5
 * and 9 and empties them when done. A face's mask depends only on (detection, face index), so it is built the first time
 * that face is drawn and kept until the detection changes, even while the face has no tone value (the compare-original key
 * and a slider passing through 0 must not cost a rebuild); slider moves only change uniforms.
 */
export class PortraitPipeline {
  private readonly program: WebGLProgram;
  private readonly uniforms: Record<string, WebGLUniformLocation | null> = {};
  private readonly framebuffer: WebGLFramebuffer;
  /** Mask texture by face index; null when that face has no usable mask (no such face, or no segmentation). */
  private readonly masks = new Map<number, WebGLTexture | null>();
  private readonly targets: (Target | null)[] = [null, null];
  private faces: readonly PortraitToneParams[] = [];
  private detection: DetectionResult | null = null;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly sourceTexture: WebGLTexture, private readonly warpTexture: WebGLTexture) {
    const make = (type: number, source: string) => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("retouch_shader_alloc_failed");
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`retouch_portrait_shader_failed: ${gl.getShaderInfoLog(shader) ?? ""}`);
      return shader;
    };
    const program = gl.createProgram();
    if (!program) throw new Error("retouch_program_alloc_failed");
    const vs = make(gl.VERTEX_SHADER, VERTEX_SOURCE);
    const fs = make(gl.FRAGMENT_SHADER, PORTRAIT_SOURCE);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`retouch_portrait_link_failed: ${gl.getProgramInfoLog(program) ?? ""}`);
    this.program = program;
    for (const name of NAMES) this.uniforms[name] = gl.getUniformLocation(program, name);
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) throw new Error("retouch_texture_alloc_failed");
    this.framebuffer = framebuffer;
  }

  /** The faces to tone (see portraitFaces) and the detection their masks come from. */
  setFaces(faces: readonly PortraitToneParams[], detection: DetectionResult | null): void {
    if (detection !== this.detection) this.dropMasks(() => true);
    this.faces = faces;
    this.detection = detection;
  }

  private dropMasks(which: (index: number) => boolean): void {
    for (const [index, texture] of this.masks) {
      if (!which(index)) continue;
      if (texture) this.gl.deleteTexture(texture);
      this.masks.delete(index);
    }
  }

  private maskOf(index: number): WebGLTexture | null {
    if (this.masks.has(index)) return this.masks.get(index) ?? null;
    const { gl, detection } = this;
    let texture: WebGLTexture | null = null;
    if (detection?.faces?.[index] && detection.segmentation) {
      texture = gl.createTexture();
      if (!texture) throw new Error("retouch_texture_alloc_failed");
      const grid = portraitGrid(detection.original);
      const data = packPortraitMasks(buildPortraitMask(detection, index, grid.width, grid.height));
      gl.activeTexture(gl.TEXTURE0 + UNIT.mask);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, grid.width, grid.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    }
    this.masks.set(index, texture);
    return texture;
  }

  private targetOf(slot: number, width: number, height: number): Target {
    const { gl } = this;
    const current = this.targets[slot];
    if (current && current.width === width && current.height === height) return current;
    if (current) gl.deleteTexture(current.texture);
    const texture = gl.createTexture();
    if (!texture) throw new Error("retouch_texture_alloc_failed");
    gl.activeTexture(gl.TEXTURE0 + UNIT.input);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    this.targets[slot] = { texture, width, height };
    return this.targets[slot]!;
  }

  /**
   * Renders the toned picture at width x height, or returns null (the caller keeps its own picture) when no face has both
   * a tone value and a mask. `skinTexture` is the picture the first pass starts from (null: the source through the warp).
   */
  run(width: number, height: number, skinTexture: WebGLTexture | null, warpOn: boolean): WebGLTexture | null {
    let input = skinTexture;
    let passes = 0;
    for (const face of this.faces) {
      const mask = this.maskOf(face.selected);
      if (!mask) continue;
      const out = this.targetOf(passes % 2, width, height);
      this.pass(face, mask, input, out, warpOn);
      input = out.texture;
      passes += 1;
    }
    if (passes < 2) this.dropTarget(1);
    return passes > 0 ? input : null;
  }

  /** Frees the second ping-pong texture once fewer than two faces are toned, so a full-size one is not held for nothing. */
  private dropTarget(slot: number): void {
    const target = this.targets[slot];
    if (!target) return;
    this.gl.deleteTexture(target.texture);
    this.targets[slot] = null;
  }

  private pass(face: PortraitToneParams, mask: WebGLTexture, input: WebGLTexture | null, out: Target, warpOn: boolean): void {
    const { gl, uniforms: u } = this;
    gl.useProgram(this.program);
    const bound: [number, WebGLTexture][] = [[UNIT.input, input ?? this.sourceTexture], [UNIT.mask, mask], [UNIT.warp, this.warpTexture]];
    for (const [unit, texture] of bound) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    }
    gl.uniform1i(u.uIn, UNIT.input);
    gl.uniform1i(u.uMask, UNIT.mask);
    gl.uniform1i(u.uWarp, UNIT.warp);
    gl.uniform1i(u.uWarpEnabled, warpOn ? 1 : 0);
    gl.uniform1i(u.uHasSkin, input ? 1 : 0);
    gl.uniform4f(u.uAmount, face.cheekPlump / 100, face.foreheadPlump / 100, face.smile / 100, face.faceHighlight / 100);
    gl.uniform1f(u.uFlip, 1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out.texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("retouch_framebuffer_incomplete");
    gl.viewport(0, 0, out.width, out.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (const [unit] of bound) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
  }

  /** Frees the full-size result textures. */
  release(): void {
    for (const target of this.targets) if (target) this.gl.deleteTexture(target.texture);
    this.targets.fill(null);
  }

  dispose(): void {
    this.release();
    this.dropMasks(() => true);
    this.gl.deleteFramebuffer(this.framebuffer);
    this.gl.deleteProgram(this.program);
  }
}
