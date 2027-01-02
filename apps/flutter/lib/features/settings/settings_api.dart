import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/providers.dart';

class UserPreferences {
  const UserPreferences({
    this.showDistance = true,
    this.bestPhotoFirst = true,
    this.callInvites = true,
    this.callCheckAgreed = false,
    this.matches = true,
    this.messages = true,
    this.calls = true,
    this.powerHour = true,
  });

  final bool showDistance;

  /// Others first see the photo that gets the most likes.
  final bool bestPhotoFirst;

  /// People they have not matched with may invite them to a call.
  final bool callInvites;

  /// They read that their phone checks their camera on calls.
  final bool callCheckAgreed;

  /// What to be notified about
  final bool matches;
  final bool messages;
  final bool calls;
  final bool powerHour;

  factory UserPreferences.fromJson(Map<String, dynamic> json) {
    final privacy = json['privacy'] as Map<String, dynamic>?;
    final notifications = json['notifications'] as Map<String, dynamic>?;
    return UserPreferences(
      showDistance: privacy?['showDistance'] != false,
      bestPhotoFirst: privacy?['bestPhotoFirst'] != false,
      callInvites: privacy?['callInvites'] != false,
      callCheckAgreed: privacy?['callCheckAgreed'] == true,
      matches: notifications?['matches'] != false,
      messages: notifications?['messages'] != false,
      calls: notifications?['liveMatch'] != false,
      powerHour: notifications?['powerHour'] != false,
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

  Future<bool> isEmailConfirmed() async {
    final res = await _client.dio.get<Map<String, dynamic>>('/auth/session');
    return (res.data?['user'] as Map?)?['emailVerified'] == true;
  }

  Future<void> resendConfirmation() async {
    await _client.dio.post<dynamic>('/users/me/email/confirmation');
  }

  Future<void> registerDevice(String token, {required bool ios, String? voipToken}) async {
    await _client.dio.put<dynamic>(
      '/users/me/devices',
      data: {
        'token': token,
        'platform': ios ? 'ios' : 'android',
        // For reminders, which stay away at night.
        'utcOffset': DateTime.now().timeZoneOffset.inMinutes,
        // Calls ring like on the phone while Delta is closed. See call_ring.dart.
        'voipToken': ?voipToken,
        if (!ios) 'rings': true,
      },
    );
  }

  Future<void> removeDevice(String token) async {
    await _client.dio.delete<dynamic>(
      '/users/me/devices',
      data: {'token': token},
      options: Options(contentType: Headers.jsonContentType),
    );
  }

  /// The change happens once the link sent to [newEmail] is opened.
  Future<void> changeEmail(String newEmail, String password) async {
    await _client.dio.patch<dynamic>(
      '/users/me/email',
      data: {'newEmail': newEmail, 'password': password},
    );
  }

  /// Hides the account and signs out everywhere, until the next sign-in.
  Future<void> takeBreak() async {
    await _client.dio.post<dynamic>('/users/me/pause');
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
