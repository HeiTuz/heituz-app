package com.heituz.vision

import java.nio.ByteBuffer
import java.nio.ByteOrder

object DetectBinEncoder {
  private const val HEADER_BYTES = 48
  private const val CROP_HEADER_BYTES = 32
  private const val FACE_POINTS = 478
  private const val POSE_POINTS = 33
  private const val VERSION = 1
  private const val KIND_BITS = 1 or 2 or 4
  private val MAGIC = byteArrayOf('H'.code.toByte(), 'T'.code.toByte(), 'R'.code.toByte(), 'D'.code.toByte())

  fun encode(detection: VisionDetection): ByteBuffer {
    validate(detection)
    val totalBytes = exactByteCount(detection)
    val buffer = ByteBuffer.allocateDirect(totalBytes).order(ByteOrder.LITTLE_ENDIAN)
    writeHeader(buffer, detection)
    for (face in detection.faces) writeFace(buffer, face)
    for (pose in detection.poses) writePose(buffer, pose)
    writePlanes(buffer, detection.mask)
    for (crop in detection.faceCrops) writeCrop(buffer, crop)
    if (buffer.position() != totalBytes) {
      throw VisionError.Encode("encoded byte count mismatch: wrote ${buffer.position()}, expected $totalBytes")
    }
    buffer.flip()
    return buffer
  }

  private fun validate(detection: VisionDetection) {
    for (face in detection.faces) {
      if (face.size != FACE_POINTS) {
        throw VisionError.Encode("face has ${face.size} landmarks")
      }
    }
    for (pose in detection.poses) {
      if (pose.size != POSE_POINTS) {
        throw VisionError.Encode("pose has ${pose.size} landmarks")
      }
    }
    validateMask(detection.mask, "global mask")
    for (crop in detection.faceCrops) {
      validateMask(crop.masks, "crop ${crop.faceIndex} mask")
    }
  }

  private fun validateMask(mask: VisionMask, label: String) {
    if (mask.planes.size != VisionConstants.SEGMENT_CLASSES) {
      throw VisionError.Encode("$label has ${mask.planes.size} planes")
    }
    val expectedPixels = mask.width * mask.height
    for (plane in mask.planes) {
      if (plane.size != expectedPixels) {
        throw VisionError.Encode("$label plane has ${plane.size} pixels, expected $expectedPixels")
      }
    }
  }

  private fun exactByteCount(detection: VisionDetection): Int {
    val facesBytes = detection.faces.size * FACE_POINTS * 2 * Double.SIZE_BYTES
    val posesBytes = detection.poses.size * POSE_POINTS * 3 * Double.SIZE_BYTES
    val globalMaskBytes = VisionConstants.SEGMENT_CLASSES * detection.mask.width * detection.mask.height * Float.SIZE_BYTES
    var cropsBytes = 0
    for (crop in detection.faceCrops) {
      cropsBytes += CROP_HEADER_BYTES +
        VisionConstants.SEGMENT_CLASSES * crop.masks.width * crop.masks.height * Float.SIZE_BYTES
    }
    return HEADER_BYTES + facesBytes + posesBytes + globalMaskBytes + cropsBytes
  }

  private fun writeHeader(buffer: ByteBuffer, detection: VisionDetection) {
    buffer.put(MAGIC)
    buffer.putInt(VERSION)
    buffer.putInt(detection.original.width)
    buffer.putInt(detection.original.height)
    buffer.putInt(detection.input.width)
    buffer.putInt(detection.input.height)
    buffer.putInt(KIND_BITS)
    buffer.putInt(detection.faces.size)
    buffer.putInt(detection.poses.size)
    buffer.putInt(detection.mask.width)
    buffer.putInt(detection.mask.height)
    buffer.putInt(detection.faceCrops.size)
  }

  private fun writeFace(buffer: ByteBuffer, face: List<VisionPoint>) {
    for (point in face) {
      buffer.putDouble(point.x)
      buffer.putDouble(point.y)
    }
  }

  private fun writePose(buffer: ByteBuffer, pose: List<VisionPoint>) {
    for (point in pose) {
      buffer.putDouble(point.x)
      buffer.putDouble(point.y)
      buffer.putDouble(point.visibility ?: Double.NaN)
    }
  }

  private fun writePlanes(buffer: ByteBuffer, mask: VisionMask) {
    for (plane in mask.planes) {
      for (value in plane) {
        buffer.putFloat(value)
      }
    }
  }

  private fun writeCrop(buffer: ByteBuffer, crop: VisionFaceCrop) {
    buffer.putInt(crop.faceIndex)
    buffer.putFloat(crop.crop.left.toFloat())
    buffer.putFloat(crop.crop.top.toFloat())
    buffer.putFloat(crop.crop.width.toFloat())
    buffer.putFloat(crop.crop.height.toFloat())
    buffer.putInt(crop.masks.width)
    buffer.putInt(crop.masks.height)
    buffer.putInt(0)
    writePlanes(buffer, crop.masks)
  }
}
