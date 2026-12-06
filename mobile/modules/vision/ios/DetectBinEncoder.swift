// .detect.bin encoder, little endian, f64 8-aligned, version 1 (web: scripts/retouch-golden/
// detectBin.mjs encodeDetection; layout in the header comment of scripts/retouch-golden/packDetect.mjs):
//   0   "HTRD" | u32 version | u32 original_w, original_h | u32 input_w, input_h
//   24  u32 kinds | u32 face_count | u32 pose_count
//   36  u32 mask_w, mask_h | u32 crop_count (header 48 bytes)
//   48  faces 478 x (x, y) f64 | poses 33 x (x, y, visibility or NaN) f64
//       global mask 6 x mask_w x mask_h f32
//       crops: u32 face_index | f32 left, top, width, height | u32 mask_w, mask_h | u32 0, then 6 planes f32

import Foundation

enum DetectBinEncoder {
  private static let headerBytes = 48
  private static let facePoints = 478
  private static let posePoints = 33
  private static let version: UInt32 = 1
  private static let kindBits: UInt32 = 1 | 2 | 4 // face, pose, segmentation

  static func encode(_ detection: VisionDetection) throws -> Data {
    for face in detection.faces where face.count != facePoints {
      throw VisionError.encode("face has \(face.count) landmarks")
    }
    for pose in detection.poses where pose.count != posePoints {
      throw VisionError.encode("pose has \(pose.count) landmarks")
    }
    var out = Data(capacity: estimatedCapacity(of: detection))
    writeHeader(&out, detection)
    for face in detection.faces { writeFace(face, into: &out) }
    for pose in detection.poses { writePose(pose, into: &out) }
    writePlanes(detection.mask, into: &out)
    for crop in detection.faceCrops { writeCrop(crop, into: &out) }
    return out
  }

  static func writeHeader(_ out: inout Data, _ detection: VisionDetection) {
    putString("HTRD", into: &out)
    putUInt32(version, into: &out)
    putUInt32(UInt32(detection.original.width), into: &out)
    putUInt32(UInt32(detection.original.height), into: &out)
    putUInt32(UInt32(detection.input.width), into: &out)
    putUInt32(UInt32(detection.input.height), into: &out)
    putUInt32(kindBits, into: &out)
    putUInt32(UInt32(detection.faces.count), into: &out)
    putUInt32(UInt32(detection.poses.count), into: &out)
    putUInt32(UInt32(detection.mask.width), into: &out)
    putUInt32(UInt32(detection.mask.height), into: &out)
    putUInt32(UInt32(detection.faceCrops.count), into: &out)
  }

  static func writeFace(_ face: [VisionPoint], into out: inout Data) {
    for point in face {
      putDouble(point.x, into: &out)
      putDouble(point.y, into: &out)
    }
  }

  static func writePose(_ pose: [VisionPoint], into out: inout Data) {
    for point in pose {
      putDouble(point.x, into: &out)
      putDouble(point.y, into: &out)
      putDouble(point.visibility ?? .nan, into: &out)
    }
  }

  static func writePlanes(_ mask: VisionMask, into out: inout Data) {
    for plane in mask.planes {
      for value in plane {
        putFloat(value, into: &out)
      }
    }
  }

  static func writeCrop(_ crop: VisionFaceCrop, into out: inout Data) {
    putUInt32(UInt32(crop.faceIndex), into: &out)
    putFloat(Float(crop.crop.left), into: &out)
    putFloat(Float(crop.crop.top), into: &out)
    putFloat(Float(crop.crop.width), into: &out)
    putFloat(Float(crop.crop.height), into: &out)
    putUInt32(UInt32(crop.masks.width), into: &out)
    putUInt32(UInt32(crop.masks.height), into: &out)
    putUInt32(0, into: &out)
    writePlanes(crop.masks, into: &out)
  }

  static func putUInt32(_ value: UInt32, into out: inout Data) {
    var bits = value.littleEndian
    withUnsafeBytes(of: &bits) { out.append(contentsOf: $0) }
  }

  static func putDouble(_ value: Double, into out: inout Data) {
    var bits = value.bitPattern.littleEndian
    withUnsafeBytes(of: &bits) { out.append(contentsOf: $0) }
  }

  static func putFloat(_ value: Float, into out: inout Data) {
    var bits = value.bitPattern.littleEndian
    withUnsafeBytes(of: &bits) { out.append(contentsOf: $0) }
  }

  static func putString(_ value: String, into out: inout Data) {
    out.append(contentsOf: value.utf8)
  }

  static func estimatedCapacity(of detection: VisionDetection) -> Int {
    let maskBytes = detection.mask.width * detection.mask.height * MemoryLayout<Float>.size
    let cropBytes = 32 + maskBytes
    return headerBytes
      + detection.faces.count * facePoints * 2 * MemoryLayout<Double>.size
      + detection.poses.count * posePoints * 3 * MemoryLayout<Double>.size
      + VisionConstants.segmentClasses * maskBytes
      + detection.faceCrops.count * cropBytes
  }
}
