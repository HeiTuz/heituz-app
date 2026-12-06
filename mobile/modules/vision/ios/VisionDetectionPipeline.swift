// Runs the web detection pipeline over one decoded image (web: mediapipeBackend.ts run/faces/
// readFaceCrops plus detectWorkerHandler.ts buildDetectionResult wiring). Faces are sorted left to
// right before anything stores a face index: the crop passes and every later consumer count faces in
// this order.

import Foundation

enum VisionDetectionPipeline {
  static func detect(source: VisionImageSource) throws -> VisionDetection {
    let detectors = try VisionDetectors.make()
    let faces = try detectFaces(source: source, detectors: detectors)
    let poses = try detectPoses(source: source, detectors: detectors)
    let mask = try detectors.readMasks(source.image)
    let crops = try readFaceCrops(detectors: detectors, source: source, faces: faces)
    return VisionDetection(
      original: source.original, input: source.input,
      faces: faces, poses: poses, mask: mask, faceCrops: crops)
  }

  /// Face pass: detail gate, full frame, close-crop refine, region scan when nothing was found, left-to-right sort.
  static func detectFaces(source: VisionImageSource, detectors: VisionDetectors) throws -> [[VisionPoint]] {
    if !VisionFaceDetail.imageHasDetail(source.image) { return [] }
    let first = try detectors.detectFaces(source.image)
    let scan = makeScan(source: source, detectors: detectors)
    let refined = try VisionFaces.refineFaces(first, size: source.input, scan: scan)
    // A face the full frame missed came from a wide region scan, where it is as small as it was: give it the same close crop.
    if !first.isEmpty || refined.isEmpty {
      return VisionFaces.sortFacesLeftToRight(refined)
    }
    return VisionFaces.sortFacesLeftToRight(try VisionFaces.refineFaces(refined, size: source.input, scan: scan))
  }

  static func detectPoses(source: VisionImageSource, detectors: VisionDetectors) throws -> [[VisionPoint]] {
    try detectors.detectPoses(source.image)
  }

  /// Scan closure: draws one crop at scanMaxPx, skips flat crops, re-runs the face model (mediapipeBackend.ts faces()).
  static func makeScan(source: VisionImageSource, detectors: VisionDetectors) -> (FaceCropRect) throws -> [[VisionPoint]] {
    return { crop in
      let w = Double(source.input.width)
      let h = Double(source.input.height)
      let cropWidth = crop.width * w
      let cropHeight = crop.height * h
      let scale = Double(VisionConstants.scanMaxPx) / max(cropWidth, cropHeight)
      let dstWidth = max(1, Int((cropWidth * scale).rounded()))
      let dstHeight = max(1, Int((cropHeight * scale).rounded()))
      guard let drawn = source.renderCropRegion(
              x0: crop.left * w, y0: crop.top * h, width: cropWidth, height: cropHeight,
              dstWidth: dstWidth, dstHeight: dstHeight),
            VisionFaceDetail.imageHasDetail(drawn) else {
        return []
      }
      return try detectors.detectFaces(drawn)
    }
  }

  /// Square crop per small face, segmenter run on the crop (mediapipeBackend.ts readFaceCrops).
  static func readFaceCrops(
    detectors: VisionDetectors, source: VisionImageSource, faces: [[VisionPoint]]
  ) throws -> [VisionFaceCrop] {
    let w = Double(source.input.width)
    let h = Double(source.input.height)
    let selected = VisionFaceCrops.select(faces, size: source.input, max: VisionConstants.maxFaces)
    return try selected.compactMap { entry in
      let cropWidth = entry.crop.width * w
      let cropHeight = entry.crop.height * h
      let side = max(1, min(VisionConstants.faceCropMaxPx, Int(max(cropWidth, cropHeight).rounded())))
      guard let drawn = source.renderCropRegion(
              x0: entry.crop.left * w, y0: entry.crop.top * h, width: cropWidth, height: cropHeight,
              dstWidth: side, dstHeight: side) else {
        return nil
      }
      return VisionFaceCrop(faceIndex: entry.faceIndex, crop: entry.crop, masks: try detectors.readMasks(drawn))
    }
  }
}
