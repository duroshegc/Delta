import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

final callRingProvider = Provider<CallRing>((ref) => CallRing());

/// Calls that ring while Delta is closed or behind other apps. The phone does that
/// without us, from a push: see CallRing.swift and CallRing.kt. On iPhones it also
/// does so while Delta is open, because Apple allows nothing else.
class CallRing {
  static const _channel = MethodChannel('delta/call_ring');

  static bool get works =>
      !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.iOS || defaultTargetPlatform == TargetPlatform.android);

  /// Apple gave this phone a new address for calls.
  VoidCallback? onToken;

  /// Starts listening. [onAnswered] is also told about a call that was answered
  /// before Delta had opened, and [onRinging] whether the phone rings for a call now.
  void start({
    required void Function(String sessionId) onAnswered,
    required void Function(String sessionId, bool ringing) onRinging,
  }) {
    if (!works) return;
    _channel.setMethodCallHandler((call) async {
      switch (call.method) {
        case 'answered':
          onAnswered(call.arguments as String);
        case 'ringing':
          onRinging(call.arguments as String, true);
        case 'silent':
          onRinging(call.arguments as String, false);
        case 'token':
          onToken?.call();
      }
    });
    _call<void>('start').ignore();
  }

  /// Where Apple sends calls for this phone. Null on Android, which needs none.
  Future<String?> token() => _call<String>('token');

  /// Answered or turned down in Delta itself.
  void end(String sessionId) => _call<void>('end', sessionId).ignore();

  Future<T?> _call<T>(String method, [Object? arguments]) async {
    if (!works) return null;
    try {
      return await _channel.invokeMethod<T>(method, arguments);
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    }
  }
}
