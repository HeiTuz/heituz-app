// Public entry point of the iOS detection core (SF-8): one image file in, the G3 .detect.bin bytes
// out, returned in memory. Golden files are written only by the DEBUG harness, never here. The
// three models must sit in the main bundle under the same basenames and bytes as the web assets:
// face_landmarker.task, pose_landmarker_full.task, selfie_multiclass_256x256.tflite.

import Foundation
import ImageIO
import UniformTypeIdentifiers

/// ObjC surface for the Nitro bridge: +[HeiTuzVision detectImage:error:] returns the .detect.bin bytes.
@objc(HeituzVision)
public final class HeituzVision: NSObject {
  /// Detects the image at "path" (Caches/Documents input) and returns its .detect.bin bytes (version 1).
  @objc(detectImage:error:)
  public static func detectImage(_ path: String) throws -> NSData {
    let source = try VisionImageSource(contentsOfFile: path)
    let detection = try VisionDetectionPipeline.detect(source: source)
    return try DetectBinEncoder.encode(detection) as NSData
  }

  /// Exports upright sRGB working pixels. The output PNG carries no source metadata.
  @objc(prepareImage:outputPath:error:)
  public static func prepareImage(_ path: String, outputPath: String) throws -> [NSNumber] {
    let source = try VisionImageSource(contentsOfFile: path)
    let bytes = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(bytes, UTType.png.identifier as CFString, 1, nil) else {
      throw VisionError.decode("cannot create the working image")
    }
    CGImageDestinationAddImage(destination, source.image, nil)
    guard CGImageDestinationFinalize(destination) else {
      throw VisionError.decode("cannot encode the working image")
    }
    try bytes.write(to: URL(fileURLWithPath: outputPath), options: .atomic)
    return [source.original.width, source.original.height, source.input.width, source.input.height]
      .map { NSNumber(value: $0) }
  }
}
