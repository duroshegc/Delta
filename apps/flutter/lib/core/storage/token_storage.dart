import 'dart:math';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class TokenStorage {
  TokenStorage([FlutterSecureStorage? storage])
      : _storage = storage ?? const FlutterSecureStorage();

  final FlutterSecureStorage _storage;

  static const _accessKey = 'delta.access_token';
  static const _refreshKey = 'delta.refresh_token';

  static const _phoneKey = 'delta.phone_id';

  Future<String?>? _phoneId;

  /// A random id that stays when someone signs out, so that the server can tell
  /// that two accounts share this phone. Null when it cannot be saved.
  Future<String?> getPhoneId() => _phoneId ??= _loadPhoneId();

  Future<String?> _loadPhoneId() async {
    try {
      final saved = await _storage.read(key: _phoneKey);
      if (saved != null && saved.isNotEmpty) return saved;
      final random = Random.secure();
      final id = [
        for (var i = 0; i < 16; i++) random.nextInt(256).toRadixString(16).padLeft(2, '0'),
      ].join();
      await _storage.write(key: _phoneKey, value: id);
      return id;
    } catch (_) {
      _phoneId = null;
      return null;
    }
  }

  Future<String?> getAccessToken() => _storage.read(key: _accessKey);

  Future<String?> getRefreshToken() => _storage.read(key: _refreshKey);

  Future<void> setTokens({
    required String accessToken,
    required String refreshToken,
  }) async {
    // Refresh token first: it can only be used once, so losing it is worse.
    await _storage.write(key: _refreshKey, value: refreshToken);
    await _storage.write(key: _accessKey, value: accessToken);
  }

  Future<void> clear() async {
    await _storage.delete(key: _accessKey);
    await _storage.delete(key: _refreshKey);
  }
}
