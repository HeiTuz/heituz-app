package com.heituz.camera

import android.graphics.Bitmap
import android.graphics.Matrix
import android.os.SystemClock
import android.util.Log
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import com.heituz.vision.VisionDetectors
import com.heituz.vision.VisionPoint
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.sqrt

class HeituzCameraAnalyzer(
  private val onFrame: (FrameSnapshot) -> Unit,
) : ImageAnalysis.Analyzer {

  data class FrameSnapshot(
    val faces: Int,
    val geometryValid: Boolean,
    val widthRatio: Double? = null,
    val noseOffset: Double? = null,
    val eyeRatio: Double? = null,
    val rollDeg: Double? = null,
    val movement: Double? = null,
    val meanLuma: Double? = null,
    val laplacianVariance: Double? = null,
    val pixelReasons: List<String> = emptyList(),
    val ts: Long,
  )

  private data class PixelBox(val left: Int, val top: Int, val right: Int, val bottom: Int)

  private data class AnchorSnapshot(
    val width: Int,
    val height: Int,
    val points: List<VisionPoint>,
  )

  @Volatile private var lastAnalyzedElapsedMs = 0L
  private var previousAnchors: AnchorSnapshot? = null
  private var fallbackYBuffer: ByteBuffer? = null

  fun reset() {
    lastAnalyzedElapsedMs = 0L
    previousAnchors = null
  }

  override fun analyze(imageProxy: ImageProxy) {
    try {
      val nowElapsed = SystemClock.elapsedRealtime()
      if (nowElapsed - lastAnalyzedElapsedMs < ANALYSIS_INTERVAL_MS) return
      lastAnalyzedElapsedMs = nowElapsed

      val snapshot = analyzeFrame(imageProxy)
      onFrame(snapshot)
    } catch (error: Throwable) {
      Log.w(TAG, "Frame analysis failed: ${error.message}")
      previousAnchors = null
    } finally {
      imageProxy.close()
    }
  }

  private fun analyzeFrame(imageProxy: ImageProxy): FrameSnapshot {
    val ts = System.currentTimeMillis()
    val rawWidth = imageProxy.width
    val rawHeight = imageProxy.height
    val rotation = normalizeRotation(imageProxy.imageInfo.rotationDegrees)
    val swap = rotation == 90 || rotation == 270
    val uprightWidth = if (swap) rawHeight else rawWidth
    val uprightHeight = if (swap) rawWidth else rawHeight

    val rawBitmap = imageProxy.toBitmap()
    var smallBitmap: Bitmap? = null
    val faces = try {
      smallBitmap = toUprightScaledBitmap(rawBitmap, rotation)
      VisionDetectors.detectFaces(smallBitmap)
    } finally {
      if (smallBitmap != null && smallBitmap !== rawBitmap) {
        smallBitmap.recycle()
      }
      rawBitmap.recycle()
    }

    if (faces.isEmpty()) {
      previousAnchors = null
      return FrameSnapshot(faces = 0, geometryValid = false, ts = ts)
    }
    if (faces.size > 1) {
      previousAnchors = null
      return FrameSnapshot(faces = faces.size, geometryValid = false, ts = ts)
    }

    val points = faces[0]
    val quality = measureFaceQuality(imageProxy, points, rawWidth, rawHeight, uprightWidth, uprightHeight, rotation)
    val meanLuma = quality?.getOrNull(0)
    val laplacianVariance = quality?.getOrNull(1)
    val pixelIssues = evaluatePixelReasons(meanLuma, laplacianVariance)

    val geometry = measureGeometry(points, uprightWidth, uprightHeight)
    if (geometry == null) {
      previousAnchors = null
      return FrameSnapshot(
        faces = 1,
        geometryValid = false,
        meanLuma = meanLuma,
        laplacianVariance = laplacianVariance,
        pixelReasons = pixelIssues,
        ts = ts,
      )
    }

    return FrameSnapshot(
      faces = 1,
      geometryValid = true,
      widthRatio = geometry.widthRatio,
      noseOffset = geometry.noseOffset,
      eyeRatio = geometry.eyeRatio,
      rollDeg = geometry.rollDeg,
      movement = geometry.movement,
      meanLuma = meanLuma,
      laplacianVariance = laplacianVariance,
      pixelReasons = pixelIssues,
      ts = ts,
    )
  }

  private data class GeometryMetrics(
    val widthRatio: Double,
    val noseOffset: Double,
    val eyeRatio: Double,
    val rollDeg: Double,
    val movement: Double?,
  )

  private fun measureGeometry(
    points: List<VisionPoint>,
    width: Int,
    height: Int,
  ): GeometryMetrics? {
    if (points.size < MIN_LANDMARKS || width <= 0 || height <= 0) return null
    for (id in REQUIRED_LANDMARK_IDS) {
      val pt = points[id]
      if (!pt.x.isFinite() || !pt.y.isFinite()) return null
    }

    val w = width.toDouble()
    val h = height.toDouble()
    fun dist(a: Int, b: Int): Double =
      hypot((points[a].x - points[b].x) * w, (points[a].y - points[b].y) * h)

    val left = points[234]
    val right = points[454]
    val nose = points[1]
    val fw = dist(234, 454)
    if (!fw.isFinite() || fw <= 1e-6) return null

    val ux = (right.x - left.x) * w / fw
    val uy = (right.y - left.y) * h / fw
    val dx = (nose.x - (left.x + right.x) * 0.5) * w
    val dy = (nose.y - (left.y + right.y) * 0.5) * h
    val noseOffset = (dx * ux + dy * uy) / (fw * 0.5)

    fun ear(a: Int, b: Int, c: Int, d: Int, e: Int, f: Int): Double {
      val horiz = dist(a, d)
      if (!horiz.isFinite() || horiz <= 1e-6) return Double.NaN
      return (dist(b, f) + dist(c, e)) / (2.0 * horiz)
    }

    val leftEye = ear(33, 160, 158, 133, 153, 144)
    val rightEye = ear(362, 385, 387, 263, 373, 380)
    if (!leftEye.isFinite() || !rightEye.isFinite()) return null
    val eyeRatio = minOf(leftEye, rightEye)

    val widthRatio = fw / w
    val rollDeg = Math.toDegrees(atan2((right.y - left.y) * h, (right.x - left.x) * w))
    if (!noseOffset.isFinite() || !widthRatio.isFinite() || !rollDeg.isFinite()) return null

    val currentAnchors = MOVEMENT_IDS.map { points[it] }
    val prev = previousAnchors
    var movement: Double? = null
    if (prev != null && prev.width == width && prev.height == height) {
      var sumSq = 0.0
      for (i in MOVEMENT_IDS.indices) {
        val mx = (currentAnchors[i].x - prev.points[i].x) * w
        val my = (currentAnchors[i].y - prev.points[i].y) * h
        sumSq += mx * mx + my * my
      }
      val rms = sqrt(sumSq / MOVEMENT_IDS.size.toDouble()) / fw
      if (rms.isFinite()) movement = rms
    }
    previousAnchors = AnchorSnapshot(width, height, currentAnchors)

    return GeometryMetrics(
      widthRatio = widthRatio,
      noseOffset = noseOffset,
      eyeRatio = eyeRatio,
      rollDeg = rollDeg,
      movement = movement,
    )
  }

  private fun measureFaceQuality(
    imageProxy: ImageProxy,
    points: List<VisionPoint>,
    rawWidth: Int,
    rawHeight: Int,
    uprightWidth: Int,
    uprightHeight: Int,
    rotation: Int,
  ): DoubleArray? {
    val uprightBox = computeFaceBox(points, uprightWidth, uprightHeight) ?: return null
    val rawBox = mapToBufferBox(uprightBox, rawWidth, rawHeight, rotation) ?: return null
    val yPlane = imageProxy.planes.firstOrNull() ?: return null
    val yBuffer = yPlane.buffer.duplicate().apply { rewind() }
    val rowStride = yPlane.rowStride
    val pixelStride = yPlane.pixelStride

    if (pixelStride == 1 && yBuffer.isDirect) {
      val yLen = yBuffer.remaining()
      return nativeFrameQuality(
        yBuffer = yBuffer,
        yLen = yLen,
        width = rawWidth,
        height = rawHeight,
        stride = rowStride,
        left = rawBox.left,
        top = rawBox.top,
        right = rawBox.right,
        bottom = rawBox.bottom,
      )
    }

    val packed = packYPlane(yBuffer, rawWidth, rawHeight, rowStride, pixelStride) ?: return null
    return nativeFrameQuality(
      yBuffer = packed,
      yLen = rawWidth * rawHeight,
      width = rawWidth,
      height = rawHeight,
      stride = rawWidth,
      left = rawBox.left,
      top = rawBox.top,
      right = rawBox.right,
      bottom = rawBox.bottom,
    )
  }

  private fun packYPlane(
    src: ByteBuffer,
    width: Int,
    height: Int,
    rowStride: Int,
    pixelStride: Int,
  ): ByteBuffer? {
    if (width <= 0 || height <= 0 || rowStride < width || pixelStride <= 0) return null
    val needed = width * height
    var dst = fallbackYBuffer
    if (dst == null || dst.capacity() < needed) {
      dst = ByteBuffer.allocateDirect(needed)
      fallbackYBuffer = dst
    }
    dst.clear()
    val dup = src.duplicate()
    val base = dup.position()
    val limit = dup.limit()
    for (row in 0 until height) {
      val rowOffset = base + row * rowStride
      for (col in 0 until width) {
        val idx = rowOffset + col * pixelStride
        if (idx >= limit) return null
        dst.put(dup.get(idx))
      }
    }
    dst.flip()
    return dst
  }

  private external fun nativeFrameQuality(
    yBuffer: ByteBuffer,
    yLen: Int,
    width: Int,
    height: Int,
    stride: Int,
    left: Int,
    top: Int,
    right: Int,
    bottom: Int,
  ): DoubleArray?

  companion object {
    private const val TAG = "HeituzCameraAnalyzer"
    private const val ANALYSIS_INTERVAL_MS = 150L
    private const val MAX_ANALYSIS_EDGE = 360
    private const val MIN_LANDMARKS = 468
    private const val PROFILE_NOSE_OFFSET = 1.2
    private const val FRONT_MAX_OFFSET = 0.15
    private const val SIDE_MIN_OFFSET = 0.56
    private const val SIDE_MAX_OFFSET = 1.0
    private const val MAX_ROLL_DEG = 8.0
    private const val MIN_WIDTH_RATIO = 0.35
    private const val MAX_WIDTH_RATIO = 0.60
    private const val MIN_EYE_RATIO = 0.15
    private const val MAX_MOVEMENT = 0.03
    private const val MIN_LUMA = 40.0 / 255.0
    private const val MAX_LUMA = 220.0 / 255.0
    private const val MIN_VARIANCE = 100.0
    private const val EPS = 1e-8

    private val MOVEMENT_IDS = intArrayOf(1, 33, 263, 234, 454)
    private val REQUIRED_LANDMARK_IDS = intArrayOf(
      1, 33, 133, 144, 153, 158, 160, 234, 263, 362, 373, 380, 385, 387, 454,
    )

    internal fun normalizeCut(cut: Int): Int = if (cut in 0..2) cut else 0

    internal fun unreadyJson(cut: Int): String {
      val normalized = normalizeCut(cut)
      return JSONObject()
        .put("ready", false)
        .put("cut", normalized)
        .put("reasons", JSONArray().put("missing"))
        .put("faces", 0)
        .put("ts", 0L)
        .toString()
    }

    internal fun toJson(snapshot: FrameSnapshot, cut: Int): String {
      val normalized = normalizeCut(cut)
      val reasons = evaluateReasons(snapshot, normalized)
      val obj = JSONObject()
        .put("ready", true)
        .put("cut", normalized)
        .put("reasons", JSONArray(reasons))
        .put("faces", snapshot.faces)
      snapshot.widthRatio?.takeIf { it.isFinite() }?.let { obj.put("widthRatio", it) }
      snapshot.noseOffset?.takeIf { it.isFinite() }?.let { obj.put("noseOffset", it) }
      snapshot.meanLuma?.takeIf { it.isFinite() }?.let { obj.put("meanLuma", it) }
      snapshot.laplacianVariance?.takeIf { it.isFinite() }?.let { obj.put("laplacianVariance", it) }
      obj.put("ts", snapshot.ts)
      return obj.toString()
    }

    internal fun evaluateReasons(snapshot: FrameSnapshot, cut: Int): List<String> {
      if (snapshot.faces == 0) return listOf("missing")
      if (snapshot.faces > 1) return listOf("face_count")
      if (!snapshot.geometryValid) {
        val out = ArrayList<String>(1 + snapshot.pixelReasons.size)
        out.add("invalid_geometry")
        out.addAll(snapshot.pixelReasons)
        return out
      }

      val reasons = ArrayList<String>(6)
      val noseOffset = snapshot.noseOffset ?: return listOf("invalid_geometry")
      val widthRatio = snapshot.widthRatio ?: return listOf("invalid_geometry")
      val eyeRatio = snapshot.eyeRatio ?: return listOf("invalid_geometry")
      val rollDeg = snapshot.rollDeg ?: return listOf("invalid_geometry")
      val absOffset = abs(noseOffset)

      if (absOffset > PROFILE_NOSE_OFFSET + EPS) {
        reasons.add("profile")
      } else if (cut == 0) {
        if (absOffset > FRONT_MAX_OFFSET + EPS) reasons.add("yaw_range")
      } else {
        if (absOffset < SIDE_MIN_OFFSET - EPS || absOffset > SIDE_MAX_OFFSET + EPS) {
          reasons.add("yaw_range")
        } else if ((noseOffset > 0.0) != (cut == 1)) {
          reasons.add("wrong_direction")
        }
      }

      if (abs(rollDeg) > MAX_ROLL_DEG + EPS) reasons.add("roll")
      if (widthRatio < MIN_WIDTH_RATIO - EPS) {
        reasons.add("face_width")
      } else if (widthRatio > MAX_WIDTH_RATIO + EPS) {
        reasons.add("near")
      }
      if (eyeRatio < MIN_EYE_RATIO - EPS) reasons.add("eyes_closed")
      val movement = snapshot.movement
      if (movement != null && movement > MAX_MOVEMENT + EPS) reasons.add("movement")
      reasons.addAll(snapshot.pixelReasons)
      return reasons
    }

    private fun evaluatePixelReasons(meanLuma: Double?, laplacianVariance: Double?): List<String> {
      if (meanLuma == null || laplacianVariance == null ||
        !meanLuma.isFinite() || meanLuma < 0.0 || meanLuma > 1.0 ||
        !laplacianVariance.isFinite() || laplacianVariance < 0.0
      ) {
        return listOf("invalid-frame")
      }
      val reasons = ArrayList<String>(3)
      if (meanLuma < MIN_LUMA) reasons.add("too-dark")
      if (meanLuma > MAX_LUMA) reasons.add("too-bright")
      if (laplacianVariance < MIN_VARIANCE) reasons.add("blurred")
      return reasons
    }

    private fun normalizeRotation(degrees: Int): Int {
      val norm = ((degrees % 360) + 360) % 360
      return when (norm) {
        90, 180, 270 -> norm
        else -> 0
      }
    }

    private fun toUprightScaledBitmap(raw: Bitmap, rotation: Int): Bitmap {
      val maxSide = maxOf(raw.width, raw.height)
      val scale = if (maxSide > MAX_ANALYSIS_EDGE) {
        MAX_ANALYSIS_EDGE.toFloat() / maxSide.toFloat()
      } else {
        1f
      }
      if (rotation == 0 && scale >= 1f) return raw
      val matrix = Matrix()
      if (rotation != 0) matrix.postRotate(rotation.toFloat())
      if (scale < 1f) matrix.postScale(scale, scale)
      return Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, matrix, true)
    }

    private fun computeFaceBox(points: List<VisionPoint>, width: Int, height: Int): PixelBox? {
      if (points.isEmpty() || width < 3 || height < 3) return null
      var minX = Double.POSITIVE_INFINITY
      var maxX = Double.NEGATIVE_INFINITY
      var minY = Double.POSITIVE_INFINITY
      var maxY = Double.NEGATIVE_INFINITY
      for (pt in points) {
        if (!pt.x.isFinite() || !pt.y.isFinite()) continue
        if (pt.x < minX) minX = pt.x
        if (pt.x > maxX) maxX = pt.x
        if (pt.y < minY) minY = pt.y
        if (pt.y > maxY) maxY = pt.y
      }
      if (!minX.isFinite() || !maxX.isFinite() || !minY.isFinite() || !maxY.isFinite()) return null

      var left = floor(minX * width).toInt().coerceIn(0, width)
      var right = ceil(maxX * width).toInt().coerceIn(0, width)
      var top = floor(minY * height).toInt().coerceIn(0, height)
      var bottom = ceil(maxY * height).toInt().coerceIn(0, height)

      if (right - left < 3) {
        val center = (left + right) / 2
        left = (center - 1).coerceIn(0, width - 3)
        right = left + 3
      }
      if (bottom - top < 3) {
        val center = (top + bottom) / 2
        top = (center - 1).coerceIn(0, height - 3)
        bottom = top + 3
      }
      return PixelBox(left, top, right, bottom)
    }

    private fun mapToBufferBox(box: PixelBox, width: Int, height: Int, rotation: Int): PixelBox? {
      val swap = rotation == 90 || rotation == 270
      val uprightWidth = if (swap) height else width
      val uprightHeight = if (swap) width else height
      val (left, top, right, bottom) = box
      if (left < 0 || right > uprightWidth || top < 0 || bottom > uprightHeight ||
        right - left < 3 || bottom - top < 3
      ) {
        return null
      }
      return when (rotation) {
        0 -> PixelBox(left = left, top = top, right = right, bottom = bottom)
        90 -> PixelBox(left = top, top = height - right, right = bottom, bottom = height - left)
        180 -> PixelBox(left = width - right, top = height - bottom, right = width - left, bottom = height - top)
        270 -> PixelBox(left = width - bottom, top = left, right = width - top, bottom = right)
        else -> null
      }
    }
  }
}
