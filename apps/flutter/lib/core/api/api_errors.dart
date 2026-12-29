import 'package:dio/dio.dart';

/// The API's code for what went wrong, such as "ACCOUNT_CLOSED".
String? getApiErrorCode(Object? error) {
  final data = error is DioException ? error.response?.data : null;
  return data is Map ? data['code'] as String? : null;
}

String getApiErrorMessage(Object? error, [String fallback = 'Something went wrong']) {
  if (error is DioException) {
    final data = error.response?.data;
    if (data is Map) {
      for (final key in ['message', 'details', 'error']) {
        final value = data[key];
        if (value is String && value.trim().isNotEmpty) {
          return value.trim();
        }
      }
    }
    // What Dio says about itself is for developers.
    return error.response == null ? 'Check your connection and try again.' : fallback;
  }
  if (error is Exception) {
    final text = error.toString().replaceFirst(RegExp(r'^Exception:\s*'), '').trim();
    if (text.isNotEmpty) return text;
  }
  if (error != null) {
    final text = error.toString().trim();
    if (text.isNotEmpty) return text;
  }
  return fallback;
}
