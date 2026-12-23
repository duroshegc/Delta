import 'package:delta_flutter/core/utils/formatters.dart';
import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/live_match/incoming_call.dart';
import 'package:delta_flutter/features/live_match/live_match_api.dart';
import 'package:delta_flutter/features/live_match/ringtone.dart';
import 'package:delta_flutter/features/matches_chat/matches_provider.dart';
import 'package:delta_flutter/features/matches_chat/screens/chat_screen.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:delta_flutter/features/profile/screens/profile_view_screen.dart';
import 'package:delta_flutter/navigation/app_router.dart';
import 'package:flutter/material.dart';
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

  @override
  Future<IncomingCall?> incomingCall() async => ringing;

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

  Future<_FakeLive> ring(WidgetTester tester, List<Object?> opened) async {
    final live = _FakeLive();
    final router = GoRouter(
      routes: [
        GoRoute(path: '/', builder: (_, _) => const Scaffold(body: Text('home'))),
        GoRoute(
          path: '/call',
          builder: (_, state) {
            opened.add(state.extra);
            return const Scaffold(body: Text('in the call'));
          },
        ),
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
          builder: (_, child) => IncomingCallLayer(child: child!),
        ),
      ),
    );
    await tester.pump();
    await tester.pump();
    return live;
  }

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
