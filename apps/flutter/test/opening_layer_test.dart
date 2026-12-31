import 'package:delta_flutter/core/theme/app_colors.dart';
import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/auth/opening_layer.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

class _Auth extends AuthNotifier {
  @override
  AuthState build() => const AuthState(status: AuthStatus.unknown);

  void become(AuthStatus status) => state = AuthState(status: status);
}

final _opening = find.byWidgetPredicate(
  (widget) => widget is CustomPaint && widget.painter is OpeningPainter,
);

Future<_Auth> _start(WidgetTester tester, {bool still = false, VoidCallback? onTap}) async {
  final auth = _Auth();
  await tester.pumpWidget(
    ProviderScope(
      overrides: [authProvider.overrideWith(() => auth)],
      child: MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(disableAnimations: still),
          child: OpeningLayer(child: child!),
        ),
        home: Scaffold(
          backgroundColor: AppColors.background,
          body: Center(child: TextButton(onPressed: onTap ?? () {}, child: const Text('Inside'))),
        ),
      ),
    ),
  );
  return auth;
}

void main() {
  testWidgets('it stays until the app knows who is signed in', (tester) async {
    var taps = 0;
    final auth = await _start(tester, onTap: () => taps++);
    await tester.pump(const Duration(seconds: 5));
    expect(_opening, findsOne);
    await tester.tap(find.text('Inside'), warnIfMissed: false);
    expect(taps, 0);

    auth.become(AuthStatus.authenticated);
    await tester.pumpAndSettle();
    expect(_opening, findsNothing);
    await tester.tap(find.text('Inside'));
    expect(taps, 1);
  });

  testWidgets('it is seen even when the app is ready at once, and is soon gone', (tester) async {
    final auth = await _start(tester);
    auth.become(AuthStatus.unauthenticated);
    await tester.pump(const Duration(milliseconds: 600));
    expect(_opening, findsOne);
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 600));
    await tester.pump();
    expect(_opening, findsNothing);
  });

  testWidgets('it opens onto the message when Delta cannot be reached, once', (tester) async {
    final auth = await _start(tester);
    auth.become(AuthStatus.unreachable);
    await tester.pumpAndSettle();
    expect(_opening, findsNothing);

    auth.become(AuthStatus.unknown);
    await tester.pumpAndSettle();
    expect(_opening, findsNothing);
  });

  testWidgets('it holds still for people who turned animations off', (tester) async {
    final auth = await _start(tester, still: true);
    await tester.pump();
    expect(tester.hasRunningAnimations, isFalse);
    expect(_opening, findsOne);

    auth.become(AuthStatus.authenticated);
    await tester.pumpAndSettle();
    expect(_opening, findsNothing);
  });
}
