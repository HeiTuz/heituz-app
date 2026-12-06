/**
 * reference-derived SurfaceBlur as a product-side WebGL2 filter. The maths mirrors the independently
 * verified 2D kernel:
 * 9 taps per pass, equal neighbour weights gated by RGB distance, centre weight 1, alpha preserved,
 * x pass then y pass over RGBA8 targets with LINEAR sampling and CLAMP_TO_EDGE.
 * Optional GaussOffset adds a fixed 9-tap RGBA Gaussian per axis. Guide/ROI/mask compositing
 * remains outside this filter.
 */

export type SurfaceVariant = "basic" | "channel";

export interface SurfaceBlurParams {
  texture: WebGLTexture;
  width: number;
  height: number;
  /** Blur reach in pixels per axis; 0 disables the filter and returns the input texture. */
  radius: number;
  /** Gate strength in 0-255 RGB distance units; <= 0 disables the filter. */
  threshold: number;
  /** basic: w = 1 - smoothstep(0, threshold/255, dist). channel: w = max(0, 1 - dist*102/threshold). */
  variant: SurfaceVariant;
  /** Optional extra Gaussian reach in pixels; 0 (default) skips the post-blur x→y Gaussian passes. */
  gaussOffset?: number;
}

export const VERTEX = `#version 300 es
precision highp float;
uniform float uFlip;
uniform vec2 uStep;
out vec2 vSamples[9];
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vec2 corner = vec2(p.x, uFlip > 0.5 ? p.y : 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
  vSamples[4] = corner;
  for (int d = 1; d <= 4; d++) {
    vSamples[4 - d] = corner - float(d) * uStep;
    vSamples[4 + d] = corner + float(d) * uStep;
  }
}
`;

export const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in vec2 vSamples[9];
out vec4 outColor;
uniform sampler2D uSource;
uniform float uLimit;
uniform int uPerChannel;
void main() {
  vec4 center = texture(uSource, vSamples[4]);
  vec3 total = center.rgb;
  vec3 weights = vec3(1.0);
  for (int d = 1; d <= 4; d++) {
    for (int side = 0; side < 2; side++) {
      vec3 neighbor = texture(uSource, vSamples[side == 0 ? 4 - d : 4 + d]).rgb;
      vec3 delta = abs(neighbor - center.rgb);
      vec3 weight = uPerChannel == 1
        ? max(vec3(0.0), vec3(1.0) - delta * uLimit)
        : vec3(1.0 - smoothstep(0.0, uLimit, length(delta)));
      total += neighbor * weight;
      weights += weight;
    }
  }
  outColor = vec4(total / weights, center.a);
}
`;

// Post-blur 9-tap Gaussian over the full RGBA vector (alpha is composited, not preserved):
// symmetric weights .15/.12/.09/.05 at distances 1/2/3/4, centre .18, so the kernel sums to 1.
export const GAUSS_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vSamples[9];
out vec4 outColor;
uniform sampler2D uSource;
void main() {
  vec4 total = texture(uSource, vSamples[4]) * 0.18;
  for (int d = 1; d <= 4; d++) {
    float weight = d == 1 ? 0.15 : d == 2 ? 0.12 : d == 3 ? 0.09 : 0.05;
    total += (texture(uSource, vSamples[4 - d]) + texture(uSource, vSamples[4 + d])) * weight;
  }
  outColor = total;
}
`;

const UNIT = 6;
const NAMES = ["uSource", "uLimit", "uPerChannel", "uStep", "uFlip"] as const;

function check(gl: WebGL2RenderingContext, where: string): void {
  const err = gl.getError();
  if (err !== gl.NO_ERROR) throw new Error(`skin_surface_gl_error_${err}_${where}`);
}

function build(gl: WebGL2RenderingContext, fragmentSource: string = FRAGMENT): WebGLProgram {
  const make = (type: number, source: string): WebGLShader => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("skin_surface_shader_alloc_failed");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`skin_surface_shader_failed: ${gl.getShaderInfoLog(shader) ?? ""}`);
    return shader;
  };
  const program = gl.createProgram();
  if (!program) throw new Error("skin_surface_program_alloc_failed");
  const vertex = make(gl.VERTEX_SHADER, VERTEX);
  const fragment = make(gl.FRAGMENT_SHADER, fragmentSource);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`skin_surface_link_failed: ${gl.getProgramInfoLog(program) ?? ""}`);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  return program;
}

/** Owns the two intermediate pass targets; call resize() after image size changes and dispose() when done. */
export class SkinSurfaceBlur {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly gaussProgram: WebGLProgram;
  private readonly uniforms: Record<(typeof NAMES)[number], WebGLUniformLocation | null>;
  private readonly gaussUniforms: Readonly<Record<"uSource" | "uStep" | "uFlip", WebGLUniformLocation | null>>;
  private readonly framebuffer: WebGLFramebuffer;
  private readonly targets: [WebGLTexture, WebGLTexture];
  private size: { width: number; height: number } | null = null;
  private disposed = false;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.program = build(gl);
    this.gaussProgram = build(gl, GAUSS_FRAGMENT);
    this.uniforms = Object.fromEntries(NAMES.map((n) => [n, gl.getUniformLocation(this.program, n)])) as typeof this.uniforms;
    this.gaussUniforms = {
      uSource: gl.getUniformLocation(this.gaussProgram, "uSource"),
      uStep: gl.getUniformLocation(this.gaussProgram, "uStep"),
      uFlip: gl.getUniformLocation(this.gaussProgram, "uFlip"),
    };
    const framebuffer = gl.createFramebuffer();
    const a = gl.createTexture();
    const b = gl.createTexture();
    if (!framebuffer || !a || !b) throw new Error("skin_surface_alloc_failed");
    this.framebuffer = framebuffer;
    this.targets = [a, b];
    check(gl, "init");
  }

  resize(width: number, height: number): void {
    const { gl } = this;
    if (this.size && this.size.width === width && this.size.height === height) return;
    for (const texture of this.targets) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    this.size = { width, height };
    check(gl, "resize");
  }

  /** Runs the x pass then the y pass (plus the optional Gaussian x→y); returns the finished texture on unit 6. The input is never drawn into. */
  apply({ texture, width, height, radius, threshold, variant, gaussOffset = 0 }: SurfaceBlurParams): WebGLTexture {
    if (this.disposed) throw new Error("skin_surface_disposed");
    const { gl } = this;
    if (radius <= 0 || threshold <= 0) return texture;
    this.resize(width, height);
    const previous = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.useProgram(this.program);
    gl.uniform1i(this.uniforms.uPerChannel, variant === "channel" ? 1 : 0);
    gl.uniform1f(this.uniforms.uLimit, variant === "basic" ? threshold / 255 : 102 / threshold);
    gl.uniform1f(this.uniforms.uFlip, 1);
    let uniforms: typeof this.gaussUniforms = this.uniforms;
    const draw = (input: WebGLTexture, target: WebGLTexture, step: readonly [number, number]) => {
      gl.activeTexture(gl.TEXTURE0 + UNIT);
      gl.bindTexture(gl.TEXTURE_2D, input);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform1i(uniforms.uSource, UNIT);
      gl.uniform2f(uniforms.uStep, step[0], step[1]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("skin_surface_framebuffer_incomplete");
      gl.viewport(0, 0, width, height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    draw(texture, this.targets[0], [radius / width, 0]);
    draw(this.targets[0], this.targets[1], [0, radius / height]);
    if (gaussOffset > 0) {
      gl.useProgram(this.gaussProgram);
      uniforms = this.gaussUniforms;
      gl.uniform1f(uniforms.uFlip, 1);
      draw(this.targets[1], this.targets[0], [gaussOffset / width, 0]);
      draw(this.targets[0], this.targets[1], [0, gaussOffset / height]);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, previous);
    check(gl, "draw");
    return this.targets[1];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const { gl } = this;
    gl.deleteProgram(this.program);
    gl.deleteProgram(this.gaussProgram);
    gl.deleteFramebuffer(this.framebuffer);
    for (const texture of this.targets) gl.deleteTexture(texture);
  }
}
