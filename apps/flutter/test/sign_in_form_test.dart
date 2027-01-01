import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/auth/screens/sign_in_screen.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

class _Auth extends AuthNotifier {
  final calls = <(String?, String, String)>[];

  @override
  AuthState build() => const AuthState(status: AuthStatus.unauthenticated);

  @override
  Future<bool> signIn(String email, String password) async {
    calls.add((null, email, password));
    return resumes;
  }

  /// Whether signing in ends a break
  bool resumes = false;

  @override
  Future<void> signUp(String email, String password, {String? name}) async =>
      calls.add((name, email, password));
}

void main() {
  Future<_Auth> open(WidgetTester tester, {bool signUp = false}) async {
    tester.view.physicalSize = const Size(1200, 2400);
    addTearDown(tester.view.reset);
    final auth = _Auth();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [authProvider.overrideWith(() => auth)],
        child: MaterialApp(home: SignInScreen(startWithSignUp: signUp)),
      ),
    );
    await tester.pumpAndSettle();
    return auth;
  }

  Finder field(String key) =>
      find.descendant(of: find.byKey(ValueKey(key)), matching: find.byType(EditableText));
  EditableText text(WidgetTester tester, String key) => tester.widget(field(key));
  void expectIn(WidgetTester tester, String key) =>
      expect(text(tester, key).focusNode.hasPrimaryFocus, isTrue, reason: 'should be in $key');

  /// Types where the cursor is, then presses the keyboard's corner key.
  Future<void> type(WidgetTester tester, String value, TextInputAction key) async {
    tester.testTextInput.enterText(value);
    await tester.testTextInput.receiveAction(key);
    await tester.pumpAndSettle();
  }

  testWidgets('the keyboard alone gets through creating an account', (tester) async {
    final auth = await open(tester, signUp: true);
    expectIn(tester, 'name');
    await type(tester, 'Ben', TextInputAction.next);
    expectIn(tester, 'email');
    await type(tester, 'ben@example.com', TextInputAction.next);
    expectIn(tester, 'password');
    await type(tester, 'short', TextInputAction.done);
    expect(auth.calls, isEmpty);
    expectIn(tester, 'password');
    await type(tester, 'Passw0rd!x', TextInputAction.done);
    expect(auth.calls, [('Ben', 'ben@example.com', 'Passw0rd!x')]);
  });

  testWidgets('the keyboard alone signs in, and goes back for a missing email', (tester) async {
    final auth = await open(tester);
    expectIn(tester, 'email');
    await type(tester, '', TextInputAction.next);
    await type(tester, 'Passw0rd!x', TextInputAction.done);
    expectIn(tester, 'email');
    await type(tester, 'ben@example.com', TextInputAction.next);
    await type(tester, 'Passw0rd!x', TextInputAction.done);
    expect(auth.calls, [(null, 'ben@example.com', 'Passw0rd!x')]);
  });

  testWidgets('welcomes back someone who took a break', (tester) async {
    for (final resumes in [false, true]) {
      final auth = await open(tester)..resumes = resumes;
      await type(tester, 'ben@example.com', TextInputAction.next);
      await type(tester, 'Passw0rd!x', TextInputAction.done);
      expect(auth.calls, hasLength(1));
      expect(find.textContaining('Welcome back!'), resumes ? findsOneWidget : findsNothing);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('a password can be shown and hidden while typing', (tester) async {
    await open(tester);
    await tester.enterText(field('password'), 'Passw0rd!x');
    expect(text(tester, 'password').obscureText, isTrue);
    await tester.tap(find.byTooltip('Show password'));
    await tester.pumpAndSettle();
    final shown = text(tester, 'password');
    expect(shown.obscureText, isFalse);
    expect(shown.enableSuggestions, isFalse);
    expect(shown.smartDashesType, SmartDashesType.disabled);
    expect(shown.controller.text, 'Passw0rd!x');
    expectIn(tester, 'password');
    await tester.tap(find.byTooltip('Hide password'));
    await tester.pumpAndSettle();
    expect(text(tester, 'password').obscureText, isTrue);
  });

  testWidgets('changing between the two keeps what was typed', (tester) async {
    await open(tester);
    await tester.enterText(field('email'), 'ben@example.com');
    await tester.tap(find.text('Create account'));
    await tester.pumpAndSettle();
    expectIn(tester, 'name');
    expect(text(tester, 'email').controller.text, 'ben@example.com');
    await tester.tap(find.text('Sign in').first);
    await tester.pumpAndSettle();
    expectIn(tester, 'email');
  });
}
