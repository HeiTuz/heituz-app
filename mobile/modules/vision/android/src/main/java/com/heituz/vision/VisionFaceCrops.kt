package com.heituz.vision

object VisionFaceCrops {
  fun faceBox(face: List<VisionPoint>): FaceCropRect? {
    val mesh = VisionConstants.MESH_POINT_COUNT
    if (face.size < mesh) return null
    var left = Double.POSITIVE_INFINITY
    var top = Double.POSITIVE_INFINITY
    var right = Double.NEGATIVE_INFINITY
    var bottom = Double.NEGATIVE_INFINITY
    for (i in 0 until mesh) {
      val point = face[i]
      if (!point.x.isFinite() || !point.y.isFinite()) return null
      if (point.x < left) left = point.x
      if (point.x > right) right = point.x
      if (point.y < top) top = point.y
      if (point.y > bottom) bottom = point.y
    }
    val width = right - left
    val height = bottom - top
    return if (width > 0.01 && height > 0.01) FaceCropRect(left, top, width, height) else null
  }

  fun isSmallFace(box: FaceCropRect): Boolean {
    return minOf(box.width, box.height) * VisionConstants.MASK_SIZE < VisionConstants.SMALL_FACE_GRID_PX
  }

  fun cropRect(box: FaceCropRect, size: VisionSize): FaceCropRect {
    val w = size.width.toDouble()
    val h = size.height.toDouble()
    val side = minOf(maxOf(box.width * w, box.height * h) * VisionConstants.FACE_CROP_SCALE, w, h)
    val cx = (box.left + box.width / 2.0) * w
    val cy = (box.top + box.height / 2.0) * h
    val left = maxOf(0.0, minOf(w - side, cx - side / 2.0))
    val top = maxOf(0.0, minOf(h - side, cy - side / 2.0))
    return FaceCropRect(left / w, top / h, side / w, side / h)
  }

  fun containsBox(crop: FaceCropRect, box: FaceCropRect): Boolean {
    val edge = 1e-6
    return crop.left <= box.left + edge &&
      crop.top <= box.top + edge &&
      crop.left + crop.width >= box.left + box.width - edge &&
      crop.top + crop.height >= box.top + box.height - edge
  }

  fun select(faces: List<List<VisionPoint>>, size: VisionSize, max: Int): List<FaceCropEntry> {
    val picked = mutableListOf<FaceCropEntry>()
    for ((faceIndex, face) in faces.withIndex()) {
      if (picked.size >= max) break
      val box = faceBox(face) ?: continue
      if (!isSmallFace(box)) continue
      val crop = cropRect(box, size)
      if (containsBox(crop, box)) {
        picked.add(FaceCropEntry(faceIndex, crop))
      }
    }
    return picked
  }
}
