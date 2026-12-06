import { bakeGradeTexture, GRADE_SIZE } from "./grade3d";
import { DEFAULT_GRADE, isGradeNeutral, type GradeParams } from "./gradeRecipe";
import { DEFAULT_FILTER, decodeFilter, filterActive, type FilterSelection } from "./filterRecipe";
import { applyFilterLut } from "./filterLut";
import { bakeStages, directSelective, postKey, postStages, preKey, preStages, selectiveUniform } from "./gradeGpuPipeline";

export const GRADE_UNIT = 13;
export const GRADE_PRE_UNIT = 15;
export const GRADE_POST_UNIT = 11;
const MIN_FRAGMENT_UNITS = 16;
/** HSL and grading bend sharply near saturated greens, so the lattice in front of the selective shader is finer. */
const PRE_SIZE = 128;

/**
 * Float texels preserve neutral precision; interpolation does not require float-linear extensions.
 * Version 2 selective color runs in the shader between two lattices: HSL+grading before it, calibration+toning+filter after.
 */
export class GradeTexture {
  private readonly texture: WebGLTexture;
  private pre: WebGLTexture | null = null;
  private post: WebGLTexture | null = null;
  private key = "";
  private preBaked = "";
  private postBaked = "";
  private enabled = false;
  private filterData: string | null = null;
  private postFilterData: string | null = null;
  private readonly directAllowed: boolean;
  private directMode = false;
  private preOn = false;
  private postOn = false;
  private cmyk: Float32Array<ArrayBuffer> = new Float32Array(36);
  private relative = false;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.directAllowed = (gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number) >= MIN_FRAGMENT_UNITS;
    const texture = gl.createTexture();
    if (!texture) throw new Error("retouch_grade_texture_alloc_failed");
    this.texture = texture;
    this.bind();
    this.setup();
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA32F, GRADE_SIZE, GRADE_SIZE, GRADE_SIZE, 0, gl.RGBA, gl.FLOAT, null);
  }

  update(grade: GradeParams = DEFAULT_GRADE, filter: FilterSelection = DEFAULT_FILTER): void {
    this.enabled = !isGradeNeutral(grade) || filterActive(filter);
    this.directMode = false;
    this.preOn = false;
    this.postOn = false;
    if (!this.enabled) return;
    if (this.directAllowed && directSelective(grade)) {
      this.updateDirect(grade, filter);
      return;
    }
    const key = JSON.stringify([grade, filter.id, filter.strength]);
    if (key === this.key && this.filterData === filter.rgba) return;
    const rgba = filterActive(filter) ? decodeFilter(filter) : null;
    this.bind();
    if (isGradeNeutral(grade) && rgba && filter.strength === 100) {
      this.gl.texImage3D(this.gl.TEXTURE_2D_ARRAY, 0, this.gl.RGBA8, GRADE_SIZE, GRADE_SIZE, GRADE_SIZE, 0, this.gl.RGBA, this.gl.UNSIGNED_BYTE, rgba);
      this.key = key;
      this.filterData = filter.rgba;
      return;
    }
    const data = bakeGradeTexture(grade);
    if (rgba) {
      for (let i = 0; i < data.length; i += 4) {
        const c = applyFilterLut(rgba, [data[i], data[i + 1], data[i + 2]], filter.strength);
        data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2];
      }
    }
    this.bind();
    this.gl.texImage3D(this.gl.TEXTURE_2D_ARRAY, 0, this.gl.RGBA32F, GRADE_SIZE, GRADE_SIZE, GRADE_SIZE, 0, this.gl.RGBA, this.gl.FLOAT, data);
    this.key = key;
    this.filterData = filter.rgba;
  }

  private updateDirect(grade: GradeParams, filter: FilterSelection): void {
    this.directMode = true;
    this.cmyk = selectiveUniform(grade);
    this.relative = grade.selective.mode !== "absolute";
    const pre = preStages(grade);
    this.preOn = pre.length > 0;
    const preId = preKey(grade);
    if (this.preOn && (!this.pre || preId !== this.preBaked)) {
      this.pre ??= this.createLattice();
      this.upload(this.pre, GRADE_PRE_UNIT, this.gl.RGBA32F, this.gl.FLOAT, bakeStages(pre, PRE_SIZE), PRE_SIZE);
      this.preBaked = preId;
    }
    const post = postStages(grade);
    const rgba = filterActive(filter) ? decodeFilter(filter) : null;
    this.postOn = post.length > 0 || rgba !== null;
    const postId = JSON.stringify([postKey(grade), filter.id, filter.strength]);
    if (!this.postOn || (this.post && postId === this.postBaked && this.postFilterData === filter.rgba)) return;
    this.post ??= this.createLattice();
    if (post.length === 0 && rgba && filter.strength === 100) {
      this.upload(this.post, GRADE_POST_UNIT, this.gl.RGBA8, this.gl.UNSIGNED_BYTE, rgba);
    } else {
      const data = bakeStages(post, GRADE_SIZE);
      if (rgba) {
        for (let i = 0; i < data.length; i += 4) {
          const c = applyFilterLut(rgba, [data[i], data[i + 1], data[i + 2]], filter.strength);
          data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2];
        }
      }
      this.upload(this.post, GRADE_POST_UNIT, this.gl.RGBA32F, this.gl.FLOAT, data);
    }
    this.postBaked = postId;
    this.postFilterData = filter.rgba;
  }

  private setup(): void {
    const { gl } = this;
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private createLattice(): WebGLTexture {
    const texture = this.gl.createTexture();
    if (!texture) throw new Error("retouch_grade_texture_alloc_failed");
    this.gl.activeTexture(this.gl.TEXTURE0 + GRADE_UNIT);
    this.gl.bindTexture(this.gl.TEXTURE_2D_ARRAY, texture);
    this.setup();
    return texture;
  }

  private upload(texture: WebGLTexture, unit: number, internal: number, type: number, data: ArrayBufferView, size: number = GRADE_SIZE): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, internal, size, size, size, 0, gl.RGBA, type, data);
  }

  bind(): void {
    const { gl } = this;
    if (this.pre) { gl.activeTexture(gl.TEXTURE0 + GRADE_PRE_UNIT); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.pre); }
    if (this.post) { gl.activeTexture(gl.TEXTURE0 + GRADE_POST_UNIT); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.post); }
    gl.activeTexture(gl.TEXTURE0 + GRADE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
  }

  get active(): boolean { return this.enabled; }
  /** Version 2 selective color is evaluated by the shader instead of the single lattice. */
  get direct(): boolean { return this.directMode; }
  get preActive(): boolean { return this.preOn; }
  get postActive(): boolean { return this.postOn; }
  get selective(): Float32Array<ArrayBuffer> { return this.cmyk; }
  get selectiveRelative(): boolean { return this.relative; }

  dispose(): void {
    this.gl.deleteTexture(this.texture);
    if (this.pre) this.gl.deleteTexture(this.pre);
    if (this.post) this.gl.deleteTexture(this.post);
  }
}
