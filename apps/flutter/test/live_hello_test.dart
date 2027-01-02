import 'package:delta_flutter/features/live_match/live_match_api.dart';
import 'package:delta_flutter/features/live_match/screens/live_hello_screen.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

const _ben = LivePerson(userId: 'ben', name: 'Ben', age: 31);

class _Live implements LiveMatchApi {
  String status_ = 'searching';
  LiveSession? session;
  bool joins = true;
  final cancelled = <String>[];
  final left = <String>[];
  (String, int)? asked;

  LiveMatchResult get _result => LiveMatchResult(
        ticket: LiveTicket(
          id: 't1',
          status: status_,
          expiresAt: DateTime.now().add(const Duration(seconds: 45)).toIso8601String(),
        ),
        session: session,
      );

  @override
  Future<LiveMatchResult> hello(String userId, {required int agreedCost}) async {
    asked = (userId, agreedCost);
    return _result;
  }

  @override
  Future<LiveMatchResult> status(String ticketId) async => _result;

  @override
  Future<LiveKitTokenResult> join(String sessionId) async => joins
      ? const LiveKitTokenResult(token: 't', url: 'u', provider: 'livekit')
      : throw Exception('Video calls are not available right now.');

  @override
  Future<void> cancel(String ticketId) async => cancelled.add(ticketId);

  @override
  Future<void> leave(String sessionId) async => left.add(sessionId);

  @override
  Future<Uri> eventUri({String? ticketId, String? sessionId}) async => throw StateError('offline');

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  late _Live live;
  Object? room;

  Future<void> open(WidgetTester tester) async {
    room = null;
    final router = GoRouter(routes: [
      GoRoute(
        path: '/',
        builder: (context, _) => Scaffold(
          body: TextButton(onPressed: () => context.push('/hello'), child: const Text('go')),
        ),
      ),
      GoRoute(path: '/hello', builder: (_, _) => const LiveHelloScreen(person: _ben, agreedCost: 10)),
      GoRoute(
        path: '/live/room',
        builder: (_, state) {
          room = state.extra;
          return const Scaffold(body: Text('in the call'));
        },
      ),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(ProviderScope(
      overrides: [liveMatchApiProvider.overrideWithValue(live)],
      child: MaterialApp.router(routerConfig: router),
    ));
    await tester.tap(find.text('go'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
  }

  setUp(() => live = _Live());

  testWidgets('waits until they say hello back', (tester) async {
    await open(tester);
    expect(live.asked, ('ben', 10));
    expect(find.text('You said hello to Ben'), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));
    expect(room, isNull);
    live.session = const LiveSession(sessionId: 's1', roomName: 'r', status: 'created');
    await tester.pump(const Duration(seconds: 2));
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    expect(find.text('in the call'), findsOneWidget);
    expect((room! as Map)['partnerId'], 'ben');
    expect(live.cancelled, isEmpty);
  });

  testWidgets('goes back when they do not answer', (tester) async {
    await open(tester);
    live.status_ = 'expired';
    await tester.pump(const Duration(seconds: 2));
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    expect(find.text("Ben didn't answer. Say hello to someone else."), findsOneWidget);
    expect(find.text('go'), findsOneWidget);
    expect(live.cancelled, isEmpty);
  });

  testWidgets('takes the hello back when they leave', (tester) async {
    await open(tester);
    await tester.tap(find.text('Cancel'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    expect(live.cancelled, ['t1']);
  });

  testWidgets('says so when the call cannot start', (tester) async {
    live
      ..joins = false
      ..session = const LiveSession(sessionId: 's1', roomName: 'r', status: 'created');
    await open(tester);
    await tester.pump(const Duration(seconds: 1));
    expect(room, isNull);
    expect(find.text('Video calls are not available right now.'), findsOneWidget);
  });
}
