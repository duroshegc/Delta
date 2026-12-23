import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/api/api_errors.dart';
import '../../core/providers.dart';
import '../auth/auth_provider.dart';

class MatchSummary {
  const MatchSummary({
    required this.matchId,
    required this.userId,
    required this.displayName,
    this.photoUrl,
    this.lastMessage,
    this.lastMessageAt,
    this.unread = false,
    required this.matchedAt,
  });

  final String matchId;
  final String userId;
  final String displayName;
  final String? photoUrl;
  final String? lastMessage;
  final String? lastMessageAt;
  final bool unread;
  final String matchedAt;

  MatchSummary asRead() => MatchSummary(
        matchId: matchId,
        userId: userId,
        displayName: displayName,
        photoUrl: photoUrl,
        lastMessage: lastMessage,
        lastMessageAt: lastMessageAt,
        matchedAt: matchedAt,
      );
}

/// What became of a video call. Missed covers declined and unanswered.
enum CallOutcome { ringing, active, missed, ended }

class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.matchId,
    required this.isMine,
    required this.text,
    required this.sentAt,
    this.call,
    this.callDuration,
  });

  final String id;
  final String matchId;
  final bool isMine;
  final String text;
  final String sentAt;

  /// Set when this is the trace of a call rather than something written.
  final CallOutcome? call;
  final Duration? callDuration;
}

class MatchesApi {
  MatchesApi(this._client, this._currentUserId);

  final ApiClient _client;
  final String? _currentUserId;

  MatchSummary _normalizeConversation(Map<String, dynamic> c) {
    final other = c['otherUser'] as Map<String, dynamic>?;
    final lastAt = c['lastMessageAt'] as String?;
    return MatchSummary(
      matchId: (c['id'] ?? '').toString(),
      userId: (other?['userId'] ?? '').toString(),
      displayName: (other?['displayName'] ?? 'Delta member').toString(),
      photoUrl: other?['photoUrl'] as String?,
      lastMessage: c['lastMessagePreview'] as String?,
      lastMessageAt: lastAt,
      unread: ((c['unreadCount'] as num?) ?? 0) > 0,
      matchedAt: lastAt ?? DateTime.now().toUtc().toIso8601String(),
    );
  }

  ChatMessage _normalizeMessage(Map<String, dynamic> m) {
    final call = m['call'] as Map<String, dynamic>?;
    final seconds = call?['durationSeconds'] as num?;
    return ChatMessage(
      id: (m['id'] ?? '').toString(),
      matchId: (m['conversationId'] ?? '').toString(),
      isMine: (m['senderId'] ?? '').toString() == _currentUserId,
      text: (m['text'] ?? '').toString(),
      sentAt: (m['createdAt'] ?? DateTime.now().toUtc().toIso8601String()).toString(),
      call: call == null ? null : CallOutcome.values.asNameMap()[call['outcome']],
      callDuration: seconds == null ? null : Duration(seconds: seconds.toInt()),
    );
  }

  Future<List<MatchSummary>> list() async {
    final res = await _client.dio.get<Map<String, dynamic>>('/conversations');
    final list = (res.data?['conversations'] as List?) ?? const [];
    return list.whereType<Map<String, dynamic>>().map(_normalizeConversation).toList();
  }

  Future<List<ChatMessage>> messages(String conversationId) async {
    final res = await _client.dio.get<Map<String, dynamic>>(
      '/conversations/$conversationId/messages',
    );
    final list = (res.data?['messages'] as List?) ?? const [];
    return list.whereType<Map<String, dynamic>>().map(_normalizeMessage).toList();
  }

  Future<ChatMessage> sendMessage(String conversationId, String text) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/conversations/$conversationId/messages',
      data: {'text': text, 'mediaIds': const <String>[]},
    );
    return _normalizeMessage(res.data ?? const <String, dynamic>{});
  }

  Future<void> unmatch(String conversationId) async {
    final res = await _client.dio.get<Map<String, dynamic>>('/conversations');
    final list = ((res.data?['conversations'] as List?) ?? const [])
        .whereType<Map<String, dynamic>>();
    final found = list.firstWhere(
      (item) => (item['id'] ?? '').toString() == conversationId,
      orElse: () => const <String, dynamic>{},
    );
    final rawMatchId = found['matchId']?.toString();
    if (rawMatchId != null && rawMatchId.isNotEmpty) {
      await _client.dio.delete<dynamic>('/matches/$rawMatchId');
    }
  }
}

class MatchesState {
  const MatchesState({
    this.matches = const [],
    this.messagesByMatch = const {},
    this.loading = false,
    this.error,
  });

  final List<MatchSummary> matches;
  final Map<String, List<ChatMessage>> messagesByMatch;
  final bool loading;

  /// Why the last load failed; cleared by the next one.
  final String? error;

  MatchSummary? headerFor(String matchId) {
    for (final m in matches) {
      if (m.matchId == matchId) return m;
    }
    return null;
  }

  MatchesState copyWith({
    List<MatchSummary>? matches,
    Map<String, List<ChatMessage>>? messagesByMatch,
    bool? loading,
    String? error,
  }) {
    return MatchesState(
      matches: matches ?? this.matches,
      messagesByMatch: messagesByMatch ?? this.messagesByMatch,
      loading: loading ?? this.loading,
      error: error,
    );
  }
}

final matchesApiProvider = Provider<MatchesApi>((ref) {
  final userId = ref.watch(authProvider).user?.id;
  return MatchesApi(ref.watch(apiClientProvider), userId);
});

final matchesProvider = NotifierProvider<MatchesNotifier, MatchesState>(MatchesNotifier.new);

class MatchesNotifier extends Notifier<MatchesState> {
  @override
  MatchesState build() {
    // Rebuild with empty state whenever the signed-in account changes, so one
    // account never sees another account's data.
    ref.watch(authProvider.select((auth) => auth.user?.id));
    return const MatchesState();
  }

  Future<void> load() async {
    state = state.copyWith(loading: true);
    try {
      final list = await ref.read(matchesApiProvider).list();
      state = state.copyWith(matches: list, loading: false);
    } catch (err) {
      state = state.copyWith(loading: false, error: getApiErrorMessage(err));
    }
  }

  Future<void> loadMessages(String matchId) async {
    final msgs = await ref.read(matchesApiProvider).messages(matchId);
    final next = Map<String, List<ChatMessage>>.from(state.messagesByMatch);
    next[matchId] = msgs;
    // The API marks a conversation as read when its messages are fetched.
    state = state.copyWith(
      messagesByMatch: next,
      matches: [for (final m in state.matches) m.matchId == matchId ? m.asRead() : m],
    );
  }

  Future<void> sendMessage(String matchId, String text) async {
    final msg = await ref.read(matchesApiProvider).sendMessage(matchId, text);
    final next = Map<String, List<ChatMessage>>.from(state.messagesByMatch);
    final current = List<ChatMessage>.from(next[matchId] ?? const []);
    current.add(msg);
    next[matchId] = current;
    final updatedMatches = state.matches.map((m) {
      if (m.matchId != matchId) return m;
      return MatchSummary(
        matchId: m.matchId,
        userId: m.userId,
        displayName: m.displayName,
        photoUrl: m.photoUrl,
        lastMessage: msg.text,
        lastMessageAt: msg.sentAt,
        unread: false,
        matchedAt: m.matchedAt,
      );
    }).toList();
    state = state.copyWith(messagesByMatch: next, matches: updatedMatches);
  }

  Future<void> unmatch(String matchId) async {
    await ref.read(matchesApiProvider).unmatch(matchId);
    state = state.copyWith(
      matches: state.matches.where((m) => m.matchId != matchId).toList(),
    );
  }
}
