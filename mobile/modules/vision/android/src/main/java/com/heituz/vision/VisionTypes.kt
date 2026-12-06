package com.heituz.vision

object VisionConstants {
  const val MAX_EDGE = 2048
  const val MAX_FACES = 4
  const val NUM_POSES = 1
  const val MASK_SIZE = 256
  const val SEGMENT_CLASSES = 6
  const val SCAN_MAX_PX = 768
  const val FACE_CROP_MAX_PX = 512
  const val SMALL_FACE_GRID_PX = 96
  const val FACE_CROP_SCALE = 2.0
  const val MESH_POINT_COUNT = 468
  const val REFINE_MIN_PX = 256.0
}

data class VisionSize(
  val width: Int,
  val height: Int,
)

data class VisionPoint(
  val x: Double,
  val y: Double,
  val z: Double = 0.0,
  val visibility: Double? = null,
)

data class FaceCropRect(
  val left: Double,
  val top: Double,
  val width: Double,
  val height: Double,
)

data class VisionMask(
  val width: Int,
  val height: Int,
  val planes: List<FloatArray>,
)

data class VisionFaceCrop(
  val faceIndex: Int,
  val crop: FaceCropRect,
  val masks: VisionMask,
)

data class FaceCropEntry(
  val faceIndex: Int,
  val crop: FaceCropRect,
)

data class VisionDetection(
  val original: VisionSize,
  val input: VisionSize,
  val faces: List<List<VisionPoint>>,
  val poses: List<List<VisionPoint>>,
  val mask: VisionMask,
  val faceCrops: List<VisionFaceCrop>,
)

sealed class VisionError(message: String, cause: Throwable? = null) : RuntimeException(message, cause) {
  class Decode(message: String, cause: Throwable? = null) : VisionError(message, cause)
  class Model(message: String, cause: Throwable? = null) : VisionError(message, cause)
  class Detect(message: String, cause: Throwable? = null) : VisionError(message, cause)
  class Encode(message: String, cause: Throwable? = null) : VisionError(message, cause)
}

data class ScaledSize(
  val width: Int,
  val height: Int,
  val scale: Double,
)

internal fun roundPositive(value: Double): Int = Math.round(value).toInt()

fun scaleToMaxEdge(width: Int, height: Int, maxEdge: Int): ScaledSize {
  if (width <= 0 || height <= 0) {
    throw VisionError.Decode("image size must be positive, got ${width}x${height}")
  }
  if (maxEdge <= 0) {
    throw VisionError.Decode("maxEdge must be positive, got $maxEdge")
  }
  val longSide = maxOf(width, height)
  if (longSide <= maxEdge) {
    return ScaledSize(width, height, 1.0)
  }
  val scale = maxEdge.toDouble() / longSide.toDouble()
  return ScaledSize(
    width = maxOf(1, roundPositive(width * scale)),
    height = maxOf(1, roundPositive(height * scale)),
    scale = scale,
  )
}
