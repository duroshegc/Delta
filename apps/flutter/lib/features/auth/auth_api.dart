import 'package:dio/dio.dart';

import '../../core/api/api_client.dart';

class AuthTokens {
  const AuthTokens({
    required this.accessToken,
    required this.refreshToken,
  });

  final String accessToken;
  final String refreshToken;
}

class AuthUser {
  const AuthUser({
    required this.id,
    this.email,
    this.role,
    required this.profileComplete,
  });

  final String id;
  final String? email;
  final String? role;
  final bool profileComplete;

  AuthUser copyWith({bool? profileComplete}) => AuthUser(
        id: id,
        email: email,
        role: role,
        profileComplete: profileComplete ?? this.profileComplete,
      );
}

class AuthSessionResult {
  const AuthSessionResult({required this.tokens, required this.user, this.resumed = false});

  final AuthTokens tokens;
  final AuthUser user;

  /// Signing in ended a break from Delta.
  final bool resumed;
}

class AuthApi {
  AuthApi(this._client);

  final ApiClient _client;

  AuthUser _normalizeUser(Map<String, dynamic> json, {bool? profileComplete}) {
    return AuthUser(
      id: (json['id'] ?? '').toString(),
      email: json['email'] as String?,
      role: json['role'] as String?,
      profileComplete: profileComplete ?? (json['profileComplete'] == true),
    );
  }

  bool _hasOnboardingProfile(Map<String, dynamic>? profile) {
    if (profile == null) return false;
    final displayName = (profile['displayName'] as String?)?.trim() ?? '';
    final dateOfBirth = (profile['dateOfBirth'] as String?)?.trim() ?? '';
    final gender = profile['gender'];
    final intent = profile['intent'];
    final lookingFor = profile['lookingFor'];
    return displayName.isNotEmpty &&
        dateOfBirth.isNotEmpty &&
        gender != null &&
        intent != null &&
        lookingFor is List &&
        lookingFor.isNotEmpty;
  }

  Future<AuthSessionResult> signIn(String email, String password) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/auth/signin',
      data: {
        'email': email,
        'password': password,
        'phoneId': ?await _client.tokenStorage.getPhoneId(),
      },
    );
    final data = res.data ?? const <String, dynamic>{};
    return AuthSessionResult(
      tokens: AuthTokens(
        accessToken: data['accessToken'] as String,
        refreshToken: data['refreshToken'] as String,
      ),
      user: _normalizeUser(data['user'] as Map<String, dynamic>),
      resumed: data['resumed'] == true,
    );
  }

  Future<AuthSessionResult> signUp(String email, String password, {String? name}) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/auth/signup',
      data: {
        'email': email,
        'password': password,
        if (name != null && name.isNotEmpty) 'name': name,
        'phoneId': ?await _client.tokenStorage.getPhoneId(),
      },
    );
    final data = res.data ?? const <String, dynamic>{};
    return AuthSessionResult(
      tokens: AuthTokens(
        accessToken: data['accessToken'] as String,
        refreshToken: data['refreshToken'] as String,
      ),
      user: _normalizeUser(data['user'] as Map<String, dynamic>),
    );
  }

  Future<AuthUser> me() async {
    final res = await _client.dio.get<Map<String, dynamic>>('/auth/session');
    final session = res.data ?? const <String, dynamic>{};
    Map<String, dynamic>? profile;
    try {
      final profileRes = await _client.dio.get<dynamic>('/profiles/me');
      if (profileRes.data is Map<String, dynamic>) {
        profile = profileRes.data as Map<String, dynamic>;
      }
    } on DioException catch (error) {
      // Only a missing profile means onboarding is needed. Any other failure
      // must surface, or existing members would be sent back to onboarding.
      if (error.response?.statusCode != 404) rethrow;
    }
    return _normalizeUser(
      session['user'] as Map<String, dynamic>,
      profileComplete: _hasOnboardingProfile(profile),
    );
  }

  Future<void> logout() async {
    try {
      await _client.dio.post<dynamic>('/auth/signout');
    } catch (_) {
      // Ignore network errors on sign-out so local tokens are always cleared.
    }
  }

  /// For a suspended or banned account, which cannot sign in.
  Future<void> appeal(String email, String password, String message) async {
    await _client.dio.post<dynamic>(
      '/auth/appeal',
      data: {'email': email, 'password': password, 'message': message},
    );
  }

  Future<String> requestPasswordReset(String email) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/auth/password/reset-request',
      data: {'email': email},
    );
    return (res.data?['message'] as String?) ?? 'If that email exists, a reset code is on the way.';
  }
}
