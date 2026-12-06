export type StickerPoint = readonly [number, number];

export type StickerQuad = readonly [StickerPoint, StickerPoint, StickerPoint, StickerPoint];

export type StickerMatrix = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

export type StickerVec3 = readonly [number, number, number];

export type StickerLocalParams = {
  readonly position: StickerVec3;
  readonly rotation: StickerVec3;
  readonly scale: StickerVec3;
};

export type StickerPoseParams = {
  readonly translation: StickerVec3;
  readonly rotation: StickerVec3;
};

const IDENTITY: StickerMatrix = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

const VIEW: StickerMatrix = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, -1, 0,
  0, 0, 0, 1,
];

const DEGREES_TO_RADIANS = 0.017453292384743690491;

const PROJECTION_PAD = 1500;
const PROJECTION_Z_LIMIT = 1_000_000;
const PROJECTION_NEAR_AT_LIMIT = 998_500;

export function multiplyStickerMatrices(a: StickerMatrix, b: StickerMatrix): StickerMatrix {
  const dot = (col: number, row: number): number =>
    a[row] * b[col * 4] +
    a[4 + row] * b[col * 4 + 1] +
    a[8 + row] * b[col * 4 + 2] +
    a[12 + row] * b[col * 4 + 3];
  return [
    dot(0, 0), dot(0, 1), dot(0, 2), dot(0, 3),
    dot(1, 0), dot(1, 1), dot(1, 2), dot(1, 3),
    dot(2, 0), dot(2, 1), dot(2, 2), dot(2, 3),
    dot(3, 0), dot(3, 1), dot(3, 2), dot(3, 3),
  ];
}

function axisAngle(x: number, y: number, z: number): StickerMatrix {
  const len = Math.hypot(x, y, z);
  if (len === 0) return IDENTITY;
  const inv = 1 / len;
  const kx = x * inv;
  const ky = y * inv;
  const kz = z * inv;
  const cosine = Math.cos(len);
  const sine = Math.sin(len);
  const turn = 1 - cosine;
  const xx = kx * kx;
  const yy = ky * ky;
  const zz = kz * kz;
  const xy = kx * ky;
  const xz = kx * kz;
  const yz = ky * kz;
  return [
    turn * xx + cosine, turn * xy + sine * kz, turn * xz - sine * ky, 0,
    turn * xy - sine * kz, turn * yy + cosine, turn * yz + sine * kx, 0,
    turn * xz + sine * ky, turn * yz - sine * kx, turn * zz + cosine, 0,
    0, 0, 0, 1,
  ];
}

export function stickerLocalMatrix(
  textureWidth: number,
  textureHeight: number,
  params: StickerLocalParams,
): StickerMatrix {
  const [px, py, pz] = params.position;
  const [rx, ry, rz] = params.rotation;
  const [sx, sy, sz] = params.scale;
  const scaleX = textureWidth <= textureHeight ? (sx * textureWidth) / textureHeight : sx;
  const scaleY = textureWidth <= textureHeight ? sy : (sy * textureHeight) / textureWidth;
  const placed: StickerMatrix = [
    scaleX, 0, 0, 0,
    0, scaleY, 0, 0,
    0, 0, sz, 0,
    px, py, pz, 1,
  ];
  const pitched = multiplyStickerMatrices(placed, axisAngle(rx * DEGREES_TO_RADIANS, 0, 0));
  const yawed = multiplyStickerMatrices(pitched, axisAngle(0, ry * DEGREES_TO_RADIANS, 0));
  return multiplyStickerMatrices(yawed, axisAngle(0, 0, rz * DEGREES_TO_RADIANS));
}

export function cameraProjection(width: number, height: number, z: number): StickerMatrix {
  const span = Math.max(width, height);
  const fx = (2 * span) / width;
  const fy = (2 * span) / height;
  const far = z > 0 ? z + PROJECTION_PAD : PROJECTION_PAD;
  const near = z >= PROJECTION_Z_LIMIT ? PROJECTION_NEAR_AT_LIMIT : Math.max(1, z - PROJECTION_PAD);
  const depth = far - near;
  const depthScale = -(far + near) / depth;
  const depthOffset = (-2 * far * near) / depth;
  return [
    fx, 0, 0, 0,
    0, fy, 0, 0,
    0, 0, depthScale, -1,
    0, 0, depthOffset, 0,
  ];
}

export function stickerPoseMatrix(pose: StickerPoseParams): StickerMatrix {
  const rotation = axisAngle(pose.rotation[0], pose.rotation[1], pose.rotation[2]);
  const [tx, ty, tz] = pose.translation;
  return [
    rotation[0], rotation[1], rotation[2], rotation[3],
    rotation[4], rotation[5], rotation[6], rotation[7],
    rotation[8], rotation[9], rotation[10], rotation[11],
    tx, ty, tz, 1,
  ];
}

export function stickerMvp(
  width: number,
  height: number,
  pose: StickerPoseParams,
  local: StickerMatrix,
): StickerMatrix {
  const projection = cameraProjection(width, height, pose.translation[2]);
  const viewPose = multiplyStickerMatrices(VIEW, stickerPoseMatrix(pose));
  return multiplyStickerMatrices(multiplyStickerMatrices(projection, viewPose), local);
}

function finiteMatrix(matrix: StickerMatrix): boolean {
  for (const value of matrix) {
    if (!Number.isFinite(value)) return false;
  }
  return true;
}

function projectCorner(matrix: StickerMatrix, x: number, y: number): StickerPoint | null {
  const clipX = matrix[0] * x + matrix[4] * y + matrix[12];
  const clipY = matrix[1] * x + matrix[5] * y + matrix[13];
  const clipW = matrix[3] * x + matrix[7] * y + matrix[15];
  if (!Number.isFinite(clipX) || !Number.isFinite(clipY) || !Number.isFinite(clipW) || clipW <= 0) return null;
  const u = 0.5 + 0.5 * (clipX / clipW);
  const v = 0.5 + 0.5 * (clipY / clipW);
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
  return [u, v];
}

function samePoint(a: StickerPoint, b: StickerPoint): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function collapsedQuad(quad: StickerQuad): boolean {
  return samePoint(quad[0], quad[1]) && samePoint(quad[0], quad[2]) && samePoint(quad[0], quad[3]);
}

export function projectStickerQuad(matrix: StickerMatrix, refSize: number): StickerQuad | null {
  if (!Number.isFinite(refSize) || refSize <= 0 || !finiteMatrix(matrix)) return null;
  const topLeft = projectCorner(matrix, -refSize, refSize);
  const bottomLeft = projectCorner(matrix, -refSize, -refSize);
  const topRight = projectCorner(matrix, refSize, refSize);
  const bottomRight = projectCorner(matrix, refSize, -refSize);
  if (topLeft === null || bottomLeft === null || topRight === null || bottomRight === null) return null;
  const quad: StickerQuad = [topLeft, bottomLeft, topRight, bottomRight];
  if (collapsedQuad(quad)) return null;
  return quad;
}
