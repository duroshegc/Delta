import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/live_match/call_layer.dart';
import 'package:delta_flutter/features/live_match/live_match_api.dart';
import 'package:delta_flutter/features/live_match/ongoing_call.dart';
import 'package:delta_flutter/navigation/app_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

class _Auth extends AuthNotifier {
  @override
  AuthState build() => const AuthState(status: AuthStatus.authenticated);

  void signOut() => state = const AuthState(status: AuthStatus.unauthenticated);
}

const _call = DirectCall(
  sessionId: 's1',
  conversationId: 'c1',
  partnerId: 'u1',
  partnerName: 'Theo',
  token: LiveKitTokenResult(token: 't', url: 'u', provider: 'livekit'),
);

/// Stands in for the video. Counts how often it was started from scratch.
class _Video extends ConsumerStatefulWidget {
  const _Video();

  static int started = 0;

  @override
  ConsumerState<_Video> createState() => _VideoState();
}

class _VideoState extends ConsumerState<_Video> {
  @override
  void initState() {
    super.initState();
    _Video.started++;
  }

  @override
  Widget build(BuildContext context) => PopScope(
        canPop: false,
        onPopInvokedWithResult: (_, _) => ref.read(ongoingCallProvider.notifier).shrink(),
        child: const ColoredBox(color: Colors.green, child: SizedBox.expand()),
      );
}

void main() {
  late ProviderContainer container;
  late GoRouter router;
  final video = find.byType(_Video);
  const screen = Size(400, 800);

  Future<void> start(WidgetTester tester) async {
    tester.view.physicalSize = screen;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    _Video.started = 0;
    router = GoRouter(
      routes: [
        GoRoute(
          path: '/',
          builder: (_, _) => const Scaffold(body: Center(child: TextField())),
          routes: [GoRoute(path: 'chat', builder: (_, _) => const Scaffold(body: Text('chat')))],
        ),
      ],
    );
    addTearDown(router.dispose);
    container = ProviderContainer(overrides: [
      authProvider.overrideWith(_Auth.new),
      appRouterProvider.overrideWithValue(router),
    ]);
    addTearDown(container.dispose);
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: MaterialApp.router(
        routerConfig: router,
        builder: (_, child) => CallLayer(screen: (_) => const _Video(), child: child!),
      ),
    ));
    container.read(ongoingCallProvider.notifier).start(_call);
    await tester.pumpAndSettle();
  }

  testWidgets('Back shrinks a call, and the chat below can be used', (tester) async {
    await start(tester);
    expect(tester.getSize(video), screen);

    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(tester.getSize(video), CallLayer.smallSize);

    await tester.showKeyboard(find.byType(TextField));
    await tester.enterText(find.byType(TextField), 'On a call, one minute');
    await tester.pump();
    expect(find.text('On a call, one minute'), findsOne);
    expect(tester.testTextInput.isVisible, isTrue);

    await tester.tap(video, warnIfMissed: false);
    await tester.pumpAndSettle();
    expect(tester.getSize(video), screen);
    expect(tester.testTextInput.isVisible, isFalse);
    expect(_Video.started, 1);
  });

  testWidgets('Back works as usual below a small call, and not below a full one', (tester) async {
    await start(tester);
    router.go('/chat');
    await tester.pumpAndSettle();
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('chat'), findsOne);

    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('chat'), findsNothing);
    expect(tester.getSize(video), CallLayer.smallSize);
    expect(_Video.started, 1);
  });

  testWidgets('a small call moves to the nearest corner, above the keyboard', (tester) async {
    await start(tester);
    container.read(ongoingCallProvider.notifier).shrink();
    await tester.pumpAndSettle();
    expect(tester.getCenter(video).dx, greaterThan(200));

    await tester.drag(video, const Offset(-220, 500), warnIfMissed: false);
    await tester.pumpAndSettle();
    final at = tester.getRect(video);
    expect(at.center.dx, lessThan(200));
    expect(at.center.dy, greaterThan(400));

    tester.view.viewInsets = const FakeViewPadding(bottom: 300);
    await tester.pumpAndSettle();
    expect(tester.getRect(video).bottom, lessThan(500));
  });

  testWidgets('over other apps it fills the window, and returns to its corner', (tester) async {
    await start(tester);
    final call = container.read(ongoingCallProvider.notifier)
      ..shrink()
      ..overApps(true);
    await tester.pumpAndSettle();
    expect(tester.getSize(video), screen);
    call.overApps(false);
    await tester.pumpAndSettle();
    expect(tester.getSize(video), CallLayer.smallSize);
  });

  testWidgets('signing out ends it', (tester) async {
    await start(tester);
    (container.read(authProvider.notifier) as _Auth).signOut();
    await tester.pumpAndSettle();
    expect(video, findsNothing);
  });
}
