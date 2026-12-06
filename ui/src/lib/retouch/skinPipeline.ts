import { LARGE_SIGMA, LINE_SIGMA, SMALL_SIGMA } from "./skinMath";
import type { SkinPack } from "./skinPack";
import type { SkinAdjustment } from "./skinRecipe";
import { skinActive, SKIN_SUPPORTED_KEYS } from "./skinRecipe";
import { COMBINE_SOURCE, LINES_SOURCE } from "./skinCombine";
import { BLUR_SOURCE, COPY_SOURCE } from "./skinShaders";
import { SHARPNESS_COMPOSE_SOURCE, SHARPNESS_GUIDE_SOURCE, skinSharpnessSize, skinSharpnessStep } from "./skinSharpness";
import { buildSkinProgram as build, createSkinTexture as textureOf, SKIN_TEXTURE_UNITS as UNIT, type SkinGpuProgram as Program, type SkinGpuTarget as Target } from "./skinGpuProgram";
import { SkinTexturePipeline, skinTextureStrength } from "./skinTexturePipeline";
import type { WarpField } from "./semanticMask";
const WRINKLE_KEYS = ["foreheadWrinkle", "glabellaWrinkle", "eyeWrinkle", "smileLine", "marionette", "lipWrinkle"] as const;

/**
 * The skin passes: warped copies of the picture and the masks, two Gaussian blurs (fine and wide, the
 * wide one weighted by the skin mask) and one combine pass. Everything is drawn flipped like the offscreen
 * render, so each result is read back with the same uv the main pass uses.
 */
export class SkinPipeline {
  readonly supported: boolean;
  protectionMask: WebGLTexture | null = null;
  private readonly gl: WebGL2RenderingContext;
  private readonly copy: Program;
  private readonly blur: Program;
  private readonly lines: Program;
  private readonly combine: Program;
  private readonly sharpnessGuide: Program;
  private readonly sharpnessCompose: Program;
  private readonly framebuffer: WebGLFramebuffer;
  private readonly maskTexture: WebGLTexture;
  private readonly mask2Texture: WebGLTexture;
  private readonly mask3Texture: WebGLTexture;
  private readonly fixTexture: WebGLTexture;
  private readonly targets = new Map<string, Target>();
  private readonly float: boolean;
  private pack: SkinPack | null = null;
  private texturePipeline: SkinTexturePipeline | null = null;
  private textureWarp: WarpField | null = null;

  constructor(gl: WebGL2RenderingContext, private readonly sourceTexture: WebGLTexture, private readonly warpTexture: WebGLTexture) {
    this.gl = gl;
    this.float = Boolean(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    this.copy = build(gl, COPY_SOURCE, ["uTex", "uWarp", "uWarpEnabled", "uFlip"]);
    this.lines = build(gl, LINES_SOURCE, ["uS", "uB1", "uM2", "uM3", "uWarp", "uWarpEnabled", "uTexel", "uSigma", "uFlip"]);
    this.blur = build(gl, BLUR_SOURCE, ["uIn", "uMask", "uDir", "uSigma", "uPremult", "uFlip"]);
    this.sharpnessGuide = build(gl, SHARPNESS_GUIDE_SOURCE, ["uBase", "uStep", "uFlip"]);
    this.sharpnessCompose = build(gl, SHARPNESS_COMPOSE_SOURCE, ["uS", "uBase", "uBlur", "uMask", "uAmount", "uFlip"]);
    this.combine = build(gl, COMBINE_SOURCE, [
      "uS", "uB1", "uB2", "uM", "uF", "uM2", "uM3", "uL", "uWarp", "uWarpEnabled", "uFlip", "uCircleRatio", "uMean",
      "uSmooth", "uTone", "uEyes", "uCircles", "uTeeth", "uTeethD", "uBags", "uShine", "uRadiance", "uRosy", "uIris", "uWhites", "uCleanse",
      "uForehead", "uGlabella", "uCrow", "uSmile", "uMarion", "uLips", "uLipMakeup",
    ]);
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) throw new Error("retouch_framebuffer_alloc_failed");
    this.framebuffer = framebuffer;
    this.maskTexture = textureOf(gl, gl.LINEAR);
    this.mask2Texture = textureOf(gl, gl.LINEAR);
    this.mask3Texture = textureOf(gl, gl.LINEAR);
    this.fixTexture = textureOf(gl, gl.LINEAR);
    this.supported = true;
  }

  setPack(pack: SkinPack | null): void {
    if (pack === this.pack) return;
    this.pack = pack;
    if (!pack) return;
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + UNIT.a);
    const planes = [[this.maskTexture, pack.mask], [this.mask2Texture, pack.mask2], [this.mask3Texture, pack.mask3], [this.fixTexture, pack.fix]] as const;
    for (const [texture, data] of planes) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, pack.width, pack.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }

  get hasPack(): boolean {
    return this.pack !== null;
  }

  setWarpField(field: WarpField | null): void { this.textureWarp = field; }

  private textured(source: Target, skin: SkinAdjustment, warp: boolean): WebGLTexture {
    if (skin.texture === 0 || !this.pack?.texture) return source.texture;
    this.texturePipeline ??= new SkinTexturePipeline(this.gl, this.warpTexture);
    this.texturePipeline.setPack(this.pack.texture);
    return this.texturePipeline.run({ source: source.texture, width: source.width, height: source.height, amount: skin.texture, warp, field: this.textureWarp });
  }

  private target(key: string, width: number, height: number, half: boolean): Target {
    const { gl } = this;
    const found = this.targets.get(key);
    if (found && found.width === width && found.height === height) return found;
    if (found) gl.deleteTexture(found.texture);
    const texture = textureOf(gl, gl.LINEAR);
    gl.activeTexture(gl.TEXTURE0 + UNIT.a);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (half && this.float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const next = { texture, width, height };
    this.targets.set(key, next);
    return next;
  }

  /** Binds exactly these textures; every other skin unit is emptied so no pass can read what it draws into. */
  private inputs(...bound: [number, WebGLTexture][]): void {
    const { gl } = this;
    for (const unit of [UNIT.a, UNIT.b, UNIT.c, UNIT.d, UNIT.e, UNIT.warp, UNIT.m2, UNIT.m3, UNIT.lines]) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, bound.find(([u]) => u === unit)?.[1] ?? null);
    }
  }

  private drawInto(target: Target): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("retouch_framebuffer_incomplete");
    gl.viewport(0, 0, target.width, target.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private warped(program: Program, key: string, source: WebGLTexture, width: number, height: number, warp: boolean): Target {
    const { gl } = this;
    const target = this.target(key, width, height, false);
    gl.useProgram(program.program);
    this.inputs([UNIT.a, source], [UNIT.warp, this.warpTexture]);
    gl.uniform1i(program.uniforms.uTex, UNIT.a);
    gl.uniform1i(program.uniforms.uWarp, UNIT.warp);
    gl.uniform1i(program.uniforms.uWarpEnabled, warp ? 1 : 0);
    gl.uniform1f(program.uniforms.uFlip, 1);
    this.drawInto(target);
    return target;
  }

  private blurPass(input: Target, mask: Target | null, key: string, scale: number, sigma: number, horizontal: boolean): Target {
    const { gl, blur } = this;
    const width = horizontal ? Math.max(1, Math.round(input.width / scale)) : input.width;
    const height = horizontal ? Math.max(1, Math.round(input.height / scale)) : input.height;
    const target = this.target(key, width, height, true);
    gl.useProgram(blur.program);
    this.inputs([UNIT.a, input.texture], ...(mask ? [[UNIT.b, mask.texture] as [number, WebGLTexture]] : []));
    gl.uniform1i(blur.uniforms.uIn, UNIT.a);
    gl.uniform1i(blur.uniforms.uMask, UNIT.b);
    gl.uniform1i(blur.uniforms.uPremult, mask ? 1 : 0);
    gl.uniform2f(blur.uniforms.uDir, horizontal ? 1 / input.width : 0, horizontal ? 0 : 1 / input.height);
    gl.uniform1f(blur.uniforms.uSigma, sigma);
    gl.uniform1f(blur.uniforms.uFlip, 1);
    this.drawInto(target);
    return target;
  }

  private blurred(source: Target, mask: Target | null, name: string, sigmaPx: number): Target {
    const scale = Math.max(1, Math.min(4, Math.floor(source.width / 1024)));
    const sigma = Math.max(0.6, sigmaPx / scale);
    const a = this.blurPass(source, mask, `${name}a`, scale, sigmaPx, true);
    return this.blurPass(a, null, `${name}b`, 1, sigma, false);
  }

  private linePass(sharp: Target, fine: Target, width: number, height: number, sigma: number, warp: boolean): Target {
    const { gl, lines } = this;
    const target = this.target("lines", width, height, true);
    gl.useProgram(lines.program);
    const bound: [string, number, WebGLTexture][] = [
      ["uS", UNIT.a, sharp.texture], ["uB1", UNIT.b, fine.texture], ["uM2", UNIT.m2, this.mask2Texture],
      ["uM3", UNIT.m3, this.mask3Texture], ["uWarp", UNIT.warp, this.warpTexture],
    ];
    this.inputs(...bound.map(([, unit, texture]) => [unit, texture] as [number, WebGLTexture]));
    for (const [name, unit] of bound) gl.uniform1i(lines.uniforms[name], unit);
    gl.uniform1i(lines.uniforms.uWarpEnabled, warp ? 1 : 0);
    gl.uniform2f(lines.uniforms.uTexel, 1 / width, 1 / height);
    gl.uniform1f(lines.uniforms.uSigma, Math.max(1, sigma));
    gl.uniform1f(lines.uniforms.uFlip, 1);
    this.drawInto(target);
    return target;
  }

  private sharpenSkin(source: Target, mask: Target, amount: number, warp: boolean, fullWidth: number, fullHeight: number): Target {
    const size = skinSharpnessSize(fullWidth, fullHeight), step = skinSharpnessStep(fullWidth, fullHeight);
    if (!size || !step) return source;
    const base = this.warped(this.copy, "sharpnessBase", this.sourceTexture, size[0], size[1], warp);
    const blur = this.target("sharpnessBlur", size[0], size[1], false);
    const { gl, sharpnessGuide: guide, sharpnessCompose: compose } = this;
    gl.useProgram(guide.program);
    this.inputs([UNIT.a, base.texture]);
    gl.uniform1i(guide.uniforms.uBase, UNIT.a);
    gl.uniform2f(guide.uniforms.uStep, step[0], step[1]);
    gl.uniform1f(guide.uniforms.uFlip, 1);
    this.drawInto(blur);
    const target = this.target("sharpnessOut", source.width, source.height, false);
    gl.useProgram(compose.program);
    this.inputs([UNIT.a, source.texture], [UNIT.b, base.texture], [UNIT.c, blur.texture], [UNIT.d, mask.texture]);
    gl.uniform1i(compose.uniforms.uS, UNIT.a);
    gl.uniform1i(compose.uniforms.uBase, UNIT.b);
    gl.uniform1i(compose.uniforms.uBlur, UNIT.c);
    gl.uniform1i(compose.uniforms.uMask, UNIT.d);
    gl.uniform1f(compose.uniforms.uAmount, amount / 100);
    gl.uniform1f(compose.uniforms.uFlip, 1);
    this.drawInto(target);
    return target;
  }

  /** Renders the skinned, warped picture at width x height and returns its texture, or null when nothing is to do. */
  run(width: number, height: number, skin: SkinAdjustment, warp: boolean, fullWidth = width, fullHeight = height): WebGLTexture | null {
    this.protectionMask = null;
    const pack = this.pack;
    if (!pack || !skinActive(skin)) return null;
    const other = skin.spots.length > 0 || SKIN_SUPPORTED_KEYS.some(key => key !== "texture" && key !== "sharpness" && skin[key] !== 0);
    if (!other && skin.sharpness === 0 && (skinTextureStrength(skin.texture) <= 0.01 || !pack.texture?.faces.length)) return null;
    const { gl } = this;
    const faceWidthPx = Math.max(8, pack.faceWidth * width);
    let sharp = this.warped(this.copy, "s", this.sourceTexture, width, height, warp);
    const mask = this.warped(this.copy, "m", this.maskTexture, width, height, warp);
    if (skin.sharpness > 0) {
      sharp = this.sharpenSkin(sharp, mask, skin.sharpness, warp, fullWidth, fullHeight);
    }
    if (!other) {
      this.protectionMask = mask.texture;
      const texture = this.textured(sharp, skin, warp);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return texture;
    }
    const fine = this.blurred(sharp, null, "b1", faceWidthPx * SMALL_SIGMA);
    const wrinkles = WRINKLE_KEYS.some((key) => skin[key] > 0);
    const needWide = wrinkles || skin.tone > 0 || skin.shine > 0 || skin.eyeBags > 0;
    const wide = needWide ? this.blurred(sharp, mask, "b2", faceWidthPx * LARGE_SIGMA) : fine;
    const lines = wrinkles ? this.linePass(sharp, wide, width, height, faceWidthPx * LINE_SIGMA, warp) : sharp;
    const out = this.target("out", width, height, false);
    const { combine } = this;
    gl.useProgram(combine.program);
    const bound: [string, number, WebGLTexture][] = [
      ["uS", UNIT.a, sharp.texture], ["uB1", UNIT.b, fine.texture], ["uB2", UNIT.c, wide.texture], ["uM", UNIT.d, mask.texture],
      ["uF", UNIT.e, this.fixTexture], ["uM2", UNIT.m2, this.mask2Texture], ["uM3", UNIT.m3, this.mask3Texture],
      ["uL", UNIT.lines, lines.texture], ["uWarp", UNIT.warp, this.warpTexture],
    ];
    this.inputs(...bound.map(([, unit, texture]) => [unit, texture] as [number, WebGLTexture]));
    for (const [name, unit] of bound) gl.uniform1i(combine.uniforms[name], unit);
    gl.uniform1i(combine.uniforms.uWarpEnabled, warp ? 1 : 0);
    const u = combine.uniforms;
    const sliders: [string, number][] = [
      ["uSmooth", skin.smooth], ["uTone", skin.tone], ["uEyes", skin.eyeBrightness], ["uCircles", skin.circles],
      ["uTeeth", pack.mouthOpen ? skin.teethBrightness : 0], ["uTeethD", pack.mouthOpen ? skin.teethDesaturate : 0],
      ["uBags", skin.eyeBags], ["uShine", skin.shine], ["uRadiance", skin.radiance], ["uRosy", skin.rosy],
      ["uIris", skin.irisBrightness], ["uWhites", skin.whitesBrightness], ["uCleanse", skin.whitesCleanse],
      ["uForehead", skin.foreheadWrinkle], ["uGlabella", skin.glabellaWrinkle], ["uCrow", skin.eyeWrinkle],
      ["uSmile", skin.smileLine], ["uMarion", skin.marionette], ["uLips", skin.lipWrinkle], ["uLipMakeup", skin.lipMakeup],
    ];
    for (const [name, value] of sliders) gl.uniform1f(u[name], value / 100);
    gl.uniform1f(combine.uniforms.uCircleRatio, pack.circleRatio);
    gl.uniform3f(combine.uniforms.uMean, pack.mean[0], pack.mean[1], pack.mean[2]);
    gl.uniform1f(combine.uniforms.uFlip, 1);
    this.drawInto(out);
    const texture = this.textured(out, skin, warp);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return texture;
  }

  /** Frees the big intermediate textures (after a full-size render). */
  release(): void {
    this.protectionMask = null;
    for (const target of this.targets.values()) this.gl.deleteTexture(target.texture);
    this.targets.clear();
    this.texturePipeline?.release();
  }

  dispose(): void {
    const { gl } = this;
    this.release();
    this.texturePipeline?.dispose();
    gl.deleteTexture(this.maskTexture);
    gl.deleteTexture(this.mask2Texture);
    gl.deleteTexture(this.mask3Texture);
    gl.deleteTexture(this.fixTexture);
    gl.deleteFramebuffer(this.framebuffer);
    for (const p of [this.copy, this.blur, this.lines, this.combine, this.sharpnessGuide, this.sharpnessCompose]) gl.deleteProgram(p.program);
  }
}
