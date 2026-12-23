import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/discovery/discovery_provider.dart';
import 'package:delta_flutter/features/discovery/screens/discovery_screen.dart';
import 'package:delta_flutter/features/discovery/widgets/swipe_card.dart';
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

  int left;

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

  const done = "That's all for today";

  void expectNobodyShown() {
    expect(find.text(done), findsOneWidget);
    expect(find.textContaining('in 5 hours'), findsOneWidget);
    expect(find.byType(SwipeCard), findsNothing);
    expect(find.byTooltip('Like'), findsNothing);
    expect(find.byTooltip('Pass'), findsNothing);
  }

  testWidgets('shows nobody after the last like of the day, and no count before', (tester) async {
    final api = _FakeDiscovery(1);
    await open(tester, api);
    expect(find.textContaining('left'), findsNothing);

    await tester.tap(find.byTooltip('Pass'));
    await tester.pumpAndSettle();
    expect(find.text('Cleo, 30'), findsOneWidget);

    await tester.tap(find.byTooltip('Like'));
    await tester.pumpAndSettle();
    expectNobodyShown();
    expect(api.swipes, [('Ben', SwipeDirection.pass), ('Cleo', SwipeDirection.like)]);
  });

  testWidgets('shows nobody when the app opens without likes left', (tester) async {
    await open(tester, _FakeDiscovery(0));
    expectNobodyShown();
  });

  testWidgets('shows nobody when the server says the likes are used up', (tester) async {
    await open(tester, _FakeDiscovery(3, serverLeft: 0));
    await tester.tap(find.byTooltip('Like'));
    await tester.pumpAndSettle();
    expectNobodyShown();
  });

  testWidgets('people come back by themselves when the new day starts', (tester) async {
    final api = _FakeDiscovery(0);
    await open(tester, api);
    expectNobodyShown();
    api.left = 20;
    await tester.pump(const Duration(hours: 5, seconds: 2));
    await tester.pumpAndSettle();
    expect(find.text(done), findsNothing);
    expect(find.text('Ben, 30'), findsOneWidget);
  });
}
