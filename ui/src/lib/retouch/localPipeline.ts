import { preLutPixel, LUMA } from "./colorMath";
import { applyGradePixel } from "./grade3d";
import { applyChannelTables } from "./lutBake";
import { makeCurve } from "./monotoneSpline";
import { DEFAULT_RECIPE } from "./recipe";
import { rasterizeLocalMask } from "./localMask";
import { localActive, type LocalAdjustment } from "./localRecipe";
import { LOCAL_FRAGMENT } from "./localShaders";
import { VERTEX_SOURCE } from "./shaders";
import type { WarpField } from "./semanticMask";

interface LocalTextures { mask: WebGLTexture; effect: WebGLTexture; maskKey: string; effectKey: string }

function texture(gl: WebGL2RenderingContext, target: number = gl.TEXTURE_2D): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error("retouch_local_texture_failed");
  gl.bindTexture(target, tex);
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

export class LocalPipeline {
  private readonly program: WebGLProgram;
  private readonly framebuffer: WebGLFramebuffer;
  private readonly targets: WebGLTexture[];
  private readonly layers = new Map<string, LocalTextures>();
  private size = "";
  private readonly floatTargets: boolean;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.floatTargets = Boolean(gl.getExtension("EXT_color_buffer_float"));
    const program = gl.createProgram();
    const framebuffer = gl.createFramebuffer();
    if (!program || !framebuffer) throw new Error("retouch_local_alloc_failed");
    this.program = program;
    this.framebuffer = framebuffer;
    for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX_SOURCE], [gl.FRAGMENT_SHADER, LOCAL_FRAGMENT]] as const) {
      const shader = gl.createShader(kind);
      if (!shader) throw new Error("retouch_local_shader_failed");
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "retouch_local_shader_failed");
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("retouch_local_link_failed");
    gl.activeTexture(gl.TEXTURE14);
    this.targets = [texture(gl), texture(gl)];
  }

  prepare(width: number, height: number): void {
    const gl = this.gl;
    const key = `${width}:${height}`;
    if (this.size !== key) {
      gl.activeTexture(gl.TEXTURE14);
      for (const target of this.targets) {
        gl.bindTexture(gl.TEXTURE_2D, target);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, this.floatTargets ? gl.RGBA32F : gl.RGBA8, width, height, 0, gl.RGBA, this.floatTargets ? gl.FLOAT : gl.UNSIGNED_BYTE, null);
      }
      this.size = key;
    }
    this.attach(this.targets[0]);
  }

  run(locals: readonly LocalAdjustment[], width: number, height: number, warp?: WarpField | null, warpKey: string | number = ""): WebGLTexture {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniform1f(gl.getUniformLocation(this.program, "uFlip"), 1);
    gl.uniform1i(gl.getUniformLocation(this.program, "uImage"), 14);
    gl.uniform1i(gl.getUniformLocation(this.program, "uMask"), 15);
    gl.uniform1i(gl.getUniformLocation(this.program, "uEffect"), 13);
    gl.viewport(0, 0, width, height);
    let index = 0;
    for (const local of locals.filter(localActive)) {
      const layer = this.upload(local, width, height, warp ?? null, warpKey);
      gl.activeTexture(gl.TEXTURE14);
      gl.bindTexture(gl.TEXTURE_2D, this.targets[index]);
      gl.activeTexture(gl.TEXTURE15);
      gl.bindTexture(gl.TEXTURE_2D, layer.mask);
      gl.activeTexture(gl.TEXTURE13);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, layer.effect);
      gl.uniform1f(gl.getUniformLocation(this.program, "uStrength"), local.strength / 100);
      index = 1 - index;
      this.attach(this.targets[index]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    for (const [id, layer] of this.layers) {
      if (locals.some((local) => local.id === id)) continue;
      gl.deleteTexture(layer.mask);
      gl.deleteTexture(layer.effect);
      this.layers.delete(id);
    }
    return this.targets[index];
  }

  dispose(): void {
    for (const target of this.targets) this.gl.deleteTexture(target);
    for (const layer of this.layers.values()) { this.gl.deleteTexture(layer.mask); this.gl.deleteTexture(layer.effect); }
    this.gl.deleteFramebuffer(this.framebuffer);
    this.gl.deleteProgram(this.program);
  }

  private attach(target: WebGLTexture): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this.framebuffer);
    this.gl.framebufferTexture2D(this.gl.FRAMEBUFFER, this.gl.COLOR_ATTACHMENT0, this.gl.TEXTURE_2D, target, 0);
    if (this.gl.checkFramebufferStatus(this.gl.FRAMEBUFFER) !== this.gl.FRAMEBUFFER_COMPLETE) throw new Error("retouch_local_framebuffer_failed");
  }

  private upload(local: LocalAdjustment, width: number, height: number, warp: WarpField | null, warpKey: string | number): LocalTextures {
    const gl = this.gl;
    let layer = this.layers.get(local.id);
    if (!layer) {
      gl.activeTexture(gl.TEXTURE15);
      const mask = texture(gl);
      gl.activeTexture(gl.TEXTURE13);
      const effect = texture(gl, gl.TEXTURE_2D_ARRAY);
      layer = { mask, effect, maskKey: "", effectKey: "" };
      this.layers.set(local.id, layer);
    }
    const scale = Math.min(1, 512 / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    const maskKey = local.mask.type === "semantic"
      ? JSON.stringify([local.mask.type, local.mask.target, local.mask.presence, local.mask.feather, local.mask.invert, local.mask.digest, w, h, warpKey])
      : JSON.stringify([local.mask, w, h]);
    if (layer.maskKey !== maskKey) {
      gl.activeTexture(gl.TEXTURE15);
      gl.bindTexture(gl.TEXTURE_2D, layer.mask);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE,
        rasterizeLocalMask(local.mask, w, h, local.mask.type === "semantic" ? warp : undefined));
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      layer.maskKey = maskKey;
    }
    const effectKey = JSON.stringify([local.effects, local.selective, local.hsl, local.grading, local.levels, local.curves]);
    if (layer.effectKey !== effectKey) {
      const data = this.bakeEffect(local);
      gl.activeTexture(gl.TEXTURE13);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, layer.effect);
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 64, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      layer.effectKey = effectKey;
    }
    return layer;
  }

  private bakeEffect(local: LocalAdjustment): Uint8Array {
    const data = new Uint8Array(64 ** 3 * 4);
    const recipe = { ...DEFAULT_RECIPE, color: local.effects };
    for (let b = 0; b < 64; b++) for (let g = 0; g < 64; g++) for (let r = 0; r < 64; r++) {
      const c = preLutPixel([r / 63, g / 63, b / 63], recipe);
      const graded = local.selective || local.hsl || local.grading ? applyGradePixel(c, { ...DEFAULT_RECIPE.grade,
        selective: local.selective ?? DEFAULT_RECIPE.grade.selective,
        hsl: local.hsl ?? DEFAULT_RECIPE.grade.hsl,
        grading: local.grading ?? DEFAULT_RECIPE.grade.grading,
      }) : c;
      const mapped = local.levels || local.curves ? [
        applyChannelTables({ ...DEFAULT_RECIPE, levels: local.levels ?? DEFAULT_RECIPE.levels, curves: local.curves ?? DEFAULT_RECIPE.curves }, "r", graded[0]),
        applyChannelTables({ ...DEFAULT_RECIPE, levels: local.levels ?? DEFAULT_RECIPE.levels, curves: local.curves ?? DEFAULT_RECIPE.curves }, "g", graded[1]),
        applyChannelTables({ ...DEFAULT_RECIPE, levels: local.levels ?? DEFAULT_RECIPE.levels, curves: local.curves ?? DEFAULT_RECIPE.curves }, "b", graded[2]),
      ] : graded;
      const y1 = LUMA[0] * mapped[0] + LUMA[1] * mapped[1] + LUMA[2] * mapped[2];
      const y2 = local.curves ? makeCurve(local.curves.luma)(y1) : y1;
      const scale = y1 > 1e-5 ? y2 / y1 : 0;
      const i = ((b * 64 + g) * 64 + r) * 4;
      data[i] = Math.round(Math.min(1, Math.max(0, y1 > 1e-5 ? mapped[0] * scale : y2)) * 255);
      data[i + 1] = Math.round(Math.min(1, Math.max(0, y1 > 1e-5 ? mapped[1] * scale : y2)) * 255);
      data[i + 2] = Math.round(Math.min(1, Math.max(0, y1 > 1e-5 ? mapped[2] * scale : y2)) * 255);
      data[i + 3] = 255;
    }
    return data;
  }
}
