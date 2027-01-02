import CoreML
import Flutter
import UIKit

/// Tells how likely a picture of your own camera shows nudity, with a model that
/// is part of the app. See lib/features/live_match/camera_check.dart.
final class CameraCheck {
  private static let side = 384
  private let work = DispatchQueue(label: "delta.camera-check", qos: .utility)
  private var model: MLModel?

  init(messenger: FlutterBinaryMessenger) {
    FlutterMethodChannel(name: "delta/camera_check", binaryMessenger: messenger)
      .setMethodCallHandler { [self] call, result in
        switch call.method {
        case "look":
          guard let file = call.arguments as? FlutterStandardTypedData else {
            return result(FlutterMethodNotImplemented)
          }
          work.async {
            let found = Result { try self.look(file.data) }
            DispatchQueue.main.async {
              switch found {
              case .success(let answer): result(answer)
              case .failure(let error):
                result(FlutterError(code: "coreml", message: error.localizedDescription, details: nil))
              }
            }
          }
        case "close":
          work.async {
            self.model = nil
            DispatchQueue.main.async { result(nil) }
          }
        default: result(FlutterMethodNotImplemented)
        }
      }
  }

  private struct Unreadable: Error {}

  /// From 0 to 1, and the picture, small enough to send.
  private func look(_ file: Data) throws -> [String: Any] {
    guard let picture = UIImage(data: file), let small = Self.smaller(picture), let whole = small.cgImage,
      let jpeg = small.jpegData(compressionQuality: 0.85)
    else { throw Unreadable() }
    let open = try model ?? Self.load()
    model = open
    // The model wants squares, so both ends of the picture are looked at.
    let size = min(whole.width, whole.height)
    let ends = [CGPoint.zero, CGPoint(x: whole.width - size, y: whole.height - size)]
    var score = 0.0
    for corner in ends[0] == ends[1] ? [ends[0]] : ends {
      guard let square = whole.cropping(to: CGRect(origin: corner, size: CGSize(width: size, height: size))) else {
        throw Unreadable()
      }
      let image = try MLFeatureValue(
        cgImage: square, pixelsWide: Self.side, pixelsHigh: Self.side,
        pixelFormatType: kCVPixelFormatType_32BGRA, options: nil)
      let input = try MLDictionaryFeatureProvider(dictionary: ["image": image])
      guard let scores = try open.prediction(from: input).featureValue(for: "scores")?.multiArrayValue else {
        throw Unreadable()
      }
      score = max(score, scores[0].doubleValue)
    }
    return ["score": score, "picture": FlutterStandardTypedData(bytes: jpeg)]
  }

  private static func load() throws -> MLModel {
    guard let url = Bundle.main.url(forResource: "CameraCheck", withExtension: "mlmodelc") else { throw Unreadable() }
    let settings = MLModelConfiguration()
    // An app in the background may not use the graphics chip, and a call goes on there.
    settings.computeUnits = .cpuOnly
    return try MLModel(contentsOf: url, configuration: settings)
  }

  /// At least as large as the model wants it, and no larger than needed.
  private static func smaller(_ picture: UIImage) -> UIImage? {
    let pixels = CGSize(width: picture.size.width * picture.scale, height: picture.size.height * picture.scale)
    let scale = min(1, 480 / min(pixels.width, pixels.height))
    let size = CGSize(width: (pixels.width * scale).rounded(), height: (pixels.height * scale).rounded())
    guard size.width >= 1, size.height >= 1 else { return nil }
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    return UIGraphicsImageRenderer(size: size, format: format).image { _ in
      picture.draw(in: CGRect(origin: .zero, size: size))
    }
  }
}
