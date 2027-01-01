import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/discovery/discovery_provider.dart';
import 'package:delta_flutter/features/discovery/screens/discovery_screen.dart';
import 'package:delta_flutter/features/discovery/widgets/swipe_card.dart';
import 'package:delta_flutter/features/matches_chat/matches_provider.dart';
import 'package:delta_flutter/features/wallet/wallet_provider.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _SignedOut extends AuthNotifier {
  @override
  AuthState build() => const AuthState(status: AuthStatus.unauthenticated);
}

class _FakeProfile extends ProfileNotifier {
  _FakeProfile([this.verification = Verification.verified]);

  final Verification verification;

  @override
  ProfileState build() => ProfileState(
        profile: Profile(
          userId: 'me',
          displayName: 'Ada',
          birthDate: '1998-05-14',
          intent: 'serious',
          verification: verification,
        ),
      );

  @override
  Future<bool> refreshLocation() async => false;
}

class _FakeMatches extends MatchesNotifier {
  @override
  Future<void> load() async {}
}

class _Wallet extends WalletNotifier {
  @override
  WalletState build() => const WalletState(balance: WalletBalance(balance: 30));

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
  final bought = <(Perk, String)>[];
  final comments = <String>[];
  final views = <String>[];
  @override
  Future<void> viewed(String userId) async => views.add(userId);
  bool offline = false;

  @override
  Future<void> buy(Perk perk, String requestId, {int? cost}) async {
    bought.add((perk, requestId));
    if (offline) throw Exception('No connection');
  }

  @override
  Future<DiscoveryFeed> fetchFeed({
    int limit = 10,
    DeckFilter filter = const DeckFilter(),
  }) async => (
        cards: [
          for (final name in ['Ben', 'Cleo', 'Dev', 'Eli', 'Fay'])
            DiscoveryCard(
              userId: name,
              displayName: name,
              age: 30,
              photos: [
                for (final i in [1, 2]) DiscoveryPhoto(id: '$name$i', url: 'https://img/$name$i'),
              ],
              pick: name == 'Ben',
              comment: name == 'Cleo' ? (text: 'Nice dog', photoUrl: null) : null,
            ),
        ],
        likes: _likes(left),
      );

  @override
  Future<SwipeResult> swipe(
    String targetUserId,
    SwipeDirection direction, {
    PhotoComment? comment,
  }) async {
    if (comment != null) {
      comments.add('$targetUserId ${comment.photoId} ${comment.text}');
      if (offline) throw Exception('No connection');
    }
    swipes.add((targetUserId, direction));
    if (direction == SwipeDirection.pass) return (matched: false, likes: null);
    if (serverLeft == 0) throw OutOfLikesException(_likes(0));
    return (matched: false, likes: _likes(left - 1));
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _ChangingDeck extends _FakeDiscovery {
  _ChangingDeck() : super(20);
  int requests = 0;

  @override
  Future<DiscoveryFeed> fetchFeed({
    int limit = 10,
    DeckFilter filter = const DeckFilter(),
  }) async {
    final order = ++requests == 1 ? 'abcdefghij' : 'dajecbfghi';
    return (
      cards: [
        for (final id in order.split('')) DiscoveryCard(userId: id, displayName: id, age: 30),
      ],
      likes: _likes(left),
    );
  }
}

void main() {
  test('refreshes after four swipes without replacing the current card or replaying likes', () async {
    final api = _ChangingDeck();
    final container = ProviderContainer(overrides: [
      authProvider.overrideWith(_SignedOut.new),
      discoveryApiProvider.overrideWithValue(api),
    ]);
    addTearDown(container.dispose);
    final notifier = container.read(discoveryProvider.notifier);
    await notifier.load();
    for (var i = 0; i < 3; i++) {
      await notifier.swipe(SwipeDirection.pass);
    }
    expect(api.requests, 1);
    await notifier.swipe(SwipeDirection.like);
    expect(api.requests, 2);
    expect(container.read(discoveryProvider).cards.map((c) => c.userId).join(), 'ejfghi');
  });

  Future<void> open(
    WidgetTester tester,
    _FakeDiscovery api, {
    Verification verification = Verification.verified,
  }) async {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authProvider.overrideWith(_SignedOut.new),
          profileProvider.overrideWith(() => _FakeProfile(verification)),
          matchesProvider.overrideWith(_FakeMatches.new),
          walletProvider.overrideWith(_Wallet.new),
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
    expect(api.views, ['Ben']);

    await tester.tap(find.byTooltip('Pass'));
    await tester.pumpAndSettle();
    expect(find.text('Cleo, 30'), findsOneWidget);

    await tester.tap(find.byTooltip('Like'));
    await tester.pumpAndSettle();
    expectNobodyShown();
    expect(api.views, ['Ben', 'Cleo']);
    expect(api.swipes, [('Ben', SwipeDirection.pass), ('Cleo', SwipeDirection.like)]);
  });

  testWidgets('shows nobody when the app opens without likes left', (tester) async {
    final api = _FakeDiscovery(0);
    await open(tester, api);
    expect(api.views, isEmpty);
    expectNobodyShown();
  });

  testWidgets('shows nobody when the server says the likes are used up', (tester) async {
    await open(tester, _FakeDiscovery(3, serverLeft: 0));
    await tester.tap(find.byTooltip('Like'));
    await tester.pumpAndSettle();
    expectNobodyShown();
  });

  testWidgets('a Super Like is sent only after agreeing to its price', (tester) async {
    final api = _FakeDiscovery(5);
    await open(tester, api);
    await tester.tap(find.byTooltip('Super like'));
    await tester.pumpAndSettle();
    expect(find.textContaining('You have 30 delts'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(api.swipes, isEmpty);
    expect(find.text('Ben, 30'), findsOneWidget);

    // The same for a swipe up.
    await tester.drag(find.byType(SwipeCard).last, const Offset(0, -700));
    await tester.pumpAndSettle();
    expect(api.swipes, isEmpty);
    await tester.tap(find.text('Send for 3 delts'));
    await tester.pumpAndSettle();
    expect(api.swipes, [('Ben', SwipeDirection.superLike)]);
    expect(find.text('Cleo, 30'), findsOneWidget);
  });

  testWidgets('a comment on a photo goes along with a like', (tester) async {
    final api = _FakeDiscovery(5)..offline = true;
    await open(tester, api);
    final button = find.byTooltip('Comment on this photo');
    final send = find.text('Send with a like');

    // The photo that is on screen. Without a connection the text is not lost.
    await tester.tapAt(tester.getCenter(find.byType(SwipeCard).last));
    await tester.pumpAndSettle();
    await tester.tap(button.hitTestable());
    await tester.pumpAndSettle();
    await tester.tap(send);
    await tester.pumpAndSettle();
    expect(api.comments, isEmpty);
    await tester.enterText(find.byType(TextField), ' Where is that? ');
    await tester.pump();
    await tester.tap(send);
    await tester.pumpAndSettle();
    expect(api.comments, ['Ben Ben2 Where is that?']);
    expect(find.text('Ben, 30'), findsOneWidget);

    api.offline = false;
    await tester.tapAt(tester.getCenter(find.byType(SwipeCard).last));
    await tester.pumpAndSettle();
    await tester.tap(button.hitTestable());
    await tester.pumpAndSettle();
    expect(find.textContaining('Where is that?'), findsOneWidget);
    await tester.tap(send);
    await tester.pumpAndSettle();
    expect(api.swipes, [('Ben', SwipeDirection.like)]);

    // What the next person wrote shows on their card, and their profile takes comments too.
    expect(find.textContaining('Nice dog'), findsOneWidget);
    await tester.tap(find.byTooltip('View full profile').hitTestable());
    await tester.pumpAndSettle();
    expect(find.textContaining('Nice dog'), findsNWidgets(2));
    await tester.tap(button.hitTestable().first);
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Same dog?');
    await tester.pump();
    await tester.tap(send);
    await tester.pumpAndSettle();
    expect(api.comments.last, 'Cleo Cleo1 Same dog?');
    expect(find.text('Dev, 30'), findsOneWidget);
  });

  testWidgets("today's pick is marked on the card and in the profile", (tester) async {
    await open(tester, _FakeDiscovery(5));
    expect(find.text('Pick of the day'), findsOneWidget);
    await tester.tap(find.byTooltip('View full profile').hitTestable());
    await tester.pumpAndSettle();
    expect(find.text('Picked for you both today'), findsOneWidget);
  });

  testWidgets('undo brings the last person back, and a retry repeats the same request', (tester) async {
    final api = _FakeDiscovery(5)..offline = true;
    await open(tester, api);
    await tester.tap(find.byTooltip('Pass'));
    await tester.pumpAndSettle();
    expect(find.text('Cleo, 30'), findsOneWidget);

    await tester.tap(find.byTooltip('Extras'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('2 delts'));
    await tester.pumpAndSettle();
    expect(find.text('No connection'), findsOneWidget);
    api.offline = false;
    await tester.tap(find.text('2 delts'));
    await tester.pumpAndSettle();
    expect(find.text('Extras'), findsNothing);
    expect(find.text('Ben, 30'), findsOneWidget);
    expect(api.bought, hasLength(2));
    expect(api.bought.first, api.bought.last);
  });

  testWidgets('someone unverified is asked to verify, not to buy more likes', (tester) async {
    await open(tester, _FakeDiscovery(0), verification: Verification.none);
    expectNobodyShown();
    expect(find.text('Verify my profile'), findsOneWidget);
    expect(find.textContaining('Get 10 more likes'), findsNothing);
    await tester.tap(find.byTooltip('Extras'));
    await tester.pumpAndSettle();
    expect(find.text('Once verified'), findsNWidgets(2));
  });

  testWidgets('someone whose video is being checked is not asked again', (tester) async {
    await open(tester, _FakeDiscovery(0), verification: Verification.pending);
    expect(find.text("We're checking your video"), findsOneWidget);
    expect(find.textContaining('Verify'), findsNothing);
  });

  testWidgets('more likes bring people back the same day', (tester) async {
    final api = _FakeDiscovery(0);
    await open(tester, api);
    await tester.tap(find.text('Get 10 more likes for 5 delts'));
    await tester.pumpAndSettle();
    api.left = 10;
    await tester.tap(find.text('5 delts'));
    await tester.pumpAndSettle();
    expect(api.bought.single.$1, Perk.likes);
    expect(find.text('Ben, 30'), findsOneWidget);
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
