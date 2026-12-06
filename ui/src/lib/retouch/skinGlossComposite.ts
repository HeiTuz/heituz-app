import { SkinSurfaceComposite, type SkinSurfaceCompositeInput } from "./skinSurfaceComposite";

export interface SkinGlossCompositeInput extends Omit<SkinSurfaceCompositeInput, "material" | "materialQuad"> {
  readonly curve: WebGLTexture;
}

export class SkinGlossComposite {
  private readonly compositor: SkinSurfaceComposite;

  constructor(gl: WebGL2RenderingContext) {
    this.compositor = new SkinSurfaceComposite(gl, "gray-curve");
  }

  apply(input: SkinGlossCompositeInput): WebGLTexture {
    return this.compositor.apply({
      source: input.source,
      material: input.curve,
      mask: input.mask,
      width: input.width,
      height: input.height,
      region: input.region,
      amount: input.amount,
      ...(input.extraMask ? { extraMask: input.extraMask } : {}),
      ...(input.extraMaskTransform ? { extraMaskTransform: input.extraMaskTransform } : {}),
    });
  }

  dispose(): void {
    this.compositor.dispose();
  }
}
