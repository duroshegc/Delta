import 'package:dio/dio.dart';

import '../config/env.dart';
import 'api_client.dart';

/// Sends a photo, film or recording, and returns what the API says about it.
Future<Map<String, dynamic>> uploadMedia(
  ApiClient client,
  List<int> bytes, {
  required String fileName,
  required String mediaType,
  String mimeType = 'image/jpeg',
  Map<String, Object> extra = const {},
}) async {
  final res = await client.dio.post<Map<String, dynamic>>(
    '/media/upload',
    data: FormData.fromMap({
      'mediaType': mediaType,
      ...extra,
      'file': MultipartFile.fromBytes(
        bytes,
        filename: fileName,
        contentType: DioMediaType.parse(mimeType),
      ),
    }),
    options: Options(
      contentType: Headers.multipartFormDataContentType,
      sendTimeout: Env.uploadTimeout,
      receiveTimeout: Env.uploadTimeout,
    ),
  );
  return res.data!;
}
