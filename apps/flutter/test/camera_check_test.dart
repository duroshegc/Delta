import 'dart:typed_data';

import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/live_match/camera_check.dart';
import 'package:delta_flutter/features/settings/settings_api.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

class _Model implements CameraModel {
  _Model(this.scores);

  /// What it finds, in order. Null breaks it.
  final List<double?> scores;
  int looks = 0;
  bool closed = false;

  @override
  Future<CameraLook> look(Uint8List picture) async {
    final score = scores[looks++ % scores.length];
    if (score == null) throw StateError('does not work here');
    return (score: score, picture: Uint8List.fromList([looks]));
  }

  @override
  Future<void> close() async => closed = true;
}

class _Settings implements SettingsApi {
  bool agreed = false;
  bool offline = false;

  @override
  Future<UserPreferences> getPreferences() async => UserPreferences(callCheckAgreed: agreed);

  @override
  Future<void> updatePreferences(Map<String, dynamic> patch) async {
    if (offline) throw StateError('offline');
    agreed = (patch['privacy'] as Map)['callCheckAgreed'] as bool;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _SignedIn extends AuthNotifier {
  @override
  AuthState build() => const AuthState(status: AuthStatus.authenticated);
}

void main() {
  final sent = <CameraLook>[];
  setUp(sent.clear);

  Future<_Model> run(WidgetTester tester, List<double?> scores, {bool camera = true, int seconds = 60}) async {
    final model = _Model(scores);
    final check = CameraCheck(
      capture: () async => camera ? Uint8List(1) : null,
      model: model,
      send: (look) async => sent.add(look),
    )
      ..start()
      ..start();
    for (var i = 0; i < seconds; i++) {
      await tester.pump(const Duration(seconds: 1));
    }
    check.stop();
    return model;
  }

  testWidgets('sends one picture once it is sure twice in a row, and stops', (tester) async {
    final model = await run(tester, [0.1, 0.9, 0.95]);
    expect(sent, hasLength(1));
    expect(sent.single.score, 0.95);
    expect(sent.single.picture, [3]);
    expect(model.looks, 3);
    expect(model.closed, isTrue);
  });

  testWidgets('sends nothing for one moment, or for nothing', (tester) async {
    await run(tester, [0.9, 0.2]);
    await run(tester, [0.84]);
    expect(sent, isEmpty);
  });

  testWidgets('does not look while the camera is off', (tester) async {
    expect((await run(tester, [0.99], camera: false)).looks, 0);
  });

  testWidgets('tries less often where it does not work, and goes on when it does', (tester) async {
    // Every 5 seconds five times, and then every 30.
    expect((await run(tester, [null], seconds: 120)).looks, 8);
    expect(sent, isEmpty);
    await run(tester, [null, null, null, null, null, 0.9, 0.9], seconds: 60);
    expect(sent, hasLength(1));
  });

  group('the question before the camera', () {
    late _Settings settings;
    bool? answer;

    Future<void> ask(WidgetTester tester) async {
      answer = null;
      await tester.pumpWidget(ProviderScope(
        overrides: [
          authProvider.overrideWith(_SignedIn.new),
          settingsApiProvider.overrideWithValue(settings),
        ],
        child: MaterialApp(
          home: Scaffold(
            body: Consumer(
              builder: (context, ref, _) => TextButton(
                onPressed: () async => answer = await askForCamera(context, ref),
                child: const Text('camera'),
              ),
            ),
          ),
        ),
      ));
      await tester.tap(find.text('camera'));
      await tester.pumpAndSettle();
    }

    setUp(() => settings = _Settings());

    testWidgets('comes once', (tester) async {
      await ask(tester);
      expect(answer, isNull);
      await tester.tap(find.text('Agree and turn on camera'));
      await tester.pumpAndSettle();
      expect(answer, isTrue);
      expect(settings.agreed, isTrue);
      await tester.tap(find.text('camera'));
      await tester.pumpAndSettle();
      expect(find.text('Agree and turn on camera'), findsNothing);
      expect(answer, isTrue);
    });

    testWidgets('leaves the camera off without a yes that was saved', (tester) async {
      settings.offline = true;
      await ask(tester);
      await tester.tap(find.text('Agree and turn on camera'));
      await tester.pumpAndSettle();
      expect(find.text('Could not save that. Try again.'), findsOneWidget);
      expect(answer, isNull);
      await tester.tap(find.text('Keep my camera off'));
      await tester.pumpAndSettle();
      expect(answer, isFalse);
    });
  });
}
