import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/live_match/call_allowance.dart';
import 'package:delta_flutter/features/live_match/call_permissions.dart';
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

  List<LivePerson> here = const [_ben, _cam];

  @override
  Future<List<LivePerson>?> people() async => here;

  @override
  Future<DateTime?> setAvailability(int minutes) async =>
      minutes == 0 ? null : DateTime.now().add(Duration(minutes: minutes));

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

const _ben = LivePerson(userId: 'ben', name: 'Ben', age: 31, photos: ['b'], interests: ['music', 'Chess']);
const _cam = LivePerson(userId: 'cam', name: 'Cam', age: 28, photos: ['c'], interests: ['Chess']);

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
  late ({LivePerson person, int cost})? sent;

  // No camera in tests. Asked once per run, so get it over with.
  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('FlutterWebRTC.Method'),
      (_) async => throw PlatformException(code: 'denied'),
    );
    await askForCallPermissions();
  });

  Future<void> open(WidgetTester tester, _Live live, {int delts = 0, bool ready = true}) async {
    sent = null;
    tester.view.physicalSize = const Size(1200, 3200);
    addTearDown(tester.view.reset);
    final router = GoRouter(initialLocation: '/live', routes: [
      GoRoute(path: '/live', builder: (_, _) => const LiveEntryScreen()),
      GoRoute(
        path: '/live/hello',
        builder: (_, state) {
          sent = state.extra! as ({LivePerson person, int cost});
          return const Text('Waiting');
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
    if (!ready) return;
    await tester.tap(find.text('30 minutes'));
    await tester.pumpAndSettle();
  }

  testWidgets('shows nobody to someone who is not ready themselves', (tester) async {
    await open(tester, _Live(_day), ready: false);
    expect(find.text('Ready to talk?'), findsOneWidget);
    expect(find.textContaining('Ben'), findsNothing);
    expect(find.textContaining('starts only when you have both said hello'), findsOneWidget);
  });

  testWidgets('shows who is ready, and says hello to the one they choose', (tester) async {
    await open(tester, _Live(_day));
    expect(find.text('Ben, 31'), findsOneWidget);
    expect(find.text('You both like music'), findsOneWidget);
    expect(find.text('Cam, 28'), findsOneWidget);
    expect(find.textContaining('5 of 5 free calls left today'), findsOneWidget);
    await tester.tap(find.text('Say hello').last);
    await tester.pumpAndSettle();
    expect(find.text('Waiting'), findsOneWidget);
    expect((sent!.person.userId, sent!.cost), ('cam', 0));
  });

  testWidgets('can be narrowed to shared interests', (tester) async {
    final live = _Live(_day);
    await open(tester, live);
    await tester.tap(find.text('Shared interests'));
    await tester.pumpAndSettle();
    expect(find.text('Ben, 31'), findsOneWidget);
    expect(find.text('Cam, 28'), findsNothing);
    live.here = const [_cam];
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(find.text('Nobody here shares your interests'), findsOneWidget);
    live.here = const [];
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(find.text('Nobody is ready right now'), findsOneWidget);
  });

  testWidgets('in Power Hour a call needs no delts', (tester) async {
    await open(tester, _Live(() => _day(left: 0, start: -10, end: 50)));
    expect(find.text('Power Hour is on'), findsOneWidget);
    expect(find.text('Top up delts'), findsNothing);
    await tester.tap(find.text('Say hello').first);
    await tester.pumpAndSettle();
    expect(sent!.cost, 0);
  });

  testWidgets('says when it starts', (tester) async {
    await open(tester, _Live(_day));
    expect(find.textContaining('Power Hour is to'), findsOneWidget); // today or tomorrow
  });

  testWidgets('asks the server again by itself when it starts', (tester) async {
    final live = _Live(() => _day(start: 1, end: 61));
    await open(tester, live, ready: false);
    expect(find.text('Power Hour is on'), findsNothing);
    expect(live.asked, 1);
    live.answer = () => _day(start: -1, end: 59);
    await tester.pump(const Duration(minutes: 1, seconds: 2));
    await tester.pumpAndSettle();
    expect(live.asked, 2);
    expect(find.text('Power Hour is on'), findsOneWidget);
  });

  testWidgets('shows the price once the free calls are used', (tester) async {
    await open(tester, _Live(() => _day(left: 0)), delts: 30);
    expect(find.textContaining('a call you start costs 10 delts'), findsOneWidget);
    await tester.tap(find.text('Say hello, 10 delts').first);
    await tester.pumpAndSettle();
    expect(sent!.cost, 10);
  });

  testWidgets('offers a top-up when that is too much', (tester) async {
    await open(tester, _Live(() => _day(left: 0)), delts: 2);
    expect(find.text('Top up delts'), findsNWidgets(2));
    expect(find.textContaining('Say hello'), findsNothing);
  });
}
