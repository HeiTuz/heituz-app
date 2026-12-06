package com.heituz.vision

import com.google.mediapipe.framework.image.ByteBufferExtractor
import com.google.mediapipe.framework.image.MPImage
import java.nio.ByteOrder
import kotlin.math.ceil
import kotlin.math.floor

object VisionMaskResample {
  fun maskPlane(mask: MPImage): FloatArray {
    val width = mask.width
    val height = mask.height
    val count = width * height
    val byteBuffer = ByteBufferExtractor.extract(mask).duplicate()
    byteBuffer.rewind()
    byteBuffer.order(ByteOrder.nativeOrder())
    val source = FloatArray(count)
    byteBuffer.asFloatBuffer().get(source)
    return resample(source, width, height, VisionConstants.MASK_SIZE, VisionConstants.MASK_SIZE)
  }

  fun resample(src: FloatArray, srcW: Int, srcH: Int, dstW: Int, dstH: Int): FloatArray {
    if (srcW == dstW && srcH == dstH) return src
    val out = FloatArray(dstW * dstH)
    val xScale = srcW.toDouble() / dstW.toDouble()
    val yScale = srcH.toDouble() / dstH.toDouble()
    for (y in 0 until dstH) {
      val sy0 = y * yScale
      val sy1 = (y + 1) * yScale
      val rowOffset = y * dstW
      for (x in 0 until dstW) {
        out[rowOffset + x] = boxAverage(src, srcW, srcH, x * xScale, sy0, (x + 1) * xScale, sy1)
      }
    }
    return out
  }

  private fun boxAverage(
    src: FloatArray,
    w: Int,
    h: Int,
    x0: Double,
    y0: Double,
    x1: Double,
    y1: Double,
  ): Float {
    if (x1 - x0 < 1.0 || y1 - y0 < 1.0) {
      return bilinear(src, w, h, (x0 + x1) / 2.0 - 0.5, (y0 + y1) / 2.0 - 0.5)
    }
    var sum = 0.0
    var weight = 0.0
    val syStart = floor(y0).toInt()
    val syEnd = minOf(h, ceil(y1).toInt())
    val sxStart = floor(x0).toInt()
    val sxEnd = minOf(w, ceil(x1).toInt())
    for (sy in syStart until syEnd) {
      val wy = minOf(sy + 1.0, y1) - maxOf(sy.toDouble(), y0)
      val rowOffset = sy * w
      for (sx in sxStart until sxEnd) {
        val wx = minOf(sx + 1.0, x1) - maxOf(sx.toDouble(), x0)
        val cellWeight = wx * wy
        sum += src[rowOffset + sx].toDouble() * cellWeight
        weight += cellWeight
      }
    }
    return if (weight > 0.0) (sum / weight).toFloat() else 0f
  }

  private fun bilinear(src: FloatArray, w: Int, h: Int, fx: Double, fy: Double): Float {
    val x = minOf((w - 1).toDouble(), maxOf(0.0, fx))
    val y = minOf((h - 1).toDouble(), maxOf(0.0, fy))
    val x0 = floor(x).toInt()
    val y0 = floor(y).toInt()
    val x1 = minOf(w - 1, x0 + 1)
    val y1 = minOf(h - 1, y0 + 1)
    val tx = x - x0
    val ty = y - y0
    val top = src[y0 * w + x0].toDouble() * (1.0 - tx) + src[y0 * w + x1].toDouble() * tx
    val bottom = src[y1 * w + x0].toDouble() * (1.0 - tx) + src[y1 * w + x1].toDouble() * tx
    return (top * (1.0 - ty) + bottom * ty).toFloat()
  }
}
