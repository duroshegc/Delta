import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';
import '../../core/push.dart';
import 'auth_api.dart';

enum AuthStatus { unknown, unreachable, unauthenticated, onboarding, authenticated }

class AuthState {
  const AuthState({
    required this.status,
    this.user,
  });

  final AuthStatus status;
  final AuthUser? user;
}

final authApiProvider = Provider<AuthApi>((ref) {
  return AuthApi(ref.watch(apiClientProvider));
});

final authProvider = NotifierProvider<AuthNotifier, AuthState>(AuthNotifier.new);

class AuthNotifier extends Notifier<AuthState> {
  @override
  AuthState build() {
    final client = ref.watch(apiClientProvider);
    client.onUnauthorized = () {
      state = const AuthState(status: AuthStatus.unauthenticated);
    };
    Future.microtask(bootstrap);
    return const AuthState(status: AuthStatus.unknown);
  }

  AuthStatus _statusFor(AuthUser user) =>
      user.profileComplete ? AuthStatus.authenticated : AuthStatus.onboarding;

  Future<void> bootstrap() async {
    final storage = ref.read(tokenStorageProvider);
    final api = ref.read(authApiProvider);
    final token = await storage.getAccessToken();
    if (token == null || token.isEmpty) {
      state = const AuthState(status: AuthStatus.unauthenticated);
      return;
    }
    try {
      final user = await api.me();
      state = AuthState(status: _statusFor(user), user: user);
    } catch (_) {
      // The API client clears the tokens when the server rejects the session.
      final signedOut = await storage.getAccessToken() == null;
      state = AuthState(
        status: signedOut ? AuthStatus.unauthenticated : AuthStatus.unreachable,
      );
    }
  }

  /// True when this ended a break from Delta.
  Future<bool> signIn(String email, String password) async {
    final storage = ref.read(tokenStorageProvider);
    final api = ref.read(authApiProvider);
    final result = await api.signIn(email, password);
    await storage.setTokens(
      accessToken: result.tokens.accessToken,
      refreshToken: result.tokens.refreshToken,
    );
    await bootstrap();
    return result.resumed;
  }

  Future<void> signUp(String email, String password, {String? name}) async {
    final storage = ref.read(tokenStorageProvider);
    final api = ref.read(authApiProvider);
    final result = await api.signUp(email, password, name: name);
    await storage.setTokens(
      accessToken: result.tokens.accessToken,
      refreshToken: result.tokens.refreshToken,
    );
    await bootstrap();
  }

  Future<void> retry() async {
    state = const AuthState(status: AuthStatus.unknown);
    await bootstrap();
  }

  void setProfileComplete(bool complete) {
    final current = state.user;
    if (current == null) return;
    final next = current.copyWith(profileComplete: complete);
    state = AuthState(status: _statusFor(next), user: next);
  }

  Future<void> logout() async {
    final api = ref.read(authApiProvider);
    final storage = ref.read(tokenStorageProvider);
    await ref.read(pushProvider).stop();
    await api.logout();
    await storage.clear();
    state = const AuthState(status: AuthStatus.unauthenticated);
  }
}
