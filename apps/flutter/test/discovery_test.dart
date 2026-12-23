import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/discovery/discovery_provider.dart';
import 'package:delta_flutter/features/discovery/screens/discovery_screen.dart';
import 'package:delta_flutter/features/matches_chat/matches_provider.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _SignedOut extends AuthNotifier {
  @override
  AuthState build() => const AuthState(status: AuthStatus.unauthenticated);
}

class _FakeProfile extends ProfileNotifier {
  @override
  ProfileState build() => const ProfileState(
        profile: Profile(userId: 'me', displayName: 'Ada', birthDate: '1998-05-14', intent: 'serious'),
      );

  @override
  Future<bool> refreshLocation() async => false;
}

class _FakeMatches extends MatchesNotifier {
  @override
  Future<void> load() async {}
}

LikeAllowance _likes(int left) => LikeAllowance(
      left: left,
      resetsAt: DateTime.now().add(const Duration(hours: 5)),
    );

class _FakeDiscovery implements DiscoveryApi {
  _FakeDiscovery(this.left, {this.serverLeft});

  final int left;

  /// When the server knows better, for example after likes from another phone.
  final int? serverLeft;
  final swipes = <(String, SwipeDirection)>[];

  @override
  Future<DiscoveryFeed> fetchFeed({int limit = 10}) async => (
        cards: [
          for (final name in ['Ben', 'Cleo', 'Dev', 'Eli', 'Fay'])
            DiscoveryCard(userId: name, displayName: name, age: 30),
        ],
        likes: _likes(left),
      );

  @override
  Future<SwipeResult> swipe(String targetUserId, SwipeDirection direction) async {
    swipes.add((targetUserId, direction));
    if (direction == SwipeDirection.pass) return (matched: false, likes: null);
    if (serverLeft == 0) throw OutOfLikesException(_likes(0));
    return (matched: false, likes: _likes(left - 1));
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  Future<void> open(WidgetTester tester, _FakeDiscovery api) async {
    tester.view.physicalSize = const Size(1200, 2400);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authProvider.overrideWith(_SignedOut.new),
          profileProvider.overrideWith(_FakeProfile.new),
          matchesProvider.overrideWith(_FakeMatches.new),
          discoveryApiProvider.overrideWithValue(api),
        ],
        child: const MaterialApp(home: DiscoveryScreen()),
      ),
    );
    await tester.pumpAndSettle();
  }

  const outOfLikes = "That's all your likes for today";

  testWidgets('counts down the likes of today, but not for a pass', (tester) async {
    final api = _FakeDiscovery(2);
    await open(tester, api);
    expect(find.text('2 likes left today'), findsOneWidget);

    await tester.tap(find.byTooltip('Pass'));
    await tester.pumpAndSettle();
    expect(find.text('2 likes left today'), findsOneWidget);

    await tester.tap(find.byTooltip('Like'));
    await tester.pumpAndSettle();
    expect(find.text('1 like left today'), findsOneWidget);
    expect(api.swipes, [('Ben', SwipeDirection.pass), ('Cleo', SwipeDirection.like)]);
  });

  testWidgets('without likes left the card springs back, and passing still works', (tester) async {
    final api = _FakeDiscovery(0);
    await open(tester, api);
    expect(find.text('No likes left. More in 5 hours'), findsOneWidget);

    await tester.drag(find.text('Ben, 30'), const Offset(300, 0));
    await tester.pumpAndSettle();
    expect(find.text(outOfLikes), findsOneWidget);
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('Super like'));
    await tester.pumpAndSettle();
    expect(find.text(outOfLikes), findsOneWidget);
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    expect(api.swipes, isEmpty);

    await tester.tap(find.byTooltip('Pass'));
    await tester.pumpAndSettle();
    expect(api.swipes, [('Ben', SwipeDirection.pass)]);
  });

  testWidgets('brings the card back when the server says the likes are used up', (tester) async {
    await open(tester, _FakeDiscovery(3, serverLeft: 0));
    await tester.tap(find.byTooltip('Like'));
    await tester.pumpAndSettle();
    expect(find.text(outOfLikes), findsOneWidget);
    expect(find.text('Ben, 30'), findsOneWidget);
    expect(find.text('No likes left. More in 5 hours'), findsOneWidget);
  });
}
