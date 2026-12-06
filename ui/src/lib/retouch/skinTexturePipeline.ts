import { buildSkinProgram, createSkinTexture, type SkinGpuProgram, type SkinGpuTarget } from "./skinGpuProgram";
import { COPY_SOURCE } from "./skinShaders";
import { SkinSurfaceRegion } from "./skinSurfaceRegion";
import { SkinSurfaceComposite } from "./skinSurfaceComposite";
import { buildSkinPoreMaterial } from "./skinPoreMaterial";
import { skinTextureWarpedRegion } from "./skinTextureWarp";
import type { SkinTexturePack } from "./skinTexturePack";
import type { WarpField } from "./semanticMask";

interface Frame {
  readonly source: WebGLTexture;
  readonly width: number;
  readonly height: number;
  readonly amount: number;
  readonly warp: boolean;
  readonly field: WarpField | null;
}

export function skinTextureStrength(value: number): number {
  return value < 0 ? -value * 0.0049 : value / 100;
}

export class SkinTexturePipeline {
  private readonly copy: SkinGpuProgram;
  private readonly framebuffer: WebGLFramebuffer;
  private readonly roi: SkinSurfaceRegion;
  private readonly warpTargets = new Map<string, SkinGpuTarget>();
  private normal: SkinSurfaceComposite | null = null;
  private overlay: SkinSurfaceComposite | null = null;
  private pack: SkinTexturePack | null = null;
  private masks: readonly (readonly [WebGLTexture, WebGLTexture])[] = [];
  private extra: WebGLTexture | null = null;
  private pore: WebGLTexture | null = null;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly warpTexture: WebGLTexture) {
    this.copy = buildSkinProgram(gl, COPY_SOURCE, ["uTex", "uWarp", "uWarpEnabled", "uFlip"]);
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) throw new Error("skin_texture_framebuffer_alloc_failed");
    this.framebuffer = framebuffer;
    this.roi = new SkinSurfaceRegion(gl);
  }

  setPack(pack: SkinTexturePack | null): void {
    if (pack === this.pack) return;
    this.clearMasks();
    this.pack = pack;
    if (!pack) return;
    this.extra = this.upload(pack.extraMask, pack.width, pack.height);
    this.masks = pack.faces.map(face => [this.upload(face.mask, pack.width, pack.height), this.upload(face.poreMask, pack.width, pack.height)]);
  }

  private upload(data: Uint8Array, width: number, height: number, mipmapped = false): WebGLTexture {
    const { gl } = this;
    const texture = createSkinTexture(gl, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D);
    return texture;
  }

  private warpedMask(texture: WebGLTexture, key: string, warp: boolean): WebGLTexture {
    const pack = this.pack;
    if (!warp || !pack) return texture;
    const { gl, copy } = this;
    let target = this.warpTargets.get(key);
    if (!target) {
      const next = createSkinTexture(gl, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, pack.width, pack.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      target = { texture: next, width: pack.width, height: pack.height };
      this.warpTargets.set(key, target);
    }
    gl.useProgram(copy.program);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, this.warpTexture);
    gl.uniform1i(copy.uniforms.uTex, 4); gl.uniform1i(copy.uniforms.uWarp, 9);
    gl.uniform1i(copy.uniforms.uWarpEnabled, 1); gl.uniform1f(copy.uniforms.uFlip, 1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("skin_texture_mask_framebuffer_incomplete");
    gl.viewport(0, 0, target.width, target.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return target.texture;
  }

  run(frame: Frame): WebGLTexture {
    const pack = this.pack, strength = skinTextureStrength(frame.amount);
    if (!pack || !this.extra || strength <= 0.01) return frame.source;
    const positive = frame.amount > 0;
    const composite = positive
      ? (this.overlay ??= new SkinSurfaceComposite(this.gl, "luma-overlay"))
      : (this.normal ??= new SkinSurfaceComposite(this.gl, "luma-normal"));
    if (positive && !this.pore) this.pore = this.upload(buildSkinPoreMaterial({ size: 1000, seed: 20261018 }), 1000, 1000, true);
    const extraMask = this.warpedMask(this.extra, "extra", frame.warp);
    let source = frame.source;
    for (const [index, face] of pack.faces.entries()) {
      const pair = this.masks[index];
      if (!pair) continue;
      const region = skinTextureWarpedRegion(face.region, frame.field);
      const imageMask = this.warpedMask(pair[positive ? 1 : 0], `${index}-${positive}`, frame.warp);
      const material = positive ? this.pore : this.roi.apply({ texture: source, region, size: 1000, radius: 4.93, threshold: 10.45, gaussOffset: 1.45, variant: "basic" });
      const mask = this.roi.apply({ texture: imageMask, region, size: 1000, radius: 0, threshold: 10.45, gaussOffset: 0, variant: "basic" });
      if (mask && material) source = composite.apply({ source, material, mask, extraMask, region, width: frame.width, height: frame.height, amount: strength, materialMipmapped: positive });
    }
    return source;
  }

  release(): void {
    this.normal?.dispose(); this.normal = null;
    this.overlay?.dispose(); this.overlay = null;
  }

  private clearMasks(): void {
    for (const pair of this.masks) for (const texture of pair) this.gl.deleteTexture(texture);
    this.masks = [];
    if (this.extra) this.gl.deleteTexture(this.extra);
    this.extra = null;
    for (const target of this.warpTargets.values()) this.gl.deleteTexture(target.texture);
    this.warpTargets.clear();
  }

  dispose(): void {
    this.release(); this.clearMasks(); this.roi.dispose();
    if (this.pore) this.gl.deleteTexture(this.pore);
    this.gl.deleteFramebuffer(this.framebuffer);
    this.gl.deleteProgram(this.copy.program);
  }
}
