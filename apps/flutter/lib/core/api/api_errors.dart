import 'package:dio/dio.dart';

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
    if (error.message != null && error.message!.trim().isNotEmpty) {
      return error.message!.trim();
    }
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
