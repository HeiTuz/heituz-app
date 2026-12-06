package com.heituz.vision

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import java.nio.ByteBuffer

object VisionFaceDetail {
  private const val SAMPLE_SIZE = 32

  fun hasFaceDetail(rgbaBytes: ByteArray, pixelCount: Int): Boolean {
    val low = intArrayOf(255, 255, 255)
    val high = intArrayOf(0, 0, 0)
    for (i in 0 until pixelCount) {
      val base = i * 4
      if ((rgbaBytes[base + 3].toInt() and 0xFF) < 16) continue
      for (channel in 0 until 3) {
        val value = rgbaBytes[base + channel].toInt() and 0xFF
        if (value < low[channel]) low[channel] = value
        if (value > high[channel]) high[channel] = value
        if (high[channel] - low[channel] > 2) return true
      }
    }
    return false
  }

  fun imageHasDetail(bitmap: Bitmap): Boolean {
    val sample = createSrgbBitmap(SAMPLE_SIZE, SAMPLE_SIZE)
    try {
      Canvas(sample).drawBitmap(
        bitmap,
        Rect(0, 0, bitmap.width, bitmap.height),
        Rect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE),
        Paint(),
      )
      val buffer = ByteBuffer.allocate(SAMPLE_SIZE * SAMPLE_SIZE * 4)
      sample.copyPixelsToBuffer(buffer)
      return hasFaceDetail(buffer.array(), SAMPLE_SIZE * SAMPLE_SIZE)
    } finally {
      sample.recycle()
    }
  }
}

object VisionFaces {
  fun centerX(face: List<VisionPoint>): Double {
    var sum = 0.0
    var count = 0
    for (point in face) {
      if (point.x.isFinite()) {
        sum += point.x
        count += 1
      }
    }
    return if (count == 0) Double.POSITIVE_INFINITY else sum / count.toDouble()
  }

  fun sortFacesLeftToRight(faces: List<List<VisionPoint>>): List<List<VisionPoint>> {
    val centers = faces.map(::centerX)
    val order = faces.indices.sortedWith { lhs, rhs ->
      if (centers[lhs] == centers[rhs]) lhs.compareTo(rhs) else centers[lhs].compareTo(centers[rhs])
    }
    return order.map { faces[it] }
  }

  fun bounds(face: List<VisionPoint>): FaceCropRect? {
    val mesh = VisionConstants.MESH_POINT_COUNT
    if (face.size < mesh || !face.all { it.x.isFinite() && it.y.isFinite() }) return null
    var minX = Double.POSITIVE_INFINITY
    var maxX = Double.NEGATIVE_INFINITY
    var minY = Double.POSITIVE_INFINITY
    var maxY = Double.NEGATIVE_INFINITY
    for (i in 0 until mesh) {
      val point = face[i]
      if (point.x < minX) minX = point.x
      if (point.x > maxX) maxX = point.x
      if (point.y < minY) minY = point.y
      if (point.y > maxY) maxY = point.y
    }
    val width = maxX - minX
    val height = maxY - minY
    return if (width > 0.01 && height > 0.01) FaceCropRect(minX, minY, width, height) else null
  }

  fun overlap(a: FaceCropRect, b: FaceCropRect): Double {
    val across = maxOf(0.0, minOf(a.left + a.width, b.left + b.width) - maxOf(a.left, b.left))
    val down = maxOf(0.0, minOf(a.top + a.height, b.top + b.height) - maxOf(a.top, b.top))
    val area = across * down
    return area / (a.width * a.height + b.width * b.height - area)
  }

  fun mapCropFace(face: List<VisionPoint>, crop: FaceCropRect): List<VisionPoint> {
    return face.map { point ->
      VisionPoint(
        x = crop.left + point.x * crop.width,
        y = crop.top + point.y * crop.height,
        z = point.z * crop.width,
        visibility = point.visibility,
      )
    }
  }

  fun padded(box: FaceCropRect): FaceCropRect {
    val left = maxOf(0.0, box.left - box.width * 0.4)
    val top = maxOf(0.0, box.top - box.height * 0.4)
    return FaceCropRect(
      left = left,
      top = top,
      width = minOf(1.0, box.left + box.width * 1.4) - left,
      height = minOf(1.0, box.top + box.height * 1.4) - top,
    )
  }

  fun scanMapped(
    scan: (FaceCropRect) -> List<List<VisionPoint>>,
    crop: FaceCropRect,
  ): List<List<VisionPoint>> {
    return scan(crop).map { mapCropFace(it, crop) }.filter { bounds(it) != null }
  }

  fun refineFaces(
    initial: List<List<VisionPoint>>,
    size: VisionSize,
    scan: (FaceCropRect) -> List<List<VisionPoint>>,
  ): List<List<VisionPoint>> {
    if (initial.isNotEmpty()) {
      return initial.map { face ->
        val box = bounds(face) ?: return@map face
        if (minOf(box.width * size.width, box.height * size.height) >= VisionConstants.REFINE_MIN_PX) {
          return@map face
        }
        val candidates = scanMapped(scan, padded(box))
        candidates.firstOrNull { candidate ->
          bounds(candidate)?.let { overlap(box, it) > 0.5 } ?: false
        } ?: face
      }
    }
    return scanRegions(scan)
  }

  fun scanRegions(scan: (FaceCropRect) -> List<List<VisionPoint>>): List<List<VisionPoint>> {
    val regions = buildList {
      add(FaceCropRect(0.2, 0.2, 0.6, 0.6))
      for (top in doubleArrayOf(0.0, 0.45)) {
        for (left in doubleArrayOf(0.0, 0.45)) {
          add(FaceCropRect(left, top, 0.55, 0.55))
        }
      }
    }
    val found = mutableListOf<List<VisionPoint>>()
    for (crop in regions) {
      for (face in scanMapped(scan, crop)) {
        val box = bounds(face) ?: continue
        val duplicate = found.any { prior ->
          bounds(prior)?.let { overlap(box, it) > 0.4 } ?: false
        }
        if (!duplicate) found.add(face)
        if (found.size == VisionConstants.MAX_FACES) return found
      }
    }
    return found
  }
}
