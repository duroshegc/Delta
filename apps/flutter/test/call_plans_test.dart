import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/live_match/call_permissions.dart';
import 'package:delta_flutter/features/live_match/call_plans.dart';
import 'package:delta_flutter/features/live_match/live_match_api.dart';
import 'package:delta_flutter/features/live_match/screens/call_plans_screen.dart';
import 'package:delta_flutter/navigation/app_router.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

const _ben = LivePerson(userId: 'ben', name: 'Ben', age: 31, photos: ['b']);
const _cam = LivePerson(userId: 'cam', name: 'Cam', age: 28, photos: ['c']);

class _SignedIn extends AuthNotifier {
  @override
  AuthState build() => const AuthState(status: AuthStatus.authenticated);
}

class _Plans implements CallPlansApi {
  List<CallPlan> plans = [];
  final done = <(String, String, DateTime?)>[];
  Object? error;

  @override
  Future<List<CallPlan>> list() async => plans;
  @override
  Future<List<LivePerson>> people() async => const [_cam];

  Future<void> _did(String what, String id, [DateTime? at]) async {
    if (error case final error?) throw error;
    done.add((what, id, at));
  }

  @override
  Future<void> invite(String userId, DateTime? at) => _did('invite', userId, at);
  @override
  Future<void> suggest(String id, DateTime at) => _did('suggest', id, at);
  @override
  Future<void> accept(String id, DateTime at) => _did('accept', id, at);
  @override
  Future<void> end(String id) => _did('end', id);
}

void main() {
  late _Plans api;
  Uri? hello;
  Object? extra;

  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    // No camera in tests. Asked once per run, so get it over with.
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('FlutterWebRTC.Method'),
      (_) async => throw PlatformException(code: 'denied'),
    );
    await askForCallPermissions();
  });

  setUp(() => api = _Plans());

  Future<void> open(WidgetTester tester, List<CallPlan> plans, {String at = '/live/plans'}) async {
    api.plans = plans;
    hello = null;
    tester.view.physicalSize = const Size(1200, 3200);
    addTearDown(tester.view.reset);
    final router = GoRouter(initialLocation: at, routes: [
      GoRoute(path: '/discover', builder: (_, _) => const Scaffold(body: Text('deck'))),
      GoRoute(path: '/live/plans', builder: (_, _) => const CallPlansScreen()),
      GoRoute(
        path: '/live/hello',
        builder: (_, state) {
          hello = state.uri;
          extra = state.extra;
          return const Scaffold(body: Text('waiting'));
        },
      ),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        authProvider.overrideWith(_SignedIn.new),
        callPlansApiProvider.overrideWithValue(api),
        appRouterProvider.overrideWithValue(router),
      ],
      child: MaterialApp.router(
        routerConfig: router,
        builder: (_, child) => CallPlanAlertLayer(child: child!),
      ),
    ));
    await tester.pumpAndSettle();
  }

  DateTime later(Duration wait) => DateTime.now().add(wait);

  testWidgets('invites someone who is not here, with a time or without', (tester) async {
    await open(tester, []);
    await tester.tap(find.text('Invite to a call'));
    await tester.pumpAndSettle();
    expect(find.text('When would you like to talk to Cam?'), findsOneWidget);
    await tester.tap(find.text('Tomorrow'));
    await tester.pump();
    await tester.tap(find.text('Send invitation'));
    await tester.pumpAndSettle();
    final (what, id, at) = api.done.single;
    expect((what, id), ('invite', 'cam'));
    expect(DateUtils.isSameDay(at, DateUtils.addDaysToDate(DateTime.now(), 1)), isTrue);
    expect(find.textContaining('Invitation sent'), findsOneWidget);

    await tester.tap(find.text('Invite to a call'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Let them choose the time'));
    await tester.pumpAndSettle();
    expect(api.done.last, ('invite', 'cam', null));
  });

  testWidgets('says yes to the time that is shown, or no', (tester) async {
    final at = later(const Duration(days: 1));
    await open(tester, [CallPlan(id: 'p', person: _ben, agreed: false, at: at, yourTurn: true)]);
    expect(find.text('Waiting for your answer'), findsOneWidget);
    expect(find.text(describeCallTime(at)), findsOneWidget);
    await tester.tap(find.text('Yes, that suits me'));
    await tester.pumpAndSettle();
    expect(api.done, [('accept', 'p', at)]);
    await tester.tap(find.text('No, thanks'));
    await tester.pumpAndSettle();
    expect(api.done.last, ('end', 'p', null));
  });

  testWidgets('asks for a time when they left it open', (tester) async {
    await open(tester, const [CallPlan(id: 'p', person: _ben, agreed: false, yourTurn: true)]);
    expect(find.text('Yes, that suits me'), findsNothing);
    await tester.tap(find.text('Choose a time'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Suggest this time'));
    await tester.pumpAndSettle();
    expect(api.done.single.$1, 'suggest');
  });

  testWidgets('a planned call can be moved and called off, but not started early', (tester) async {
    await open(tester, [CallPlan(id: 'p', person: _ben, agreed: true, at: later(const Duration(hours: 3)))]);
    expect(find.text('Say hello'), findsNothing);
    expect(find.text('Change the time'), findsOneWidget);
    await tester.tap(find.text('Call it off'));
    await tester.pumpAndSettle();
    expect(api.done, isEmpty);
    await tester.tap(find.text('Call it off').last);
    await tester.pumpAndSettle();
    expect(api.done, [('end', 'p', null)]);
  });

  testWidgets('at the time they say hello, and nothing starts by itself', (tester) async {
    await open(tester, [CallPlan(id: 'p', person: _ben, agreed: true, at: later(const Duration(minutes: 4)))]);
    expect(hello, isNull);
    await tester.tap(find.text('Say hello'));
    await tester.pumpAndSettle();
    expect('$hello', '/live/hello?planned=true');
    expect(extra, (person: _ben, cost: 0));
  });

  testWidgets('says what went wrong', (tester) async {
    api.error = Exception('This invitation has changed. Have another look at it.');
    await open(tester, [
      CallPlan(id: 'p', person: _ben, agreed: false, at: later(const Duration(days: 1)), yourTurn: true),
    ]);
    await tester.tap(find.text('Yes, that suits me'));
    await tester.pumpAndSettle();
    expect(find.textContaining('has changed'), findsOneWidget);
  });

  testWidgets('mentions an invitation once, on any screen', (tester) async {
    await open(tester, const [CallPlan(id: 'p', person: _ben, agreed: false, yourTurn: true)], at: '/discover');
    expect(find.text('Ben invites you to a call'), findsOneWidget);
    await tester.pump(const Duration(seconds: 11));
    await tester.pump(const Duration(seconds: 20));
    expect(find.text('Ben invites you to a call'), findsNothing);
  });

  // Newer phones put a narrow space before PM.
  String plain(DateTime at, DateTime now) =>
      describeCallTime(at, now: now).replaceAll('\u202f', ' ');

  test('knows what there is to say, and when a call can start', () {
    final at = DateTime(2027, 1, 4, 19, 30);
    final plan = CallPlan(id: 'p', person: _ben, agreed: true, at: at);
    CallPlanNews? news(int minutes) => callPlanNews(plan, at.add(Duration(minutes: minutes)));
    expect([news(-11), news(-10), news(0), news(30)], [null, CallPlanNews.soon, CallPlanNews.now, null]);
    bool start(int minutes) => plan.canStart(at.add(Duration(minutes: minutes)));
    expect([start(-6), start(-5), start(29), start(30)], [false, true, true, false]);
    expect(plain(at, DateTime(2027, 1, 4, 8)), 'Today at 7:30 PM');
    expect(plain(at, DateTime(2027, 1, 3, 23)), 'Tomorrow at 7:30 PM');
    expect(plain(at, DateTime(2027, 1, 1)), 'Mon, Jan 4 at 7:30 PM');
  });

  test('reads what the server sends, in local time', () {
    final plan = CallPlan.fromJson({
      'id': 'p', 'status': 'open', 'at': '2027-01-04T19:30:00.000Z', 'yourTurn': true, 'yours': false,
      'conversationId': null,
      'person': {'userId': 'ben', 'displayName': 'Ben', 'age': 31, 'photos': ['b']},
    });
    expect(plan.at, DateTime.utc(2027, 1, 4, 19, 30).toLocal());
    expect((plan.agreed, plan.yourTurn, plan.person.name), (false, true, 'Ben'));
  });
}
