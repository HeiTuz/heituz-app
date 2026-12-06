package com.heituz.vision

import android.annotation.TargetApi
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import java.io.Closeable
import java.io.File

internal fun normalizeFilePath(path: String): String {
  if (!path.startsWith("file://")) return path
  val parsed = Uri.parse(path).path
  return if (!parsed.isNullOrEmpty()) parsed else path.removePrefix("file://")
}

internal fun createSrgbBitmap(width: Int, height: Int): Bitmap {
  return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
    Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888, true, ColorSpace.get(ColorSpace.Named.SRGB))
  } else {
    Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
  }
}

class VisionImageSource private constructor(
  val original: VisionSize,
  val input: VisionSize,
  val bitmap: Bitmap,
) : Closeable {

  fun renderCropRegion(
    x0: Double,
    y0: Double,
    width: Double,
    height: Double,
    dstWidth: Int,
    dstHeight: Int,
  ): Bitmap? {
    if (dstWidth <= 0 || dstHeight <= 0 || width <= 0.0 || height <= 0.0) {
      return null
    }
    val dst = createSrgbBitmap(dstWidth, dstHeight)
    val matrix = Matrix().apply {
      postTranslate(-x0.toFloat(), -y0.toFloat())
      postScale(dstWidth.toFloat() / width.toFloat(), dstHeight.toFloat() / height.toFloat())
    }
    val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    Canvas(dst).drawBitmap(bitmap, matrix, paint)
    return dst
  }

  override fun close() {
    if (!bitmap.isRecycled) {
      bitmap.recycle()
    }
  }

  companion object {
    fun open(path: String): VisionImageSource {
      val normalized = normalizeFilePath(path)
      val file = File(normalized)
      if (!file.isFile) {
        throw VisionError.Decode("cannot open $normalized")
      }
      return try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
          decodeApi28(file)
        } else {
          decodeLegacy(file)
        }
      } catch (error: VisionError) {
        throw error
      } catch (error: Throwable) {
        throw VisionError.Decode(error.message ?: "the image could not be decoded", error)
      }
    }

    @TargetApi(Build.VERSION_CODES.P)
    private fun decodeApi28(file: File): VisionImageSource {
      val srgb = ColorSpace.get(ColorSpace.Named.SRGB)
      var originalSize: VisionSize? = null
      var inputSize: VisionSize? = null

      val source = ImageDecoder.createSource(file)
      val decoded = ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
        val size = info.size
        val original = VisionSize(size.width, size.height)
        val scaled = scaleToMaxEdge(original.width, original.height, VisionConstants.MAX_EDGE)
        val input = VisionSize(scaled.width, scaled.height)
        originalSize = original
        inputSize = input
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        decoder.setTargetColorSpace(srgb)
        if (input != original) {
          decoder.setTargetSize(input.width, input.height)
        }
      }

      val original = originalSize ?: throw VisionError.Decode("the image size is unavailable")
      val input = inputSize ?: throw VisionError.Decode("the image size is unavailable")
      val needsRender = decoded.width != input.width ||
        decoded.height != input.height ||
        decoded.config != Bitmap.Config.ARGB_8888 ||
        decoded.colorSpace != srgb

      if (!needsRender) {
        return VisionImageSource(original, input, decoded)
      }

      val rendered = try {
        val dst = createSrgbBitmap(input.width, input.height)
        try {
          val paint = Paint(Paint.FILTER_BITMAP_FLAG)
          Canvas(dst).drawBitmap(
            decoded,
            Rect(0, 0, decoded.width, decoded.height),
            Rect(0, 0, input.width, input.height),
            paint,
          )
          dst
        } catch (t: Throwable) {
          dst.recycle()
          throw t
        }
      } finally {
        decoded.recycle()
      }
      return VisionImageSource(original, input, rendered)
    }

    private fun decodeLegacy(file: File): VisionImageSource {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFile(file.absolutePath, bounds)
      val rawWidth = bounds.outWidth
      val rawHeight = bounds.outHeight
      if (rawWidth <= 0 || rawHeight <= 0) {
        throw VisionError.Decode("the image size is unavailable")
      }

      val orientation = readExifOrientation(file)
      val swapped = isQuarterTurn(orientation)
      val original = if (swapped) VisionSize(rawHeight, rawWidth) else VisionSize(rawWidth, rawHeight)
      val scaled = scaleToMaxEdge(original.width, original.height, VisionConstants.MAX_EDGE)
      val input = VisionSize(scaled.width, scaled.height)

      val targetRawW = if (swapped) input.height else input.width
      val targetRawH = if (swapped) input.width else input.height
      val options = BitmapFactory.Options().apply {
        inPreferredConfig = Bitmap.Config.ARGB_8888
        inScaled = false
        inSampleSize = computeSampleSize(rawWidth, rawHeight, targetRawW, targetRawH)
      }

      val decoded = BitmapFactory.decodeFile(file.absolutePath, options)
        ?: throw VisionError.Decode("the image could not be decoded")

      val rendered = try {
        val dst = createSrgbBitmap(input.width, input.height)
        try {
          val matrix = buildExifMatrix(orientation, decoded.width, decoded.height, input.width, input.height)
          val paint = Paint(Paint.FILTER_BITMAP_FLAG)
          Canvas(dst).drawBitmap(decoded, matrix, paint)
          dst
        } catch (t: Throwable) {
          dst.recycle()
          throw t
        }
      } finally {
        decoded.recycle()
      }
      return VisionImageSource(original, input, rendered)
    }

    private fun readExifOrientation(file: File): Int {
      return try {
        ExifInterface(file.absolutePath).getAttributeInt(
          ExifInterface.TAG_ORIENTATION,
          ExifInterface.ORIENTATION_NORMAL,
        )
      } catch (_: Throwable) {
        ExifInterface.ORIENTATION_NORMAL
      }
    }

    private fun isQuarterTurn(orientation: Int): Boolean {
      return orientation == ExifInterface.ORIENTATION_TRANSPOSE ||
        orientation == ExifInterface.ORIENTATION_ROTATE_90 ||
        orientation == ExifInterface.ORIENTATION_TRANSVERSE ||
        orientation == ExifInterface.ORIENTATION_ROTATE_270
    }

    private fun computeSampleSize(rawW: Int, rawH: Int, targetW: Int, targetH: Int): Int {
      var sample = 1
      while (rawW / (sample * 2) >= targetW && rawH / (sample * 2) >= targetH) {
        sample *= 2
      }
      return sample
    }

    private fun buildExifMatrix(
      orientation: Int,
      srcW: Int,
      srcH: Int,
      dstW: Int,
      dstH: Int,
    ): Matrix {
      val sw = srcW.toFloat()
      val sh = srcH.toFloat()
      val matrix = Matrix()
      val orientedW: Float
      val orientedH: Float

      when (orientation) {
        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> {
          matrix.postScale(-1f, 1f)
          matrix.postTranslate(sw, 0f)
          orientedW = sw
          orientedH = sh
        }
        ExifInterface.ORIENTATION_ROTATE_180 -> {
          matrix.postRotate(180f)
          matrix.postTranslate(sw, sh)
          orientedW = sw
          orientedH = sh
        }
        ExifInterface.ORIENTATION_FLIP_VERTICAL -> {
          matrix.postScale(1f, -1f)
          matrix.postTranslate(0f, sh)
          orientedW = sw
          orientedH = sh
        }
        ExifInterface.ORIENTATION_TRANSPOSE -> {
          matrix.postRotate(90f)
          matrix.postScale(-1f, 1f)
          orientedW = sh
          orientedH = sw
        }
        ExifInterface.ORIENTATION_ROTATE_90 -> {
          matrix.postRotate(90f)
          matrix.postTranslate(sh, 0f)
          orientedW = sh
          orientedH = sw
        }
        ExifInterface.ORIENTATION_TRANSVERSE -> {
          matrix.postRotate(270f)
          matrix.postScale(-1f, 1f)
          matrix.postTranslate(sh, sw)
          orientedW = sh
          orientedH = sw
        }
        ExifInterface.ORIENTATION_ROTATE_270 -> {
          matrix.postRotate(270f)
          matrix.postTranslate(0f, sw)
          orientedW = sh
          orientedH = sw
        }
        else -> {
          orientedW = sw
          orientedH = sh
        }
      }

      matrix.postScale(dstW.toFloat() / orientedW, dstH.toFloat() / orientedH)
      return matrix
    }
  }
}
