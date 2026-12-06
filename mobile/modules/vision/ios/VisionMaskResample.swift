// Area-average resampling of one segmentation plane (web: detectScale.ts resampleMask). Averages when
// shrinking and interpolates when enlarging, so masks written to .detect.bin sit on the fixed 256 grid
// no matter what resolution the segmenter returned.

import Foundation
import MediaPipeTasksVision

enum VisionMaskResample {
  /// Copies one MediaPipe confidence plane to the fixed 256x256 grid (mediapipeBackend.ts readMasks).
  static func maskPlane(_ mask: Mask) throws -> [Float] {
    let count = mask.width * mask.height
    let data = mask.float32Data
    let source = Array(UnsafeBufferPointer(start: data, count: count))
    return resample(source, srcW: mask.width, srcH: mask.height, dstW: VisionConstants.maskSize, dstH: VisionConstants.maskSize)
  }

  /// Area-average resampling of a single-channel map. Averages when shrinking and interpolates when enlarging.
  static func resample(_ src: [Float], srcW: Int, srcH: Int, dstW: Int, dstH: Int) -> [Float] {
    if srcW == dstW && srcH == dstH { return src }
    var out = [Float](repeating: 0, count: dstW * dstH)
    let xScale = Double(srcW) / Double(dstW)
    let yScale = Double(srcH) / Double(dstH)
    for y in 0..<dstH {
      let sy0 = Double(y) * yScale
      let sy1 = Double(y + 1) * yScale
      for x in 0..<dstW {
        out[y * dstW + x] = boxAverage(src, srcW, srcH, Double(x) * xScale, sy0, Double(x + 1) * xScale, sy1)
      }
    }
    return out
  }

  private static func boxAverage(_ src: [Float], _ w: Int, _ h: Int, _ x0: Double, _ y0: Double, _ x1: Double, _ y1: Double) -> Float {
    // Enlarging: the box is narrower than one source pixel, so sample around its center bilinearly instead.
    if x1 - x0 < 1 || y1 - y0 < 1 {
      return bilinear(src, w, h, (x0 + x1) / 2 - 0.5, (y0 + y1) / 2 - 0.5)
    }
    var sum = 0.0
    var weight = 0.0
    for sy in Int(y0.rounded(.down))..<min(h, Int(y1.rounded(.up))) {
      let wy = min(Double(sy + 1), y1) - max(Double(sy), y0)
      for sx in Int(x0.rounded(.down))..<min(w, Int(x1.rounded(.up))) {
        let wx = min(Double(sx + 1), x1) - max(Double(sx), x0)
        sum += Double(src[sy * w + sx]) * wx * wy
        weight += wx * wy
      }
    }
    return weight > 0 ? Float(sum / weight) : 0
  }

  private static func bilinear(_ src: [Float], _ w: Int, _ h: Int, _ fx: Double, _ fy: Double) -> Float {
    let x = min(Double(w - 1), max(0, fx))
    let y = min(Double(h - 1), max(0, fy))
    let x0 = Int(x.rounded(.down))
    let y0 = Int(y.rounded(.down))
    let x1 = min(w - 1, x0 + 1)
    let y1 = min(h - 1, y0 + 1)
    let tx = x - Double(x0)
    let ty = y - Double(y0)
    let top = Double(src[y0 * w + x0]) * (1 - tx) + Double(src[y0 * w + x1]) * tx
    let bottom = Double(src[y1 * w + x0]) * (1 - tx) + Double(src[y1 * w + x1]) * tx
    return Float(top * (1 - ty) + bottom * ty)
  }
}
