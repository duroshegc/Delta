import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/api/api_errors.dart';
import '../../core/api/media_upload.dart';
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
    this.yourTurn,
    required this.matchedAt,
  });

  final String matchId;
  final String userId;
  final String displayName;
  final String? photoUrl;
  final String? lastMessage;
  final String? lastMessageAt;
  final bool unread;

  /// Set when they wait for an answer. 1 is the one to answer first.
  final int? yourTurn;
  final String matchedAt;

  MatchSummary asRead() => _with(lastMessage, lastMessageAt, unread: false, yourTurn: yourTurn);

  MatchSummary withMessage(ChatMessage message, {required bool unread}) =>
      _with(message.preview, message.sentAt, unread: unread);

  MatchSummary _with(String? message, String? at, {required bool unread, int? yourTurn}) => MatchSummary(
        matchId: matchId,
        userId: userId,
        displayName: displayName,
        photoUrl: photoUrl,
        lastMessage: message,
        lastMessageAt: at,
        unread: unread,
        yourTurn: yourTurn,
        matchedAt: matchedAt,
      );
}

/// What became of a video call. Missed covers declined and unanswered.
enum CallOutcome { ringing, active, missed, ended }

/// The emoji people can put on a message. The API takes no others.
const chatReactions = ['❤️', '😂', '😮', '😢', '🔥', '👍'];

/// A photo or voice message.
class ChatMedia {
  const ChatMedia({
    required this.id,
    required this.url,
    required this.isVoice,
    this.aspectRatio = 1,
    this.duration = Duration.zero,
    this.receivedAt,
  });

  factory ChatMedia.fromJson(Map<String, dynamic> json) {
    final (width, height) = (json['width'] as num? ?? 0, json['height'] as num? ?? 0);
    return ChatMedia(
      id: (json['id'] ?? '').toString(),
      url: (json['url'] ?? '').toString(),
      isVoice: json['mediaType'] == 'chat_audio',
      aspectRatio: width > 0 && height > 0 ? width / height : 1,
      duration: Duration(milliseconds: ((json['duration'] as num? ?? 0) * 1000).round()),
      receivedAt: DateTime.now(),
    );
  }

  final String id;

  /// Works for an hour. Empty when a moderator took it down.
  final String url;
  final bool isVoice;
  final double aspectRatio;
  final Duration duration;
  final DateTime? receivedAt;

  bool get isFresh =>
      url.isNotEmpty &&
      receivedAt != null &&
      DateTime.now().difference(receivedAt!) < const Duration(minutes: 45);
}

/// The message that another one answers.
class ChatQuote {
  const ChatQuote({required this.id, required this.isMine, required this.text});

  final String id;
  final bool isMine;
  final String text;
}

/// Some messages, oldest first, and how to ask for the ones before them.
class ChatPage {
  const ChatPage(this.messages, {this.before});

  final List<ChatMessage> messages;
  final String? before;
}

class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.matchId,
    required this.isMine,
    required this.text,
    required this.sentAt,
    this.call,
    this.callDuration,
    this.replyTo,
    this.aboutPhotoUrl,
    this.media = const [],
    this.reactions = const {},
    this.read = false,
    this.deleted = false,
  });

  final String id;
  final String matchId;
  final bool isMine;
  final String text;
  final String sentAt;

  /// Set when this is the trace of a call rather than something written.
  final CallOutcome? call;
  final Duration? callDuration;
  final ChatQuote? replyTo;

  /// The profile photo this was written about, with a like, before they matched.
  final String? aboutPhotoUrl;
  final List<ChatMedia> media;

  /// One emoji per person, by their id.
  final Map<String, String> reactions;

  /// By the other person.
  final bool read;

  /// Unsent. Nothing is left of it but its place in the chat.
  final bool deleted;

  /// In one line, for the list of chats and for answers.
  String get preview => deleted
      ? 'Message deleted'
      : text.isNotEmpty
          ? text
          : media.firstOrNull == null
              ? ''
              : media.first.isVoice
                  ? 'Voice message'
                  : 'Photo';

  ChatMessage copyWith({
    List<ChatMedia>? media,
    Map<String, String>? reactions,
    bool? read,
  }) =>
      ChatMessage(
        id: id,
        matchId: matchId,
        isMine: isMine,
        text: text,
        sentAt: sentAt,
        call: call,
        callDuration: callDuration,
        replyTo: replyTo,
        aboutPhotoUrl: aboutPhotoUrl,
        media: media ?? this.media,
        reactions: reactions ?? this.reactions,
        read: read ?? this.read,
        deleted: deleted,
      );
}

/// A first message to suggest. Without an [id] it is one the app came up with.
typedef ChatStarter = ({String? id, String text});

/// Null when the server could not say.
final chatStartersProvider = FutureProvider.autoDispose.family<List<ChatStarter>?, String>(
  (ref, conversationId) async {
    try {
      return await ref.watch(matchesApiProvider).starters(conversationId);
    } catch (_) {
      return null;
    }
  },
);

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
      yourTurn: (c['yourTurn'] as num?)?.toInt(),
      matchedAt: lastAt ?? DateTime.now().toUtc().toIso8601String(),
    );
  }

  ChatMessage parseMessage(Map<String, dynamic> m) {
    final call = m['call'] as Map<String, dynamic>?;
    final seconds = call?['durationSeconds'] as num?;
    final quote = m['replyTo'] as Map<String, dynamic>?;
    final sender = (m['senderId'] ?? '').toString();
    Iterable<Map<String, dynamic>> maps(String key) =>
        ((m[key] as List?) ?? const []).whereType<Map<String, dynamic>>();
    return ChatMessage(
      id: (m['id'] ?? '').toString(),
      matchId: (m['conversationId'] ?? '').toString(),
      isMine: sender == _currentUserId,
      text: m['textIsFallback'] == true ? '' : (m['text'] ?? '').toString(),
      sentAt: (m['createdAt'] ?? DateTime.now().toUtc().toIso8601String()).toString(),
      call: call == null ? null : CallOutcome.values.asNameMap()[call['outcome']],
      callDuration: seconds == null ? null : Duration(seconds: seconds.toInt()),
      replyTo: quote == null
          ? null
          : ChatQuote(
              id: quote['id'].toString(),
              isMine: quote['senderId'].toString() == _currentUserId,
              text: (quote['text'] ??
                      (quote['mediaType'] == 'chat_audio' ? 'Voice message' : 'Photo'))
                  .toString(),
            ),
      aboutPhotoUrl: (m['aboutPhoto'] as Map<String, dynamic>?)?['url'] as String?,
      media: maps('media').map(ChatMedia.fromJson).toList(),
      reactions: {
        for (final item in maps('reactions')) item['userId'].toString(): item['emoji'].toString(),
      },
      read: ((m['readBy'] as List?) ?? const []).any((id) => id.toString() != sender),
      deleted: m['deleted'] == true,
    );
  }

  String? get userId => _currentUserId;

  Future<List<MatchSummary>> list() async {
    final res = await _client.dio.get<Map<String, dynamic>>('/conversations');
    final list = (res.data?['conversations'] as List?) ?? const [];
    return list.whereType<Map<String, dynamic>>().map(_normalizeConversation).toList();
  }

  /// The latest messages, or the ones [before] an earlier page.
  Future<ChatPage> messages(String conversationId, {String? before}) async {
    final res = await _client.dio.get<Map<String, dynamic>>(
      '/conversations/$conversationId/messages',
      queryParameters: {'cursor': ?before},
    );
    final list = (res.data?['messages'] as List?) ?? const [];
    return ChatPage(
      list.whereType<Map<String, dynamic>>().map(parseMessage).toList(),
      before: res.data?['cursor'] as String?,
    );
  }

  /// Returns the id to send along with a message.
  Future<String> uploadPhoto(List<int> bytes) async {
    final media = await uploadMedia(
      _client,
      bytes,
      fileName: 'photo.jpg',
      mediaType: 'chat_image',
    );
    return media['id'].toString();
  }

  Future<String> uploadVoice(List<int> bytes, Duration length) async {
    final media = await uploadMedia(
      _client,
      bytes,
      fileName: 'voice.m4a',
      mediaType: 'chat_audio',
      mimeType: 'audio/mp4',
      extra: {'duration': length.inMilliseconds / 1000},
    );
    return media['id'].toString();
  }

  Future<ChatMessage> react(ChatMessage message, String? emoji) async {
    final path = '/conversations/${message.matchId}/messages/${message.id}/reaction';
    final res = emoji == null
        ? await _client.dio.delete<Map<String, dynamic>>(path)
        : await _client.dio.put<Map<String, dynamic>>(path, data: {'emoji': emoji});
    return parseMessage(res.data!);
  }

  Future<ChatMessage> unsend(ChatMessage message) async {
    final res = await _client.dio.delete<Map<String, dynamic>>(
      '/conversations/${message.matchId}/messages/${message.id}',
    );
    return parseMessage(res.data!);
  }

  Future<void> markRead(String conversationId) =>
      _client.dio.post<dynamic>('/conversations/$conversationId/read');

  Future<void> showTyping(String conversationId, {required bool typing}) => _client.dio
      .post<dynamic>('/conversations/$conversationId/typing', data: {'typing': typing});

  Future<List<ChatStarter>> starters(String conversationId) async {
    final res = await _client.dio.get<Map<String, dynamic>>('/conversations/$conversationId/starters');
    return [
      for (final item in ((res.data?['starters'] as List?) ?? const []).whereType<Map<String, dynamic>>())
        (id: item['id'] as String?, text: (item['text'] ?? '').toString()),
    ];
  }

  Future<ChatMessage> sendMessage(
    String conversationId,
    String text, {
    List<String> mediaIds = const [],
    String? replyToId,
    String? starterId,
  }) async {
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/conversations/$conversationId/messages',
      data: {
        if (text.isNotEmpty) 'text': text,
        'mediaIds': mediaIds,
        'replyToId': ?replyToId,
        'starterId': ?starterId,
      },
    );
    return parseMessage(res.data ?? const <String, dynamic>{});
  }

  Future<void> rateConnection(String conversationId, bool? enjoyed) async {
    await _client.dio.post<dynamic>(
      '/conversations/$conversationId/feedback',
      data: {'enjoyed': enjoyed},
    );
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
    this.olderByMatch = const {},
    this.typing = const {},
    this.loading = false,
    this.error,
  });

  final List<MatchSummary> matches;
  final Map<String, List<ChatMessage>> messagesByMatch;

  /// How to ask for what came before the loaded messages. None when that is all.
  final Map<String, String> olderByMatch;

  /// The chats in which the other person is writing.
  final Set<String> typing;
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
    Map<String, String>? olderByMatch,
    Set<String>? typing,
    bool? loading,
    String? error,
  }) {
    return MatchesState(
      matches: matches ?? this.matches,
      messagesByMatch: messagesByMatch ?? this.messagesByMatch,
      olderByMatch: olderByMatch ?? this.olderByMatch,
      typing: typing ?? this.typing,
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
    ref.onDispose(() {
      _markRead?.cancel();
      for (final timer in _typingEnds.values) {
        timer.cancel();
      }
      _typingEnds.clear();
    });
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
    final page = await ref.read(matchesApiProvider).messages(matchId);
    final known = state.messagesByMatch[matchId] ?? const [];
    final ids = {for (final message in page.messages) message.id};
    // Keep what was scrolled back to, unless so much is new that some would be missing.
    final joins = known.any((message) => ids.contains(message.id));
    final start = page.messages.firstOrNull?.sentAt ?? '';
    final older = joins
        ? known.where((m) => !ids.contains(m.id) && m.sentAt.compareTo(start) < 0).toList()
        : const <ChatMessage>[];
    // The API marks a conversation as read when its messages are fetched.
    state = state.copyWith(
      messagesByMatch: {
        ...state.messagesByMatch,
        matchId: [...older, ...page.messages.map((m) => _keepLinks(m, known))],
      },
      olderByMatch: older.isEmpty ? _before(matchId, page) : null,
      matches: [for (final m in state.matches) m.matchId == matchId ? m.asRead() : m],
    );
  }

  bool _loadingOlder = false;

  Future<void> loadOlder(String matchId) async {
    final before = state.olderByMatch[matchId];
    if (before == null || _loadingOlder) return;
    _loadingOlder = true;
    try {
      final page = await ref.read(matchesApiProvider).messages(matchId, before: before);
      // Loaded anew in the meantime.
      if (state.olderByMatch[matchId] != before) return;
      final known = state.messagesByMatch[matchId] ?? const [];
      final ids = {for (final message in known) message.id};
      state = state.copyWith(
        messagesByMatch: {
          ...state.messagesByMatch,
          matchId: [...page.messages.where((m) => !ids.contains(m.id)), ...known],
        },
        olderByMatch: _before(matchId, page),
      );
    } finally {
      _loadingOlder = false;
    }
  }

  Map<String, String> _before(String matchId, ChatPage page) => {
        for (final MapEntry(:key, :value) in state.olderByMatch.entries)
          if (key != matchId) key: value,
        matchId: ?page.before,
      };

  /// Every answer has new links to the same photos. With the old ones they stay
  /// on screen instead of being fetched again.
  ChatMessage _keepLinks(ChatMessage message, List<ChatMessage> known) {
    if (message.media.isEmpty) return message;
    final old = {
      for (final media in known.where((m) => m.id == message.id).expand((m) => m.media))
        if (media.isFresh) media.id: media,
    };
    return message.copyWith(
      media: [
        for (final media in message.media)
          media.url.isEmpty ? media : old[media.id] ?? media,
      ],
    );
  }

  Future<void> sendMessage(
    String matchId,
    String text, {
    List<int>? photo,
    ({List<int> bytes, Duration length})? voice,
    String? replyToId,
    String? starterId,
  }) async {
    final api = ref.read(matchesApiProvider);
    final msg = await api.sendMessage(
      matchId,
      text,
      mediaIds: [
        if (photo != null) await api.uploadPhoto(photo),
        if (voice != null) await api.uploadVoice(voice.bytes, voice.length),
      ],
      replyToId: replyToId,
      starterId: starterId,
    );
    _add(msg, unread: false);
  }

  /// Shows at once, and is taken back if the server says no.
  Future<void> react(ChatMessage message, String? emoji) async {
    final api = ref.read(matchesApiProvider);
    final me = api.userId;
    if (me == null) return;
    _replace(
      message.copyWith(
        reactions: {
          for (final MapEntry(:key, :value) in message.reactions.entries)
            if (key != me) key: value,
          me: ?emoji,
        },
      ),
    );
    try {
      _replace(await api.react(message, emoji));
    } catch (_) {
      _replace(message);
      rethrow;
    }
  }

  Future<void> unsend(ChatMessage message) async {
    _unsent(await ref.read(matchesApiProvider).unsend(message));
  }

  /// A reaction or an unsent message, as the server pushed it.
  void update(Map<String, dynamic> json) {
    final message = ref.read(matchesApiProvider).parseMessage(json);
    message.deleted ? _unsent(message) : _replace(message);
  }

  void _unsent(ChatMessage message) {
    _replace(message);
    final header = state.headerFor(message.matchId);
    // Only the last message shows in the list, and nothing came after this one.
    if (header == null || header.lastMessageAt != message.sentAt) return;
    state = state.copyWith(
      matches: [
        for (final m in state.matches)
          m.matchId == message.matchId ? m.withMessage(message, unread: m.unread) : m,
      ],
    );
  }

  void _replace(ChatMessage message) {
    final known = state.messagesByMatch[message.matchId];
    if (known == null) return;
    state = state.copyWith(
      messagesByMatch: {
        ...state.messagesByMatch,
        message.matchId: [
          for (final m in known) m.id == message.id ? _keepLinks(message, known) : m,
        ],
      },
    );
  }

  final _typingEnds = <String, Timer>{};

  /// The other person read the chat, or is writing in it.
  void chatEvent(String type, Map<String, dynamic> chat) {
    final id = chat['conversationId'].toString();
    if (type == 'typing') return _setTyping(id, chat['typing'] == true);
    final known = state.messagesByMatch[id];
    if (type != 'read' || known == null) return;
    state = state.copyWith(
      messagesByMatch: {
        ...state.messagesByMatch,
        id: [for (final m in known) m.isMine && !m.read ? m.copyWith(read: true) : m],
      },
    );
  }

  void _setTyping(String matchId, bool typing) {
    _typingEnds.remove(matchId)?.cancel();
    if (typing) {
      // Repeated every few seconds. Their phone may go away without saying so.
      _typingEnds[matchId] = Timer(const Duration(seconds: 6), () => _setTyping(matchId, false));
    }
    if (state.typing.contains(matchId) == typing) return;
    state = state.copyWith(
      typing: {...state.typing.where((id) => id != matchId), if (typing) matchId},
    );
  }

  Future<void> showTyping(String matchId, {required bool typing}) =>
      ref.read(matchesApiProvider).showTyping(matchId, typing: typing);

  /// The chat on screen. What arrives there counts as read.
  String? _open;
  Timer? _markRead;

  void openChat(String matchId) => _open = matchId;

  void closeChat(String matchId) {
    if (_open != matchId) return;
    _open = null;
    if (_markRead?.isActive ?? false) {
      _markRead!.cancel();
      ref.read(matchesApiProvider).markRead(matchId).ignore();
    }
  }

  /// A message that was just sent to us, as the server pushed it.
  void receive(Map<String, dynamic> json) {
    final message = ref.read(matchesApiProvider).parseMessage(json);
    if (state.headerFor(message.matchId) == null) {
      load();
      return;
    }
    _setTyping(message.matchId, false);
    final open = _open == message.matchId;
    _add(message, unread: !open);
    // Once for a burst of messages, because requests are limited.
    if (open && !(_markRead?.isActive ?? false)) {
      final api = ref.read(matchesApiProvider);
      _markRead = Timer(const Duration(seconds: 2), () => api.markRead(message.matchId).ignore());
    }
  }

  void _add(ChatMessage message, {required bool unread}) {
    final id = message.matchId;
    final known = state.messagesByMatch[id];
    final header = state.headerFor(id);
    state = state.copyWith(
      messagesByMatch: {
        ...state.messagesByMatch,
        // Not loaded yet: adding only this one would look like the whole chat.
        if (known != null) id: [...known.where((m) => m.id != message.id), message],
      },
      // The latest chat comes first.
      matches: header == null
          ? state.matches
          : [
              header.withMessage(message, unread: unread),
              ...state.matches.where((m) => m.matchId != id),
            ],
    );
  }

  Future<void> unmatch(String matchId) async {
    await ref.read(matchesApiProvider).unmatch(matchId);
    state = state.copyWith(
      matches: state.matches.where((m) => m.matchId != matchId).toList(),
    );
  }
}
