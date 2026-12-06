// Decodes one image file for the detection core (web: decodeInWorker.ts + imageHeader.ts). The size
// comes from the ImageIO properties, EXIF orientation is applied, and the image is rendered into an
// RGBA CGImage at the maxEdge-scaled input size, so every later stage (detail sample, crop renders,
// MediaPipe) works off one buffer.

import CoreGraphics
import Foundation
import ImageIO
import VisionJpeg

final class VisionImageSource {
  /// Natural size of the source image after EXIF orientation.
  let original: Size
  /// Size actually fed to the models (long side <= maxEdge).
  let input: Size
  /// RGBA (premultiplied, sRGB) rendering of the input image.
  let image: CGImage

  init(contentsOfFile path: String) throws {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else {
      throw VisionError.decode("cannot open \(path)")
    }
    let file = try VisionImageSource.fileHeader(source)
    original = VisionImageSource.orientedSize(file.width, file.height, file.orientation)
    let scaled = try scaleToMaxEdge(original.width, original.height, VisionConstants.maxEdge)
    input = Size(width: scaled.width, height: scaled.height)
    guard let full = try VisionImageSource.decodePixelData(source, path: path, original: original, input: input) else {
      throw VisionError.decode("the image could not be decoded")
    }
    guard let rendered = VisionImageSource.renderRGBA(full, width: input.width, height: input.height) else {
      throw VisionError.decode("the image could not be rendered at \(input.width)x\(input.height)")
    }
    image = rendered
  }

  /// Renders a (possibly fractional) region of "image" into an RGBA image of dstWidth x dstHeight.
  /// Coordinates follow the web canvas drawImage basis: x0/y0 are top-left pixel offsets, so the
  /// region (x0, y0, width, height) lands on the whole output canvas. CGContext y grows upward,
  /// and after scaleBy the CTM applies translateBy to the point first, so the offset the draw needs
  /// is the crop's bottom edge measured from the image's bottom in image pixel units (y0 + height - image.height).
  func renderCropRegion(x0: Double, y0: Double, width: Double, height: Double, dstWidth: Int, dstHeight: Int) -> CGImage? {
    guard dstWidth > 0, dstHeight > 0, width > 0, height > 0,
          let ctx = VisionImageSource.rgbaContext(width: dstWidth, height: dstHeight) else {
      return nil
    }
    ctx.interpolationQuality = .high
    ctx.scaleBy(x: CGFloat(dstWidth) / CGFloat(width), y: CGFloat(dstHeight) / CGFloat(height))
    ctx.translateBy(x: -CGFloat(x0), y: CGFloat(y0) + CGFloat(height) - CGFloat(image.height))
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: CGFloat(image.width), height: CGFloat(image.height)))
    return ctx.makeImage()
  }

  /// What the image file says about itself, from ImageIO properties (imageHeader.ts readImageHeader).
  private static func fileHeader(_ source: CGImageSource) throws -> (width: Int, height: Int, orientation: Int) {
    guard let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any],
          let width = props[kCGImagePropertyPixelWidth as String] as? Int,
          let height = props[kCGImagePropertyPixelHeight as String] as? Int else {
      throw VisionError.decode("the image size is unavailable")
    }
    let orientation = props[kCGImagePropertyOrientation as String] as? Int ?? 1
    return (width, height, orientation)
  }

  /// A JPEG turned a quarter by its EXIF orientation (5-8) swaps width and height (imageHeader.ts orientedSize).
  private static func orientedSize(_ width: Int, _ height: Int, _ orientation: Int) -> Size {
    orientation >= 5 && orientation <= 8
      ? Size(width: height, height: width)
      : Size(width: width, height: height)
  }

  /// Decodes the pixel data upright at the size the models need. JPEGs that
  /// need no resample (full size within maxEdge - the G3 originals) go through
  /// the Skia codec inside RN Skia's Skia library (the same library the color
  /// pass renders with), chosen because the previous ImageIO decode drifted
  /// from the web pipeline's Chrome decode. Every other format - and every
  /// JPEG that needs shrinking, corrupt files included - keeps the ImageIO
  /// thumbnail path with its original decode policy.
  private static func decodePixelData(_ source: CGImageSource, path: String, original: Size, input: Size) -> CGImage? {
    let uti = CGImageSourceGetType(source) as String? ?? ""
    if uti == "public.jpeg", original.width == input.width, original.height == input.height {
      if let decoded = VisionImageSource.decodeSkiaJpeg(path: path),
         decoded.width == input.width, decoded.height == input.height {
        return decoded
      }
    }
    return VisionImageSource.decodeImageIO(source, maxPx: max(input.width, input.height))
  }

  /// Decodes a JPEG with the Skia codec inside RN Skia's Skia static library
  /// (the same library the color pass renders with) at full size, with the
  /// EXIF orientation applied by the codec's own origin handling. The decode
  /// fails for files beyond maxEdge, which the caller renders through the
  /// ImageIO thumbnail path instead. Returns the codec's sRGB RGBA pixels
  /// wrapped in a CGImage; the caller's single render pass turns them into
  /// the premultiplied working image.
  private static func decodeSkiaJpeg(path: String) -> CGImage? {
    var decoded = VisionJpegImage()
    guard vision_jpeg_decode(path, Int32(VisionConstants.maxEdge), &decoded) == VISION_JPEG_OK else {
      vision_jpeg_free(&decoded)
      return nil
    }
    defer { vision_jpeg_free(&decoded) }
    // The codec already converted the pixels to sRGB; tag the image sRGB so
    // the caller's render copies without any further color change. The buffer
    // is width * height * 4 with both sides <= maxEdge, so the product cannot
    // overflow Int on the 64-bit targets this package builds.
    let width = Int(decoded.width)
    let height = Int(decoded.height)
    let pixelCount = width * height
    guard pixelCount > 0, width <= VisionConstants.maxEdge, height <= VisionConstants.maxEdge,
          let space = CGColorSpace(name: CGColorSpace.sRGB) else {
      return nil
    }
    // The C buffer is malloc'd; hand it to the CGImage provider without a
    // copy and free it through Data's custom deallocator. Null the C pointer
    // first so the deferred C free above releases nothing twice.
    let buffer = UnsafeMutableRawPointer(decoded.rgba!)
    decoded.rgba = nil
    guard let provider = CGDataProvider(data: Data(
      bytesNoCopy: buffer,
      count: pixelCount * 4,
      deallocator: .custom { pointer, _ in free(pointer) }) as CFData),
          let raw = CGImage(
            width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
            bytesPerRow: width * 4, space: space, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent) else {
      return nil
    }
    return raw
  }

  /// Decodes the image upright (EXIF transform applied), longest side capped at maxPx.
  private static func decodeImageIO(_ source: CGImageSource, maxPx: Int) -> CGImage? {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPx,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }

  /// Draws any CGImage into a fresh RGBA sRGB context with high-quality resampling.
  static func renderRGBA(_ source: CGImage, width: Int, height: Int) -> CGImage? {
    guard let ctx = rgbaContext(width: width, height: height) else { return nil }
    ctx.interpolationQuality = .high
    ctx.draw(source, in: CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height)))
    return ctx.makeImage()
  }

  /// RGBA 8-bit premultiplied sRGB bitmap context (MediaPipe wants RGB with an alpha channel).
  static func rgbaContext(width: Int, height: Int) -> CGContext? {
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
    return CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
      space: colorSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  }
}
