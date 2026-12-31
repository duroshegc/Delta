import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

final callPipProvider = Provider<CallPip>((ref) => CallPip());

/// Keeps a call in a small window over other apps once you leave Delta. The
/// phone draws and moves that window: see CallPip.kt and CallPip.swift.
class CallPip {
  CallPip() {
    if (!works) return;
    _channel.setMethodCallHandler((call) async {
      switch (call.method) {
        case 'changed':
          final now = call.arguments as Map<Object?, Object?>;
          onChanged?.call(now['on']! as bool, now['camera']! as bool);
        case 'closed':
          onClosed?.call();
      }
    });
  }

  static const _channel = MethodChannel('delta/call_pip');

  static bool get works =>
      !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.iOS || defaultTargetPlatform == TargetPlatform.android);

  /// On Android the window shows our own screen, only very small. An iPhone
  /// draws the other person's video by itself.
  static bool get showsOurScreen => defaultTargetPlatform == TargetPlatform.android;

  /// The window opened or went away. The second tells whether your camera goes
  /// on in the meantime, which older iPhones do not allow.
  void Function(bool on, bool camera)? onChanged;

  /// They closed the window instead of coming back to Delta.
  VoidCallback? onClosed;

  /// Whether leaving Delta now opens the window. [trackId] is their video, and
  /// [label] what to show without one.
  Future<void> allow(bool on, {String? trackId, String label = ''}) =>
      _call('allow', {'on': on, 'trackId': trackId, 'label': label});

  /// Opens it right away. False where that is not possible.
  Future<bool> open() async => await _call('open') ?? false;

  Future<bool?> _call(String method, [Map<String, Object?>? arguments]) async {
    if (!works) return null;
    try {
      return await _channel.invokeMethod<bool>(method, arguments);
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    }
  }
}
