import AVFoundation
import AVKit
import Flutter
import UIKit
import WebRTC
import flutter_webrtc

/// Shows the other person in a small window over other apps during a call. See
/// lib/features/live_match/call_pip.dart.
final class CallPip: NSObject, AVPictureInPictureControllerDelegate {
  private let channel: FlutterMethodChannel
  private var controller: AVPictureInPictureController?
  private let content = AVPictureInPictureVideoCallViewController()
  private let video = FlutterRTCVideoPlatformView(frame: .zero)
  private let label = UILabel()
  private lazy var renderer = Renderer(view: video)
  private var track: RTCVideoTrack?
  /// They tapped the window to come back, rather than closing it.
  private var returning = false

  init(messenger: FlutterBinaryMessenger) {
    channel = FlutterMethodChannel(name: "delta/call_pip", binaryMessenger: messenger)
    super.init()
    content.preferredContentSize = CGSize(width: 1080, height: 1920)
    content.view.backgroundColor = UIColor(red: 0.14, green: 0.06, blue: 0.10, alpha: 1)
    label.textColor = .white
    label.textAlignment = .center
    label.numberOfLines = 0
    label.font = .preferredFont(forTextStyle: .footnote)
    for view in [label, video] as [UIView] {
      view.frame = content.view.bounds
      view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      content.view.addSubview(view)
    }
    channel.setMethodCallHandler { [weak self] call, result in
      switch call.method {
      case "allow":
        let now = call.arguments as? [String: Any]
        self?.allow(
          now?["on"] as? Bool ?? false, trackId: now?["trackId"] as? String,
          text: now?["label"] as? String)
        result(AVPictureInPictureController.isPictureInPictureSupported())
      case "open":
        // iPhones only open it when the app is left.
        result(false)
      default:
        result(FlutterMethodNotImplemented)
      }
    }
    NotificationCenter.default.addObserver(
      self, selector: #selector(cameBack), name: UIApplication.didBecomeActiveNotification,
      object: nil)
  }

  private func allow(_ on: Bool, trackId: String?, text: String?) {
    label.text = text
    show(on ? trackId : nil)
    guard on else {
      controller?.stopPictureInPicture()
      controller?.delegate = nil
      controller = nil
      return
    }
    if controller == nil, AVPictureInPictureController.isPictureInPictureSupported(),
      let source = screen
    {
      let next = AVPictureInPictureController(
        contentSource: .init(activeVideoCallSourceView: source, contentViewController: content))
      next.canStartPictureInPictureAutomaticallyFromInline = true
      next.delegate = self
      controller = next
    }
    keepCamera()
  }

  private func show(_ trackId: String?) {
    let next = trackId.flatMap {
      FlutterWebRTCPlugin.sharedSingleton()?.remoteTrack(forId: $0) as? RTCVideoTrack
    }
    video.isHidden = next == nil
    guard next !== track else { return }
    track?.remove(renderer)
    next?.add(renderer)
    track = next
  }

  private var screen: UIView? {
    UIApplication.shared.connectedScenes
      .compactMap { ($0 as? UIWindowScene)?.keyWindow?.rootViewController?.view }
      .first
  }

  /// Lets your camera go on behind the window, where the iPhone allows it.
  @discardableResult
  private func keepCamera() -> Bool {
    guard #available(iOS 16.0, *),
      let session = FlutterWebRTCPlugin.sharedSingleton()?.videoCapturer?.captureSession,
      session.isMultitaskingCameraAccessSupported
    else { return false }
    if !session.isMultitaskingCameraAccessEnabled {
      session.beginConfiguration()
      session.isMultitaskingCameraAccessEnabled = true
      session.commitConfiguration()
    }
    return true
  }

  @objc private func cameBack() {
    controller?.stopPictureInPicture()
  }

  func pictureInPictureControllerWillStartPictureInPicture(_: AVPictureInPictureController) {
    returning = false
    channel.invokeMethod("changed", arguments: ["on": true, "camera": keepCamera()])
  }

  func pictureInPictureController(
    _: AVPictureInPictureController,
    restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler:
      @escaping (Bool) -> Void
  ) {
    returning = true
    completionHandler(true)
  }

  func pictureInPictureControllerDidStopPictureInPicture(_: AVPictureInPictureController) {
    channel.invokeMethod("changed", arguments: ["on": false, "camera": true])
    if !returning && UIApplication.shared.applicationState == .background {
      channel.invokeMethod("closed", arguments: nil)
    }
  }
}

private final class Renderer: NSObject, RTCVideoRenderer {
  init(view: FlutterRTCVideoPlatformView) { self.view = view }

  private let view: FlutterRTCVideoPlatformView

  func setSize(_ size: CGSize) {}

  func renderFrame(_ frame: RTCVideoFrame?) { view.renderFrame(frame) }
}
