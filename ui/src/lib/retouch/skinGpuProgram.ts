import { VERTEX_SOURCE } from "./shaders";

export interface SkinGpuTarget {
  texture: WebGLTexture;
  width: number;
  height: number;
}

export interface SkinGpuProgram {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

export const SKIN_TEXTURE_UNITS = { a: 4, b: 5, c: 6, d: 7, e: 8, warp: 9, m2: 10, m3: 11, lines: 12 } as const;

export function buildSkinProgram(gl: WebGL2RenderingContext, fragment: string, names: readonly string[]): SkinGpuProgram {
  const make = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("retouch_shader_alloc_failed");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`retouch_skin_shader_failed: ${gl.getShaderInfoLog(shader) ?? ""}`);
    return shader;
  };
  const program = gl.createProgram();
  if (!program) throw new Error("retouch_program_alloc_failed");
  const vs = make(gl.VERTEX_SHADER, VERTEX_SOURCE);
  const fs = make(gl.FRAGMENT_SHADER, fragment);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`retouch_skin_link_failed: ${gl.getProgramInfoLog(program) ?? ""}`);
  const uniforms: SkinGpuProgram["uniforms"] = {};
  for (const name of names) uniforms[name] = gl.getUniformLocation(program, name);
  return { program, uniforms };
}

export function createSkinTexture(gl: WebGL2RenderingContext, filter: number): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error("retouch_texture_alloc_failed");
  gl.activeTexture(gl.TEXTURE0 + SKIN_TEXTURE_UNITS.a);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}
