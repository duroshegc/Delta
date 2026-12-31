import 'dart:math' as math;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../navigation/app_router.dart';
import 'live_match_api.dart';
import 'ongoing_call.dart';
import 'screens/live_room_screen.dart';

/// Shows a call with a match over the app: on the whole screen, or shrunk into a
/// corner while the rest of Delta stays usable. It is not a route, so it goes on
/// while you move between screens.
class CallLayer extends ConsumerStatefulWidget {
  const CallLayer({super.key, required this.child, this.screen = _room});

  final Widget child;

  /// The call itself. Tests bring their own.
  final Widget Function(DirectCall call) screen;

  static const smallSize = Size(112, 160);

  static Widget _room(DirectCall call) => LiveRoomScreen(
        sessionId: call.sessionId,
        token: call.token.token,
        serverUrl: call.token.url,
        partnerId: call.partnerId,
        direct: call,
      );

  @override
  ConsumerState<CallLayer> createState() => _CallLayerState();
}

class _CallLayerState extends ConsumerState<CallLayer> with WidgetsBindingObserver {
  static const _move = Duration(milliseconds: 280);

  /// Room for the bar at the top, and for the tabs or the message field.
  static const _topBar = 64.0;
  static const _bottomBar = 84.0;

  /// For what the call opens over itself: menus, questions, their profile.
  final _navigator = GlobalKey<NavigatorState>();

  Alignment _corner = Alignment.topRight;
  Offset? _drag;

  /// Whether the screens below have something to go back to.
  bool _canGoBack = false;

  CallView? get _view => ref.read(ongoingCallProvider)?.view;
  bool get _covers => _view != null && _view != CallView.small;

  @override
  void initState() {
    super.initState();
    // Before the router below does, so Back reaches a call on the screen first.
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Future<bool> didPopRoute() async {
    if (!_covers) return false;
    await _navigator.currentState?.maybePop();
    return true;
  }

  /// Android asks beforehand whether Back does anything in the app.
  void _tellBack() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) NavigationNotification(canHandlePop: _covers || _canGoBack).dispatch(context);
      });

  bool _noteBack(NavigationNotification news) {
    _canGoBack = news.canHandlePop;
    return _covers;
  }

  @override
  Widget build(BuildContext context) {
    final ongoing = ref.watch(ongoingCallProvider);
    ref.listen(ongoingCallProvider, (before, now) {
      if (now == null || before == null) _corner = Alignment.topRight;
      if (now?.view != CallView.small) FocusManager.instance.primaryFocus?.unfocus();
      _tellBack();
    });
    final covers = ongoing != null && ongoing.view != CallView.small;
    final theme = Theme.of(context);
    return Stack(
      fit: StackFit.expand,
      children: [
        ExcludeSemantics(
          excluding: covers,
          child: Theme(
            // Android's back gesture would also move the screen under the call.
            data: covers
                ? theme.copyWith(
                    pageTransitionsTheme: PageTransitionsTheme(
                      builders: {
                        ...theme.pageTransitionsTheme.builders,
                        TargetPlatform.android: const ZoomPageTransitionsBuilder(),
                      },
                    ),
                  )
                : theme,
            child: NotificationListener<NavigationNotification>(
              onNotification: _noteBack,
              child: widget.child,
            ),
          ),
        ),
        if (ongoing != null)
          LayoutBuilder(
            key: ValueKey(ongoing.call.sessionId),
            builder: (context, box) => _window(context, box.biggest, ongoing),
          ),
      ],
    );
  }

  Widget _window(BuildContext context, Size screen, OngoingCall ongoing) {
    const gap = AppSpacing.base;
    final Size(width: w, height: h) = CallLayer.smallSize;
    final media = MediaQuery.of(context);
    final small = ongoing.view == CallView.small && !ongoing.overApps;

    final right = screen.width - w - gap;
    final highest = media.padding.top + _topBar;
    // Above the keyboard while there is one.
    final lowest = math.max(
      highest,
      screen.height - math.max(media.viewInsets.bottom, media.padding.bottom) - _bottomBar - h,
    );
    final home = Offset(_corner.x < 0 ? gap : right, _corner.y < 0 ? highest : lowest);
    final at = home + (_drag ?? Offset.zero);
    final rect = small
        ? Offset(
              at.dx.clamp(0.0, math.max(0.0, screen.width - w)),
              at.dy.clamp(media.padding.top, math.max(media.padding.top, lowest)),
            ) &
            CallLayer.smallSize
        : Offset.zero & screen;
    final radius = small ? BorderRadius.circular(AppRadius.lg) : BorderRadius.zero;
    final name = ongoing.call.partnerName;

    return Stack(
      children: [
        AnimatedPositioned.fromRect(
          rect: rect,
          duration: _drag != null || ongoing.overApps
              ? Duration.zero
              : MediaQuery.disableAnimationsOf(context)
                  ? const Duration(milliseconds: 1)
                  : _move,
          curve: Curves.easeOutCubic,
          onEnd: ref.read(ongoingCallProvider.notifier).opened,
          child: Semantics(
            button: small,
            label: small ? 'Call with $name. Open it on the whole screen' : null,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: small ? ref.read(ongoingCallProvider.notifier).open : null,
              onPanStart: small ? (_) => setState(() => _drag = Offset.zero) : null,
              onPanUpdate: small
                  ? (move) => setState(() => _drag = (_drag ?? Offset.zero) + move.delta)
                  : null,
              onPanCancel: small ? () => setState(() => _drag = null) : null,
              onPanEnd: small
                  ? (end) {
                      // A flick carries it further than the finger went.
                      final to = home +
                          (_drag ?? Offset.zero) +
                          end.velocity.pixelsPerSecond * 0.15;
                      setState(() {
                        _drag = null;
                        _corner = Alignment(
                          to.dx < right / 2 ? -1 : 1,
                          to.dy < (highest + lowest) / 2 ? -1 : 1,
                        );
                      });
                    }
                  : null,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: AppColors.ink,
                  borderRadius: radius,
                  boxShadow: small
                      ? const [
                          BoxShadow(color: Color(0x59241019), blurRadius: 24, offset: Offset(0, 8)),
                        ]
                      : null,
                ),
                child: ClipRRect(
                  borderRadius: radius,
                  child: IgnorePointer(
                    ignoring: ongoing.view != CallView.full,
                    child: ExcludeSemantics(
                      excluding: small,
                      child: _screen(ongoing.call),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _screen(DirectCall call) {
    return NotificationListener<NavigationNotification>(
      // Answered by [_tellBack].
      onNotification: (_) => true,
      child: InheritedGoRouter(
        goRouter: ref.read(appRouterProvider),
        child: HeroControllerScope.none(
          child: Navigator(
            key: _navigator,
            // Leaves the keyboard to the chat below.
            requestFocus: false,
            pages: [MaterialPage<void>(child: widget.screen(call))],
            onDidRemovePage: (_) {},
          ),
        ),
      ),
    );
  }
}
