import 'package:delta_flutter/core/utils/formatters.dart';
import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/live_match/call_layer.dart';
import 'package:delta_flutter/features/live_match/incoming_call.dart';
import 'package:delta_flutter/features/live_match/live_match_api.dart';
import 'package:delta_flutter/features/live_match/ringtone.dart';
import 'package:delta_flutter/features/live_match/surprise_calls.dart';
import 'package:delta_flutter/features/matches_chat/matches_provider.dart';
import 'package:delta_flutter/features/matches_chat/screens/chat_screen.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:delta_flutter/features/profile/screens/profile_view_screen.dart';
import 'package:delta_flutter/navigation/app_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:google_fonts/google_fonts.dart';

class _SignedIn extends AuthNotifier {
  @override
  AuthState build() => const AuthState(status: AuthStatus.authenticated);
}

class _FakeLive implements LiveMatchApi {
  IncomingCall? ringing = const IncomingCall(
    sessionId: 's1',
    conversationId: 'c1',
    callerId: 'u1',
    callerName: 'Theo',
  );
  final left = <String>[];
  final declined = <String>[];
  DateTime? openUntil;
  bool? ready;

  @override
  Future<({IncomingCall? call, DateTime? openUntil})> checkIn({required bool ready}) async {
    this.ready = ready;
    return (call: ringing, openUntil: openUntil);
  }

  @override
  Future<DateTime?> setAvailability(int minutes) async =>
      openUntil = minutes == 0 ? null : DateTime.now().add(Duration(minutes: minutes));

  @override
  Future<LiveSession> answerSurprise(String ticketId) async {
    ringing = null;
    return LiveSession(
      sessionId: 'from-$ticketId', roomName: 'r', status: 'created', participants: const ['them']);
  }

  @override
  Future<void> declineSurprise(String ticketId) async => declined.add(ticketId);

  @override
  Future<void> leave(String sessionId) async => left.add(sessionId);

  @override
  Future<LiveKitTokenResult> createLiveKitToken(String sessionId) async =>
      const LiveKitTokenResult(token: 't', url: 'u', provider: 'livekit');

  // No socket in tests: the regular look has to be enough.
  @override
  Future<Uri> eventUri({String? ticketId, String? sessionId}) async => throw StateError('offline');

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FakeRingtone extends Ringtone {
  bool playing = false;

  @override
  Future<void> start() async => playing = true;

  @override
  Future<void> stop() async => playing = false;
}

class _FakeProfile extends ProfileNotifier {
  @override
  ProfileState build() => const ProfileState(
        profile: Profile(
          userId: 'me',
          displayName: 'Ada',
          birthDate: '1998-05-14',
          intent: 'serious',
          bio: 'Bookbinder by day.',
          interests: ['Pottery'],
          prompts: [ProfilePrompt(question: 'A perfect Sunday', answer: 'Flea market, then soup')],
          visible: true,
        ),
      );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() async {
    GoogleFonts.config.allowRuntimeFetching = false;
  });

  late _FakeRingtone ringtone;
  setUp(() => ringtone = _FakeRingtone());

  Future<_FakeLive> ring(WidgetTester tester, List<Object?> opened, {_FakeLive? fake}) async {
    final live = fake ?? _FakeLive();
    final router = GoRouter(
      routes: [
        GoRoute(path: '/', builder: (_, _) => const Scaffold(body: Text('home'))),
        GoRoute(
          path: '/live/room',
          builder: (_, state) {
            opened.add(state.extra);
            return const Scaffold(body: Text('meeting'));
          },
        ),
        GoRoute(path: '/card', builder: (_, _) => const Scaffold(body: SurpriseCallsCard())),
      ],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authProvider.overrideWith(_SignedIn.new),
          liveMatchApiProvider.overrideWithValue(live),
          ringtoneProvider.overrideWithValue(ringtone),
          appRouterProvider.overrideWithValue(router),
        ],
        child: MaterialApp.router(
          routerConfig: router,
          builder: (_, child) => IncomingCallLayer(
            child: CallLayer(
              screen: (call) {
                opened.add(call);
                return const Scaffold(body: Text('in the call'));
              },
              child: child!,
            ),
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump();
    return live;
  }

  testWidgets('a surprise call shows nobody, and answering goes to the room', (tester) async {
    final opened = <Object?>[];
    final live = _FakeLive()
      ..ringing = const IncomingCall.surprise(
        't1',
        hint: CallerHint(age: 31, city: 'Austin', country: 'US', interests: ['Pottery']),
      )
      ..openUntil = DateTime.now().add(const Duration(minutes: 30));
    await ring(tester, opened, fake: live);
    expect(live.ready, isTrue);
    expect(find.text('Surprise call'), findsOneWidget);
    expect(find.text('Not now'), findsOneWidget);
    expect(find.text('31 years old · Austin, US'), findsOneWidget);
    expect(find.text('Likes Pottery'), findsOneWidget);
    expect(ringtone.playing, isTrue);
    await tester.tap(find.byIcon(Icons.videocam_rounded));
    await tester.pumpAndSettle();
    expect(find.text('meeting'), findsOneWidget);
    expect(find.text('Surprise call'), findsNothing);
    final room = opened.first! as Map<String, dynamic>;
    expect((room['sessionId'], room['partnerId']), ('from-t1', 'them'));
    // In a call now, so the server hears that they are not free.
    await tester.pump(const Duration(seconds: 15));
    expect(live.ready, isFalse);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Not now closes a surprise call without ending anything', (tester) async {
    final live = _FakeLive()..ringing = const IncomingCall.surprise('t1');
    await ring(tester, [], fake: live);
    await tester.tap(find.byIcon(Icons.call_end));
    await tester.pumpAndSettle();
    expect(find.text('Surprise call'), findsNothing);
    expect(ringtone.playing, isFalse);
    expect(live.declined, ['t1']);
    expect(live.left, isEmpty);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('being open to surprise calls is off until chosen, and can be stopped', (tester) async {
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('FlutterWebRTC.Method'),
      (_) async => throw PlatformException(code: 'denied'),
    );
    final live = _FakeLive()..ringing = null;
    await ring(tester, [], fake: live);
    final container = ProviderScope.containerOf(tester.element(find.text('home')));
    container.read(appRouterProvider).go('/card');
    await tester.pumpAndSettle();
    expect(find.text('Open to surprise calls?'), findsOneWidget);
    await tester.tap(find.text('1 hour'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Open to calls until'), findsOneWidget);
    // The server switched it off, as after a missed call.
    live.openUntil = null;
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
    expect(find.text('Open to surprise calls?'), findsOneWidget);
    await tester.tap(find.text('30 minutes'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Stop'));
    await tester.pumpAndSettle();
    expect(live.openUntil, isNull);
    expect(find.text('Open to surprise calls?'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a call from a match can be answered from any screen', (tester) async {
    final opened = <Object?>[];
    await ring(tester, opened);
    expect(find.text('Theo'), findsOneWidget);
    expect(ringtone.playing, isTrue);
    await tester.tap(find.byIcon(Icons.videocam_rounded));
    await tester.pumpAndSettle();
    expect(find.text('in the call'), findsOneWidget);
    expect(ringtone.playing, isFalse);
    expect(find.text('is calling you'), findsNothing);
    final call = opened.first! as DirectCall;
    expect((call.sessionId, call.conversationId, call.incoming), ('s1', 'c1', true));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('declining ends the call and it does not ring again', (tester) async {
    final live = await ring(tester, []);
    await tester.tap(find.byIcon(Icons.call_end));
    await tester.pump(const Duration(seconds: 16));
    await tester.pump();
    expect(live.left, ['s1']);
    expect(ringtone.playing, isFalse);
    expect(find.text('is calling you'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  group('a call the phone itself rings for', () {
    const channel = MethodChannel('delta/call_ring');
    final toPhone = <MethodCall>[];

    setUp(() {
      toPhone.clear();
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
        toPhone.add(call);
        return null;
      });
    });
    tearDown(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null));

    Future<void> fromPhone(WidgetTester tester, String method) async {
      await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        channel.name,
        channel.codec.encodeMethodCall(MethodCall(method, 's1')),
        (_) {},
      );
      await tester.pumpAndSettle();
    }

    testWidgets('connects at once when it was answered there', (tester) async {
      final opened = <Object?>[];
      final live = _FakeLive()..ringing = null;
      await ring(tester, opened, fake: live);
      expect(toPhone.single.method, 'start');
      live.ringing = _FakeLive().ringing;
      await fromPhone(tester, 'answered');
      expect(find.text('in the call'), findsOneWidget);
      expect((opened.first! as DirectCall).sessionId, 's1');
      expect(ringtone.playing, isFalse);
      expect((toPhone.last.method, toPhone.last.arguments), ('end', 's1'));
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('does nothing when the caller gave up just before', (tester) async {
      final opened = <Object?>[];
      await ring(tester, opened, fake: _FakeLive()..ringing = null);
      await fromPhone(tester, 'answered');
      expect(find.text('home'), findsOneWidget);
      expect(opened, isEmpty);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('is not rung for twice, unless the phone stays silent', (tester) async {
      await ring(tester, []);
      expect(ringtone.playing, isTrue);
      await fromPhone(tester, 'ringing');
      expect(ringtone.playing, isFalse);
      expect(find.text('is calling you'), findsNothing);
      await fromPhone(tester, 'silent');
      await tester.pump(const Duration(seconds: 16));
      await tester.pump();
      expect(find.text('is calling you'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });
  });

  testWidgets('it stops ringing when the caller gives up', (tester) async {
    final live = await ring(tester, []);
    expect(find.text('is calling you'), findsOneWidget);
    live.ringing = null;
    await tester.pump(const Duration(seconds: 4));
    await tester.pump();
    expect(ringtone.playing, isFalse);
    expect(find.text('is calling you'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the chat says what became of a call', (tester) async {
    Future<void> shows(bool mine, CallOutcome outcome, String text) async {
      final message = ChatMessage(
        id: '1',
        matchId: 'c1',
        isMine: mine,
        text: 'Video call',
        sentAt: '',
        call: outcome,
        callDuration: const Duration(minutes: 12, seconds: 5),
      );
      await tester.pumpWidget(MaterialApp(home: Scaffold(body: CallTrace(message))));
      expect(find.text(text), findsOneWidget);
    }

    await shows(true, CallOutcome.missed, 'Video call, no answer');
    await shows(false, CallOutcome.missed, 'Missed video call');
    await shows(true, CallOutcome.ended, 'Video call, 12 min');
    expect(formatCallLength(const Duration(seconds: 40)), '40 sec');
    expect(formatCallLength(const Duration(minutes: 65)), '1 hr 5 min');
  });

  testWidgets('your profile reads like a profile, not a form', (tester) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [profileProvider.overrideWith(_FakeProfile.new)],
        child: const MaterialApp(home: ProfileViewScreen()),
      ),
    );
    await tester.pump();
    expect(find.text('Flea market, then soup'), findsOneWidget);
    expect(find.text('Pottery'), findsOneWidget);
    for (final formLike in ['Photos', 'Identity', 'Prompts', 'Edit', 'Edit profile', 'Sign out']) {
      expect(find.text(formLike), findsNothing);
    }
    expect(find.byIcon(Icons.add), findsNothing);
    expect(find.byTooltip('Edit profile'), findsOneWidget);
  });
}
