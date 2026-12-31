import AVFoundation
import CallKit
import Flutter
import PushKit
import UIKit

/// Rings like a phone call while Delta is closed or behind other apps. Apple starts us
/// for it, often without a screen, so none of this may wait for Flutter. It only rings:
/// once answered, the call itself runs in Delta. See lib/features/live_match/call_ring.dart.
final class CallRing: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
  private struct Call {
    let sessionId: String
    let declineUrl: URL?
  }

  private let registry = PKPushRegistry(queue: .main)
  private let provider: CXProvider
  private var channel: FlutterMethodChannel?
  private var token: String?
  private var calls: [UUID: Call] = [:]
  /// Answered or turned down in Delta itself. Its push may still be on the way.
  private var finished = Set<String>()
  /// Answered here, and not yet handed to Delta
  private var answered: String?
  private var audioIsOn = false

  override init() {
    let configuration = CXProviderConfiguration()
    configuration.supportsVideo = true
    configuration.maximumCallGroups = 1
    configuration.maximumCallsPerCallGroup = 1
    configuration.supportedHandleTypes = [.generic]
    // The chat already shows who called. Who you date stays out of the phone's list.
    configuration.includesCallsInRecents = false
    provider = CXProvider(configuration: configuration)
    super.init()
    provider.setDelegate(self, queue: .main)
    registry.delegate = self
    registry.desiredPushTypes = [.voIP]
    NotificationCenter.default.addObserver(
      self, selector: #selector(handOver), name: UIApplication.didBecomeActiveNotification,
      object: nil)
  }

  func attach(_ messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: "delta/call_ring", binaryMessenger: messenger)
    channel.setMethodCallHandler { [weak self] call, result in
      guard let self else { return result(nil) }
      switch call.method {
      case "start":
        self.channel = channel
        for ringing in self.calls.values {
          channel.invokeMethod("ringing", arguments: ringing.sessionId)
        }
        self.handOver()
        result(nil)
      case "token":
        result(self.token)
      case "end":
        if let sessionId = call.arguments as? String { self.end(sessionId) }
        result(nil)
      default:
        result(FlutterMethodNotImplemented)
      }
    }
  }

  // MARK: Pushes

  func pushRegistry(
    _: PKPushRegistry, didUpdate credentials: PKPushCredentials, for _: PKPushType
  ) {
    token = credentials.token.map { String(format: "%02x", $0) }.joined()
    channel?.invokeMethod("token", arguments: nil)
  }

  func pushRegistry(_: PKPushRegistry, didInvalidatePushTokenFor _: PKPushType) {
    token = nil
  }

  /// iOS stops delivering these to apps that do not report a call for each one, so
  /// news of a call that is over is reported too, and ended at once.
  func pushRegistry(
    _: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for _: PKPushType,
    completion: @escaping () -> Void
  ) {
    let data = payload.dictionaryPayload
    let sessionId = data["sessionId"] as? String ?? ""
    let id = Self.uuid(for: sessionId)
    let hungUp = data["type"] as? String == "call_ended"
    let left = Double(data["until"] as? String ?? "").map { $0 / 1000 - Date().timeIntervalSince1970 } ?? 0
    let over = hungUp || left <= 0 || finished.contains(sessionId)

    let update = CXCallUpdate()
    let name = data["callerName"] as? String ?? "Delta"
    update.remoteHandle = CXHandle(type: .generic, value: name)
    update.localizedCallerName = name
    update.hasVideo = true
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false

    if !over {
      calls[id] = Call(
        sessionId: sessionId,
        declineUrl: (data["declineUrl"] as? String).flatMap(URL.init(string:)))
      channel?.invokeMethod("ringing", arguments: sessionId)
    }
    provider.reportNewIncomingCall(with: id, update: update) { [weak self] error in
      if over {
        self?.stop(id, hungUp ? .remoteEnded : .unanswered)
      } else if error != nil {
        // Do Not Disturb, for example. Delta still shows it when it is open.
        self?.calls[id] = nil
        self?.channel?.invokeMethod("silent", arguments: sessionId)
      } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + left) {
          if self?.calls[id] != nil { self?.stop(id, .unanswered) }
        }
      }
      completion()
    }
  }

  // MARK: The iPhone's call screen

  func provider(_: CXProvider, perform action: CXAnswerCallAction) {
    guard let call = calls[action.callUUID] else { return action.fail() }
    answered = call.sessionId
    action.fulfill()
    handOver()
  }

  /// Turned down, or hung up before Delta had opened.
  func provider(_: CXProvider, perform action: CXEndCallAction) {
    if let call = calls.removeValue(forKey: action.callUUID) {
      if answered == call.sessionId { answered = nil }
      finished.insert(call.sessionId)
      if let url = call.declineUrl { decline(url) }
    }
    action.fulfill()
  }

  func provider(_: CXProvider, didActivate _: AVAudioSession) {
    audioIsOn = true
  }

  func provider(_: CXProvider, didDeactivate _: AVAudioSession) {
    audioIsOn = false
    if calls.isEmpty { deliver() }
  }

  func providerDidReset(_: CXProvider) {
    calls.removeAll()
    answered = nil
  }

  // MARK: Handing over

  /// Delta can take the call once it is on the screen. The iPhone's call has to end
  /// first, because it switches the sound off as it goes.
  @objc private func handOver() {
    guard let sessionId = answered, channel != nil,
      UIApplication.shared.applicationState == .active
    else { return }
    let id = Self.uuid(for: sessionId)
    if calls.removeValue(forKey: id) != nil {
      provider.reportCall(with: id, endedAt: nil, reason: .remoteEnded)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + (audioIsOn ? 1.5 : 0.3)) { [weak self] in
      self?.deliver()
    }
  }

  private func deliver() {
    guard let sessionId = answered, let channel,
      UIApplication.shared.applicationState == .active
    else { return }
    answered = nil
    finished.insert(sessionId)
    channel.invokeMethod("answered", arguments: sessionId)
  }

  private func end(_ sessionId: String) {
    finished.insert(sessionId)
    let id = Self.uuid(for: sessionId)
    if calls[id] != nil { stop(id, .answeredElsewhere) }
  }

  private func stop(_ id: UUID, _ reason: CXCallEndedReason) {
    if let call = calls.removeValue(forKey: id), answered == call.sessionId { answered = nil }
    provider.reportCall(with: id, endedAt: nil, reason: reason)
  }

  private func decline(_ url: URL) {
    var request = URLRequest(url: url, timeoutInterval: 15)
    request.httpMethod = "POST"
    let app = UIApplication.shared
    var task = UIBackgroundTaskIdentifier.invalid
    let done = {
      if task != .invalid { app.endBackgroundTask(task) }
      task = .invalid
    }
    task = app.beginBackgroundTask(expirationHandler: done)
    // If it fails, the call just rings out on the other side.
    URLSession.shared.dataTask(with: request) { _, _, _ in DispatchQueue.main.async(execute: done) }
      .resume()
  }

  /// Our ids are 24 hexadecimal digits, a UUID has 32. The same call always gets the same one.
  private static func uuid(for sessionId: String) -> UUID {
    let hex = Array(String(repeating: "0", count: max(0, 32 - sessionId.count)) + sessionId)
    let parts = [0..<8, 8..<12, 12..<16, 16..<20, 20..<32].map { String(hex[$0]) }
    return UUID(uuidString: parts.joined(separator: "-")) ?? UUID()
  }
}
