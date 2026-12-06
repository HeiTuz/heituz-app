// Face detection refinement (web: faceDetection.ts + face/order.ts). Full-frame detections are re-run
// on close crops for small faces, and a region scan recovers faces the full frame missed, so the
// whole-photo pass never loses a small face.

import CoreGraphics
import Foundation

enum VisionFaceDetail {
  /// Straight port of faceDetection.ts hasFaceDetail: any RGB channel range over 2 means real image content.
  static func hasFaceDetail(_ data: UnsafeRawPointer, pixelCount: Int) -> Bool {
    var low = [255, 255, 255]
    var high = [0, 0, 0]
    let bytes = data.assumingMemoryBound(to: UInt8.self)
    for i in 0..<pixelCount {
      if bytes[i * 4 + 3] < 16 { continue }
      for channel in 0..<3 {
        let value = Int(bytes[i * 4 + channel])
        low[channel] = min(low[channel], value)
        high[channel] = max(high[channel], value)
        if high[channel] - low[channel] > 2 { return true }
      }
    }
    return false
  }

  /// Samples an image at 32x32 (mediapipeBackend.ts imageHasDetail): flat or blank inputs have no face detail.
  static func imageHasDetail(_ image: CGImage) -> Bool {
    guard let ctx = VisionImageSource.rgbaContext(width: 32, height: 32) else { return true }
    ctx.interpolationQuality = .low
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: 32, height: 32))
    guard let data = ctx.data else { return true }
    return hasFaceDetail(data, pixelCount: 32 * 32)
  }
}

enum VisionFaces {
  /// Mean x of a face's landmarks (0..1); non-finite points are skipped, a face with none sorts last (face/order.ts).
  static func centerX(_ face: [VisionPoint]) -> Double {
    let finite = face.filter { $0.x.isFinite }
    return finite.isEmpty ? .infinity : finite.reduce(0.0) { $0 + $1.x } / Double(finite.count)
  }

  /// Faces from the photo's left to its right; equal positions keep the detector's order (face/order.ts sortFacesLeftToRight).
  static func sortFacesLeftToRight(_ faces: [[VisionPoint]]) -> [[VisionPoint]] {
    let centers = faces.map(centerX)
    let order = faces.indices.sorted { lhs, rhs in
      centers[lhs] == centers[rhs] ? lhs < rhs : centers[lhs] < centers[rhs]
    }
    return order.map { faces[$0] }
  }

  /// Bounding box of the face mesh (first meshPointCount points); nil for short, non-finite or degenerate faces.
  /// The finite check covers the whole face (iris points 468-477 included) like faceDetection.ts bounds.
  static func bounds(_ face: [VisionPoint]) -> FaceCropRect? {
    let mesh = VisionConstants.meshPointCount
    guard face.count >= mesh, face.allSatisfy({ $0.x.isFinite && $0.y.isFinite }) else { return nil }
    let points = face.prefix(mesh)
    let xs = points.map(\.x)
    let ys = points.map(\.y)
    let left = xs.min() ?? 0
    let top = ys.min() ?? 0
    let width = (xs.max() ?? 0) - left
    let height = (ys.max() ?? 0) - top
    return width > 0.01 && height > 0.01 ? FaceCropRect(left: left, top: top, width: width, height: height) : nil
  }

  /// Intersection over the union area of two boxes (faceDetection.ts overlap).
  static func overlap(_ a: FaceCropRect, _ b: FaceCropRect) -> Double {
    let across = max(0, min(a.left + a.width, b.left + b.width) - max(a.left, b.left))
    let down = max(0, min(a.top + a.height, b.top + b.height) - max(a.top, b.top))
    let area = across * down
    return area / (a.width * a.height + b.width * b.height - area)
  }

  /// Maps a face found on a crop canvas back to normalized image coordinates (faceDetection.ts mapCropFace).
  static func mapCropFace(_ face: [VisionPoint], _ crop: FaceCropRect) -> [VisionPoint] {
    face.map { point in
      VisionPoint(
        x: crop.left + point.x * crop.width,
        y: crop.top + point.y * crop.height,
        z: point.z * crop.width,
        visibility: point.visibility)
    }
  }

  /// Expands a face box by 40% on every side, clamped to the image (faceDetection.ts padded).
  static func padded(_ box: FaceCropRect) -> FaceCropRect {
    let left = max(0, box.left - box.width * 0.4)
    let top = max(0, box.top - box.height * 0.4)
    return FaceCropRect(
      left: left, top: top,
      width: min(1, box.left + box.width * 1.4) - left,
      height: min(1, box.top + box.height * 1.4) - top)
  }

  /// Runs the crop scan and maps the found faces back to the image, dropping degenerate ones (scanMapped).
  static func scanMapped(_ scan: (FaceCropRect) throws -> [[VisionPoint]], _ crop: FaceCropRect) throws -> [[VisionPoint]] {
    try scan(crop).map { mapCropFace($0, crop) }.filter { bounds($0) != nil }
  }

  /// Small faces get a close-crop re-scan; an empty full-frame pass gets the region scan (refineFaceDetections).
  static func refineFaces(
    _ initial: [[VisionPoint]], size: Size, scan: (FaceCropRect) throws -> [[VisionPoint]]
  ) throws -> [[VisionPoint]] {
    if !initial.isEmpty {
      return try initial.map { face in
        guard let box = bounds(face),
              min(box.width * Double(size.width), box.height * Double(size.height)) < VisionConstants.refineMinPx else {
          return face
        }
        let candidates = try scanMapped(scan, padded(box))
        return candidates.first { candidate in
          bounds(candidate).map { overlap(box, $0) > 0.5 } ?? false
        } ?? face
      }
    }
    return try scanRegions(size: size, scan: scan)
  }

  /// Region scan over the center and four corner windows; up to maxFaces faces, deduped by overlap.
  static func scanRegions(size: Size, scan: (FaceCropRect) throws -> [[VisionPoint]]) throws -> [[VisionPoint]] {
    var regions: [FaceCropRect] = [FaceCropRect(left: 0.2, top: 0.2, width: 0.6, height: 0.6)]
    for top in [0.0, 0.45] {
      for left in [0.0, 0.45] {
        regions.append(FaceCropRect(left: left, top: top, width: 0.55, height: 0.55))
      }
    }
    var found: [[VisionPoint]] = []
    for crop in regions {
      for face in try scanMapped(scan, crop) {
        guard let box = bounds(face) else { continue }
        let duplicate = found.contains { prior in
          bounds(prior).map { overlap(box, $0) > 0.4 } ?? false
        }
        if !duplicate { found.append(face) }
        if found.count == VisionConstants.maxFaces { return found }
      }
    }
    return found
  }
}
