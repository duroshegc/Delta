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

  Future<List<DiscoveryCard>> fetchFeed({int limit = 10}) async {
    final res = await _client.dio.get<Map<String, dynamic>>(
      '/discovery/feed',
      queryParameters: {'limit': limit},
    );
    final candidates = ((res.data?['candidates'] as List?) ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(_normalize)
        .toList();
    return candidates;
  }

  Future<DiscoveryCard> fetchMember(String userId) async {
    final res = await _client.dio.get<Map<String, dynamic>>('/profiles/$userId');
    return _normalize(res.data ?? const {});
  }

  Future<bool> swipe(String targetUserId, SwipeDirection direction) async {
    if (direction == SwipeDirection.pass) {
      await _client.dio.post<dynamic>('/discovery/pass', data: {'targetUserId': targetUserId});
      return false;
    }
    final res = await _client.dio.post<Map<String, dynamic>>(
      '/likes/',
      data: {
        'targetUserId': targetUserId,
        'type': direction == SwipeDirection.superLike ? 'super_like' : 'like',
      },
    );
    return res.data?['matched'] == true;
  }
}

class DiscoveryState {
  const DiscoveryState({
    this.cards = const [],
    this.loading = false,
    this.error,
    this.lastMatch,
  });

  final List<DiscoveryCard> cards;
  final bool loading;
  final String? error;
  final DiscoveryCard? lastMatch;

  DiscoveryState copyWith({
    List<DiscoveryCard>? cards,
    bool? loading,
    String? error,
    bool clearError = false,
    DiscoveryCard? lastMatch,
    bool clearLastMatch = false,
  }) {
    return DiscoveryState(
      cards: cards ?? this.cards,
      loading: loading ?? this.loading,
      error: clearError ? null : (error ?? this.error),
      lastMatch: clearLastMatch ? null : (lastMatch ?? this.lastMatch),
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

  @override
  DiscoveryState build() {
    // Rebuild with empty state whenever the signed-in account changes, so one
    // account never sees another account's data.
    ref.watch(authProvider.select((auth) => auth.user?.id));
    _passed.clear();
    return const DiscoveryState();
  }

  Future<void> load() async {
    state = state.copyWith(loading: true, clearError: true);
    try {
      final cards = await ref.read(discoveryApiProvider).fetchFeed();
      state = state.copyWith(
        cards: cards.where((c) => !_passed.contains(c.userId)).toList(),
        loading: false,
      );
    } catch (err) {
      state = state.copyWith(loading: false, error: getApiErrorMessage(err));
    }
  }

  Future<void> swipe(SwipeDirection direction) async {
    if (state.cards.isEmpty) return;
    final top = state.cards.first;
    final rest = state.cards.sublist(1);
    state = state.copyWith(cards: rest);
    if (direction == SwipeDirection.pass) _passed.add(top.userId);

    try {
      final matched = await ref.read(discoveryApiProvider).swipe(top.userId, direction);
      if (matched) {
        state = state.copyWith(lastMatch: top);
      }
    } catch (_) {
      _passed.remove(top.userId);
      state = state.copyWith(cards: [top, ...state.cards]);
      rethrow;
    }

    try {
      if (rest.length < 3) {
        final more = await ref.read(discoveryApiProvider).fetchFeed();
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
