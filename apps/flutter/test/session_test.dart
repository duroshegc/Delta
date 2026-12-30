import 'dart:convert';
import 'dart:io';

import 'package:delta_flutter/core/api/api_client.dart';
import 'package:delta_flutter/core/providers.dart';
import 'package:delta_flutter/core/storage/token_storage.dart';
import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/wallet/wallet_provider.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class MemoryTokenStorage extends TokenStorage {
  String? access;
  String? refresh;

  @override
  Future<String?> getPhoneId() async => 'phone-of-this-test';
  @override
  Future<String?> getAccessToken() async => access;
  @override
  Future<String?> getRefreshToken() async => refresh;
  @override
  Future<void> setTokens({required String accessToken, required String refreshToken}) async {
    access = accessToken;
    refresh = refreshToken;
  }

  @override
  Future<void> clear() async {
    access = null;
    refresh = null;
  }
}

typedef Reply = (int, Object?);

void main() {
  // These talk to a real server, which the test binding blocks.
  setUpAll(() => HttpOverrides.global = null);
  late HttpServer server;
  late MemoryTokenStorage storage;
  late ProviderContainer container;
  late Reply Function(HttpRequest request) respond;
  late Map<String, Object?> sent;

  setUp(() async {
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    sent = {};
    server.listen((request) async {
      final text = await utf8.decodeStream(request);
      if (text.isNotEmpty) sent[request.uri.path] = jsonDecode(text);
      final (status, body) = respond(request);
      request.response
        ..statusCode = status
        ..headers.contentType = ContentType.json
        ..write(jsonEncode(body));
      await request.response.close();
    });
    storage = MemoryTokenStorage()
      ..access = 'old'
      ..refresh = 'refresh';
    container = ProviderContainer(
      overrides: [
        tokenStorageProvider.overrideWithValue(storage),
        apiClientProvider.overrideWithValue(
          ApiClient(tokenStorage: storage, baseUrl: 'http://127.0.0.1:${server.port}'),
        ),
      ],
    );
  });

  tearDown(() async {
    container.dispose();
    await server.close(force: true);
  });

  Reply ok(Object? data) => (200, {'success': true, 'data': data});

  const profile = {
    'displayName': 'Ada',
    'dateOfBirth': '1998-05-14T00:00:00.000Z',
    'gender': 'female',
    'intent': 'serious',
    'lookingFor': ['male'],
  };

  Future<AuthState> settled() async {
    container.read(authProvider);
    for (var i = 0; i < 200; i++) {
      final state = container.read(authProvider);
      if (state.status != AuthStatus.unknown) return state;
      await Future<void>.delayed(const Duration(milliseconds: 10));
    }
    fail('auth never settled');
  }

  test('a server failure at launch keeps the session', () async {
    respond = (_) => (503, {'message': 'down'});
    expect((await settled()).status, AuthStatus.unreachable);
    expect(storage.refresh, 'refresh');
  });

  test('a failed refresh for a server reason keeps the tokens', () async {
    respond = (r) => r.uri.path == '/auth/refresh' ? (500, {}) : (401, {});
    expect((await settled()).status, AuthStatus.unreachable);
    expect(storage.refresh, 'refresh');
  });

  test('a rejected refresh token signs the user out', () async {
    respond = (_) => (401, {'message': 'expired'});
    expect((await settled()).status, AuthStatus.unauthenticated);
    expect(storage.refresh, isNull);
  });

  test('an expired access token is refreshed and the request retried', () async {
    respond = (r) {
      if (r.uri.path == '/auth/refresh') {
        return ok({'accessToken': 'new', 'refreshToken': 'refresh2'});
      }
      if (r.headers.value('authorization') != 'Bearer new') return (401, {});
      return ok(r.uri.path == '/profiles/me' ? profile : {'user': {'id': 'a'}});
    };
    expect((await settled()).status, AuthStatus.authenticated);
    expect(storage.refresh, 'refresh2');
    expect(sent['/auth/refresh'], {'refreshToken': 'refresh', 'phoneId': 'phone-of-this-test'});
  });

  test('a profile error does not send a member back to onboarding', () async {
    respond = (r) => r.uri.path == '/profiles/me' ? (500, {}) : ok({'user': {'id': 'a'}});
    expect((await settled()).status, AuthStatus.unreachable);
  });

  test('signing out clears the previous account data', () async {
    respond = (r) => switch (r.uri.path) {
          '/profiles/me' => ok(profile),
          '/wallet/' => ok({
              'wallet': {'balance': 42, 'bonusBalance': 0},
              'transactions': <Object>[],
            }),
          '/wallet/packages' => ok(<Object>[]),
          _ => ok({'user': {'id': 'a'}}),
        };
    await settled();
    await container.read(walletProvider.notifier).load();
    expect(container.read(walletProvider).balance?.balance, 42);

    await container.read(authProvider.notifier).logout();
    expect(container.read(walletProvider).balance, isNull);
  });
}
