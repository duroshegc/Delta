import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/providers.dart';

class BlockedUser {
  const BlockedUser({
    required this.userId,
    required this.displayName,
    required this.blockedAt,
    this.reason,
  });

  final String userId;
  final String displayName;
  final String blockedAt;
  final String? reason;

  factory BlockedUser.fromJson(Map<String, dynamic> json) => BlockedUser(
        userId: (json['userId'] ?? '').toString(),
        displayName: (json['displayName'] ?? 'Delta member').toString(),
        blockedAt: (json['blockedAt'] ?? '').toString(),
        reason: json['reason'] as String?,
      );
}

class SafetyApi {
  SafetyApi(this._client);

  final ApiClient _client;

  Future<void> submitReport({
    required String reportedUserId,
    required String category,
    required String description,
    String? conversationId,
    String? liveSessionId,
  }) async {
    await _client.dio.post<dynamic>(
      '/reports',
      data: {
        'reportedUserId': reportedUserId,
        'category': category,
        'description': description,
        'evidenceMediaIds': const <String>[],
        'context': {
          'conversationId': ?conversationId,
          'liveSessionId': ?liveSessionId,
        },
      },
    );
  }

  Future<void> blockUser(String blockedUserId, {String? reason}) async {
    await _client.dio.post<dynamic>(
      '/blocks',
      data: {
        'blockedUserId': blockedUserId,
        'reason': ?reason,
      },
    );
  }

  Future<List<BlockedUser>> listBlockedUsers() async {
    final res = await _client.dio.get<dynamic>('/blocks');
    final list = (res.data as List?) ?? const [];
    return list.whereType<Map<String, dynamic>>().map(BlockedUser.fromJson).toList();
  }

  Future<void> unblockUser(String userId) async {
    await _client.dio.delete<dynamic>('/blocks/$userId');
  }
}

final safetyApiProvider = Provider<SafetyApi>((ref) {
  return SafetyApi(ref.watch(apiClientProvider));
});
