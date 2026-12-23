import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/providers.dart';

class UserPreferences {
  const UserPreferences({
    this.showDistance = true,
  });

  final bool showDistance;

  factory UserPreferences.fromJson(Map<String, dynamic> json) {
    final privacy = json['privacy'] as Map<String, dynamic>?;
    return UserPreferences(
      showDistance: privacy?['showDistance'] != false,
    );
  }
}

class SettingsApi {
  SettingsApi(this._client);

  final ApiClient _client;

  Future<UserPreferences> getPreferences() async {
    final res = await _client.dio.get<Map<String, dynamic>>('/users/me/preferences');
    return UserPreferences.fromJson(res.data ?? const <String, dynamic>{});
  }

  Future<void> updatePreferences(Map<String, dynamic> patch) async {
    await _client.dio.patch<dynamic>('/users/me/preferences', data: patch);
  }

  /// The change happens once the link sent to [newEmail] is opened.
  Future<void> changeEmail(String newEmail, String password) async {
    await _client.dio.patch<dynamic>(
      '/users/me/email',
      data: {'newEmail': newEmail, 'password': password},
    );
  }

  Future<void> deleteAccount(String password) async {
    await _client.dio.delete<dynamic>(
      '/users/me',
      data: {
        'password': password,
        'confirmation': 'DELETE_MY_ACCOUNT',
      },
      options: Options(contentType: Headers.jsonContentType),
    );
  }
}

final settingsApiProvider = Provider<SettingsApi>((ref) {
  return SettingsApi(ref.watch(apiClientProvider));
});
