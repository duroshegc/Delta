import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/location.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/empty_state.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../../matches_chat/matches_provider.dart';
import '../../profile/profile_provider.dart';
import '../discovery_provider.dart';
import '../widgets/swipe_card.dart';
import 'match_screen.dart';

class DiscoveryScreen extends ConsumerStatefulWidget {
  const DiscoveryScreen({super.key});

  @override
  ConsumerState<DiscoveryScreen> createState() => _DiscoveryScreenState();
}

class _DiscoveryScreenState extends ConsumerState<DiscoveryScreen> {
  SwipeDirection? _externalAction;
  bool _locating = false;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    // A sleeping phone can miss the start of the new day.
    _lifecycle = AppLifecycleListener(
      onResume: () {
        if ((ref.read(discoveryProvider).likes?.left ?? 1) <= 0) {
          ref.read(discoveryProvider.notifier).load();
        }
      },
    );
    Future.microtask(_start);
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    ref.read(discoveryProvider.notifier).load();
    // For the unread badge.
    ref.read(matchesProvider.notifier).load();
    final profile = ref.read(profileProvider.notifier);
    if (ref.read(profileProvider).profile == null) await profile.load();
    if (!mounted) return;
    if (await profile.refreshLocation() && mounted) {
      ref.read(discoveryProvider.notifier).load();
    }
  }

  Future<void> _shareLocation() async {
    setState(() => _locating = true);
    try {
      await ref.read(profileProvider.notifier).shareLocation();
      if (mounted) await ref.read(discoveryProvider.notifier).load();
    } catch (err) {
      if (!mounted) return;
      final blocked = err is LocationException && err.problem == LocationProblem.blocked;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            err is LocationException
                ? err.problem.message
                : getApiErrorMessage(err, 'Could not save your location'),
          ),
          action: blocked
              ? const SnackBarAction(label: 'Settings', onPressed: Geolocator.openAppSettings)
              : null,
        ),
      );
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  Future<void> _handleSwipe(SwipeDirection direction) async {
    try {
      await ref.read(discoveryProvider.notifier).swipe(direction);
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not record swipe'))),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(discoveryProvider);
    final profile = ref.watch(profileProvider.select((s) => s.profile));

    ref.listen<DiscoveryState>(discoveryProvider, (prev, next) {
      final match = next.lastMatch;
      if (match != null && prev?.lastMatch?.userId != match.userId) {
        ref.read(discoveryProvider.notifier).dismissMatch();
        celebrateMatch(context, ref, match);
      }
    });

    final visible = state.cards.take(2).toList().reversed.toList();

    return Scaffold(
      body: ScreenBackdrop(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(
                AppSpacing.xl,
                AppSpacing.md,
                AppSpacing.md,
                AppSpacing.md,
              ),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Text(
                      _greeting(profile?.displayName),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTypography.h1,
                    ),
                  ),
                  IconButton(
                    tooltip: 'Refresh',
                    onPressed: state.loading
                        ? null
                        : () => ref.read(discoveryProvider.notifier).load(),
                    icon: const Icon(Icons.refresh),
                  ),
                ],
              ),
            ),
            if (profile != null && !profile.hasLocation)
              _LocationBanner(busy: _locating, onTap: _shareLocation),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl),
                child: state.doneForToday
                    ? EmptyState(
                        icon: Icons.nightlight_outlined,
                        title: "That's all for today",
                        message: 'You can see more people ${state.likes!.moreIn}. Meanwhile, '
                            'you can meet someone live.',
                        actionLabel: 'Go live',
                        onAction: () => context.go('/live'),
                      )
                    : state.loading && state.cards.isEmpty
                    ? Center(child: CircularProgressIndicator(color: AppColors.primary))
                    : state.error != null && state.cards.isEmpty
                        ? EmptyState(
                            icon: Icons.wifi_off_rounded,
                            title: "Couldn't load people",
                            message: state.error!,
                            actionLabel: 'Try again',
                            onAction: () => ref.read(discoveryProvider.notifier).load(),
                          )
                        : state.cards.isEmpty
                            ? EmptyState(
                                icon: Icons.style_outlined,
                                title: "You've met everyone for now",
                                message: 'New people join all the time. Meanwhile, '
                                    'you can meet someone live.',
                                actionLabel: 'Go live',
                                onAction: () => context.go('/live'),
                              )
                            : Stack(
                                fit: StackFit.expand,
                                children: visible.asMap().entries.map((entry) {
                                  final isTop = entry.key == visible.length - 1;
                                  return ExcludeSemantics(
                                    key: ValueKey(entry.value.userId),
                                    excluding: !isTop,
                                    child: SwipeCard(
                                      card: entry.value,
                                      isTop: isTop,
                                      onSwipe: _handleSwipe,
                                      externalAction: isTop ? _externalAction : null,
                                      onExternalActionConsumed: () =>
                                          setState(() => _externalAction = null),
                                    ),
                                  );
                                }).toList(),
                              ),
              ),
            ),
            if (state.cards.isNotEmpty && !state.doneForToday)
              Padding(
                padding: const EdgeInsets.fromLTRB(
                  AppSpacing.xl,
                  AppSpacing.lg,
                  AppSpacing.xl,
                  AppSpacing.xl,
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    _ActionButton(
                      icon: Icons.close_rounded,
                      label: 'Pass',
                      color: AppColors.textSecondary,
                      size: 64,
                      onTap: () => setState(() => _externalAction = SwipeDirection.pass),
                    ),
                    const SizedBox(width: AppSpacing.lg),
                    _ActionButton(
                      icon: Icons.star_rounded,
                      label: 'Super like',
                      color: AppColors.delt,
                      iconColor: AppColors.ink,
                      size: 52,
                      filled: true,
                      onTap: () => setState(() => _externalAction = SwipeDirection.superLike),
                    ),
                    const SizedBox(width: AppSpacing.lg),
                    _ActionButton(
                      icon: Icons.favorite_rounded,
                      label: 'Like',
                      color: AppColors.primary,
                      size: 64,
                      filled: true,
                      onTap: () => setState(() => _externalAction = SwipeDirection.like),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}

String _greeting(String? name) {
  final hour = DateTime.now().hour;
  final hello = hour < 5
      ? 'Still up'
      : hour < 12
          ? 'Good morning'
          : hour < 18
              ? 'Good afternoon'
              : 'Good evening';
  return (name ?? '').isEmpty ? hello : '$hello, $name';
}

class _LocationBanner extends StatelessWidget {
  const _LocationBanner({required this.busy, required this.onTap});

  final bool busy;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.fromLTRB(AppSpacing.xl, 0, AppSpacing.xl, AppSpacing.md),
      padding: const EdgeInsets.fromLTRB(AppSpacing.base, AppSpacing.sm, AppSpacing.sm, AppSpacing.sm),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: AppShadows.edge,
        boxShadow: AppShadows.soft,
      ),
      child: Row(
        children: [
          Icon(Icons.place_outlined, color: AppColors.primaryAccent),
          const SizedBox(width: AppSpacing.md),
          Expanded(child: Text('Meet people near you', style: AppTypography.bodyMedium)),
          FilledButton(
            onPressed: busy ? null : onTap,
            style: FilledButton.styleFrom(
              textStyle: AppTypography.label.copyWith(fontWeight: FontWeight.w600),
            ),
            child: Text(busy ? 'Locating…' : 'Share location'),
          ),
        ],
      ),
    );
  }
}

class _ActionButton extends StatelessWidget {
  const _ActionButton({
    required this.icon,
    required this.label,
    required this.color,
    required this.size,
    required this.onTap,
    this.filled = false,
    this.iconColor = AppColors.white,
  });

  final IconData icon;
  final String label;
  final Color color;
  final double size;
  final VoidCallback onTap;
  final bool filled;

  /// Used when [filled].
  final Color iconColor;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        boxShadow: filled ? AppShadows.medium : AppShadows.soft,
      ),
      child: IconButton(
        tooltip: label,
        onPressed: onTap,
        style: IconButton.styleFrom(
          fixedSize: Size.square(size),
          backgroundColor: filled ? color : AppColors.surface,
          foregroundColor: filled ? iconColor : color,
        ),
        icon: Icon(icon, size: size * 0.48),
      ),
    );
  }
}
