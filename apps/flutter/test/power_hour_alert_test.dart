import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/live_match/call_allowance.dart';
import 'package:delta_flutter/features/live_match/power_hour_alert.dart';
import 'package:delta_flutter/navigation/app_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

class _Auth extends AuthNotifier {
  _Auth(this.status);
  final AuthStatus status;
  @override
  AuthState build() => AuthState(status: status);
}

PowerHour _in(Duration wait) {
  final start = DateTime.now().add(wait);
  return PowerHour(startsAt: start, endsAt: start.add(const Duration(hours: 1)));
}

void main() {
  late GoRouter router;

  Future<void> open(
    WidgetTester tester,
    PowerHour hour, {
    String at = '/discover',
    AuthStatus status = AuthStatus.authenticated,
  }) async {
    router = GoRouter(initialLocation: at, routes: [
      for (final path in ['/discover', '/live', '/live/room'])
        GoRoute(path: path, builder: (_, _) => Scaffold(body: Text('at $path'))),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        authProvider.overrideWith(() => _Auth(status)),
        appRouterProvider.overrideWithValue(router),
        callAllowanceProvider.overrideWith((_) async => CallAllowance(
              limit: 5,
              left: 5,
              resetsAt: DateTime.now().add(const Duration(hours: 9)),
              powerHour: hour,
            )),
      ],
      child: MaterialApp.router(
        routerConfig: router,
        builder: (_, child) => PowerHourAlertLayer(child: child!),
      ),
    ));
    await tester.pumpAndSettle();
  }

  final on = find.text('Power Hour is on');

  test('has something to say at the same moments as the notifications', () {
    final hour = _in(const Duration(hours: 5));
    PowerHourStage? at(int minutes) =>
        PowerHourStage.at(hour.startsAt.add(Duration(minutes: minutes)), hour);
    expect([-181, -180, -175, -60, -11, -10, 0, 59, 60].map(at), [
      null,
      PowerHourStage.early,
      null,
      null,
      null,
      PowerHourStage.soon,
      PowerHourStage.on,
      PowerHourStage.on,
      null,
    ]);
  });

  testWidgets('shows once, goes away by itself, and does not come back', (tester) async {
    await open(tester, _in(const Duration(minutes: -5)));
    expect(on, findsOneWidget);
    await tester.pump(const Duration(seconds: 11));
    await tester.pumpAndSettle();
    expect(on, findsNothing);
    await tester.pump(const Duration(seconds: 40));
    await tester.pumpAndSettle();
    expect(on, findsNothing);
  });

  testWidgets('a tap opens Live, and it can be dismissed', (tester) async {
    await open(tester, _in(const Duration(minutes: 5)));
    await tester.tap(find.text('Power Hour starts soon'));
    await tester.pumpAndSettle();
    expect(find.text('at /live'), findsOneWidget);
    expect(find.text('Power Hour starts soon'), findsNothing);
  });

  testWidgets('dismissing stays on the same screen', (tester) async {
    await open(tester, _in(const Duration(minutes: 5)));
    await tester.tap(find.byIcon(Icons.close_rounded));
    await tester.pumpAndSettle();
    expect(find.text('Power Hour starts soon'), findsNothing);
    expect(find.text('at /discover'), findsOneWidget);
  });

  testWidgets('waits until a call is over', (tester) async {
    await open(tester, _in(const Duration(minutes: -5)), at: '/live/room');
    await tester.pump(const Duration(seconds: 40));
    expect(on, findsNothing);
    router.go('/discover');
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
    expect(on, findsOneWidget);
  });

  testWidgets('says nothing on the Live screen or to someone signed out', (tester) async {
    await open(tester, _in(const Duration(minutes: -5)), at: '/live');
    expect(on, findsNothing);
    await tester.pumpWidget(const SizedBox());
    await open(tester, _in(const Duration(minutes: -5)), status: AuthStatus.unauthenticated);
    expect(on, findsNothing);
  });
}
