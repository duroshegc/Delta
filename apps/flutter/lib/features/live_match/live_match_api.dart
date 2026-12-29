import 'dart:math';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/config/env.dart';
import '../../core/providers.dart';
import '../../core/storage/token_storage.dart';
import '../wallet/wallet_provider.dart';
import 'call_allowance.dart';

/// What someone asked for: anyone at all, or a person who shares an interest.
class LiveSearch {
  const LiveSearch.random({this.worldwide = false, this.agreedCost = 0}) : interests = const [];
  const LiveSearch.interests(
    this.interests, {
    this.worldwide = false,
    this.agreedCost = interestCallCost,
  });

  /// The delts the member was shown. The server refuses to charge more.
  final int agreedCost;

  LiveSearch at(int cost) => isRandom
      ? LiveSearch.random(worldwide: worldwide, agreedCost: cost)
      : LiveSearch.interests(interests, worldwide: worldwide, agreedCost: cost);

  final bool worldwide;

  /// Empty for a random call, which leaves nothing to choose.
  final List<String> interests;

  bool get isRandom => interests.isEmpty;
}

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

/// What a surprise caller is like, without saying who they are.
class CallerHint {
  const CallerHint({
    required this.age,
    this.city,
    this.country,
    this.interests = const [],
    this.languages = const [],
    this.intent,
    this.verified = false,
  });

  final int age;
  final String? city;
  final String? country;
  final List<String> interests;
  final List<String> languages;
  final String? intent;
  final bool verified;

  static CallerHint? fromJson(Object? json) {
    if (json is! Map || json['age'] is! num) return null;
    return CallerHint(
      age: (json['age'] as num).toInt(),
      city: json['city'] as String?,
      country: json['country'] as String?,
      interests: [for (final topic in (json['interests'] as List?) ?? const []) '$topic'],
      languages: [for (final code in (json['languages'] as List?) ?? const []) '$code'],
      intent: json['intent'] as String?,
      verified: json['verified'] == true,
    );
  }
}

/// Who is calling you right now: a match, or someone new you are open to.
class IncomingCall {
  const IncomingCall({
    required this.sessionId,
    required this.conversationId,
    required this.callerId,
    required this.callerName,
    this.callerPhotoUrl,
  })  : surprise = false,
        hint = null;

  /// Who it is stays a surprise. Until it is answered there is no call yet,
  /// only the search of the person who is waiting.
  const IncomingCall.surprise(String ticketId, {this.hint})
      : sessionId = ticketId,
        conversationId = '',
        callerId = '',
        callerName = 'Surprise call',
        callerPhotoUrl = null,
        surprise = true;

  final bool surprise;

  /// Something to go by before answering. Never a name or photo.
  final CallerHint? hint;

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

  Future<LiveMatchResult> search(LiveSearch search) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/live-match/search',
      data: {
        if (!search.isRandom) 'scope': search.worldwide ? 'worldwide' : 'country',
        'mode': search.isRandom ? 'random' : 'interests',
        'interests': search.interests,
        'agreedCost': search.agreedCost,
        'idempotencyKey': _idempotencyKey('live-search'),
      },
    );
    return LiveMatchResult.fromJson(res.data!);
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

  /// What is ringing now. [ready] says that the app is open and its user is
  /// free, which is the only time surprise calls ring.
  Future<({IncomingCall? call, DateTime? openUntil})> checkIn({required bool ready}) async {
    final res = await _client.dio.get<Map<String, dynamic>>(
      '/live-match/incoming',
      queryParameters: {if (ready) 'ready': 'true'},
    );
    final call = res.data?['call'];
    final surprise = res.data?['surprise'];
    return (
      call: call is Map<String, dynamic>
          ? IncomingCall.fromJson(call)
          : surprise is Map
              ? IncomingCall.surprise(
                  '${surprise['ticketId']}',
                  hint: CallerHint.fromJson(surprise['caller']),
                )
              : null,
      openUntil: DateTime.tryParse('${res.data?['openUntil']}')?.toLocal(),
    );
  }

  /// Opens you to surprise calls for a while, or stops them with 0.
  Future<DateTime?> setAvailability(int minutes) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/live-match/availability',
      data: {'minutes': minutes},
    );
    return DateTime.tryParse('${res.data?['openUntil']}')?.toLocal();
  }

  Future<LiveSession> answerSurprise(String ticketId) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/live-match/surprise/answer',
      data: {'ticketId': ticketId},
    );
    return LiveSession.fromJson(res.data!);
  }

  Future<void> declineSurprise(String ticketId) async {
    await _client.dio.post<dynamic>('/live-match/surprise/decline', data: {'ticketId': ticketId});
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
