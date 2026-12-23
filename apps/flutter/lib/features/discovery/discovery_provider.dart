import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/api/api_errors.dart';
import '../../core/providers.dart';
import '../auth/auth_provider.dart';
import '../profile/profile_models.dart';

enum SwipeDirection { like, pass, superLike }

class DiscoveryPhoto {
  const DiscoveryPhoto({required this.id, required this.url});

  final String id;
  final String url;
}

class DiscoveryCard {
  const DiscoveryCard({
    required this.userId,
    required this.displayName,
    required this.age,
    this.bio = '',
    this.distanceKm,
    this.city,
    this.intent,
    this.interests = const [],
    this.prompts = const [],
    this.photos = const [],
    this.verified = false,
  });

  final String userId;
  final String displayName;
  final int age;
  final String bio;
  final double? distanceKm;
  final String? city;
  final String? intent;
  final List<String> interests;
  final List<ProfilePrompt> prompts;
  final List<DiscoveryPhoto> photos;
  final bool verified;
}

/// How many likes are left today. Super likes count too, passing does not.
class LikeAllowance {
  const LikeAllowance({required this.left, required this.resetsAt});

  final int left;
  final DateTime resetsAt;

  static LikeAllowance? fromJson(Object? json) {
    if (json is! Map) return null;
    final left = json['left'];
    final resetsAt = DateTime.tryParse('${json['resetsAt']}');
    if (left is! num || resetsAt == null) return null;
    return LikeAllowance(left: left.toInt(), resetsAt: resetsAt);
  }

  bool get usedUp => left <= 0 && DateTime.now().isBefore(resetsAt);

  LikeAllowance get afterOne => LikeAllowance(left: left - 1, resetsAt: resetsAt);

  /// "in 5 hours"
  String get moreIn {
    final minutes = resetsAt.difference(DateTime.now()).inMinutes + 1;
    if (minutes <= 1) return 'in a minute';
    if (minutes < 60) return 'in $minutes minutes';
    final hours = (minutes / 60).round();
    return hours == 1 ? 'in an hour' : 'in $hours hours';
  }
}

/// The server says today's likes are used up.
class OutOfLikesException implements Exception {
  const OutOfLikesException(this.likes);

  final LikeAllowance? likes;

  @override
  String toString() => "You've used your likes for today";
}

typedef DiscoveryFeed = ({List<DiscoveryCard> cards, LikeAllowance? likes});
typedef SwipeResult = ({bool matched, LikeAllowance? likes});

class DiscoveryApi {
  DiscoveryApi(this._client);

  final ApiClient _client;

  DiscoveryCard _normalize(Map<String, dynamic> c) {
    final media = ((c['media'] as List?) ?? const [])
        .whereType<Map<String, dynamic>>()
        .where((m) => m['type'] == 'profile_image')
        .toList()
      ..sort((a, b) => ((a['order'] as num?) ?? 0).compareTo((b['order'] as num?) ?? 0));

    final location = c['location'] as Map<String, dynamic>?;
    return DiscoveryCard(
      userId: (c['userId'] ?? '').toString(),
      displayName: (c['displayName'] ?? 'Delta member').toString(),
      age: (c['age'] as num?)?.toInt() ?? 0,
      bio: (c['bio'] ?? '').toString(),
      distanceKm: (c['distance'] as num?)?.toDouble(),
      city: location?['city'] as String?,
      intent: c['intent'] as String?,
      prompts: [
        for (final p in ((c['prompts'] as List?) ?? const []).whereType<Map<String, dynamic>>())
          ProfilePrompt(
            question: (p['question'] ?? '').toString(),
            answer: (p['answer'] ?? '').toString(),
          ),
      ],
      interests: ((c['interests'] as List?) ?? const []).map((e) => e.toString()).toList(),
      photos: media
          .map((m) => DiscoveryPhoto(id: (m['id'] ?? '').toString(), url: (m['url'] ?? '').toString()))
          .toList(),
      verified: c['isVerified'] == true,
    );
  }

  Future<DiscoveryFeed> fetchFeed({int limit = 10}) async {
    final res = await _client.dio.get<Map<String, dynamic>>(
      '/discovery/feed',
      queryParameters: {'limit': limit},
    );
    final candidates = ((res.data?['candidates'] as List?) ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(_normalize)
        .toList();
    return (cards: candidates, likes: LikeAllowance.fromJson(res.data?['likes']));
  }

  Future<DiscoveryCard> fetchMember(String userId) async {
    final res = await _client.dio.get<Map<String, dynamic>>('/profiles/$userId');
    return _normalize(res.data ?? const {});
  }

  Future<SwipeResult> swipe(String targetUserId, SwipeDirection direction) async {
    if (direction == SwipeDirection.pass) {
      await _client.dio.post<dynamic>('/discovery/pass', data: {'targetUserId': targetUserId});
      return (matched: false, likes: null);
    }
    try {
      final res = await _client.dio.post<Map<String, dynamic>>(
        '/likes/',
        data: {
          'targetUserId': targetUserId,
          'type': direction == SwipeDirection.superLike ? 'super_like' : 'like',
        },
      );
      return (
        matched: res.data?['matched'] == true,
        likes: LikeAllowance.fromJson(res.data?['likes']),
      );
    } on DioException catch (err) {
      final body = err.response?.data;
      if (body is Map && body['code'] == 'LIKE_LIMIT_REACHED') {
        throw OutOfLikesException(LikeAllowance.fromJson(body['details']));
      }
      rethrow;
    }
  }
}

class DiscoveryState {
  const DiscoveryState({
    this.cards = const [],
    this.loading = false,
    this.error,
    this.lastMatch,
    this.likes,
  });

  final List<DiscoveryCard> cards;
  final bool loading;
  final String? error;
  final DiscoveryCard? lastMatch;

  /// Null until the server has said.
  final LikeAllowance? likes;

  /// Nobody is shown once today's likes are used up.
  bool get doneForToday => likes?.usedUp ?? false;

  DiscoveryState copyWith({
    List<DiscoveryCard>? cards,
    bool? loading,
    String? error,
    bool clearError = false,
    DiscoveryCard? lastMatch,
    bool clearLastMatch = false,
    LikeAllowance? likes,
  }) {
    return DiscoveryState(
      cards: cards ?? this.cards,
      loading: loading ?? this.loading,
      error: clearError ? null : (error ?? this.error),
      lastMatch: clearLastMatch ? null : (lastMatch ?? this.lastMatch),
      likes: likes ?? this.likes,
    );
  }
}

final discoveryApiProvider = Provider<DiscoveryApi>((ref) {
  return DiscoveryApi(ref.watch(apiClientProvider));
});

/// Someone's full profile, by user id.
final memberProvider = FutureProvider.autoDispose.family<DiscoveryCard, String>(
  (ref, userId) => ref.watch(discoveryApiProvider).fetchMember(userId),
);

final discoveryProvider =
    NotifierProvider<DiscoveryNotifier, DiscoveryState>(DiscoveryNotifier.new);

class DiscoveryNotifier extends Notifier<DiscoveryState> {
  /// The feed can arrive before a pass is saved, so filter them here too.
  final _passed = <String>{};
  Timer? _newDay;

  @override
  DiscoveryState build() {
    // Rebuild with empty state whenever the signed-in account changes, so one
    // account never sees another account's data.
    ref.watch(authProvider.select((auth) => auth.user?.id));
    _passed.clear();
    ref.onDispose(() => _newDay?.cancel());
    return const DiscoveryState();
  }

  /// Brings people back by itself when the new day starts.
  void _setLikes(LikeAllowance? likes) {
    if (likes == null) return;
    state = state.copyWith(likes: likes);
    _newDay?.cancel();
    if (likes.usedUp) {
      _newDay = Timer(likes.resetsAt.difference(DateTime.now()) + const Duration(seconds: 1), load);
    }
  }

  Future<void> load() async {
    state = state.copyWith(loading: true, clearError: true);
    try {
      final feed = await ref.read(discoveryApiProvider).fetchFeed();
      state = state.copyWith(
        cards: feed.cards.where((c) => !_passed.contains(c.userId)).toList(),
        loading: false,
      );
      _setLikes(feed.likes);
    } catch (err) {
      state = state.copyWith(loading: false, error: getApiErrorMessage(err));
    }
  }

  Future<void> swipe(SwipeDirection direction) async {
    if (state.cards.isEmpty) return;
    final top = state.cards.first;
    final rest = state.cards.sublist(1);
    final likes = state.likes;
    // Counted right away, so that the next person does not show for a moment.
    state = state.copyWith(
      cards: rest,
      likes: direction == SwipeDirection.pass ? null : likes?.afterOne,
    );
    if (direction == SwipeDirection.pass) _passed.add(top.userId);

    try {
      final result = await ref.read(discoveryApiProvider).swipe(top.userId, direction);
      if (result.matched) state = state.copyWith(lastMatch: top);
      _setLikes(result.likes);
    } on OutOfLikesException catch (err) {
      state = state.copyWith(cards: [top, ...state.cards]);
      _setLikes(err.likes);
      return;
    } catch (_) {
      _setLikes(likes);
      _passed.remove(top.userId);
      state = state.copyWith(cards: [top, ...state.cards]);
      rethrow;
    }

    try {
      if (rest.length < 3 && !state.doneForToday) {
        final more = (await ref.read(discoveryApiProvider).fetchFeed()).cards;
        final existing = state.cards.map((c) => c.userId).toSet();
        final unique = more
            .where((c) => !existing.contains(c.userId) && !_passed.contains(c.userId))
            .toList();
        if (unique.isNotEmpty) {
          state = state.copyWith(cards: [...state.cards, ...unique]);
        }
      }
    } catch (_) {
      // The swipe itself is saved; the next swipe tries to top up again.
    }
  }

  void dismissMatch() {
    state = state.copyWith(clearLastMatch: true);
  }
}
