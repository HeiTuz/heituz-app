// The three MediaPipe tasks of the detection core (web: mediapipeBackend.ts). Tasks are created once
// per process from the model files in the main bundle and reused across images, like the web worker
// caches its tasks. A failed creation is remembered so callers see the same error again.

import Foundation
import MediaPipeTasksVision
import UIKit

final class VisionDetectors {
  /// Guards the one-time task creation; created tasks are shared across images like the web worker cache.
  private static let creationLock = NSLock()
  private static var cached: Result<VisionDetectors, Error>?

  static func make() throws -> VisionDetectors {
    creationLock.lock()
    defer { creationLock.unlock() }
    if let cached = Self.cached { return try cached.get() }
    do {
      let made = try VisionDetectors()
      Self.cached = .success(made)
      return made
    } catch {
      Self.cached = .failure(error)
      throw error
    }
  }

  private let face: FaceLandmarker
  private let pose: PoseLandmarker
  private let segmenter: ImageSegmenter

  /// The MediaPipe task objects reject concurrent detect calls (web runs them on one worker thread),
  /// so every task pass goes through this queue. The web pipeline also runs faces/poses/masks in order.
  private let taskQueue = DispatchQueue(label: "com.heituz.vision.detectors", qos: .userInitiated)

  private init() throws {
    face = try VisionDetectors.makeFaceLandmarker()
    pose = try VisionDetectors.makePoseLandmarker()
    segmenter = try VisionDetectors.makeSegmenter()
  }

  func detectFaces(_ cgImage: CGImage) throws -> [[VisionPoint]] {
    try taskQueue.sync {
      let result = try face.detect(image: try mpImage(cgImage))
      return result.faceLandmarks.map { $0.map { landmark in VisionPoint(landmark) } }
    }
  }

  func detectPoses(_ cgImage: CGImage) throws -> [[VisionPoint]] {
    try taskQueue.sync {
      let result = try pose.detect(image: try mpImage(cgImage))
      return result.landmarks.map { $0.map { landmark in VisionPoint(landmark) } }
    }
  }

  /// Global or crop segmentation: confidence masks brought to the fixed 256x256 grid (mediapipeBackend.ts readMasks).
  func readMasks(_ cgImage: CGImage) throws -> VisionMask {
    try taskQueue.sync {
      let result = try segmenter.segment(image: try mpImage(cgImage))
      let masks = result.confidenceMasks ?? []
      if masks.count != VisionConstants.segmentClasses {
        throw VisionError.detect("Expected \(VisionConstants.segmentClasses) segmentation classes, got \(masks.count).")
      }
      let planes = try masks.map(VisionMaskResample.maskPlane)
      return VisionMask(width: VisionConstants.maskSize, height: VisionConstants.maskSize, planes: planes)
    }
  }

  private static func makeFaceLandmarker() throws -> FaceLandmarker {
    let options = FaceLandmarkerOptions()
    options.baseOptions = BaseOptions()
    options.baseOptions.modelAssetPath = try modelPath("face_landmarker", "task")
    options.runningMode = .image
    options.numFaces = VisionConstants.maxFaces
    return try FaceLandmarker(options: options)
  }

  private static func makePoseLandmarker() throws -> PoseLandmarker {
    let options = PoseLandmarkerOptions()
    options.baseOptions = BaseOptions()
    options.baseOptions.modelAssetPath = try modelPath("pose_landmarker_full", "task")
    options.runningMode = .image
    options.numPoses = VisionConstants.numPoses
    return try PoseLandmarker(options: options)
  }

  private static func makeSegmenter() throws -> ImageSegmenter {
    let options = ImageSegmenterOptions()
    options.baseOptions = BaseOptions()
    options.baseOptions.modelAssetPath = try modelPath("selfie_multiclass_256x256", "tflite")
    options.runningMode = .image
    options.outputConfidenceMasks = true
    options.outputCategoryMask = false
    return try ImageSegmenter(options: options)
  }

  private static func modelPath(_ resource: String, _ ext: String) throws -> String {
    guard let url = Bundle.main.url(forResource: resource, withExtension: ext) else {
      throw VisionError.model("\(resource).\(ext) is missing from the main bundle")
    }
    return url.path
  }

  private func mpImage(_ cgImage: CGImage) throws -> MPImage {
    try MPImage(uiImage: UIImage(cgImage: cgImage))
  }
}

extension VisionPoint {
  init(_ landmark: NormalizedLandmark) {
    self.init(
      x: Double(landmark.x),
      y: Double(landmark.y),
      z: Double(landmark.z),
      visibility: landmark.visibility?.doubleValue)
  }
}
