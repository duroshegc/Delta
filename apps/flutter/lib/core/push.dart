import 'dart:async';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/live_match/call_ring.dart';
import '../features/settings/settings_api.dart';
import 'config/env.dart';
import 'firebase.dart';

final pushProvider = Provider<Push>((ref) => Push(ref.watch(settingsApiProvider), ref.watch(callRingProvider)));

/// Notifications for when the app is closed. Does nothing in builds without the
/// Firebase settings; see "Push notifications" in README.md.
class Push {
  Push(this._api, this._ring);

  final SettingsApi _api;
  final CallRing _ring;
  final _listeners = <StreamSubscription<dynamic>>[];
  String? _token;

  static bool get _ios => defaultTargetPlatform == TargetPlatform.iOS;

  /// Once someone is signed in. [open] shows the screen a notification is about.
  Future<void> start(void Function(String route) open) async {
    if (!Env.hasFirebase || _listeners.isNotEmpty) return;
    try {
      await startFirebase();
      final messaging = FirebaseMessaging.instance;
      void follow(RemoteMessage? message) {
        final route = message?.data['route'];
        if (route is String && route.startsWith('/')) open(route);
      }

      // Installation ids are replacing tokens, but have to be switched on and are
      // not what our API sends to.
      _listeners
        // ignore: deprecated_member_use
        ..add(messaging.onTokenRefresh.listen(_register))
        ..add(FirebaseMessaging.onMessageOpenedApp.listen(follow));
      follow(await messaging.getInitialMessage());
      final allowed = await messaging.requestPermission();
      if (allowed.authorizationStatus == AuthorizationStatus.denied) return;
      // Off until now, so that no token is made before someone allows it.
      await messaging.setAutoInitEnabled(true);
      // ignore: deprecated_member_use
      final token = await messaging.getToken();
      if (token == null) return;
      // Apple's address for calls can come a moment later than this.
      _ring.onToken = () {
        if (_token case final token?) _register(token);
      };
      await _register(token);
    } catch (error) {
      // Offline, or a phone without Google services. Tried again at the next start.
      debugPrint('Push notifications are off: $error');
    }
  }

  Future<void> _register(String token) async {
    try {
      await _api.registerDevice(token, ios: _ios, voipToken: await _ring.token());
      _token = token;
    } catch (error) {
      debugPrint('Could not register for push notifications: $error');
    }
  }

  /// Before signing out, so the next person on this phone gets nothing of theirs.
  Future<void> stop() async {
    for (final listener in _listeners) {
      await listener.cancel();
    }
    _listeners.clear();
    _ring.onToken = null;
    final token = _token;
    _token = null;
    if (token == null) return;
    try {
      await _api.removeDevice(token).timeout(const Duration(seconds: 5));
    } catch (_) {
      // Sign out anyway. A new sign-in on this phone takes the token over.
    }
  }
}
