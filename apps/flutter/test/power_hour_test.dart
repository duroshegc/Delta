import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/live_match/call_allowance.dart';
import 'package:delta_flutter/features/live_match/live_match_api.dart';
import 'package:delta_flutter/features/live_match/screens/live_entry_screen.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:delta_flutter/features/wallet/wallet_provider.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

class _SignedOut extends AuthNotifier {
  @override
  AuthState build() => const AuthState(status: AuthStatus.unauthenticated);
}

class _Profile extends ProfileNotifier {
  @override
  ProfileState build() => const ProfileState(
        profile: Profile(
          userId: 'me',
          displayName: 'Ada',
          birthDate: '1998-05-14',
          intent: 'friendship',
          country: 'NZ',
          visible: true,
          interests: ['Music'],
        ),
      );
}

class _Wallet extends WalletNotifier {
  _Wallet(this.delts);
  final int delts;

  @override
  WalletState build() => WalletState(balance: WalletBalance(balance: delts));

  @override
  Future<void> load() async {}
}

class _Live implements LiveMatchApi {
  _Live(this.answer);
  CallAllowance Function() answer;
  int asked = 0;

  @override
  Future<CallAllowance> allowance() async {
    asked++;
    return answer();
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// Power Hour from [start] to [end], in minutes from now.
CallAllowance _day({int left = 5, int start = 120, int end = 180}) {
  final now = DateTime.now();
  return CallAllowance(
    limit: 5,
    left: left,
    resetsAt: now.add(const Duration(hours: 9)),
    powerHour: PowerHour(
      startsAt: now.add(Duration(minutes: start)),
      endsAt: now.add(Duration(minutes: end)),
    ),
  );
}

void main() {
  late LiveSearch? sent;

  // No camera in tests: the prompts before a search are turned down.
  setUp(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(
        const MethodChannel('FlutterWebRTC.Method'),
        (_) async => throw PlatformException(code: 'denied'),
      ));

  Future<void> open(WidgetTester tester, _Live live, {int delts = 0}) async {
    sent = null;
    tester.view.physicalSize = const Size(1200, 3200);
    addTearDown(tester.view.reset);
    final router = GoRouter(initialLocation: '/live', routes: [
      GoRoute(path: '/live', builder: (_, _) => const LiveEntryScreen()),
      GoRoute(
        path: '/live/searching',
        builder: (_, state) {
          sent = state.extra as LiveSearch;
          return const Text('Searching');
        },
      ),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        authProvider.overrideWith(_SignedOut.new),
        profileProvider.overrideWith(_Profile.new),
        walletProvider.overrideWith(() => _Wallet(delts)),
        liveMatchApiProvider.overrideWithValue(live),
      ],
      child: MaterialApp.router(routerConfig: router),
    ));
    await tester.pumpAndSettle();
  }

  testWidgets('in Power Hour a filtered call needs no delts', (tester) async {
    await open(tester, _Live(() => _day(left: 0, start: -10, end: 50)));
    expect(find.text('Power Hour is on'), findsOneWidget);
    expect(find.text('Free'), findsNWidgets(2));
    await tester.tap(find.text('Shared interests'));
    await tester.pumpAndSettle();
    expect(find.text('Top up delts'), findsNothing);
    await tester.tap(find.text('Find a match'));
    await tester.pumpAndSettle();
    expect(sent!.interests, ['Music']);
    expect(sent!.agreedCost, 0);
  });

  testWidgets('says when it starts and keeps the usual prices until then', (tester) async {
    await open(tester, _Live(_day), delts: 30);
    expect(find.textContaining('Power Hour is to'), findsOneWidget); // today or tomorrow
    expect(find.text('10 delts'), findsOneWidget);
    expect(find.textContaining('5 of 5 free calls left today'), findsOneWidget);
    await tester.tap(find.text('Shared interests'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Find a match'));
    await tester.pumpAndSettle();
    expect(sent!.agreedCost, 10);
  });

  testWidgets('asks the server again by itself when it starts', (tester) async {
    final live = _Live(() => _day(start: 1, end: 61));
    await open(tester, live);
    expect(find.text('Power Hour is on'), findsNothing);
    expect(live.asked, 1);
    live.answer = () => _day(start: -1, end: 59);
    await tester.pump(const Duration(minutes: 1, seconds: 2));
    await tester.pumpAndSettle();
    expect(live.asked, 2);
    expect(find.text('Power Hour is on'), findsOneWidget);
  });

  testWidgets('shows the price of a surprise call once the free ones are used', (tester) async {
    await open(tester, _Live(() => _day(left: 0)), delts: 30);
    expect(find.text('3 delts'), findsOneWidget);
    await tester.tap(find.text('Meet someone, 3 delts'));
    await tester.pumpAndSettle();
    expect(sent!.isRandom, isTrue);
    expect(sent!.agreedCost, 3);
  });

  testWidgets('offers a top-up when even that is too much', (tester) async {
    await open(tester, _Live(() => _day(left: 0)), delts: 2);
    expect(find.text('Top up delts'), findsOneWidget);
    expect(find.text('Switch to free surprise calls'), findsNothing);
  });
}
