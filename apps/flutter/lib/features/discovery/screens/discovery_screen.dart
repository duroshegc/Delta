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

  @override
  void initState() {
    super.initState();
    Future.microtask(_start);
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

  bool _allowSwipe(SwipeDirection direction) {
    if (direction == SwipeDirection.pass) return true;
    final likes = ref.read(discoveryProvider).likes;
    if (likes == null || !likes.usedUp) return true;
    _showOutOfLikes(likes);
    return false;
  }

  Future<void> _showOutOfLikes(LikeAllowance? likes) async {
    final goLive = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text("That's all your likes for today"),
        content: Text(
          'You get more ${likes?.moreIn ?? 'tomorrow'}. Until then you can still pass, '
          'chat with your matches or meet someone live.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('OK')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Go live')),
        ],
      ),
    );
    if (goLive == true && mounted) context.go('/live');
  }

  Future<void> _handleSwipe(SwipeDirection direction) async {
    try {
      await ref.read(discoveryProvider.notifier).swipe(direction);
    } on OutOfLikesException catch (err) {
      if (mounted) await _showOutOfLikes(err.likes);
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
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          _greeting(profile?.displayName),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTypography.h1,
                        ),
                        if (state.likes case final likes? when !likes.isOver)
                          Text(
                            _likesLeft(likes),
                            style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                          ),
                      ],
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
                child: state.loading && state.cards.isEmpty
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
                                      allowSwipe: _allowSwipe,
                                      externalAction: isTop ? _externalAction : null,
                                      onExternalActionConsumed: () =>
                                          setState(() => _externalAction = null),
                                    ),
                                  );
                                }).toList(),
                              ),
              ),
            ),
            if (state.cards.isNotEmpty)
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

String _likesLeft(LikeAllowance likes) => switch (likes.left) {
      <= 0 => 'No likes left. More ${likes.moreIn}',
      1 => '1 like left today',
      final left => '$left likes left today',
    };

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
