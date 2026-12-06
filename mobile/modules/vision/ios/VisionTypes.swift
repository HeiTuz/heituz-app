// Shared plain data of the iOS detection core. Ports the web detector's data model and scale helper
// (ui/src/lib/retouch/detectTypes.ts, detectScale.ts scaleToMaxEdge) plus the MediaPipe face landmark
// counts (face/topology.ts MEDIAPIPE_478). Everything here is plain data so stages stay composable.

import Foundation

/// Settings the web pipeline keeps as named constants (detectTypes.ts, mediapipeBackend.ts,
/// faceDetection.ts, faceSegmentation.ts).
enum VisionConstants {
  /// Longest side of the image handed to the models (detectTypes.ts DEFAULT_MAX_EDGE). Coordinates stay normalized.
  static let maxEdge = 2048
  /// FaceLandmarker numFaces (mediapipeBackend.ts MAX_FACES).
  static let maxFaces = 4
  /// PoseLandmarker numPoses (mediapipeBackend.ts create()).
  static let numPoses = 1
  /// Side of the square probability maps (detectTypes.ts MASK_SIZE; SelfieMulticlass is a 256x256 model).
  static let maskSize = 256
  /// SelfieMulticlass class order (detectTypes.ts SEGMENT_CLASSES): background, hair, bodySkin, faceSkin, clothes, others.
  static let segmentClasses = 6
  /// Longest side of a face crop drawn for the re-detection scan (mediapipeBackend.ts faces()).
  static let scanMaxPx = 768
  /// Longest side of a face crop drawn for the segmenter (mediapipeBackend.ts FACE_CROP_MAX_PX).
  static let faceCropMaxPx = 512
  /// A face whose box covers fewer than this many pixels of the 256 grid on its shorter side gets a crop pass (faceSegmentation.ts).
  static let smallFaceGridPx = 96
  /// The crop side is this many times the longer side of the face box (faceSegmentation.ts FACE_CROP_SCALE).
  static let faceCropScale = 2.0
  /// Mesh points of the 478-point face landmark model (face/topology.ts MEDIAPIPE_478.meshPointCount).
  static let meshPointCount = 468
  /// Faces smaller than this many pixels on their shorter side get a close-crop re-scan (faceDetection.ts refineFaceDetections).
  static let refineMinPx = 256.0
}

/// Width and height in pixels.
struct Size {
  var width: Int
  var height: Int
}

/// x and y are 0..1 over the image (x right, y down); z is MediaPipe's relative depth, only meaningful within one face or pose.
struct VisionPoint {
  var x: Double
  var y: Double
  var z: Double
  /// Pose only: 0..1 chance the point is visible in the image.
  var visibility: Double?

  init(x: Double, y: Double, z: Double = 0, visibility: Double? = nil) {
    self.x = x
    self.y = y
    self.z = z
    self.visibility = visibility
  }
}

/// A normalized (0..1 over the model input) rectangle of the image (detectTypes.ts FaceCropRect).
struct FaceCropRect {
  var left: Double
  var top: Double
  var width: Double
  var height: Double
}

/// segmentClasses planes, each a width*height row-major 0..1 confidence map at maskSize (detectTypes.ts SegmentationMasks).
struct VisionMask {
  var width: Int
  var height: Int
  var planes: [[Float]]
}

/// SelfieMulticlass run again on a square crop around one small face; masks cover crop, not the whole image.
struct VisionFaceCrop {
  /// Index into faces of the face this crop belongs to.
  var faceIndex: Int
  var crop: FaceCropRect
  var masks: VisionMask
}

/// A crop a small face needs (faceSegmentation.ts selectFaceCrops entries).
struct FaceCropEntry {
  var faceIndex: Int
  var crop: FaceCropRect
}

/// What the pipeline returns for one image, before the .detect.bin encoding.
struct VisionDetection {
  /// Natural size of the source image (after EXIF orientation).
  var original: Size
  /// Size actually fed to the models (long side <= maxEdge).
  var input: Size
  /// Up to maxFaces faces, left to right on the photo.
  var faces: [[VisionPoint]]
  /// Up to numPoses poses.
  var poses: [[VisionPoint]]
  /// Global 256x256 confidence maps, always present.
  var mask: VisionMask
  /// Per-face crop masks for small faces; empty when no face needed one.
  var faceCrops: [VisionFaceCrop]
}

/// Error surface of the detection core (web DetectorError kinds, minus the browser-only ones).
enum VisionError: Error, LocalizedError {
  case decode(String)
  case model(String)
  case detect(String)
  case encode(String)

  var errorDescription: String? {
    switch self {
    case .decode(let message): return message
    case .model(let message): return message
    case .detect(let message): return message
    case .encode(let message): return message
    }
  }
}

/// Result of scaleToMaxEdge: the scaled size and the scale it used (detectScale.ts ScaledSize).
struct ScaledSize {
  var width: Int
  var height: Int
  var scale: Double
}

/// Shrinks the long side to maxEdge keeping the aspect ratio. Never enlarges (detectScale.ts scaleToMaxEdge).
func scaleToMaxEdge(_ width: Int, _ height: Int, _ maxEdge: Int) throws -> ScaledSize {
  guard width > 0, height > 0 else {
    throw VisionError.decode("image size must be positive, got \(width)x\(height)")
  }
  guard maxEdge > 0 else {
    throw VisionError.decode("maxEdge must be positive, got \(maxEdge)")
  }
  let longSide = max(width, height)
  if longSide <= maxEdge {
    return ScaledSize(width: width, height: height, scale: 1)
  }
  let scale = Double(maxEdge) / Double(longSide)
  return ScaledSize(
    width: max(1, Int((Double(width) * scale).rounded())),
    height: max(1, Int((Double(height) * scale).rounded())),
    scale: scale)
}
