import 'dart:typed_data';

import 'package:delta_flutter/features/auth/auth_api.dart';
import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/auth/screens/sign_in_screen.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:delta_flutter/features/profile/widgets/verification_card.dart';
import 'package:delta_flutter/features/settings/screens/settings_screen.dart';
import 'package:delta_flutter/features/settings/settings_api.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image_picker/image_picker.dart';

DioException _refused(String code, String message) {
  final request = RequestOptions();
  return DioException(
    requestOptions: request,
    response: Response(
      requestOptions: request,
      statusCode: 401,
      data: {'code': code, 'message': message},
    ),
  );
}

class _Auth extends AuthNotifier {
  _Auth(this.error);

  final Object error;

  @override
  AuthState build() => const AuthState(status: AuthStatus.unauthenticated);

  @override
  Future<void> signIn(String email, String password) async => throw error;
}

class _FakeAuthApi implements AuthApi {
  final appeals = <(String, String, String)>[];

  @override
  Future<void> appeal(String email, String password, String message) async =>
      appeals.add((email, password, message));

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FakeSettings implements SettingsApi {
  _FakeSettings({required this.confirmed});

  final bool confirmed;
  int sent = 0;

  @override
  Future<bool> isEmailConfirmed() async => confirmed;

  @override
  Future<void> resendConfirmation() async => sent++;

  @override
  Future<UserPreferences> getPreferences() async => const UserPreferences();

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Profile extends ProfileNotifier {
  static final sent = <List<int>>[];

  @override
  ProfileState build() => const ProfileState();

  @override
  Future<void> sendSelfie(List<int> bytes) async => sent.add(bytes);
}

void main() {
  Future<_FakeAuthApi> signIn(WidgetTester tester, Object error) async {
    tester.view.physicalSize = const Size(1200, 2400);
    addTearDown(tester.view.reset);
    final api = _FakeAuthApi();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authProvider.overrideWith(() => _Auth(error)),
          authApiProvider.overrideWithValue(api),
        ],
        child: const MaterialApp(home: SignInScreen()),
      ),
    );
    await tester.enterText(find.byType(TextField).at(0), 'Ben@example.com');
    await tester.enterText(find.byType(TextField).at(1), 'Passw0rd!x');
    await tester.pump();
    await tester.tap(find.text('Sign in').last);
    await tester.pumpAndSettle();
    return api;
  }

  testWidgets('a suspended member can appeal from the sign-in screen', (tester) async {
    final api = await signIn(
      tester,
      _refused('ACCOUNT_CLOSED', 'Your account has been suspended'),
    );
    expect(find.text('Your account has been suspended'), findsOneWidget);
    await tester.tap(find.text('Ask us to look again'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, 'My brother used my phone');
    await tester.pump();
    await tester.tap(find.text('Send'));
    await tester.pumpAndSettle();
    expect(api.appeals, [('ben@example.com', 'Passw0rd!x', 'My brother used my phone')]);
    expect(find.text('We got it'), findsOneWidget);
  });

  testWidgets('a wrong password offers no appeal', (tester) async {
    await signIn(tester, _refused('AUTHENTICATION_ERROR', 'Invalid email or password'));
    expect(find.text('Invalid email or password'), findsOneWidget);
    expect(find.text('Ask us to look again'), findsNothing);
  });

  for (final confirmed in [false, true]) {
    testWidgets(
      confirmed ? 'a confirmed email is not asked about' : 'the confirmation email can be sent again',
      (tester) async {
        tester.view.physicalSize = const Size(1200, 5000);
        addTearDown(tester.view.reset);
        final api = _FakeSettings(confirmed: confirmed);
        await tester.pumpWidget(
          ProviderScope(
            overrides: [settingsApiProvider.overrideWithValue(api)],
            child: const MaterialApp(home: SettingsScreen()),
          ),
        );
        await tester.pumpAndSettle();
        // This build has no Firebase settings.
        expect(find.text('Notifications'), findsNothing);
        final row = find.text('Confirm your email');
        expect(row, confirmed ? findsNothing : findsOneWidget);
        if (confirmed) return;
        await tester.tap(row);
        await tester.pumpAndSettle();
        expect(api.sent, 1);
        expect(find.text('Check your inbox'), findsOneWidget);
      },
    );
  }

  testWidgets('a selfie is only taken after saying what happens to it', (tester) async {
    _Profile.sent.clear();
    var opened = 0;
    Future<void> show(Verification status) => tester.pumpWidget(
          ProviderScope(
            overrides: [
              profileProvider.overrideWith(_Profile.new),
              takeSelfieProvider.overrideWithValue(() async {
                opened++;
                return XFile.fromData(Uint8List.fromList([1, 2, 3]));
              }),
            ],
            child: MaterialApp(home: Scaffold(body: VerificationCard(status: status))),
          ),
        );

    await show(Verification.none);
    await tester.tap(find.text('Verify'));
    await tester.pumpAndSettle();
    expect(find.textContaining('we delete it'), findsOneWidget);
    expect(opened, 0);
    await tester.runAsync(() async {
      await tester.tap(find.text('Open camera'));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      await Future<void>.delayed(const Duration(milliseconds: 50));
    });
    await tester.pumpAndSettle();
    expect(opened, 1);
    expect(_Profile.sent, [
      [1, 2, 3],
    ]);

    await show(Verification.pending);
    await tester.pumpAndSettle();
    expect(find.text('Verify'), findsNothing);
    expect(find.text("We're checking your selfie"), findsOneWidget);
  });
}
