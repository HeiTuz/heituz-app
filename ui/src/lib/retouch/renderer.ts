import { wbGains, brightnessExponent, contrastExponent } from "./colorMath";
import { bakeTableTexture, LUT_SIZE } from "./lutBake";
import type { DetectionResult } from "./detectTypes";
import { isCurveNeutral, isTableStageNeutral, type RetouchRecipe } from "./recipe";
import { CLIP_OFF, FRAGMENT_SOURCE, STAGE_FULL, STAGE_PRE_LUT, STAGE_RAW, VERTEX_SOURCE } from "./shaders";
import { WarpCache, type WarpComputer, type WarpMap } from "./warpCache";
import { SkinPipeline } from "./skinPipeline";
import type { SkinPack } from "./skinPack";
import { DEFAULT_SKIN, skinActive, type SkinAdjustment } from "./skinRecipe";
import { GRADE_POST_UNIT, GRADE_PRE_UNIT, GRADE_UNIT, GradeTexture } from "./gradeTexture";
import { LocalPipeline } from "./localPipeline";
import { localActive, type LocalAdjustment } from "./localRecipe";
import { HSL_BAND_CENTERS, type HslBand } from "./gradeRecipe";
import { PortraitPipeline } from "./portraitPipeline";
import { portraitFaces } from "./portraitTone";

export { CLIP_HIGHLIGHTS, CLIP_OFF, CLIP_SHADOWS, STAGE_FULL, STAGE_PRE_LUT, STAGE_RAW } from "./shaders";

/** Long side of the reduced render used for histograms and pickers. */
export const SMALL_LONG_SIDE = 1024;

export interface PixelBuffer {
  data: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

type UniformName = "uSrc" | "uLut" | "uWarp" | "uWarpEnabled" | "uGain" | "uContrastA" | "uBrightE" | "uSat" | "uStage" | "uTables" | "uLuma" | "uClip" | "uFlip" | "uSkin" | "uSkinTex" | "uSkinMask" | "uGrade" | "uGradeEnabled" | "uGradePre" | "uGradePost" | "uGradeDirect" | "uPreOn" | "uPostOn" | "uSelCmyk" | "uSelRelative" | "uLocal" | "uLocalEnabled";
const UNIFORM_NAMES: readonly UniformName[] = ["uSrc", "uLut", "uWarp", "uWarpEnabled", "uGain", "uContrastA", "uBrightE", "uSat", "uStage", "uTables", "uLuma", "uClip", "uFlip", "uSkin", "uSkinTex", "uSkinMask", "uGrade", "uGradeEnabled", "uGradePre", "uGradePost", "uGradeDirect", "uPreOn", "uPostOn", "uSelCmyk", "uSelRelative", "uLocal", "uLocalEnabled"];

export interface RetouchRendererOptions {
  onContextLost?: () => void;
  /** Builds the warp map; only tests replace the default (composeWarp) to count calls. */
  computeWarp?: WarpComputer;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("retouch_shader_alloc_failed");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(`retouch_shader_compile_failed: ${gl.getShaderInfoLog(shader) ?? ""}`);
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error("retouch_program_alloc_failed");
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SOURCE);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SOURCE);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  // A linked program keeps what it needs; the shader objects only wait to be freed.
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`retouch_program_link_failed: ${gl.getProgramInfoLog(program) ?? ""}`);
  }
  return program;
}

function createTexture(gl: WebGL2RenderingContext, minFilter: number, magFilter: number): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error("retouch_texture_alloc_failed");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magFilter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

export function smallSize(width: number, height: number, longSide = SMALL_LONG_SIDE): { width: number; height: number } {
  const scale = Math.min(1, longSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * WebGL2 renderer: the source goes up as a texture once, sliders only change uniforms and the
 * 4096-step table texture, and pixels are read back only for histograms, pickers and Apply.
 */
export class RetouchRenderer {
  readonly canvas: HTMLCanvasElement;
  /** Largest width or height this GPU can hold as texture and viewport. */
  readonly maxSide: number;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uniforms = {} as Record<UniformName, WebGLUniformLocation | null>;
  private readonly sourceTexture: WebGLTexture;
  private readonly tableTexture: WebGLTexture;
  private readonly warpTexture: WebGLTexture;
  private readonly framebuffer: WebGLFramebuffer;
  private readonly gradeTexture: GradeTexture;
  private localPipeline: LocalPipeline | null = null;
  private locals: LocalAdjustment[] = [];
  private localTexture: WebGLTexture | null = null;
  private warpField: WarpMap | null = null;
  private warpFieldId = "";
  private rangeHue = -1;
  private skinPipeline: SkinPipeline | null = null;
  private portraitPipeline: PortraitPipeline | null = null;
  private skin: SkinAdjustment = DEFAULT_SKIN;
  private warpOn = false;
  private readonly warpCache: WarpCache;
  /** What setWarp last received; it is turned into a map by the next draw or size query, not by setWarp itself. */
  private pendingWarp: { recipe: RetouchRecipe; result: DetectionResult | null } | null = null;
  private warpDirty = false;
  /** The map whose texture and enabled flag are on the GPU: undefined until the first upload, null while no warp is on. */
  private uploadedWarp: WarpMap | null | undefined;
  private skinTexture: WebGLTexture | null = null;
  private skinProtectionMask: WebGLTexture | null = null;
  private clip = CLIP_OFF;
  private tableKey = "";
  private sourceSize = { width: 0, height: 0 };
  private heightScale = 1;
  private disposed = false;
  private stopListening: () => void = () => {};

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, computeWarp?: WarpComputer) {
    this.canvas = canvas;
    this.gl = gl;
    this.warpCache = new WarpCache(computeWarp);
    this.program = linkProgram(gl);
    for (const name of UNIFORM_NAMES) this.uniforms[name] = gl.getUniformLocation(this.program, name);
    this.maxSide = Math.min(
      gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
      ...(gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array),
    );
    gl.useProgram(this.program);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    this.sourceTexture = createTexture(gl, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
    this.tableTexture = createTexture(gl, gl.NEAREST, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, LUT_SIZE, 2);
    gl.activeTexture(gl.TEXTURE3);
    this.warpTexture = createTexture(gl, gl.NEAREST, gl.NEAREST);
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) throw new Error("retouch_framebuffer_alloc_failed");
    this.framebuffer = framebuffer;
    this.gradeTexture = new GradeTexture(gl);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTexture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tableTexture);
    gl.uniform1i(this.uniforms.uSrc, 0);
    gl.uniform1i(this.uniforms.uLut, 1);
    gl.uniform1i(this.uniforms.uWarp, 3);
    gl.uniform1i(this.uniforms.uWarpEnabled, 0);
    gl.uniform1i(this.uniforms.uGrade, GRADE_UNIT);
    gl.uniform1i(this.uniforms.uGradePre, GRADE_PRE_UNIT);
    gl.uniform1i(this.uniforms.uGradePost, GRADE_POST_UNIT);
    gl.uniform1i(this.uniforms.uLocal, 14);
    try {
      this.skinPipeline = new SkinPipeline(gl, this.sourceTexture, this.warpTexture);
    } catch {
      this.skinPipeline = null;
    }
    gl.useProgram(this.program);
  }

  /** Returns null when the browser has no WebGL2 or the shaders do not build here. */
  static create(canvas: HTMLCanvasElement, options: RetouchRendererOptions = {}): RetouchRenderer | null {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) return null;
    let renderer: RetouchRenderer;
    try {
      renderer = new RetouchRenderer(canvas, gl, options.computeWarp);
    } catch {
      return null;
    }
    const onLost = (event: Event) => {
      event.preventDefault();
      options.onContextLost?.();
    };
    canvas.addEventListener("webglcontextlost", onLost);
    renderer.stopListening = () => canvas.removeEventListener("webglcontextlost", onLost);
    return renderer;
  }

  get sourceWidth(): number {
    return this.sourceSize.width;
  }

  get sourceHeight(): number {
    return this.sourceSize.height;
  }

  /**
   * Height of the warped output. It needs the map, so reading it builds a stale warp on the spot: a caller that reads it
   * after every setWarp pays one build per setWarp and defeats the fold into one build per draw. Read it once per frame,
   * after the last setWarp (inside the animation-frame callback), not between a burst of setWarp calls.
   */
  get outputHeight(): number {
    this.resolveWarp();
    return Math.round(this.sourceSize.height * this.heightScale);
  }

  fits(width: number, height: number): boolean {
    return Math.max(width, height) <= this.maxSide;
  }

  setSource(image: TexImageSource, width: number, height: number): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (gl.getError() !== gl.NO_ERROR) throw new Error("retouch_source_upload_failed");
    this.sourceSize = { width, height };
  }

  setRecipe(recipe: RetouchRecipe): void {
    const { gl, uniforms } = this;
    const { temperature, tint, exposure, contrast, brightness, saturation } = recipe.color;
    const gains = wbGains(temperature, tint);
    const stops = 2 ** exposure;
    gl.uniform3f(uniforms.uGain, gains[0] * stops, gains[1] * stops, gains[2] * stops);
    gl.uniform1f(uniforms.uContrastA, contrastExponent(contrast));
    gl.uniform1f(uniforms.uBrightE, brightnessExponent(brightness));
    gl.uniform1f(uniforms.uSat, 1 + saturation / 100);
    gl.uniform1i(uniforms.uTables, isTableStageNeutral(recipe) ? 0 : 1);
    gl.uniform1i(uniforms.uLuma, isCurveNeutral(recipe.curves.luma) ? 0 : 1);
    this.uploadTables(recipe);
    this.gradeTexture.update(recipe.grade, recipe.filter);
    this.locals = recipe.locals ?? [];
    if (this.locals.length === 0 && this.localPipeline) {
      this.localPipeline.dispose();
      this.localPipeline = null;
      this.localTexture = null;
    }
    gl.uniform1i(uniforms.uGradeEnabled, this.gradeTexture.active ? 1 : 0);
    gl.uniform1i(uniforms.uGradeDirect, this.gradeTexture.direct ? 1 : 0);
    gl.uniform1i(uniforms.uPreOn, this.gradeTexture.preActive ? 1 : 0);
    gl.uniform1i(uniforms.uPostOn, this.gradeTexture.postActive ? 1 : 0);
    gl.uniform1i(uniforms.uSelRelative, this.gradeTexture.selectiveRelative ? 1 : 0);
    gl.uniform4fv(uniforms.uSelCmyk, this.gradeTexture.selective);
  }

  /**
   * Records the warp inputs and marks the warp stale. The map is built by the next draw or size query, and only when the
   * inputs differ from the ones behind the map already on the GPU, so a burst of calls costs one build per draw.
   */
  setWarp(recipe: RetouchRecipe, result: DetectionResult | null): void {
    const portrait = portraitFaces(recipe.face, recipe.otherFaces);
    if (portrait.length > 0 && !this.portraitPipeline) this.portraitPipeline = new PortraitPipeline(this.gl, this.sourceTexture, this.warpTexture);
    this.portraitPipeline?.setFaces(portrait, result);
    this.gl.useProgram(this.program);
    this.pendingWarp = { recipe, result };
    this.warpDirty = true;
  }

  /** Brings the CPU side (map, output height, skin warp field) up to date with the last setWarp. No GPU calls. */
  private resolveWarp(): void {
    if (!this.warpDirty || !this.pendingWarp) return;
    const map = this.warpCache.resolve(this.pendingWarp.recipe, this.pendingWarp.result);
    this.warpDirty = false;
    this.warpField = map;
    this.skinPipeline?.setWarpField(map);
    this.heightScale = map?.heightScale ?? 1;
    this.warpOn = Boolean(map);
  }

  /** Called at the start of every draw: the preview and renderFull both go through here, so both use the latest map. */
  private flushWarp(): void {
    this.resolveWarp();
    const { gl, uniforms, warpField: map } = this;
    gl.useProgram(this.program);
    this.warpFieldId = map && this.locals.some((local) => local.mask.type === "semantic") ? this.warpCache.fieldKey(map) : "";
    if (!map) {
      if (this.uploadedWarp !== null) gl.uniform1i(uniforms.uWarpEnabled, 0);
      this.uploadedWarp = null;
      return;
    }
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.warpTexture);
    if (this.uploadedWarp !== map) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, map.width, map.height, 0, gl.RG, gl.FLOAT, map.data);
    gl.uniform1i(uniforms.uWarpEnabled, 1);
    this.uploadedWarp = map;
  }

  /** The skin sliders plus the analysis planes they work on (null until the source is analysed). */
  setSkin(skin: SkinAdjustment, pack: SkinPack | null): void {
    this.skin = skin;
    this.skinPipeline?.setPack(pack);
    this.gl.useProgram(this.program);
  }

  private prepareSkin(width: number, height: number): void {
    const { gl } = this;
    this.skinTexture = this.skinPipeline && skinActive(this.skin)
      ? this.skinPipeline.run(width, height, this.skin, this.warpOn, this.sourceSize.width, this.outputHeight) : null;
    const portrait = this.portraitPipeline?.run(width, height, this.skinTexture, this.warpOn);
    this.skinProtectionMask = !portrait && this.skinTexture ? this.skinPipeline?.protectionMask ?? null : null;
    this.skinTexture = portrait ?? this.skinTexture;
    gl.useProgram(this.program);
    if (!this.skinTexture) return;
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, this.skinTexture);
    gl.uniform1i(this.uniforms.uSkinTex, 6);
  }

  setClip(mode: number): void {
    this.clip = mode;
  }

  setRange(band: HslBand | null): void {
    this.rangeHue = band === null ? -1 : HSL_BAND_CENTERS[band];
  }

  private prepareLocals(width: number, height: number, stage: number): void {
    const gl = this.gl;
    this.localTexture = null;
    gl.uniform1i(this.uniforms.uLocalEnabled, 0);
    if (stage === STAGE_RAW || !this.locals.some(localActive)) return;
    this.localPipeline ??= new LocalPipeline(gl);
    this.localPipeline.prepare(width, height);
    this.draw(width, height, STAGE_PRE_LUT, true, CLIP_OFF);
    const result = this.localPipeline.run(this.locals, width, height, this.warpField, this.warpFieldId);
    this.localTexture = result;
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE14);
    gl.bindTexture(gl.TEXTURE_2D, result);
    gl.uniform1i(this.uniforms.uLocalEnabled, 1);
  }

  /** Draws into the visible canvas at the given buffer size. */
  drawPreview(width: number, height: number): void {
    const { canvas, gl } = this;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    this.flushWarp();
    this.prepareSkin(width, height);
    this.prepareLocals(width, height, STAGE_FULL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.draw(width, height, STAGE_FULL, false, this.clip);
  }

  /** Offscreen render at any size, returned as straight RGBA bytes with row 0 at the top. */
  readPixels(width: number, height: number, stage: number): PixelBuffer {
    const { gl } = this;
    this.flushWarp();
    this.prepareSkin(width, height);
    this.prepareLocals(width, height, stage);
    gl.activeTexture(gl.TEXTURE2);
    const texture = createTexture(gl, gl.NEAREST, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    try {
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("retouch_framebuffer_incomplete");
      this.draw(width, height, stage, true, CLIP_OFF);
      const data = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
      // A lost context or an out-of-memory error leaves the buffer zeroed: refuse it instead of saving a black image.
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw new Error("retouch_render_failed");
      return { data, width, height };
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteTexture(texture);
      if (Math.max(width, height) > SMALL_LONG_SIDE) this.skinPipeline?.release();
      if (Math.max(width, height) > SMALL_LONG_SIDE) this.portraitPipeline?.release();
    }
  }

  renderFull(): PixelBuffer {
    if (!this.fits(this.sourceSize.width, this.outputHeight)) throw new Error("retouch_render_failed");
    return this.readPixels(this.sourceSize.width, this.outputHeight, STAGE_FULL);
  }

  renderSmall(stage: number): PixelBuffer {
    const { width, height } = smallSize(this.sourceSize.width, this.outputHeight);
    return this.readPixels(width, height, stage);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopListening();
    const { gl } = this;
    gl.deleteTexture(this.sourceTexture);
    gl.deleteTexture(this.tableTexture);
    gl.deleteTexture(this.warpTexture);
    this.gradeTexture.dispose();
    this.localPipeline?.dispose();
    this.skinPipeline?.dispose();
    this.portraitPipeline?.dispose();
    gl.deleteFramebuffer(this.framebuffer);
    gl.deleteProgram(this.program);
  }

  private draw(width: number, height: number, stage: number, flip: boolean, clip: number): void {
    const { gl, uniforms } = this;
    this.gradeTexture.bind();
    gl.activeTexture(gl.TEXTURE14);
    gl.bindTexture(gl.TEXTURE_2D, this.localTexture ?? this.sourceTexture);
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, this.skinProtectionMask ?? this.sourceTexture);
    gl.uniform1i(uniforms.uSkinMask, 7);
    gl.viewport(0, 0, width, height);
    gl.uniform1i(uniforms.uStage, stage);
    gl.uniform1f(uniforms.uFlip, flip ? 1 : 0);
    gl.uniform1i(uniforms.uClip, clip);
    gl.uniform1f(gl.getUniformLocation(this.program, "uRangeHue"), flip ? -1 : this.rangeHue);
    gl.uniform1i(uniforms.uSkin, this.skinTexture && stage !== STAGE_RAW ? (this.skinProtectionMask ? 2 : 1) : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private uploadTables(recipe: RetouchRecipe): void {
    const key = JSON.stringify([recipe.levels, recipe.curves]);
    if (key === this.tableKey) return;
    this.tableKey = key;
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tableTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LUT_SIZE, 2, gl.RGBA, gl.FLOAT, bakeTableTexture(recipe));
  }
}
