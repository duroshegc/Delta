import 'package:dio/dio.dart';

import '../../core/api/api_client.dart';
import '../../core/location.dart';
import 'profile_models.dart';
import 'verification_camera.dart';

class ProfileApi {
  ProfileApi(this._client);

  final ApiClient _client;

  String? _toBackendGender(String? g) {
    if (g == null) return null;
    return g == 'nonbinary' ? 'non-binary' : g;
  }

  String? _toMobileGender(String? g) {
    if (g == null) return null;
    return g == 'non-binary' ? 'nonbinary' : g;
  }

  String? _toBackendDateOfBirth(String? birthDate) {
    if (birthDate == null || birthDate.isEmpty) return null;
    final dt = DateTime.tryParse('${birthDate}T00:00:00.000Z');
    return dt?.toUtc().toIso8601String();
  }

  Profile _normalize(Map<String, dynamic> p, List<dynamic> media) {
    final mediaPhotos = <ProfilePhoto>[];
    // Newest first from the API, but the oldest photo is the cover others see.
    for (final item in media.reversed) {
      if (item is Map<String, dynamic> && item['mediaType'] == 'profile_image') {
        mediaPhotos.add(
          ProfilePhoto(
            id: (item['id'] ?? '').toString(),
            url: (item['url'] ?? '').toString(),
            position: mediaPhotos.length,
            review: PhotoReview.fromApi(item['moderationStatus']),
          ),
        );
      }
    }

    final rawDob = (p['dateOfBirth'] ?? p['birthDate'] ?? '').toString();
    final birthDate = rawDob.length >= 10 ? rawDob.substring(0, 10) : rawDob;
    final rawLookingFor = (p['lookingFor'] as List?) ?? const [];
    final lookingFor = rawLookingFor
        .map((e) => _toMobileGender(e?.toString()))
        .whereType<String>()
        .toList();
    final ageRange = p['ageRange'] as Map<String, dynamic>?;
    final coordinates = ((p['location'] as Map<String, dynamic>?)?['coordinates'] as List?)
        ?.whereType<num>()
        .toList();
    // The API stores 0,0 for members who have not shared a location.
    final located = coordinates?.length == 2 && coordinates!.any((c) => c != 0);

    final country = (p['country'] as String?)?.trim().toUpperCase() ?? '';
    final trip = p['destination'] as Map?;
    return Profile(
      destination: trip == null ? null : "${trip['city']}, ${trip['country']}",
      travelUntil: DateTime.tryParse('${p['travelUntil']}')?.toLocal(),
      boostUntil: DateTime.tryParse('${p['boostUntil']}')?.toLocal(),
      revealUntil: DateTime.tryParse('${p['revealUntil']}')?.toLocal(),
      filtersUntil: DateTime.tryParse('${p['filtersUntil']}')?.toLocal(),
      country: RegExp(r'^[A-Z]{2}$').hasMatch(country) ? country : null,
      userId: (p['userId'] ?? p['id'] ?? '').toString(),
      displayName: (p['displayName'] ?? '').toString(),
      birthDate: birthDate,
      gender: _toMobileGender(p['gender'] as String?),
      interestedIn: lookingFor,
      intent: p['intent'] as String?,
      bio: (p['bio'] ?? '').toString(),
      interests: ((p['interests'] as List?) ?? const []).map((e) => e.toString()).toList(),
      languages: ((p['languages'] as List?) ?? const []).map((e) => e.toString()).toList(),
      photos: mediaPhotos,
      prompts: ((p['prompts'] as List?) ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(
            (item) => ProfilePrompt(
              question: (item['question'] ?? '').toString(),
              answer: (item['answer'] ?? '').toString(),
            ),
          )
          .toList(),
      visible: p['visibility'] == 'active',
      verification: Verification.fromApi(p['verificationStatus']),
      city: p['city'] as String?,
      ageMin: (ageRange?['min'] as num?)?.toInt() ?? 18,
      ageMax: (ageRange?['max'] as num?)?.toInt() ?? 100,
      distanceKm: (p['maxDistance'] as num?)?.toInt() ?? 50,
      longitude: located ? coordinates[0].toDouble() : null,
      latitude: located ? coordinates[1].toDouble() : null,
    );
  }

  Future<Profile?> getMine() async {
    final res = await _client.dio.get<dynamic>('/profiles/me');
    if (res.data is! Map<String, dynamic>) return null;
    final profile = res.data as Map<String, dynamic>;
    List<dynamic> media = const [];
    try {
      final mediaRes = await _client.dio.get<dynamic>(
        '/media/me',
        queryParameters: const {'mediaType': 'profile_image'},
      );
      if (mediaRes.data is List) media = mediaRes.data as List;
    } catch (_) {}
    return _normalize(profile, media);
  }

  Future<Profile?> update(ProfileDraft draft) async {
    // The backend rejects empty optional fields, so unanswered ones are left out.
    final body = <String, dynamic>{
      if (draft.displayName != null) 'displayName': draft.displayName,
      if (draft.birthDate != null) 'dateOfBirth': _toBackendDateOfBirth(draft.birthDate),
      if (draft.gender != null) 'gender': _toBackendGender(draft.gender),
      if (draft.bio?.isNotEmpty ?? false) 'bio': draft.bio,
      if (draft.intent != null) 'intent': draft.intent,
      if (draft.ageRange case final ages?) 'ageRange': {'min': ages.min, 'max': ages.max},
      if (draft.distanceKm != null) 'maxDistance': draft.distanceKm,
      if (draft.interestedIn != null)
        'lookingFor': draft.interestedIn!.map(_toBackendGender).whereType<String>().toList(),
      if (draft.interests?.isNotEmpty ?? false) 'interests': draft.interests,
      if (draft.languages != null) 'languages': draft.languages,
      if (draft.prompts?.isNotEmpty ?? false)
        'prompts': [
          for (final prompt in draft.prompts!)
            {'question': prompt.question, 'answer': prompt.answer},
        ],
    };
    await _client.dio.put<dynamic>('/profiles/', data: body);
    return getMine();
  }

  Future<Profile?> setTravel(MemberPlace? place, int cost, String requestId) async {
    await _client.dio.put<dynamic>('/profiles/me/travel', data: {
      'destination': place == null ? null : {
        'latitude': place.latitude, 'longitude': place.longitude,
        'city': place.city, 'country': place.country,
      },
      'agreedCost': cost,
      'requestId': requestId,
    });
    return getMine();
  }

  Future<Profile?> updatePlace(MemberPlace place) async {
    await _client.dio.put<dynamic>(
      '/profiles/',
      data: {
        'location': {'latitude': place.latitude, 'longitude': place.longitude},
        if (place.city != null) 'city': place.city,
        if (place.country != null) 'country': place.country,
      },
    );
    return getMine();
  }

  Future<ProfilePhoto> uploadPhoto({
    required List<int> bytes,
    required String fileName,
    required int position,
  }) async {
    final completed = await _upload(bytes, fileName, 'profile_image', '/delta/profile');
    return ProfilePhoto(
      id: (completed['id'] ?? '').toString(),
      url: (completed['url'] ?? '').toString(),
      position: position,
      review: PhotoReview.fromApi(completed['moderationStatus']),
    );
  }

  /// What to do in the verification video. Good for one video, for five minutes.
  Future<VerificationTask> startVerification() async {
    final res = await _client.dio.post<Map<String, dynamic>>('/media/verification');
    return VerificationTask(
      id: res.data!['id'].toString(),
      steps: [for (final step in res.data!['steps'] as List) step.toString()],
    );
  }

  Future<void> sendVerification(
    FilmedVideo film, {
    required String challengeId,
    required int seconds,
  }) =>
      _upload(
        film.bytes,
        film.mimeType == 'video/quicktime' ? 'verification.mov' : 'verification.mp4',
        'verification_video',
        '/delta/verification',
        mimeType: film.mimeType,
        extra: {'duration': seconds, 'challengeId': challengeId},
      );

  Future<Map<String, dynamic>> _upload(
    List<int> bytes,
    String fileName,
    String mediaType,
    String folder, {
    String mimeType = 'image/jpeg',
    Map<String, Object> extra = const {},
  }) async {
    final authRes = await _client.dio.post<Map<String, dynamic>>(
      '/media/upload-auth',
      data: {'mediaType': mediaType},
    );
    final auth = authRes.data!;
    final uploadDio = Dio();
    final form = FormData.fromMap({
      'file': MultipartFile.fromBytes(bytes, filename: fileName),
      'fileName': fileName,
      'publicKey': auth['publicKey'],
      'signature': auth['signature'],
      'expire': auth['expire'].toString(),
      'token': auth['token'],
      'folder': folder,
    });
    final uploadRes = await uploadDio.post<Map<String, dynamic>>(
      'https://upload.imagekit.io/api/v1/files/upload',
      data: form,
    );
    final uploaded = uploadRes.data!;
    final completeRes = await _client.dio.post<Map<String, dynamic>>(
      '/media/complete',
      data: {
        'fileId': uploaded['fileId'],
        'url': uploaded['url'],
        'thumbnailUrl': uploaded['thumbnailUrl'] ?? uploaded['url'],
        'mediaType': mediaType,
        'mimeType': mimeType,
        'size': uploaded['size'],
        'width': ?uploaded['width'],
        'height': ?uploaded['height'],
        ...extra,
      },
    );
    return completeRes.data!;
  }

  Future<void> removePhoto(String photoId) async {
    await _client.dio.delete<dynamic>('/media/$photoId');
  }
}
