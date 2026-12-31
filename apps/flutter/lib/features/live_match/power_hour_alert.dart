import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';
import '../../navigation/app_router.dart';
import '../auth/auth_provider.dart';
import 'call_allowance.dart';
import 'ongoing_call.dart';

enum PowerHourStage {
  early,
  soon,
  on;

  /// What there is to say at [now]. Kept in step with power-hour-reminders.ts.
  static PowerHourStage? at(DateTime now, PowerHour hour) {
    final wait = hour.startsAt.difference(now);
    if (!now.isBefore(hour.endsAt)) return null;
    if (wait <= Duration.zero) return on;
    if (wait <= const Duration(minutes: 10)) return soon;
    // Only at that moment. Opening the app later on is no reason to mention it.
    if (wait <= const Duration(hours: 3) && wait > const Duration(hours: 2, minutes: 55)) {
      return early;
    }
    return null;
  }
}

/// Mentions Power Hour at the top of the screen while the app is open. Push
/// notifications do the same when it is closed; a phone never shows both.
class PowerHourAlertLayer extends ConsumerStatefulWidget {
  const PowerHourAlertLayer({super.key, required this.child});

  final Widget child;

  @override
  ConsumerState<PowerHourAlertLayer> createState() => _PowerHourAlertLayerState();
}

class _PowerHourAlertLayerState extends ConsumerState<PowerHourAlertLayer> {
  static const _checkEvery = Duration(seconds: 15);
  static const _showFor = Duration(seconds: 10);

  final _shown = <(DateTime, PowerHourStage)>{};
  late final AppLifecycleListener _lifecycle;
  Timer? _timer;
  Timer? _hide;
  (PowerHour, PowerHourStage)? _alert;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onResume: () {
        if (_signedIn) ref.invalidate(callAllowanceProvider);
      },
    );
    _timer = Timer.periodic(_checkEvery, (_) => _check());
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _timer?.cancel();
    _hide?.cancel();
    super.dispose();
  }

  bool get _signedIn => ref.read(authProvider).status == AuthStatus.authenticated;

  void _check() {
    if (!mounted || !_signedIn) return;
    final life = WidgetsBinding.instance.lifecycleState;
    if (life != null && life != AppLifecycleState.resumed) return;
    final allowance = ref.read(callAllowanceProvider);
    if (allowance.hasError && !allowance.isLoading) ref.invalidate(callAllowanceProvider);
    final hour = allowance.value?.powerHour;
    final stage = hour == null ? null : PowerHourStage.at(DateTime.now(), hour);
    if (hour == null || stage == null) return;

    final path = ref.read(appRouterProvider).routerDelegate.currentConfiguration.uri.path;
    // The Live screen says it already.
    if (path == '/live') {
      _shown.add((hour.startsAt, stage));
      return;
    }
    if (ref.read(ongoingCallProvider) != null) return;
    // Not over a call, or while signing up: it comes up afterwards.
    if (!const ['/discover', '/matches', '/wallet', '/profile'].any(path.startsWith)) return;
    if (!_shown.add((hour.startsAt, stage))) return;
    HapticFeedback.lightImpact();
    setState(() => _alert = (hour, stage));
    _hide?.cancel();
    _hide = Timer(_showFor, _close);
  }

  void _close() {
    _hide?.cancel();
    if (mounted && _alert != null) setState(() => _alert = null);
  }

  @override
  Widget build(BuildContext context) {
    final signedIn =
        ref.watch(authProvider.select((auth) => auth.status == AuthStatus.authenticated));
    if (signedIn) {
      ref.listen(callAllowanceProvider, (_, _) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _check());
      });
    }
    final alert = signedIn ? _alert : null;
    return Stack(
      fit: StackFit.expand,
      children: [
        widget.child,
        Positioned(
          top: 0,
          left: 0,
          right: 0,
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 260),
            transitionBuilder: (child, animation) => SlideTransition(
              position: Tween(begin: const Offset(0, -1), end: Offset.zero).animate(animation),
              child: child,
            ),
            child: alert == null
                ? const SizedBox(width: double.infinity)
                : _Banner(
                    key: ValueKey(alert.$2),
                    hour: alert.$1,
                    stage: alert.$2,
                    onOpen: () {
                      _close();
                      ref.read(appRouterProvider).go('/live');
                    },
                    onClose: _close,
                  ),
          ),
        ),
      ],
    );
  }
}

/// It sits above the navigator, so nothing in it may need an Overlay (tooltips).
class _Banner extends StatelessWidget {
  const _Banner({
    super.key,
    required this.hour,
    required this.stage,
    required this.onOpen,
    required this.onClose,
  });

  final PowerHour hour;
  final PowerHourStage stage;
  final VoidCallback onOpen;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    final (title, message) = switch (stage) {
      PowerHourStage.early => (
          'Power Hour is at ${hour.from}',
          'Every call is free until ${hour.until}.',
        ),
      PowerHourStage.soon => ('Power Hour starts soon', 'Every call is free from ${hour.from}.'),
      PowerHourStage.on => (
          'Power Hour is on',
          'Every call is free until ${hour.until}. Tap to go live.',
        ),
    };
    return SafeArea(
      bottom: false,
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Semantics(
          liveRegion: true,
          child: Material(
            color: AppColors.delt,
            elevation: 6,
            borderRadius: BorderRadius.circular(AppRadius.lg),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: onOpen,
              child: Padding(
                padding: const EdgeInsets.only(left: AppSpacing.lg, top: 6, bottom: 6),
                child: Row(
                  children: [
                    const Icon(Icons.bolt_rounded, color: AppColors.ink, size: 28),
                    const SizedBox(width: AppSpacing.md),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(title, style: AppTypography.h3.copyWith(color: AppColors.ink)),
                          Text(message, style: AppTypography.body.copyWith(color: AppColors.ink)),
                        ],
                      ),
                    ),
                    IconButton(
                      onPressed: onClose,
                      icon: const Icon(
                        Icons.close_rounded,
                        color: AppColors.ink,
                        semanticLabel: 'Dismiss',
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
