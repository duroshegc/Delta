import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/profile/profile_api.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:delta_flutter/features/profile/screens/verification_screen.dart';
import 'package:delta_flutter/features/profile/verification_camera.dart';
import 'package:delta_flutter/features/profile/widgets/verification_card.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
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

  @override
  Future<void> open() async {
    if (refused) throw const CameraRefusedException();
    log.add('open');
  }

  @override
  Widget preview() => const SizedBox();

  @override
  Future<void> start() async => log.add('start');

  @override
  Future<FilmedVideo> stop() async {
    log.add('stop');
    return (bytes: [1, 2, 3], mimeType: 'video/mp4');
  }

  @override
  Future<void> close() async => log.add('close');
}

void main() {
  late _Api api;
  late List<String> log;

  setUp(() {
    api = _Api();
    log = [];
  });

  Future<void> open(WidgetTester tester, {bool refused = false}) async {
    final container = ProviderContainer(
      overrides: [
        authProvider.overrideWith(_SignedOut.new),
        profileApiProvider.overrideWithValue(api),
        verificationCameraProvider.overrideWithValue(() => _Camera(log, refused: refused)),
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
    for (final step in _steps) {
      expect(find.text(step), findsNothing);
    }
    await tester.tap(find.text('Start filming'));
    await tester.pump();
    for (final step in _steps) {
      await tester.pump();
      expect(find.text(step), findsOneWidget);
      expect(api.sent, isEmpty);
      await tester.pump(const Duration(seconds: 3));
    }
    await tester.pumpAndSettle();
    expect(log, ['open', 'start', 'stop', 'close']);
    expect(api.sent.single.$1, [1, 2, 3]);
    expect(api.sent.single.$2, 'task');
    expect(api.sent.single.$3, 12);
    expect(find.text("We're checking your video"), findsOneWidget);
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
    await tester.pump(const Duration(seconds: 20));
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
    await tester.pump(const Duration(seconds: 20));
    expect(api.sent, isEmpty);
    expect(log.last, 'close');
  });

  testWidgets('a video that could not be sent can be filmed again', (tester) async {
    api.offline = true;
    await open(tester);
    await startFilming(tester);
    for (var i = 0; i < 4; i++) {
      await tester.pump(const Duration(seconds: 3));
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
