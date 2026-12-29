import 'dart:async';

import 'package:dio/dio.dart';

import '../config/env.dart';
import '../storage/token_storage.dart';

typedef UnauthorizedCallback = void Function();

class ApiClient {
  ApiClient({
    required this.tokenStorage,
    this.onUnauthorized,
    String? baseUrl,
  }) : dio = Dio(
          BaseOptions(
            baseUrl: baseUrl ?? Env.apiBaseUrl,
            connectTimeout: Env.apiTimeout,
            receiveTimeout: Env.apiTimeout,
            sendTimeout: Env.apiTimeout,
            headers: const {'Content-Type': 'application/json'},
          ),
        ) {
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) async {
          final token = await tokenStorage.getAccessToken();
          if (token != null && token.isNotEmpty) {
            options.headers['Authorization'] = 'Bearer $token';
          }
          handler.next(options);
        },
        onResponse: (response, handler) {
          final body = response.data;
          if (body is Map<String, dynamic> &&
              body.containsKey('success') &&
              body.containsKey('data')) {
            response.data = body['data'];
          }
          handler.next(response);
        },
        onError: (error, handler) async {
          final status = error.response?.statusCode;
          final request = error.requestOptions;
          final alreadyRetried = request.extra['_retry'] == true;
          final isRefreshCall = request.path.contains('/auth/refresh');

          if (status == 401 && !alreadyRetried && !isRefreshCall) {
            request.extra['_retry'] = true;
            _refreshFuture ??= _refreshTokens().whenComplete(() {
              _refreshFuture = null;
            });
            final newToken = await _refreshFuture;
            if (newToken != null && newToken.isNotEmpty) {
              request.headers['Authorization'] = 'Bearer $newToken';
              // A form can only be sent once.
              if (request.data case final FormData form) request.data = form.clone();
              try {
                final retryResponse = await dio.fetch<dynamic>(request);
                handler.resolve(retryResponse);
                return;
              } catch (retryError) {
                if (retryError is DioException) {
                  handler.next(retryError);
                  return;
                }
              }
            }
            // Only end the session when the server rejected the refresh token.
            // A dropped connection keeps the tokens, so the user stays signed in.
            if (await tokenStorage.getRefreshToken() == null) {
              onUnauthorized?.call();
            }
          }

          handler.next(error);
        },
      ),
    );
  }

  final TokenStorage tokenStorage;
  final Dio dio;
  UnauthorizedCallback? onUnauthorized;
  Future<String?>? _refreshFuture;

  Future<String?> _refreshTokens() async {
    final refreshToken = await tokenStorage.getRefreshToken();
    if (refreshToken == null || refreshToken.isEmpty) return null;

    try {
      final rawDio = Dio(
        BaseOptions(
          baseUrl: dio.options.baseUrl,
          connectTimeout: Env.apiTimeout,
          receiveTimeout: Env.apiTimeout,
          headers: const {'Content-Type': 'application/json'},
        ),
      );
      final response = await rawDio.post<dynamic>(
        '/auth/refresh',
        data: {
          'refreshToken': refreshToken,
          'phoneId': ?await tokenStorage.getPhoneId(),
        },
      );
      final raw = response.data;
      final payload = (raw is Map<String, dynamic> && raw['data'] is Map<String, dynamic>)
          ? raw['data'] as Map<String, dynamic>
          : raw as Map<String, dynamic>;
      final accessToken = payload['accessToken'] as String?;
      final nextRefreshToken = payload['refreshToken'] as String?;
      if (accessToken == null || nextRefreshToken == null) {
        await tokenStorage.clear();
        return null;
      }
      await tokenStorage.setTokens(
        accessToken: accessToken,
        refreshToken: nextRefreshToken,
      );
      return accessToken;
    } on DioException catch (error) {
      final status = error.response?.statusCode;
      if (status == 400 || status == 401 || status == 403) {
        await tokenStorage.clear();
      }
      return null;
    }
  }
}
