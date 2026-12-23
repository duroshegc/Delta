import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/interest_picker.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../../profile/profile_models.dart';
import '../../profile/profile_provider.dart';
import '../../wallet/wallet_provider.dart';
import '../call_permissions.dart';
import '../live_match_api.dart';

class LiveEntryScreen extends ConsumerStatefulWidget {
  const LiveEntryScreen({super.key});

  @override
  ConsumerState<LiveEntryScreen> createState() => _LiveEntryScreenState();
}

class _LiveEntryScreenState extends ConsumerState<LiveEntryScreen> {
  // Must match LIVE_MATCH_COST in apps/backend/src/lib/live-match-service.ts.
  static const _costPerCall = 10;

  /// Null until the user changes it: start from the interests on their profile.
  List<String>? _picked;
  bool _random = true;
  bool _starting = false;

  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (ref.read(profileProvider).profile == null) ref.read(profileProvider.notifier).load();
      ref.read(walletProvider.notifier).load();
    });
  }

  Future<void> _search(LiveSearch search) async {
    if (_starting) return;
    setState(() => _starting = true);
    await askForCallPermissions();
    if (!mounted) return;
    setState(() => _starting = false);
    context.push('/live/searching', extra: search);
  }

  @override
  Widget build(BuildContext context) {
    final profile = ref.watch(profileProvider).profile;
    final balance = ref.watch(walletProvider).balance?.balance;
    final picked = _picked ?? profile?.interests ?? const <String>[];
    final hidden = profile != null && !profile.visible;
    final short = !_random && balance != null && balance < _costPerCall;
    final (label, onPressed) = hidden
        ? ('Finish my profile first', () => context.go('/profile'))
        : _random
            ? ('Meet someone', () => _search(const LiveSearch.random()))
            : short
                ? ('Surprise me instead', () => setState(() => _random = true))
                : ('Find a match', () => _search(LiveSearch.interests(picked)));

    return Scaffold(
      extendBodyBehindAppBar: true,
      appBar: AppBar(
        titleSpacing: AppSpacing.xl,
        title: Text('Meet someone right now', style: AppTypography.h1),
      ),
      body: ScreenBackdrop(
        tone: BackdropTone.live,
        child: Column(
          children: [
            Expanded(
              child: SingleChildScrollView(
                keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                padding: const EdgeInsets.fromLTRB(AppSpacing.xl, 0, AppSpacing.xl, AppSpacing.xl),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'A one-to-one video call. If you both add each other, you can keep talking.',
                      style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                    ),
                    const SizedBox(height: AppSpacing.lg),
                    _ModeCard(
                      icon: Icons.shuffle_rounded,
                      title: 'Surprise me',
                      price: 'Free',
                      message: 'Meet whoever is online. Neither of you gets to choose.',
                      selected: _random,
                      onTap: () => setState(() => _random = true),
                    ),
                    const SizedBox(height: AppSpacing.md),
                    _ModeCard(
                      icon: Icons.interests_rounded,
                      title: 'Shared interests',
                      price: '$_costPerCall delts',
                      message: short
                          ? 'You have $balance delts. You get 50 more every week.'
                          : 'Meet someone into the same things. Refunded if the call never starts.'
                              '${balance == null ? '' : ' You have $balance delts.'}',
                      selected: !_random,
                      onTap: () => setState(() => _random = false),
                    ),
                    const SizedBox(height: AppSpacing.xl),
                    if (!_random) ...[
                      Text('What do you want to talk about?', style: AppTypography.h2),
                      const SizedBox(height: AppSpacing.md),
                      InterestPicker(
                        selected: picked,
                        max: maxInterests,
                        onChanged: (interests) => setState(() => _picked = interests),
                      ),
                      const SizedBox(height: AppSpacing.sm),
                    ],
                    Text('Good to know', style: AppTypography.h2),
                    const SizedBox(height: AppSpacing.md),
                    _tip(Icons.waving_hand_outlined, 'Be kind. There is a real person on the other side.'),
                    _tip(Icons.skip_next_outlined, 'You can skip to someone else at any time.'),
                    _tip(Icons.videocam_off_outlined, 'You can turn your camera or microphone off.'),
                  ],
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                AppSpacing.xl,
                AppSpacing.md,
                AppSpacing.xl,
                AppSpacing.lg,
              ),
              child: PrimaryButton(
                title: label,
                tone: ButtonTone.live,
                loading: _starting,
                disabled: !hidden && !_random && !short && picked.isEmpty,
                onPressed: onPressed,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _tip(IconData icon, String text) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: Row(
        children: [
          Icon(icon, size: 21, color: AppColors.liveDim),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Text(text, style: AppTypography.body.copyWith(color: AppColors.textSecondary)),
          ),
        ],
      ),
    );
  }
}

class _ModeCard extends StatelessWidget {
  const _ModeCard({
    required this.icon,
    required this.title,
    required this.price,
    required this.message,
    required this.selected,
    required this.onTap,
  });

  final IconData icon;
  final String title;
  final String price;
  final String message;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(AppRadius.lg);
    return Semantics(
      button: true,
      selected: selected,
      child: Material(
        color: selected ? AppColors.liveGlow : AppColors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: radius,
          side: BorderSide(
            color: selected ? AppColors.liveDim : AppColors.surface3,
            width: selected ? 2 : 1,
          ),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () {
            HapticFeedback.selectionClick();
            onTap();
          },
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.lg),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(icon, color: AppColors.liveDim, size: 28),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(child: Text(title, style: AppTypography.h3)),
                          Text(
                            price,
                            style: AppTypography.h3.copyWith(color: AppColors.liveDim),
                          ),
                        ],
                      ),
                      const SizedBox(height: 2),
                      Text(
                        message,
                        style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
