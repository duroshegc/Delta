import CoreVideo
import Foundation
import Vision

/// Finds where the face and hands are in one picture of the verification
/// camera, with the Vision framework of the phone itself. The picture and the
/// points stay on the phone, and nothing is kept. It can't tell who someone is.
enum MoveReader {
  private static let joints: [VNHumanHandPoseObservation.JointName] = [
    .wrist,
    .thumbCMC, .thumbMP, .thumbIP, .thumbTip,
    .indexMCP, .indexPIP, .indexDIP, .indexTip,
    .middleMCP, .middlePIP, .middleDIP, .middleTip,
    .ringMCP, .ringPIP, .ringDIP, .ringTip,
    .littleMCP, .littlePIP, .littleDIP, .littleTip,
  ]

  /// Points in pixels from the top left. An unseen joint is (-1, -1).
  static func read(_ picture: CVPixelBuffer) throws -> [String: Any] {
    let width = Double(CVPixelBufferGetWidth(picture))
    let height = Double(CVPixelBufferGetHeight(picture))
    let faces = VNDetectFaceLandmarksRequest()
    let hands = VNDetectHumanHandPoseRequest()
    hands.maximumHandCount = 2
    try VNImageRequestHandler(cvPixelBuffer: picture, orientation: .up).perform([faces, hands])

    var result: [String: Any] = [:]
    let nearest = (faces.results ?? []).max { $0.boundingBox.width < $1.boundingBox.width }
    if let face = nearest, let marks = face.landmarks {
      let size = CGSize(width: width, height: height)
      func points(_ region: VNFaceLandmarkRegion2D?) -> [CGPoint] {
        (region?.pointsInImage(imageSize: size) ?? [])
          .map { CGPoint(x: $0.x, y: height - $0.y) }
      }
      func middle(_ points: [CGPoint]) -> CGPoint? {
        guard !points.isEmpty else { return nil }
        let count = Double(points.count)
        return CGPoint(
          x: points.reduce(0) { $0 + $1.x } / count, y: points.reduce(0) { $0 + $1.y } / count)
      }
      let eyes = [middle(points(marks.leftEye)), middle(points(marks.rightEye))]
        .compactMap { $0 }.sorted { $0.x < $1.x }
      let lips = points(marks.outerLips)
      let inner = points(marks.innerLips)
      let nose = points(marks.noseCrest).max { $0.y < $1.y } ?? middle(points(marks.nose))
      let chin = points(marks.faceContour).max { $0.y < $1.y }
      if eyes.count == 2, let nose, let chin, let lip = middle(lips), !inner.isEmpty {
        let across = lips.map(\.x)
        let gap = inner.map(\.y)
        result["face"] = [
          eyes[0].x, eyes[0].y, eyes[1].x, eyes[1].y, nose.x, nose.y, lip.x, lip.y,
          chin.x, chin.y, across.max()! - across.min()!, gap.max()! - gap.min()!,
        ].map(Double.init)
      }
    }
    result["hands"] = (hands.results ?? []).map { hand in
      joints.flatMap { joint -> [Double] in
        guard let point = try? hand.recognizedPoint(joint), point.confidence > 0.3 else {
          return [-1, -1]
        }
        return [point.location.x * width, (1 - point.location.y) * height]
      }
    }
    return result
  }

  /// Wraps the 32 bit BGRA bytes that the camera plugin hands out.
  static func read(bytes: Data, width: Int, height: Int, bytesPerRow: Int) throws -> [String: Any] {
    guard width > 0, height > 0, bytesPerRow >= width * 4, bytes.count >= bytesPerRow * height else {
      return [:]
    }
    var picture: CVPixelBuffer?
    CVPixelBufferCreate(
      nil, width, height, kCVPixelFormatType_32BGRA,
      [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &picture)
    guard let picture else { return [:] }
    CVPixelBufferLockBaseAddress(picture, [])
    let row = CVPixelBufferGetBytesPerRow(picture)
    if let target = CVPixelBufferGetBaseAddress(picture) {
      bytes.withUnsafeBytes { source in
        for line in 0..<height {
          memcpy(target + line * row, source.baseAddress! + line * bytesPerRow, width * 4)
        }
      }
    }
    CVPixelBufferUnlockBaseAddress(picture, [])
    return try read(picture)
  }
}
