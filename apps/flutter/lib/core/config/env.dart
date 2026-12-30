import 'package:flutter/foundation.dart';

class Env {
  const Env._();

  static const String _envName = String.fromEnvironment('APP_ENV', defaultValue: '');
  static const String _configuredApiBaseUrl = String.fromEnvironment('API_BASE_URL', defaultValue: '');
  static const String _configuredWsUrl = String.fromEnvironment('WEBSOCKET_URL', defaultValue: '');
  static const String livekitUrl = String.fromEnvironment('LIVEKIT_URL', defaultValue: '');

  /// From the Firebase console. The app id differs between Android and iOS.
  static const String firebaseApiKey = String.fromEnvironment('FIREBASE_API_KEY');
  static const String firebaseAppId = String.fromEnvironment('FIREBASE_APP_ID');
  static const String firebaseSenderId = String.fromEnvironment('FIREBASE_SENDER_ID');
  static const String firebaseProjectId = String.fromEnvironment('FIREBASE_PROJECT_ID');
  static const bool hasFirebase = firebaseApiKey != '' &&
      firebaseAppId != '' &&
      firebaseSenderId != '' &&
      firebaseProjectId != '';

  /// Where the privacy policy and terms are published.
  static String get websiteUrl => _trimSlash(
        const String.fromEnvironment(
          'WEBSITE_URL',
          defaultValue: 'https://delta.crosswirex.app',
        ).trim(),
      );

  /// The same address as on the website.
  static const String supportEmail = 'admin@crosswirex.com';

  static String get environment {
    if (_envName == 'development' || _envName == 'staging' || _envName == 'production') {
      return _envName;
    }
    return kReleaseMode ? 'production' : 'development';
  }

  static bool get isProd => environment == 'production';

  /// For store builds that name no server, which would otherwise open to a blank screen.
  static const String _liveApiBaseUrl = 'https://delta-api.crosswirex.app';

  static String get _defaultDevApiBaseUrl {
    if (kIsWeb) return 'http://127.0.0.1:3000';
    return defaultTargetPlatform == TargetPlatform.android
        ? 'http://10.0.2.2:3000'
        : 'http://127.0.0.1:3000';
  }

  static String _trimSlash(String value) =>
      value.endsWith('/') ? value.substring(0, value.length - 1) : value;

  static String get apiBaseUrl {
    final trimmed = _configuredApiBaseUrl.trim();
    if (trimmed.isNotEmpty) return _trimSlash(trimmed);
    return kReleaseMode ? _liveApiBaseUrl : _defaultDevApiBaseUrl;
  }

  static String get websocketUrl {
    final trimmed = _configuredWsUrl.trim();
    if (trimmed.isNotEmpty) return trimmed;
    final wsBase = apiBaseUrl.replaceFirst(RegExp(r'^http'), 'ws');
    return '$wsBase/live-match/events';
  }

  static const Duration apiTimeout = Duration(seconds: 30);

  /// Videos take a while on a slow connection.
  static const Duration uploadTimeout = Duration(minutes: 5);
}
