import 'dart:math';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/config/env.dart';
import '../../core/providers.dart';
import '../../core/storage/token_storage.dart';
import 'call_allowance.dart';

/// Where you stand with someone you met on a call.
class LiveConnection {
  const LiveConnection({required this.added, required this.matched});

  /// Whether you added them. Whether they added you stays private until both did.
  final bool added;
  final bool matched;

  factory LiveConnection.fromJson(Map<String, dynamic> json) => LiveConnection(
        added: json['decision'] == 'add',
        matched: json['matchId'] != null,
      );
}

class LiveTicket {
  const LiveTicket({
    required this.id,
    required this.status,
    this.sessionId,
    required this.expiresAt,
  });

  final String id;
  final String status;
  final String? sessionId;
  final String expiresAt;

  factory LiveTicket.fromJson(Map<String, dynamic> json) => LiveTicket(
        id: (json['id'] ?? '').toString(),
        status: (json['status'] ?? 'searching').toString(),
        sessionId: json['sessionId']?.toString(),
        expiresAt: (json['expiresAt'] ?? '').toString(),
      );
}

class LiveSession {
  const LiveSession({
    required this.sessionId,
    required this.roomName,
    this.interest,
    required this.status,
    this.participants = const [],
  });

  final String sessionId;
  final String roomName;
  final String? interest;
  final String status;

  /// The user ids of both people.
  final List<String> participants;

  factory LiveSession.fromJson(Map<String, dynamic> json) => LiveSession(
        sessionId: (json['sessionId'] ?? json['id'] ?? '').toString(),
        roomName: (json['roomName'] ?? 'Delta live room').toString(),
        interest: json['interest']?.toString(),
        status: (json['status'] ?? 'created').toString(),
        participants: ((json['participants'] as List?) ?? const []).map((e) => '$e').toList(),
      );
}

class LiveMatchResult {
  const LiveMatchResult({required this.ticket, this.session});

  final LiveTicket ticket;
  final LiveSession? session;

  factory LiveMatchResult.fromJson(Map<String, dynamic> json) => LiveMatchResult(
        ticket: LiveTicket.fromJson(json['ticket'] as Map<String, dynamic>),
        session: json['session'] is Map<String, dynamic>
            ? LiveSession.fromJson(json['session'] as Map<String, dynamic>)
            : null,
      );
}

class LiveKitTokenResult {
  const LiveKitTokenResult({
    required this.token,
    required this.url,
    required this.provider,
  });

  final String token;
  final String url;
  final String provider;
}

/// A call to one of your matches, ready to join.
class DirectCall {
  const DirectCall({
    required this.sessionId,
    required this.conversationId,
    required this.partnerId,
    required this.partnerName,
    required this.token,
    this.incoming = false,
  });

  /// They called you.
  final bool incoming;
  final String sessionId;
  final String conversationId;
  final String partnerId;
  final String partnerName;
  final LiveKitTokenResult token;
}

/// Someone who is ready to talk right now, or who says hello to you.
class LivePerson {
  const LivePerson({
    required this.userId,
    required this.name,
    required this.age,
    this.photos = const [],
    this.city,
    this.country,
    this.interests = const [],
    this.languages = const [],
    this.intent,
    this.verified = false,
  });

  final String userId;
  final String name;
  final int age;

  /// The ones our team approved. There is always at least one.
  final List<String> photos;
  final String? city;
  final String? country;
  final List<String> interests;
  final List<String> languages;
  final String? intent;
  final bool verified;

  String get title => '$name, $age';

  factory LivePerson.fromJson(Map<String, dynamic> json) {
    List<String> strings(String key) => [for (final item in (json[key] as List?) ?? const []) '$item'];
    return LivePerson(
      userId: '${json['userId']}',
      name: '${json['displayName']}',
      age: (json['age'] as num).toInt(),
      photos: strings('photos'),
      city: json['city'] as String?,
      country: json['country'] as String?,
      interests: strings('interests'),
      languages: strings('languages'),
      intent: json['intent'] as String?,
      verified: json['verified'] == true,
    );
  }
}

/// Who wants to talk to you right now: a match who calls, or someone new who
/// says hello.
class IncomingCall {
  const IncomingCall({
    required this.sessionId,
    required this.conversationId,
    required this.callerId,
    required this.callerName,
    this.callerPhotoUrl,
  }) : person = null;

  /// There is no call yet. It starts if you say hello back.
  IncomingCall.hello(String ticketId, LivePerson this.person)
      : sessionId = ticketId,
        conversationId = '',
        callerId = person.userId,
        callerName = person.name,
        callerPhotoUrl = person.photos.firstOrNull;

  /// Set for a hello.
  final LivePerson? person;
  bool get hello => person != null;

  final String sessionId;
  final String conversationId;
  final String callerId;
  final String callerName;
  final String? callerPhotoUrl;

  factory IncomingCall.fromJson(Map<String, dynamic> json) {
    final caller = json['caller'] as Map<String, dynamic>;
    return IncomingCall(
      sessionId: LiveSession.fromJson(json['session'] as Map<String, dynamic>).sessionId,
      conversationId: json['conversationId'].toString(),
      callerId: caller['userId'].toString(),
      callerName: caller['displayName'].toString(),
      callerPhotoUrl: caller['photoUrl'] as String?,
    );
  }
}

class LiveMatchApi {
  LiveMatchApi(this._client, this._tokenStorage);

  final ApiClient _client;
  final TokenStorage _tokenStorage;

  String _idempotencyKey(String prefix) {
    final rand = Random().nextInt(1 << 30).toRadixString(36);
    return '$prefix-${DateTime.now().millisecondsSinceEpoch}-$rand';
  }

  /// Who is ready to talk, or null while you are not ready yourself.
  Future<List<LivePerson>?> people() async {
    final res = await _client.dio.get<Map<String, dynamic>>('/live-match/people');
    if (res.data?['openUntil'] == null) return null;
    return [
      for (final person in res.data!['people'] as List) LivePerson.fromJson(person as Map<String, dynamic>),
    ];
  }

  /// Asks someone for a call. It starts once they say hello back, or at once if
  /// they said it first. The server refuses to charge more than [agreedCost].
  Future<LiveMatchResult> hello(String userId, {required int agreedCost}) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/live-match/hello',
      data: {
        'userId': userId,
        'agreedCost': agreedCost,
        'idempotencyKey': _idempotencyKey('live-hello'),
      },
    );
    return LiveMatchResult.fromJson(res.data!);
  }

  /// Goes into a call both said hello to. Ends it for both when that fails, so
  /// that they don't wait for someone who is not coming.
  Future<LiveKitTokenResult> join(String sessionId) async {
    try {
      final token = await createLiveKitToken(sessionId);
      if (token.url.isEmpty || token.url == 'development') {
        throw Exception('Video calls are not available right now. You have not been charged.');
      }
      return token;
    } catch (_) {
      leave(sessionId).ignore();
      rethrow;
    }
  }

  Future<CallAllowance> allowance() async {
    final res = await _client.dio.get<Map<String, dynamic>>('/live-match/allowance');
    return CallAllowance.fromJson(res.data!);
  }

  Future<LiveMatchResult> status(String ticketId) async {
    final res = await _client.dio.get<Map<String, dynamic>>('/live-match/status/$ticketId');
    return LiveMatchResult.fromJson(res.data!);
  }

  Future<void> cancel(String ticketId) async {
    await _client.dio.post<dynamic>(
      '/live-match/cancel',
      data: {
        'ticketId': ticketId,
        'idempotencyKey': _idempotencyKey('live-cancel'),
      },
    );
  }

  /// Ends the call for both people; nobody pays if it never started.
  Future<void> leave(String sessionId) async {
    await _client.dio.post<dynamic>('/live-match/leave', data: {'sessionId': sessionId});
  }

  /// A picture of your own camera that may show nudity, for the safety team. See camera_check.dart.
  Future<void> sendCameraCheck(String sessionId, double score, List<int> picture) async {
    await _client.dio.post<dynamic>(
      '/live-match/camera-check',
      data: FormData.fromMap({
        'sessionId': sessionId,
        'score': score,
        'file': MultipartFile.fromBytes(
          picture,
          filename: 'camera.jpg',
          contentType: DioMediaType('image', 'jpeg'),
        ),
      }),
      options: Options(
        contentType: Headers.multipartFormDataContentType,
        sendTimeout: Env.uploadTimeout,
        receiveTimeout: Env.uploadTimeout,
      ),
    );
  }

  /// Adds or skips the person you met. Adding matches you once both have.
  Future<LiveConnection> decide(String sessionId, {required bool add}) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/live-match/decision',
      data: {'sessionId': sessionId, 'decision': add ? 'add' : 'skip'},
    );
    return LiveConnection.fromJson(res.data!);
  }

  Future<LiveConnection> connection(String sessionId) async {
    final res = await _client.dio.get<Map<String, dynamic>>('/live-match/connection/$sessionId');
    return LiveConnection.fromJson(res.data!);
  }

  /// Rings the other person in a chat. Free, and joins their call if they are
  /// ringing you at the same moment.
  Future<DirectCall> callMatch({
    required String conversationId,
    required String partnerId,
    required String partnerName,
  }) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/conversations/$conversationId/call',
    );
    final sessionId = LiveSession.fromJson(res.data!).sessionId;
    try {
      return DirectCall(
        sessionId: sessionId,
        conversationId: conversationId,
        partnerId: partnerId,
        partnerName: partnerName,
        token: await createLiveKitToken(sessionId),
      );
    } catch (_) {
      // Don't leave them ringing for a call nobody is in.
      leave(sessionId).ignore();
      rethrow;
    }
  }

  /// Who wants to talk now. [ready] says that the app is open and its user is
  /// free, which is the only time others can say hello.
  Future<({IncomingCall? call, DateTime? openUntil})> checkIn({required bool ready}) async {
    final res = await _client.dio.get<Map<String, dynamic>>(
      '/live-match/incoming',
      queryParameters: {if (ready) 'ready': 'true'},
    );
    final call = res.data?['call'];
    final hello = res.data?['hello'];
    return (
      call: call is Map<String, dynamic>
          ? IncomingCall.fromJson(call)
          : hello is Map
              ? IncomingCall.hello(
                  '${hello['ticketId']}',
                  LivePerson.fromJson(hello['from'] as Map<String, dynamic>),
                )
              : null,
      openUntil: DateTime.tryParse('${res.data?['openUntil']}')?.toLocal(),
    );
  }

  /// Shows you to others who are ready to talk for a while, or stops with 0.
  Future<DateTime?> setAvailability(int minutes) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/live-match/availability',
      data: {'minutes': minutes},
    );
    return DateTime.tryParse('${res.data?['openUntil']}')?.toLocal();
  }

  Future<LiveSession> answerHello(String ticketId) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/live-match/hello/answer',
      data: {'ticketId': ticketId},
    );
    return LiveSession.fromJson(res.data!);
  }

  /// They only see that nobody answered.
  Future<void> declineHello(String ticketId) async {
    await _client.dio.post<dynamic>('/live-match/hello/decline', data: {'ticketId': ticketId});
  }

  Future<LiveKitTokenResult> createLiveKitToken(String sessionId) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/livekit/token',
      data: {'sessionId': sessionId},
    );
    final data = res.data!;
    return LiveKitTokenResult(
      token: (data['token'] ?? '').toString(),
      url: (data['url'] ?? '').toString(),
      provider: (data['provider'] ?? 'livekit').toString(),
    );
  }

  Future<Uri> eventUri({String? ticketId, String? sessionId}) async {
    final token = await _tokenStorage.getAccessToken();
    final base = Uri.parse(Env.websocketUrl);
    final query = <String, String>{
      ...base.queryParameters,
      if (token != null && token.isNotEmpty) 'token': token,
      if (ticketId != null && ticketId.isNotEmpty) 'ticketId': ticketId,
      if (sessionId != null && sessionId.isNotEmpty) 'sessionId': sessionId,
    };
    return base.replace(queryParameters: query);
  }
}

final liveMatchApiProvider = Provider<LiveMatchApi>((ref) {
  return LiveMatchApi(
    ref.watch(apiClientProvider),
    ref.watch(tokenStorageProvider),
  );
});
