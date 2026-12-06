package com.heituz.vision

import android.content.Context
import android.graphics.Bitmap
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.components.containers.NormalizedLandmark
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarker
import com.google.mediapipe.tasks.vision.imagesegmenter.ImageSegmenter
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker

class VisionDetectors private constructor(
  private val face: FaceLandmarker,
  private val pose: PoseLandmarker,
  private val segmenter: ImageSegmenter,
) {
  private val taskLock = Any()

  fun detectFaces(bitmap: Bitmap): List<List<VisionPoint>> = detectFacesWith(face, bitmap)

  fun detectPoses(bitmap: Bitmap): List<List<VisionPoint>> {
    synchronized(taskLock) {
      val mpImage = BitmapImageBuilder(bitmap).build()
      return try {
        val result = pose.detect(mpImage)
        result.landmarks().map { landmarks ->
          landmarks.map(::toVisionPoint)
        }
      } catch (error: VisionError) {
        throw error
      } catch (error: Throwable) {
        throw VisionError.Detect(error.message ?: "pose landmark detection failed", error)
      }
    }
  }

  fun readMasks(bitmap: Bitmap): VisionMask {
    synchronized(taskLock) {
      val mpImage = BitmapImageBuilder(bitmap).build()
      return try {
        val result = segmenter.segment(mpImage)
        val masks = result.confidenceMasks().orElse(emptyList())
        try {
          if (masks.size != VisionConstants.SEGMENT_CLASSES) {
            throw VisionError.Detect(
              "Expected ${VisionConstants.SEGMENT_CLASSES} segmentation classes, got ${masks.size}.",
            )
          }
          val planes = masks.map(VisionMaskResample::maskPlane)
          VisionMask(VisionConstants.MASK_SIZE, VisionConstants.MASK_SIZE, planes)
        } finally {
          for (mask in masks) {
            mask.close()
          }
        }
      } catch (error: VisionError) {
        throw error
      } catch (error: Throwable) {
        throw VisionError.Detect(error.message ?: "image segmentation failed", error)
      }
    }
  }

  companion object {
    const val MODEL_FACE = "models/face_landmarker.task"
    const val MODEL_POSE = "models/pose_landmarker_full.task"
    const val MODEL_SEGMENTER = "models/selfie_multiclass_256x256.tflite"

    val MODEL_ASSETS = listOf(MODEL_FACE, MODEL_POSE, MODEL_SEGMENTER)

    private val creationLock = Any()
    private val faceCreationLock = Any()
    private val faceLock = Any()
    private var cached: Result<VisionDetectors>? = null
    private var cachedFace: Result<FaceLandmarker>? = null

    fun detectFaces(bitmap: Bitmap): List<List<VisionPoint>> = detectFacesWith(getFaceLandmarker(), bitmap)

    fun get(): VisionDetectors {
      val context = HeituzVision.requireContext()
      synchronized(creationLock) {
        cached?.let { return it.getOrThrow() }
        val created = runCatching { create(context) }
        cached = created
        return created.getOrThrow()
      }
    }

    private fun getFaceLandmarker(): FaceLandmarker {
      val context = HeituzVision.requireContext()
      synchronized(faceCreationLock) {
        cachedFace?.let { return it.getOrThrow() }
        val created = runCatching {
          try {
            makeFaceLandmarker(context)
          } catch (error: Throwable) {
            if (error is VisionError) throw error
            throw VisionError.Model(error.message ?: "failed to initialize MediaPipe face landmarker", error)
          }
        }
        cachedFace = created
        return created.getOrThrow()
      }
    }

    private fun detectFacesWith(face: FaceLandmarker, bitmap: Bitmap): List<List<VisionPoint>> {
      synchronized(faceLock) {
        val mpImage = BitmapImageBuilder(bitmap).build()
        return try {
          val result = face.detect(mpImage)
          result.faceLandmarks().map { landmarks ->
            landmarks.map(::toVisionPoint)
          }
        } catch (error: VisionError) {
          throw error
        } catch (error: Throwable) {
          throw VisionError.Detect(error.message ?: "face landmark detection failed", error)
        }
      }
    }

    private fun create(context: Context): VisionDetectors {
      val face = getFaceLandmarker()
      var pose: PoseLandmarker? = null
      var segmenter: ImageSegmenter? = null
      try {
        pose = makePoseLandmarker(context)
        segmenter = makeSegmenter(context)
        return VisionDetectors(face, pose, segmenter)
      } catch (error: Throwable) {
        runCatching { segmenter?.close() }
        runCatching { pose?.close() }
        if (error is VisionError) throw error
        throw VisionError.Model(error.message ?: "failed to initialize MediaPipe tasks", error)
      }
    }

    private fun makeFaceLandmarker(context: Context): FaceLandmarker {
      val baseOptions = BaseOptions.builder()
        .setModelAssetPath(MODEL_FACE)
        .setDelegate(Delegate.CPU)
        .build()
      val options = FaceLandmarker.FaceLandmarkerOptions.builder()
        .setBaseOptions(baseOptions)
        .setRunningMode(RunningMode.IMAGE)
        .setNumFaces(VisionConstants.MAX_FACES)
        .build()
      return FaceLandmarker.createFromOptions(context, options)
    }

    private fun makePoseLandmarker(context: Context): PoseLandmarker {
      val baseOptions = BaseOptions.builder()
        .setModelAssetPath(MODEL_POSE)
        .setDelegate(Delegate.CPU)
        .build()
      val options = PoseLandmarker.PoseLandmarkerOptions.builder()
        .setBaseOptions(baseOptions)
        .setRunningMode(RunningMode.IMAGE)
        .setNumPoses(VisionConstants.NUM_POSES)
        .build()
      return PoseLandmarker.createFromOptions(context, options)
    }

    private fun makeSegmenter(context: Context): ImageSegmenter {
      val baseOptions = BaseOptions.builder()
        .setModelAssetPath(MODEL_SEGMENTER)
        .setDelegate(Delegate.CPU)
        .build()
      val options = ImageSegmenter.ImageSegmenterOptions.builder()
        .setBaseOptions(baseOptions)
        .setRunningMode(RunningMode.IMAGE)
        .setOutputConfidenceMasks(true)
        .setOutputCategoryMask(false)
        .build()
      return ImageSegmenter.createFromOptions(context, options)
    }

    private fun toVisionPoint(landmark: NormalizedLandmark): VisionPoint {
      val visOpt = landmark.visibility()
      val visibility = if (visOpt.isPresent) visOpt.get().toDouble() else null
      return VisionPoint(
        x = landmark.x().toDouble(),
        y = landmark.y().toDouble(),
        z = landmark.z().toDouble(),
        visibility = visibility,
      )
    }
  }
}
