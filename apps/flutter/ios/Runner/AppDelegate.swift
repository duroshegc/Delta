import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var callPip: CallPip?
  private var callRing: CallRing?
  private var cameraCheck: CameraCheck?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    // Before anything else: a call may be the reason we were started.
    callRing = CallRing()
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    if let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "MoveReader") {
      registerMoveReader(registrar.messenger())
    }
    if let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "CameraCheck") {
      cameraCheck = CameraCheck(messenger: registrar.messenger())
    }
    if let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "CallPip") {
      callPip = CallPip(messenger: registrar.messenger())
    }
    if let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "CallRing") {
      callRing?.attach(registrar.messenger())
    }
  }

  /// See lib/features/profile/move_reader.dart.
  private func registerMoveReader(_ messenger: FlutterBinaryMessenger) {
    let work = DispatchQueue(label: "delta.move-reader", qos: .userInitiated)
    FlutterMethodChannel(name: "delta/move_reader", binaryMessenger: messenger)
      .setMethodCallHandler { call, result in
        guard call.method == "read", let picture = call.arguments as? [String: Any],
          let bytes = picture["bytes"] as? FlutterStandardTypedData,
          let width = picture["width"] as? Int, let height = picture["height"] as? Int,
          let bytesPerRow = picture["bytesPerRow"] as? Int
        else { return result(FlutterMethodNotImplemented) }
        work.async {
          let found = Result {
            try MoveReader.read(
              bytes: bytes.data, width: width, height: height, bytesPerRow: bytesPerRow)
          }
          DispatchQueue.main.async {
            switch found {
            case .success(let points): result(points)
            case .failure(let error):
              result(FlutterError(code: "vision", message: error.localizedDescription, details: nil))
            }
          }
        }
      }
  }
}
