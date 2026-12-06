package com.heituz.vision

object VisionDetectionPipeline {
  fun detect(source: VisionImageSource): VisionDetection {
    val detectors = VisionDetectors.get()
    val faces = detectFaces(source, detectors)
    val poses = detectPoses(source, detectors)
    val mask = detectors.readMasks(source.bitmap)
    val crops = readFaceCrops(detectors, source, faces)
    return VisionDetection(
      original = source.original,
      input = source.input,
      faces = faces,
      poses = poses,
      mask = mask,
      faceCrops = crops,
    )
  }

  fun detectFaces(source: VisionImageSource, detectors: VisionDetectors): List<List<VisionPoint>> {
    if (!VisionFaceDetail.imageHasDetail(source.bitmap)) return emptyList()
    val first = detectors.detectFaces(source.bitmap)
    val scan = makeScan(source, detectors)
    val refined = VisionFaces.refineFaces(first, source.input, scan)
    if (first.isNotEmpty() || refined.isEmpty()) {
      return VisionFaces.sortFacesLeftToRight(refined)
    }
    return VisionFaces.sortFacesLeftToRight(VisionFaces.refineFaces(refined, source.input, scan))
  }

  fun detectPoses(source: VisionImageSource, detectors: VisionDetectors): List<List<VisionPoint>> {
    return detectors.detectPoses(source.bitmap)
  }

  fun makeScan(
    source: VisionImageSource,
    detectors: VisionDetectors,
  ): (FaceCropRect) -> List<List<VisionPoint>> {
    return { crop ->
      val w = source.input.width.toDouble()
      val h = source.input.height.toDouble()
      val cropWidth = crop.width * w
      val cropHeight = crop.height * h
      val scale = VisionConstants.SCAN_MAX_PX.toDouble() / maxOf(cropWidth, cropHeight)
      val dstWidth = maxOf(1, roundPositive(cropWidth * scale))
      val dstHeight = maxOf(1, roundPositive(cropHeight * scale))
      val drawn = source.renderCropRegion(
        x0 = crop.left * w,
        y0 = crop.top * h,
        width = cropWidth,
        height = cropHeight,
        dstWidth = dstWidth,
        dstHeight = dstHeight,
      )
      if (drawn == null) {
        emptyList()
      } else {
        try {
          if (!VisionFaceDetail.imageHasDetail(drawn)) emptyList() else detectors.detectFaces(drawn)
        } finally {
          drawn.recycle()
        }
      }
    }
  }

  fun readFaceCrops(
    detectors: VisionDetectors,
    source: VisionImageSource,
    faces: List<List<VisionPoint>>,
  ): List<VisionFaceCrop> {
    val w = source.input.width.toDouble()
    val h = source.input.height.toDouble()
    val selected = VisionFaceCrops.select(faces, source.input, VisionConstants.MAX_FACES)
    val crops = ArrayList<VisionFaceCrop>(selected.size)
    for (entry in selected) {
      val cropWidth = entry.crop.width * w
      val cropHeight = entry.crop.height * h
      val side = maxOf(1, minOf(VisionConstants.FACE_CROP_MAX_PX, roundPositive(maxOf(cropWidth, cropHeight))))
      val drawn = source.renderCropRegion(
        x0 = entry.crop.left * w,
        y0 = entry.crop.top * h,
        width = cropWidth,
        height = cropHeight,
        dstWidth = side,
        dstHeight = side,
      ) ?: continue
      try {
        crops.add(VisionFaceCrop(entry.faceIndex, entry.crop, detectors.readMasks(drawn)))
      } finally {
        drawn.recycle()
      }
    }
    return crops
  }
}
