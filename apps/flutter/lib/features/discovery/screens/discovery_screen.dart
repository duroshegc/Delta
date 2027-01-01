import 'package:flutter/foundation.dart' show listEquals;
import 'package:material_ui/material_ui.dart';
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
import '../../profile/profile_models.dart';
import '../../profile/profile_provider.dart';
import '../../profile/widgets/travel_mode.dart';
import '../../wallet/wallet_provider.dart';
import 'dart:async';
import '../discovery_provider.dart';
import '../widgets/extras_sheet.dart';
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
  Timer? _expiry;
  DateTime? _scheduled;
  DiscoveryCard? _reported;

  void _confirmView(DiscoveryState state) {
    final top = state.cards.firstOrNull;
    if (top == null || state.doneForToday || state.filter.likedYou || top == _reported ||
        !TickerMode.valuesOf(context).enabled || ModalRoute.isCurrentOf(context) == false) {
      return;
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || top == _reported || !TickerMode.valuesOf(context).enabled ||
          ModalRoute.isCurrentOf(context) == false ||
          WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed) {
        return;
      }
      final current = ref.read(discoveryProvider);
      if (current.doneForToday || current.filter.likedYou || current.cards.firstOrNull != top) return;
      _reported = top;
      unawaited(ref.read(discoveryApiProvider).viewed(top.userId));
    });
  }

  void _scheduleExpiry(DateTime? until) {
    if (_scheduled == until) return;
    _expiry?.cancel();
    _scheduled = until;
    if (until == null || !until.isAfter(DateTime.now())) return;
    _expiry = Timer(until.difference(DateTime.now()) + const Duration(seconds: 1), () {
      if (!mounted) return;
      setState(() {});
      ref.read(discoveryProvider.notifier).load();
    });
  }
  DateTime? _pausedAt;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    // A sleeping phone can miss the start of the new day.
    _lifecycle = AppLifecycleListener(
      onPause: () => _pausedAt = DateTime.now(),
      onResume: () {
        setState(() {}); // Recheck the top card after the first visible frame.
        ref.read(profileProvider.notifier).refreshVerification();
        final paused = _pausedAt;
        _pausedAt = null;
        if (paused != null && DateTime.now().difference(paused) >= const Duration(minutes: 5)) {
          ref.read(profileProvider.notifier).refreshLocation();
        }
        if ((ref.read(discoveryProvider).likes?.left ?? 1) <= 0) {
          ref.read(discoveryProvider.notifier).load();
        }
      },
    );
    Future.microtask(_start);
  }

  @override
  void dispose() {
    _expiry?.cancel();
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
    await profile.refreshLocation();
  }

  Future<void> _shareLocation() async {
    setState(() => _locating = true);
    try {
      await ref.read(profileProvider.notifier).shareLocation();
      // The profile listener refreshes the deck when coordinates change.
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

  Future<void> _handleSwipe(SwipeDirection direction, {PhotoComment? comment}) async {
    try {
      await ref.read(discoveryProvider.notifier).swipe(direction, comment: comment);
      if (mounted && direction == SwipeDirection.superLike) {
        ref.read(walletProvider.notifier).load();
      }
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
    _confirmView(state);
    final unread = ref.watch(matchesProvider.select((s) => s.matches.any((m) => m.unread)));
    final profile = ref.watch(profileProvider.select((s) => s.profile));
    final unverified = profile != null && !profile.verified;
    final toVerify = unverified && profile.verification != Verification.pending;

    _scheduleExpiry(profile?.travelUntil);
    ref.listen(profileProvider.select((s) => s.profile), (before, after) {
      if (before != null && after != null && before.userId == after.userId &&
          // More likes come with the badge.
          (before.verified != after.verified ||
           before.destination != after.destination || before.travelUntil != after.travelUntil ||
           before.latitude != after.latitude || before.longitude != after.longitude ||
           before.distanceKm != after.distanceKm || before.ageMin != after.ageMin ||
           before.ageMax != after.ageMax || before.gender != after.gender ||
           !listEquals(before.interestedIn, after.interestedIn) ||
           !listEquals(before.interests, after.interests))) {
        ref.read(discoveryProvider.notifier).load();
      }
    });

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
                    tooltip: 'Extras',
                    icon: const Icon(Icons.auto_awesome_rounded),
                    onPressed: () => openExtras(context),
                  ),
                  if (profile != null)
                    IconButton(
                      tooltip: 'Travel Mode',
                      icon: const Icon(Icons.flight_takeoff_rounded),
                      onPressed: () => openTravelMode(context),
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
            if (profile?.visiting case final city?)
              TextButton.icon(
                icon: const Icon(Icons.flight_land),
                label: Text('Exploring $city', overflow: TextOverflow.ellipsis),
                onPressed: () => openTravelMode(context),
              )
            else if (profile != null && !profile.hasLocation)
              _LocationBanner(busy: _locating, onTap: _shareLocation),
            if (!state.filter.everyone)
              TextButton.icon(
                icon: const Icon(Icons.close_rounded),
                label: Text(state.filter.likedYou ? 'People who liked you' : 'Filters are on'),
                onPressed: () => ref.read(discoveryProvider.notifier).show(const DeckFilter()),
              ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl),
                child: state.doneForToday
                    ? EmptyState(
                        icon: Icons.nightlight_outlined,
                        title: "That's all for today",
                        message: '${toVerify ? 'Verify your profile to see more people today, or come back' : 'You can see more people'} '
                            '${state.likes!.moreIn}. '
                            "${unread ? 'You have unread messages.' : 'You can still meet someone live.'}",
                        actionLabel: unread ? 'Read messages' : 'Go live',
                        onAction: () => context.go(unread ? '/matches' : '/live'),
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
                                title: state.filter.everyone
                                    ? "You've met everyone for now"
                                    : 'Nobody else here for now',
                                message: unread
                                    ? 'You have unread messages from your matches.'
                                    : 'Try a free surprise call or choose a shared interest.',
                                actionLabel: unread ? 'Read messages' : 'Go live',
                                onAction: () => context.go(unread ? '/matches' : '/live'),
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
                                      onComment: (comment) =>
                                          _handleSwipe(SwipeDirection.like, comment: comment),
                                      confirmSuperLike: () =>
                                          confirmSuperLike(context, ref, entry.value.displayName),
                                      externalAction: isTop ? _externalAction : null,
                                      onExternalActionConsumed: () =>
                                          setState(() => _externalAction = null),
                                    ),
                                  );
                                }).toList(),
                              ),
              ),
            ),
            if (state.doneForToday)
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.xl),
                child: TextButton(
                  onPressed: () =>
                      unverified ? context.push('/profile/verify') : openExtras(context),
                  child: Text(
                    !unverified
                        ? 'Get 10 more likes for ${Perk.likes.cost} delts'
                        : toVerify
                            ? 'Verify my profile'
                            : "We're checking your video",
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
