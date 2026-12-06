import { validSurfaceRegion, type SurfaceRegion } from "./skinSurfaceRegion";
import { SURFACE_COMPOSITE_VERTEX, SURFACE_LUMA_WEIGHTS, surfaceCompositeFragment, type SurfaceCompositeBlend } from "./skinSurfaceCompositeShader";
import type { StickerQuad } from "./skinStickerGeometry";

export type SurfaceMaskTransform = readonly [number, number, number, number, number, number, number, number, number];

export interface SkinSurfaceCompositeInput {
  readonly source: WebGLTexture;
  readonly material: WebGLTexture;
  readonly mask: WebGLTexture;
  readonly extraMask?: WebGLTexture;
  readonly width: number;
  readonly height: number;
  readonly region: SurfaceRegion;
  readonly amount: number;
  /** The material texture carries a full mip chain; it is then filtered over each output pixel's footprint. */
  readonly materialMipmapped?: boolean;
  readonly materialQuad?: StickerQuad;
  readonly extraMaskTransform?: SurfaceMaskTransform;
}

export interface SurfaceNormalPixelOptions {
  readonly amount: number;
  readonly mask: number;
  readonly extraMask?: number;
}

type Rgba = readonly [number, number, number, number];

export function surfaceNormalPixel(source: Rgba, material: Rgba, options: SurfaceNormalPixelOptions): Rgba {
  const amount = Number.isFinite(options.amount) ? Math.max(0, Math.min(1, options.amount)) : 0;
  const factor = material[3] * amount * options.mask * (options.extraMask ?? 1);
  if (!(factor > 0.01)) return source;
  return [
    source[0] + (material[0] - source[0]) * factor,
    source[1] + (material[1] - source[1]) * factor,
    source[2] + (material[2] - source[2]) * factor,
    source[3],
  ];
}

export function surfaceOverlayPixel(source: Rgba, material: Rgba, options: SurfaceNormalPixelOptions): Rgba {
  const channel = (base: number, blend: number) => base < 0.5 ? 2 * base * blend : 1 - 2 * (1 - base) * (1 - blend);
  return surfaceNormalPixel(source, [channel(source[0], material[0]), channel(source[1], material[1]), channel(source[2], material[2]), material[3]], options);
}

/**
 * The luminance-only blends: the material's change in luminance is added to every channel, so red and blue minus luminance
 * stay as they were. The lift is stopped where a channel would leave 0..1, which keeps the colour exact at the extremes too.
 */
function lumaLift(source: Rgba, reference: readonly [number, number, number], factor: number): Rgba {
  if (!(factor > 0.01)) return source;
  const [wr, wg, wb] = SURFACE_LUMA_WEIGHTS;
  const lift = ((reference[0] - source[0]) * wr + (reference[1] - source[1]) * wg + (reference[2] - source[2]) * wb) * factor;
  const room = lift < 0 ? -Math.min(source[0], source[1], source[2]) : 1 - Math.max(source[0], source[1], source[2]);
  const moved = lift < 0 ? Math.max(lift, room) : Math.min(lift, room);
  return [source[0] + moved, source[1] + moved, source[2] + moved, source[3]];
}

function surfaceFactor(material: Rgba, options: SurfaceNormalPixelOptions): number {
  const amount = Number.isFinite(options.amount) ? Math.max(0, Math.min(1, options.amount)) : 0;
  return material[3] * amount * options.mask * (options.extraMask ?? 1);
}

export function surfaceLumaNormalPixel(source: Rgba, material: Rgba, options: SurfaceNormalPixelOptions): Rgba {
  return lumaLift(source, [material[0], material[1], material[2]], surfaceFactor(material, options));
}

export function surfaceLumaOverlayPixel(source: Rgba, material: Rgba, options: SurfaceNormalPixelOptions): Rgba {
  const channel = (base: number, blend: number) => base < 0.5 ? 2 * base * blend : 1 - 2 * (1 - base) * (1 - blend);
  const reference: [number, number, number] = [channel(source[0], material[0]), channel(source[1], material[1]), channel(source[2], material[2])];
  return lumaLift(source, reference, surfaceFactor(material, options));
}

function compile(gl: WebGL2RenderingContext, kind: number, source: string): WebGLShader {
  const shader = gl.createShader(kind);
  if (!shader) throw new Error("skin_surface_composite_shader_alloc_failed");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) ?? "";
    gl.deleteShader(shader);
    throw new Error(`skin_surface_composite_shader_failed: ${message}`);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, blend: SurfaceCompositeBlend): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error("skin_surface_composite_program_alloc_failed");
  const vertex = compile(gl, gl.VERTEX_SHADER, SURFACE_COMPOSITE_VERTEX);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, surfaceCompositeFragment(blend));
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) ?? "";
    gl.deleteProgram(program);
    throw new Error(`skin_surface_composite_link_failed: ${message}`);
  }
  return program;
}

function setSampling(gl: WebGL2RenderingContext, texture: WebGLTexture): void {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

interface CompositeTarget {
  readonly texture: WebGLTexture;
  size: readonly [number, number] | null;
}

interface CompositeResources {
  readonly program: WebGLProgram;
  readonly framebuffer: WebGLFramebuffer;
  readonly outputs: readonly [CompositeTarget, CompositeTarget];
  readonly samplers: readonly (WebGLUniformLocation | null)[];
  readonly region: WebGLUniformLocation | null;
  readonly amount: WebGLUniformLocation | null;
  readonly hasExtraMask: WebGLUniformLocation | null;
  readonly hasQuad: WebGLUniformLocation | null;
  readonly materialQuad: WebGLUniformLocation | null;
  readonly outputSize: WebGLUniformLocation | null;
  readonly hasExtraTransform: WebGLUniformLocation | null;
  readonly extraTransform: WebGLUniformLocation | null;
}

export class SkinSurfaceComposite {
  private resources: CompositeResources | null = null;
  private disposed = false;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly blend: SurfaceCompositeBlend = "normal") {}

  apply(input: SkinSurfaceCompositeInput): WebGLTexture {
    if (this.disposed) throw new Error("skin_surface_composite_disposed");
    if (input.amount <= 0 || !validSurfaceRegion(input.region)) return input.source;
    const amount = Number.isFinite(input.amount) ? Math.min(1, input.amount) : 0;
    if (amount <= 0) return input.source;
    if (input.materialQuad?.some(point => point.some(value => !Number.isFinite(Math.fround(value))))) return input.source;
    if (input.extraMaskTransform?.some(value => !Number.isFinite(Math.fround(value)))) return input.source;
    if (!Number.isSafeInteger(input.width) || input.width < 1 || !Number.isSafeInteger(input.height) || input.height < 1) {
      throw new Error("skin_surface_composite_invalid_size");
    }
    const resources = this.ensureResources();
    const inputs = [input.source, input.material, input.mask, input.extraMask];
    const output = resources.outputs.find(target => !inputs.includes(target.texture));
    if (!output) throw new Error("skin_surface_composite_feedback_inputs");
    this.resize(output, input.width, input.height);
    this.draw({ ...input, amount }, resources, output.texture);
    return output.texture;
  }

  private ensureResources(): CompositeResources {
    if (this.resources) return this.resources;
    const { gl } = this;
    const program = createProgram(gl, this.blend);
    const framebuffer = gl.createFramebuffer();
    const output = gl.createTexture();
    const alternate = gl.createTexture();
    if (!framebuffer || !output || !alternate) {
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(output);
      gl.deleteTexture(alternate);
      gl.deleteProgram(program);
      throw new Error("skin_surface_composite_alloc_failed");
    }
    this.resources = {
      program, framebuffer, outputs: [{ texture: output, size: null }, { texture: alternate, size: null }],
      samplers: ["uSource", "uMaterial", "uMask", "uExtraMask"].map(name => gl.getUniformLocation(program, name)),
      region: gl.getUniformLocation(program, "uRegion"),
      amount: gl.getUniformLocation(program, "uAmount"),
      hasExtraMask: gl.getUniformLocation(program, "uHasExtraMask"),
      hasQuad: gl.getUniformLocation(program, "uHasQuad"),
      materialQuad: gl.getUniformLocation(program, "uMaterialQuad[0]"),
      outputSize: gl.getUniformLocation(program, "uOutputSize"),
      hasExtraTransform: gl.getUniformLocation(program, "uHasExtraTransform"),
      extraTransform: gl.getUniformLocation(program, "uExtraTransform"),
    };
    return this.resources;
  }

  private resize(target: CompositeTarget, width: number, height: number): void {
    if (target.size?.[0] === width && target.size[1] === height) return;
    const { gl } = this;
    setSampling(gl, target.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    target.size = [width, height];
  }

  private draw(input: SkinSurfaceCompositeInput, resources: CompositeResources, output: WebGLTexture): void {
    const { gl } = this;
    const previousFramebuffer: WebGLFramebuffer | null = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const previousViewport: Int32Array = gl.getParameter(gl.VIEWPORT);
    const textures = [input.source, input.material, input.mask, input.extraMask ?? input.source];
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, resources.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error("skin_surface_composite_framebuffer_incomplete");
      }
      gl.useProgram(resources.program);
      for (const [index, texture] of textures.entries()) {
        gl.activeTexture(gl.TEXTURE4 + index);
        setSampling(gl, texture);
        if (index === 1 && input.materialMipmapped) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.uniform1i(resources.samplers[index], 4 + index);
      }
      gl.uniform4f(resources.region, input.region.left, input.region.top, input.region.width, input.region.height);
      gl.uniform1f(resources.amount, input.amount);
      gl.uniform1i(resources.hasExtraMask, input.extraMask ? 1 : 0);
      gl.uniform1i(resources.hasExtraTransform, input.extraMaskTransform ? 1 : 0);
      if (input.extraMaskTransform) gl.uniformMatrix3fv(resources.extraTransform, false, new Float32Array(input.extraMaskTransform));
      gl.viewport(0, 0, input.width, input.height);
      gl.uniform2f(resources.outputSize, input.width, input.height);
      gl.uniform1i(resources.hasQuad, 0);
      if (input.materialQuad) gl.uniform1f(resources.amount, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (input.materialQuad) {
        gl.uniform2fv(resources.materialQuad, new Float32Array(input.materialQuad.flat()));
        gl.uniform1i(resources.hasQuad, 1);
        gl.uniform1f(resources.amount, input.amount);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
      gl.viewport(previousViewport[0], previousViewport[1], previousViewport[2], previousViewport[3]);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const { gl } = this;
    if (this.resources) {
      for (const output of this.resources.outputs) gl.deleteTexture(output.texture);
      gl.deleteFramebuffer(this.resources.framebuffer);
      gl.deleteProgram(this.resources.program);
    }
    this.resources = null;
  }
}
