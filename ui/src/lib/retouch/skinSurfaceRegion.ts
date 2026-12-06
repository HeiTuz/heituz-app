import { SkinSurfaceBlur, type SurfaceVariant } from "./skinSurface";

/** Image fractions in the same top-row-first texture convention as SkinSurfaceBlur. */
export interface SurfaceRegion {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface SurfaceRegionInput {
  readonly texture: WebGLTexture;
  readonly region: SurfaceRegion;
  readonly size: number;
  readonly radius: number;
  readonly threshold: number;
  readonly gaussOffset: number;
  readonly variant: SurfaceVariant;
}

export function validSurfaceRegion(region: SurfaceRegion): boolean {
  const { left, top, width, height } = region;
  return [left, top, width, height].every(Number.isFinite)
    && left >= 0 && top >= 0 && width > 0 && height > 0
    && left + width <= 1 && top + height <= 1;
}

const VERTEX = `#version 300 es
precision highp float;
uniform vec4 uRegion;
out vec2 vImage;
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
  vImage = uRegion.xy + corner * uRegion.zw;
}
`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uSource;
in vec2 vImage;
out vec4 outColor;
void main() {
  outColor = texture(uSource, vImage);
}
`;

function compile(gl: WebGL2RenderingContext): WebGLProgram {
  const shader = (kind: number, source: string): WebGLShader => {
    const value = gl.createShader(kind);
    if (!value) throw new Error("skin_region_shader_alloc_failed");
    gl.shaderSource(value, source);
    gl.compileShader(value);
    if (!gl.getShaderParameter(value, gl.COMPILE_STATUS)) throw new Error(`skin_region_shader_failed: ${gl.getShaderInfoLog(value) ?? ""}`);
    return value;
  };
  const program = gl.createProgram();
  if (!program) throw new Error("skin_region_program_alloc_failed");
  const vertex = shader(gl.VERTEX_SHADER, VERTEX);
  const fragment = shader(gl.FRAGMENT_SHADER, FRAGMENT);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`skin_region_link_failed: ${gl.getProgramInfoLog(program) ?? ""}`);
  return program;
}

export class SkinSurfaceRegion {
  private readonly program: WebGLProgram;
  private readonly framebuffer: WebGLFramebuffer;
  private readonly crop: WebGLTexture;
  private readonly surface: SkinSurfaceBlur;
  private readonly sourceUniform: WebGLUniformLocation | null;
  private readonly regionUniform: WebGLUniformLocation | null;
  private size = 0;
  private disposed = false;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = compile(gl);
    const framebuffer = gl.createFramebuffer();
    const crop = gl.createTexture();
    if (!framebuffer || !crop) throw new Error("skin_region_alloc_failed");
    this.framebuffer = framebuffer;
    this.crop = crop;
    this.sourceUniform = gl.getUniformLocation(this.program, "uSource");
    this.regionUniform = gl.getUniformLocation(this.program, "uRegion");
    this.surface = new SkinSurfaceBlur(gl);
  }

  apply(input: SurfaceRegionInput): WebGLTexture | null {
    if (this.disposed) throw new Error("skin_region_disposed");
    if (!validSurfaceRegion(input.region) || !Number.isSafeInteger(input.size) || input.size < 1) return null;
    const { gl } = this;
    const previous = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    this.drawCrop(input);
    gl.bindFramebuffer(gl.FRAMEBUFFER, previous);
    return this.surface.apply({
      texture: this.crop, width: input.size, height: input.size, radius: input.radius,
      threshold: input.threshold, gaussOffset: input.gaussOffset, variant: input.variant,
    });
  }

  private drawCrop({ texture, region, size }: SurfaceRegionInput): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, this.crop);
    if (this.size !== size) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.size = size;
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.useProgram(this.program);
    gl.uniform1i(this.sourceUniform, 6);
    gl.uniform4f(this.regionUniform, region.left, region.top, region.width, region.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.crop, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("skin_region_framebuffer_incomplete");
    gl.viewport(0, 0, size, size);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.surface.dispose();
    this.gl.deleteTexture(this.crop);
    this.gl.deleteFramebuffer(this.framebuffer);
    this.gl.deleteProgram(this.program);
  }
}
