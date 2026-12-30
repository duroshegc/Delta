import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/profile/move_reader.dart';
import 'package:delta_flutter/features/profile/profile_api.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:delta_flutter/features/profile/screens/verification_screen.dart';
import 'package:delta_flutter/features/profile/verification_camera.dart';
import 'package:delta_flutter/features/profile/widgets/move_guide.dart';
import 'package:delta_flutter/features/profile/widgets/verification_card.dart';
import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const _steps = ['Look up', 'Touch your nose', 'Hold up 3 fingers', 'Smile'];

class _SignedOut extends AuthNotifier {
  @override
  AuthState build() => const AuthState(status: AuthStatus.unauthenticated);
}

class _Api implements ProfileApi {
  Verification status = Verification.none;
  bool hasPhoto = true;
  bool offline = false;
  final sent = <(List<int>, String, int)>[];

  @override
  Future<Profile?> getMine() async => Profile(
        userId: 'me',
        displayName: 'Ada',
        birthDate: '1995-01-01',
        verification: status,
        photos: [if (hasPhoto) const ProfilePhoto(id: 'p', url: '', position: 0)],
      );

  @override
  Future<VerificationTask> startVerification() async =>
      const VerificationTask(id: 'task', steps: _steps);

  @override
  Future<void> sendVerification(
    FilmedVideo film, {
    required String challengeId,
    required int seconds,
  }) async {
    if (offline) throw DioException(requestOptions: RequestOptions());
    sent.add((film.bytes, challengeId, seconds));
    status = Verification.pending;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Camera implements VerificationCamera {
  _Camera(this.log, {this.refused = false});

  final List<String> log;
  final bool refused;
  void Function(MoveReading)? onReading;

  @override
  Future<void> open() async {
    if (refused) throw const CameraRefusedException();
    log.add('open');
  }

  @override
  Widget preview() => const SizedBox();

  @override
  Future<void> start({void Function(MoveReading reading)? onReading}) async {
    this.onReading = onReading;
    log.add('start');
  }

  @override
  Future<FilmedVideo> stop() async {
    log.add('stop');
    return (bytes: [1, 2, 3], mimeType: 'video/mp4');
  }

  @override
  Future<void> close() async => log.add('close');
}

/// A face at rest, 100 from the eyes to the mouth.
List<double> face({
  double noseX = 200,
  double noseY = 160,
  double mouthWidth = 80,
  double lipGap = 3,
}) =>
    [160, 100, 240, 100, noseX, noseY, 200, 200, 200, 260, mouthWidth, lipGap];

void main() {
  late _Api api;
  late List<String> log;
  late _Camera camera;

  setUp(() {
    api = _Api();
    log = [];
  });

  Future<void> open(WidgetTester tester, {bool refused = false}) async {
    // The drawn person never stops moving, so nothing would ever settle.
    tester.platformDispatcher.accessibilityFeaturesTestValue =
        const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    final container = ProviderContainer(
      overrides: [
        authProvider.overrideWith(_SignedOut.new),
        profileApiProvider.overrideWithValue(api),
        verificationCameraProvider.overrideWithValue(() => camera = _Camera(log, refused: refused)),
      ],
    );
    addTearDown(container.dispose);
    await container.read(profileProvider.notifier).load();
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: const MaterialApp(home: VerificationScreen()),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> startFilming(WidgetTester tester) async {
    await tester.tap(find.text('Open camera'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Start filming'));
    await tester.pump();
    await tester.pump();
  }

  testWidgets('films each step in turn, sends the video and says it is being checked', (tester) async {
    await open(tester);
    expect(find.textContaining('We delete the video'), findsOneWidget);
    expect(log, isEmpty);
    await tester.tap(find.text('Open camera'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Not filming yet'), findsOneWidget);
    for (final step in _steps) {
      expect(find.text(step), findsNothing);
    }
    await tester.tap(find.text('Start filming'));
    await tester.pump();
    for (final step in _steps) {
      await tester.pump();
      expect(find.text(step), findsOneWidget);
      expect(find.text('Get ready: 2'), findsOneWidget);
      await tester.pump(const Duration(seconds: 1));
      expect(find.text('Get ready: 1'), findsOneWidget);
      await tester.pump(const Duration(seconds: 1));
      expect(find.text(step), findsOneWidget);
      expect(find.text('Now, hold it: 3'), findsOneWidget);
      expect(api.sent, isEmpty);
      for (var i = 0; i < 3; i++) {
        await tester.pump(const Duration(seconds: 1));
      }
    }
    await tester.pumpAndSettle();
    expect(log, ['open', 'start', 'stop', 'close']);
    expect(api.sent.single.$1, [1, 2, 3]);
    expect(api.sent.single.$2, 'task');
    expect(api.sent.single.$3, 20);
    expect(find.text("We're checking your video"), findsOneWidget);
  });

  /// Four pictures, half a second.
  Future<void> show(WidgetTester tester, MoveReading reading) async {
    for (var i = 0; i < 4; i++) {
      camera.onReading!(reading);
      await tester.pump(const Duration(milliseconds: 125));
    }
  }

  testWidgets('goes on once the phone saw the move, and after a while without', (tester) async {
    await open(tester);
    await startFilming(tester);
    final still = MoveReading.fromMap({'face': face(), 'hands': const []});
    for (var i = 0; i < 4; i++) {
      await show(tester, still);
    }
    // 'Look up'
    expect(find.text('Now, hold it'), findsOneWidget);
    await show(tester, still);
    expect(find.text('Now, hold it'), findsOneWidget);
    await show(tester, MoveReading.fromMap({'face': face(noseY: 128), 'hands': const []}));
    expect(find.text('Got it'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 900));
    expect(find.text('Touch your nose'), findsOneWidget);
    expect(find.text('Get ready: 2'), findsOneWidget);

    // Never touches it: a tip, then the next step.
    for (var i = 0; i < 14; i++) {
      await show(tester, still);
    }
    expect(find.text('A little more, facing the light'), findsOneWidget);
    for (var i = 0; i < 7; i++) {
      await show(tester, still);
    }
    expect(find.text('Hold up 3 fingers'), findsOneWidget);
    for (var i = 0; i < 60; i++) {
      await show(tester, still);
    }
    await tester.pumpAndSettle();
    expect(api.sent.single.$3, inInclusiveRange(30, 45));
  });

  test('looks for the decision only while a video is being checked', () async {
    final container = ProviderContainer(overrides: [
      authProvider.overrideWith(_SignedOut.new),
      profileApiProvider.overrideWithValue(api),
    ]);
    addTearDown(container.dispose);
    final notifier = container.read(profileProvider.notifier);
    await notifier.load();
    api.status = Verification.verified;
    await notifier.refreshVerification();
    expect(container.read(profileProvider).profile!.verified, isFalse);

    api.status = Verification.pending;
    await notifier.load();
    api.status = Verification.verified;
    await notifier.refreshVerification();
    expect(container.read(profileProvider).profile!.verified, isTrue);
  });

  testWidgets('draws every step the server can ask for, and copes with one it does not know', (tester) async {
    const steps = [
      null,
      'Turn your head to the left',
      'Turn your head to the right',
      'Look up',
      'Smile and show your teeth',
      'Open your mouth wide',
      'Touch your nose',
      'Cover one eye with your hand',
      'Put your hand on your chin',
      'Hold up 1 finger next to your face',
      'Hold up 5 fingers next to your face',
      'Do something new',
    ];
    for (final step in steps) {
      for (final now in [false, true]) {
        await tester.pumpWidget(
          MaterialApp(
            home: MoveGuide(step: step, now: now, holdFor: const Duration(seconds: 3)),
          ),
        );
        for (var i = 0; i < 12; i++) {
          await tester.pump(const Duration(milliseconds: 250));
        }
        expect(tester.takeException(), isNull, reason: '$step');
      }
    }
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('leaving the app while filming sends nothing', (tester) async {
    await open(tester);
    await startFilming(tester);
    for (final state in [
      AppLifecycleState.inactive,
      AppLifecycleState.hidden,
      AppLifecycleState.paused,
      AppLifecycleState.hidden,
      AppLifecycleState.inactive,
      AppLifecycleState.resumed,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await tester.pump(const Duration(seconds: 45));
    await tester.pumpAndSettle();
    expect(api.sent, isEmpty);
    expect(log, ['open', 'start', 'close']);
    expect(find.textContaining('Stay in the app'), findsOneWidget);
    expect(find.text('Open camera'), findsOneWidget);
  });

  testWidgets('closing the screen while filming sends nothing', (tester) async {
    await open(tester);
    await startFilming(tester);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 45));
    expect(api.sent, isEmpty);
    expect(log.last, 'close');
  });

  testWidgets('a video that could not be sent can be filmed again', (tester) async {
    api.offline = true;
    await open(tester);
    await startFilming(tester);
    for (var i = 0; i < 20; i++) {
      await tester.pump(const Duration(seconds: 1));
    }
    await tester.pumpAndSettle();
    expect(find.text('Check your connection and try again.'), findsOneWidget);
    expect(find.text('Open camera'), findsOneWidget);
  });

  testWidgets('says how to allow the camera, and asks for a photo first', (tester) async {
    await open(tester, refused: true);
    await tester.tap(find.text('Open camera'));
    await tester.pumpAndSettle();
    expect(find.text('Open Settings'), findsOneWidget);

    await tester.pumpWidget(const SizedBox());
    api.hasPhoto = false;
    await open(tester);
    expect(find.text('Add a photo first'), findsOneWidget);
    expect(find.text('Open camera'), findsNothing);
  });

  testWidgets('the card says what is limited until someone is verified', (tester) async {
    Future<void> show(Verification status) => tester.pumpWidget(
          MaterialApp(home: Scaffold(body: VerificationCard(status: status))),
        );
    await show(Verification.none);
    expect(find.textContaining('5 likes and 20 messages a day'), findsOneWidget);
    expect(find.text('Verify'), findsOneWidget);
    await show(Verification.pending);
    expect(find.text('Verify'), findsNothing);
  });
}
