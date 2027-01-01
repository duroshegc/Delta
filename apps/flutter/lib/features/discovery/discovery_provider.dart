import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/api/api_errors.dart';
import '../../core/providers.dart';
import '../../core/telemetry.dart';
import '../auth/auth_provider.dart';
import '../profile/profile_models.dart';

enum SwipeDirection { like, pass, superLike }

// Keep these in sync with PERK_PRICES on the server.
const superLikeCost = 3;

enum Perk {
  likes(5),
  undo(2),
  reveal(10),
  filters(10),
  boost(15);

  const Perk(this.cost);

  final int cost;
}

/// Who the deck shows. Anything but everyone needs a perk that is running.
class DeckFilter {
  const DeckFilter({this.likedYou = false, this.verifiedOnly = false, this.intent});

  final bool likedYou;
  final bool verifiedOnly;
  final String? intent;

  bool get everyone => !likedYou && !verifiedOnly && intent == null;
}

class DiscoveryPhoto {
  const DiscoveryPhoto({required this.id, required this.url});

  final String id;
  final String url;
}

/// What the member writes about someone's photo. It goes along with a like.
class PhotoComment {
  const PhotoComment({required this.photoId, required this.text});

  /// Keep this in sync with MAX_COMMENT on the server.
  static const maxLength = 150;

  final String photoId;
  final String text;
}

class DiscoveryCard {
  const DiscoveryCard({
    required this.userId,
    required this.displayName,
    required this.age,
    this.bio = '',
    this.distanceKm,
    this.city,
    this.country,
    this.intent,
    this.interests = const [],
    this.languages = const [],
    this.prompts = const [],
    this.photos = const [],
    this.verified = false,
    this.pick = false,
    this.comment,
  });

  final String userId;
  final String displayName;
  final int age;
  final String bio;
  final double? distanceKm;
  final String? city;

  /// Its code. Null while they travel, as [city] says it then.
  final String? country;

  /// "Austin, 3 km away", or the country once they are too far to meet up.
  String get place => describePlace(city: city, country: country, km: distanceKm);
  final String? intent;
  final List<String> interests;
  final List<String> languages;
  final List<ProfilePrompt> prompts;
  final List<DiscoveryPhoto> photos;
  final bool verified;

  /// Today's pick. They see the member as theirs too.
  final bool pick;

  /// What they wrote about a photo of the member. The server only says so to
  /// members who may see who liked them.
  final ({String text, String? photoUrl})? comment;
}

String describePlace({String? city, String? country, double? km}) => [
      if (city?.isNotEmpty ?? false) city!,
      if (km != null && km <= 200)
        km < 2 ? 'nearby' : '${km.round()} km away'
      else if (country?.isNotEmpty ?? false)
        country!,
    ].join(', ');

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
      city: c['traveling'] == true ? "Visiting ${location?['city']}, ${location?['country']}" : location?['city'] as String?,
      country: c['traveling'] == true ? null : location?['country'] as String?,
      intent: c['intent'] as String?,
      prompts: [
        for (final p in ((c['prompts'] as List?) ?? const []).whereType<Map<String, dynamic>>())
          ProfilePrompt(
            question: (p['question'] ?? '').toString(),
            answer: (p['answer'] ?? '').toString(),
          ),
      ],
      interests: ((c['interests'] as List?) ?? const []).map((e) => e.toString()).toList(),
      languages: ((c['languages'] as List?) ?? const []).map((e) => e.toString()).toList(),
      photos: media
          .map((m) => DiscoveryPhoto(id: (m['id'] ?? '').toString(), url: (m['url'] ?? '').toString()))
          .toList(),
      verified: c['isVerified'] == true,
      pick: c['pick'] == true,
      comment: switch (c['comment']) {
        {'text': final String text} && final Map comment =>
          (text: text, photoUrl: comment['photoUrl'] as String?),
        _ => null,
      },
    );
  }

  Future<void> buy(Perk perk, String requestId, {int? cost}) async {
    await _client.dio.post<dynamic>(
      '/discovery/perks',
      data: {'perk': perk.name, 'agreedCost': cost ?? perk.cost, 'requestId': requestId},
    );
  }

  Future<DiscoveryFeed> fetchFeed({
    int limit = 10,
    DeckFilter filter = const DeckFilter(),
  }) async {
    final res = await _client.dio.get<Map<String, dynamic>>(
      '/discovery/feed',
      queryParameters: {
        'limit': limit,
        'mode': 'deck',
        if (filter.likedYou) 'likedYou': 'true',
        if (filter.verifiedOnly) 'verifiedOnly': 'true',
        'intent': ?filter.intent,
      },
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

  Future<void> viewed(String userId) async {
    try {
      await _client.dio.post<dynamic>('/discovery/view', data: {'targetUserId': userId});
    } on DioException {
      // A swipe also confirms the view. Never interrupt the deck for analytics.
    }
  }

  Future<SwipeResult> swipe(
    String targetUserId,
    SwipeDirection direction, {
    PhotoComment? comment,
  }) async {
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
          if (direction == SwipeDirection.superLike) 'agreedCost': superLikeCost,
          if (comment != null) 'comment': {'photoId': comment.photoId, 'text': comment.text},
        },
      );
      return (
        matched: res.data?['matched'] == true,
        likes: LikeAllowance.fromJson(res.data?['likes']),
      );
    } on DioException catch (err) {
      if (getApiErrorCode(err) == 'LIKE_LIMIT_REACHED') {
        throw OutOfLikesException(LikeAllowance.fromJson((err.response!.data as Map)['details']));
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
    this.filter = const DeckFilter(),
  });

  final DeckFilter filter;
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
    DeckFilter? filter,
  }) {
    return DiscoveryState(
      filter: filter ?? this.filter,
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
  // A rank refresh may race the next swipe or a change of account.
  final _seen = <String>{};
  int _account = 0;
  int _request = 0;
  int _feedback = 0;
  Timer? _newDay;
  DiscoveryCard? _lastPassed;

  /// Comments that were not sent yet, by photo.
  final drafts = <String, String>{};

  @override
  DiscoveryState build() {
    // Rebuild with empty state whenever the signed-in account changes, so one
    // account never sees another account's data.
    ref.watch(authProvider.select((auth) => auth.user?.id));
    _account++;
    _request++;
    _feedback = 0;
    _seen.clear();
    _lastPassed = null;
    drafts.clear();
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

  Future<void> show(DeckFilter filter) {
    state = state.copyWith(filter: filter, cards: const []);
    return load();
  }

  /// Pays for [perk] and applies it to the deck. Asking again with the same
  /// [requestId] is not charged twice. [cost] is zero when a plan includes it.
  Future<void> buy(Perk perk, String requestId, {int? cost}) async {
    final account = _account;
    await ref.read(discoveryApiProvider).buy(perk, requestId, cost: cost);
    if (!ref.mounted || account != _account) return;
    if (perk == Perk.undo) {
      final back = _lastPassed;
      _lastPassed = null;
      if (back != null) {
        _seen.remove(back.userId);
        state = state.copyWith(
          cards: [back, ...state.cards.where((c) => c.userId != back.userId)],
        );
        return;
      }
      _seen.clear();
    }
    if (perk == Perk.undo || perk == Perk.likes) await load();
  }

  Future<void> load() async {
    final request = ++_request;
    state = state.copyWith(loading: true, clearError: true);
    try {
      final feed = await ref.read(discoveryApiProvider).fetchFeed(filter: state.filter);
      if (!ref.mounted || request != _request) return;
      _feedback = 0;
      state = state.copyWith(
        cards: feed.cards.where((c) => !_seen.contains(c.userId)).toList(),
        loading: false,
      );
      _setLikes(feed.likes);
    } catch (err) {
      if (!ref.mounted || request != _request) return;
      // The perk behind the filter has run out.
      if (!state.filter.everyone && err is DioException && err.response?.statusCode == 400) {
        return show(const DeckFilter());
      }
      state = state.copyWith(loading: false, error: getApiErrorMessage(err));
    }
  }

  Future<void> swipe(SwipeDirection direction, {PhotoComment? comment}) async {
    if (state.cards.isEmpty) return;
    final account = _account;
    final top = state.cards.first;
    final rest = state.cards.sublist(1);
    final likes = state.likes;
    // Counted right away, so that the next person does not show for a moment.
    state = state.copyWith(
      cards: rest,
      likes: direction == SwipeDirection.pass ? null : likes?.afterOne,
    );
    _seen.add(top.userId);
    if (_seen.length > 100) _seen.remove(_seen.first);

    try {
      final result = await ref.read(discoveryApiProvider).swipe(top.userId, direction, comment: comment);
      if (!ref.mounted || account != _account) return;
      drafts.remove(comment?.photoId);
      _lastPassed = direction == SwipeDirection.pass ? top : _lastPassed;
      if (result.matched) {
        state = state.copyWith(lastMatch: top);
        ref.read(telemetryProvider).event('match', {'from': 'discover'});
      }
      _setLikes(result.likes);
    } on OutOfLikesException catch (err) {
      if (!ref.mounted || account != _account) return;
      _seen.remove(top.userId);
      state = state.copyWith(cards: [top, ...state.cards]);
      _setLikes(err.likes);
      return;
    } catch (_) {
      if (!ref.mounted || account != _account) return;
      _setLikes(likes);
      _seen.remove(top.userId);
      state = state.copyWith(cards: [top, ...state.cards]);
      rethrow;
    }

    _feedback++;
    if (state.loading || state.doneForToday || (_feedback < 4 && state.cards.length >= 3)) return;
    final request = ++_request;
    _feedback = 0;
    try {
      final feed = await ref.read(discoveryApiProvider).fetchFeed(filter: state.filter);
      if (!ref.mounted || request != _request || state.doneForToday) return;
      // Preserve the card under the member's finger. Re-rank the rest
      // from the latest server exclusions, without replaying a swipe.
      final current = state.cards.firstOrNull;
      final fresh = feed.cards.where((c) =>
          c.userId != current?.userId && !_seen.contains(c.userId));
      state = state.copyWith(cards: [?current, ...fresh], clearError: true);
      if (feed.likes?.usedUp == true) _setLikes(feed.likes);
    } catch (err) {
      if (!ref.mounted || request != _request) return;
      if (state.cards.isEmpty) state = state.copyWith(error: getApiErrorMessage(err));
    }
  }

  void dismissMatch() {
    state = state.copyWith(clearLastMatch: true);
  }
}
