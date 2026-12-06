// Face crop passes for small faces (web: faceSegmentation.ts). A face whose box has too few pixels on
// the 256 mask grid gets its own square crop, so the segmenter describes hair, eyes and lips instead
// of one gray blob.

import Foundation

enum VisionFaceCrops {
  /// Bounding box over the face mesh points (faceSegmentation.ts faceBox).
  static func faceBox(_ face: [VisionPoint]) -> FaceCropRect? {
    let mesh = VisionConstants.meshPointCount
    guard face.count >= mesh else { return nil }
    var left = Double.infinity, top = Double.infinity
    var right = -Double.infinity, bottom = -Double.infinity
    for i in 0..<mesh {
      let point = face[i]
      guard point.x.isFinite && point.y.isFinite else { return nil }
      left = min(left, point.x)
      right = max(right, point.x)
      top = min(top, point.y)
      bottom = max(bottom, point.y)
    }
    return right - left > 0.01 && bottom - top > 0.01
      ? FaceCropRect(left: left, top: top, width: right - left, height: bottom - top) : nil
  }

  /// True when the face box has too few pixels on the 256 grid for the global mask to describe its parts.
  static func isSmallFace(_ box: FaceCropRect) -> Bool {
    min(box.width, box.height) * Double(VisionConstants.maskSize) < Double(VisionConstants.smallFaceGridPx)
  }

  /// Square crop centered on the face box, faceCropScale times its longer side, shifted inside the image (faceCropRect).
  static func cropRect(_ box: FaceCropRect, _ size: Size) -> FaceCropRect {
    let w = Double(size.width)
    let h = Double(size.height)
    let side = min(max(box.width * w, box.height * h) * VisionConstants.faceCropScale, w, h)
    let cx = (box.left + box.width / 2) * w
    let cy = (box.top + box.height / 2) * h
    let left = max(0, min(w - side, cx - side / 2))
    let top = max(0, min(h - side, cy - side / 2))
    return FaceCropRect(left: left / w, top: top / h, width: side / w, height: side / h)
  }

  /// A square crop shorter than the face box would show only part of that face, so such a face keeps the global map.
  static func containsBox(_ crop: FaceCropRect, _ box: FaceCropRect) -> Bool {
    let edge = 1e-6
    return crop.left <= box.left + edge && crop.top <= box.top + edge
      && crop.left + crop.width >= box.left + box.width - edge
      && crop.top + crop.height >= box.top + box.height - edge
  }

  /// Up to max small faces, in detection order, with the crop each one needs (selectFaceCrops).
  static func select(_ faces: [[VisionPoint]], size: Size, max: Int) -> [FaceCropEntry] {
    var picked: [FaceCropEntry] = []
    for (faceIndex, face) in faces.enumerated() {
      guard picked.count < max, let box = faceBox(face), isSmallFace(box) else { continue }
      let crop = cropRect(box, size)
      if containsBox(crop, box) {
        picked.append(FaceCropEntry(faceIndex: faceIndex, crop: crop))
      }
    }
    return picked
  }
}
