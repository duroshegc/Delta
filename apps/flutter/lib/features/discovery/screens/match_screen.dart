import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/avatar.dart';
import '../../matches_chat/matches_provider.dart';
import '../../profile/profile_provider.dart';
import '../../profile/shared_interests.dart';
import '../discovery_provider.dart';

/// Celebrates a new match. Resolves to true when the user wants to write.
Future<bool> showMatch(
  BuildContext context, {
  required DiscoveryCard match,
  required String myName,
  String? myPhoto,
}) async {
  HapticFeedback.heavyImpact();
  final sayHi = await showGeneralDialog<bool>(
    context: context,
    transitionDuration: const Duration(milliseconds: 280),
    transitionBuilder: (_, animation, _, child) =>
        FadeTransition(opacity: animation, child: child),
    pageBuilder: (_, _, _) => _MatchScreen(match: match, myName: myName, myPhoto: myPhoto),
  );
  return sayHi ?? false;
}

/// Celebrates a new match, then opens the chat if the user wants to write.
/// Resolves to false when they would rather keep looking.
Future<bool> celebrateMatch(BuildContext context, WidgetRef ref, DiscoveryCard match) async {
  final me = ref.read(profileProvider).profile;
  final matches = ref.read(matchesProvider.notifier).load();
  final sayHi = await showMatch(
    context,
    match: match,
    myName: me?.displayName ?? '',
    myPhoto: me?.photos.firstOrNull?.url,
  );
  if (!sayHi) return false;
  await matches;
  if (!context.mounted) return true;
  final chat = ref
      .read(matchesProvider)
      .matches
      .where((m) => m.userId == match.userId)
      .firstOrNull;
  context.go(chat == null ? '/matches' : '/matches/chat/${chat.matchId}');
  return true;
}

class _MatchScreen extends ConsumerStatefulWidget {
  const _MatchScreen({required this.match, required this.myName, this.myPhoto});

  final DiscoveryCard match;
  final String myName;
  final String? myPhoto;

  @override
  ConsumerState<_MatchScreen> createState() => _MatchScreenState();
}

class _MatchScreenState extends ConsumerState<_MatchScreen> with SingleTickerProviderStateMixin {
  static const _photoSize = 148.0;

  late final _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1500),
  );

  /// The two photos are drawn together, then the heart beats twice.
  late final _meet = CurvedAnimation(
    parent: _controller,
    curve: const Interval(0, 0.45, curve: Curves.easeOutCubic),
  );
  late final _heart = TweenSequence<double>([
    TweenSequenceItem(tween: ConstantTween(0), weight: 38),
    TweenSequenceItem(tween: Tween(begin: 0, end: 1.25), weight: 14),
    TweenSequenceItem(tween: Tween(begin: 1.25, end: 1), weight: 12),
    TweenSequenceItem(tween: Tween(begin: 1, end: 1.18), weight: 14),
    TweenSequenceItem(tween: Tween(begin: 1.18, end: 1), weight: 22),
  ]).animate(_controller);

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_controller.isDismissed) {
      MediaQuery.disableAnimationsOf(context) ? _controller.value = 1 : _controller.forward();
    }
  }

  @override
  void dispose() {
    _meet.dispose();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final match = widget.match;
    final photo = match.photos.isEmpty ? null : match.photos.first.url;
    final shared = sharedInterests(ref, match.interests).take(3).toList();
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Material(
        color: AppColors.roseInk,
        child: DecoratedBox(
          decoration: const BoxDecoration(
            gradient: LinearGradient(
              colors: AppGradients.brand,
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
            ),
          ),
          child: SafeArea(
            child: Padding(
              padding: const EdgeInsets.all(AppSpacing.xl),
              child: Column(
                children: [
                  const Spacer(),
                  AnimatedBuilder(
                    animation: _controller,
                    builder: (_, _) {
                      final apart = 56 + 60 * (1 - _meet.value);
                      return SizedBox(
                        height: 170,
                        child: Stack(
                          alignment: Alignment.center,
                          children: [
                            Transform.translate(
                              offset: Offset(-apart, 0),
                              child: _photo(widget.myName, widget.myPhoto),
                            ),
                            Transform.translate(
                              offset: Offset(apart, 0),
                              child: _photo(match.displayName, photo),
                            ),
                            Transform.translate(
                              offset: const Offset(0, 48),
                              child: Transform.scale(
                                scale: _heart.value,
                                child: Container(
                                  width: 60,
                                  height: 60,
                                  decoration: BoxDecoration(
                                    color: AppColors.white,
                                    shape: BoxShape.circle,
                                    boxShadow: AppShadows.medium,
                                  ),
                                  child: Icon(
                                    Icons.favorite_rounded,
                                    color: AppColors.primary,
                                    size: 34,
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      );
                    },
                  ),
                  const SizedBox(height: AppSpacing.xxl),
                  Text(
                    'You and ${match.displayName}\nlike each other',
                    textAlign: TextAlign.center,
                    style: AppTypography.display.copyWith(color: AppColors.white, fontSize: 34),
                  ),
                  const SizedBox(height: AppSpacing.md),
                  Text(
                    shared.isEmpty
                        ? 'Someone has to say hi first. It could be you.'
                        : 'You both like ${joinNaturally(shared)}. That sounds like a first message.',
                    textAlign: TextAlign.center,
                    style: AppTypography.body.copyWith(color: AppColors.white, fontSize: 17),
                  ),
                  const Spacer(),
                  FilledButton(
                    onPressed: () => Navigator.pop(context, true),
                    style: FilledButton.styleFrom(
                      backgroundColor: AppColors.white,
                      foregroundColor: AppColors.roseInk,
                      minimumSize: const Size.fromHeight(56),
                    ),
                    child: Text('Say hi to ${match.displayName}'),
                  ),
                  const SizedBox(height: AppSpacing.sm),
                  TextButton(
                    onPressed: () => Navigator.pop(context, false),
                    style: TextButton.styleFrom(
                      foregroundColor: AppColors.white,
                      minimumSize: const Size.fromHeight(52),
                      textStyle: AppTypography.h3,
                    ),
                    child: const Text('Keep looking'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _photo(String name, String? url) {
    return Container(
      padding: const EdgeInsets.all(4),
      decoration: const BoxDecoration(color: AppColors.white, shape: BoxShape.circle),
      child: DeltaAvatar(name: name, uri: url, size: _photoSize),
    );
  }
}
