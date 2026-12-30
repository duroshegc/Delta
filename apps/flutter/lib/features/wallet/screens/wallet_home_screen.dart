import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../../../shared/widgets/section_header.dart';
import '../wallet_provider.dart';

class WalletHomeScreen extends ConsumerStatefulWidget {
  const WalletHomeScreen({super.key});

  @override
  ConsumerState<WalletHomeScreen> createState() => _WalletHomeScreenState();
}

class _WalletHomeScreenState extends ConsumerState<WalletHomeScreen> {
  // Must match the weekly allowance in apps/workers/src/allowance.rs.
  static const _allowanceCap = 30;

  @override
  void initState() {
    super.initState();
    Future.microtask(() => ref.read(walletProvider.notifier).load());
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(walletProvider);
    final balance = state.balance;

    return Scaffold(
      extendBodyBehindAppBar: true,
      appBar: AppBar(
        titleSpacing: AppSpacing.xl,
        title: Text('Wallet', style: AppTypography.h1),
      ),
      body: ScreenBackdrop(
        tone: BackdropTone.delt,
        underNavBar: true,
        child: state.loading && balance == null
            ? Center(child: CircularProgressIndicator(color: AppColors.deltDim))
            : RefreshIndicator(
                color: AppColors.deltDim,
                onRefresh: () => ref.read(walletProvider.notifier).load(),
                child: SingleChildScrollView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.all(AppSpacing.xl) +
                      EdgeInsets.only(bottom: ScreenBackdrop.navBarSpace(context)),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      GradientCard(
                        colors: AppGradients.delt,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      'Your balance',
                                      style: AppTypography.label.copyWith(
                                        color: AppColors.ink,
                                      ),
                                    ),
                                    const SizedBox(height: AppSpacing.sm),
                                    Row(
                                      crossAxisAlignment: CrossAxisAlignment.baseline,
                                      textBaseline: TextBaseline.alphabetic,
                                      children: [
                                        Text(
                                          // Not 0 when it could not be loaded: paid delts would seem lost.
                                          '${balance?.balance ?? '–'}',
                                          style: AppTypography.display.copyWith(
                                            color: AppColors.ink,
                                            fontSize: 52,
                                            height: 1.05,
                                          ),
                                        ),
                                        const SizedBox(width: AppSpacing.sm),
                                        Text(
                                          'delts',
                                          style: AppTypography.h2.copyWith(
                                            color: AppColors.ink,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ],
                                ),
                                Container(
                                  width: 56,
                                  height: 56,
                                  decoration: BoxDecoration(
                                    color: const Color(0x59FFFFFF),
                                    shape: BoxShape.circle,
                                  ),
                                  alignment: Alignment.center,
                                  child: const Icon(
                                    Icons.toll_rounded,
                                    color: AppColors.ink,
                                    size: 30,
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: AppSpacing.xl),
                            InkWell(
                              onTap: () => context.push('/wallet/packages'),
                              borderRadius: BorderRadius.circular(AppRadius.full),
                              child: Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: AppSpacing.lg,
                                  vertical: 14,
                                ),
                                decoration: BoxDecoration(
                                  color: AppColors.white,
                                  borderRadius: BorderRadius.circular(AppRadius.full),
                                ),
                                child: Row(
                                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                  children: [
                                    Text(
                                      'Top up delts',
                                      style: AppTypography.bodyMedium.copyWith(
                                        color: AppColors.ink,
                                        fontWeight: FontWeight.w700,
                                      ),
                                    ),
                                    const Icon(Icons.arrow_forward, color: AppColors.ink),
                                  ],
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (balance != null && balance.balance < 0) ...[
                        const SizedBox(height: AppSpacing.md),
                        Text(
                          'The store refunded delts you had already spent. Top up, or wait for your '
                          'weekly delts, to use them again.',
                          style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                        ),
                      ],
                      const SizedBox(height: AppSpacing.xl),
                      _actionTile(
                        icon: Icons.workspace_premium_rounded,
                        tone: BadgeTone.brand,
                        title: balance?.plan?.name ?? 'Delta Plus and Pro',
                        subtitle: switch (balance?.plan) {
                          null => 'More likes, Likes You, undo and filters',
                          final plan =>
                            '${plan.renews ? 'Renews' : 'Ends'} on ${DateFormat.yMMMd().format(plan.expiresAt)}',
                        },
                        onTap: () => context.push('/wallet/plans'),
                      ),
                      _card(
                        Row(
                          children: [
                            const IconBadge(icon: Icons.redeem_rounded, tone: BadgeTone.delt),
                            const SizedBox(width: AppSpacing.md),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text('10 free delts every week', style: AppTypography.h3),
                                  Text(
                                    _allowanceHint(balance),
                                    style: AppTypography.body.copyWith(
                                      color: AppColors.textSecondary,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: AppSpacing.xl),
                      const SectionHeader(title: 'Activity'),
                      _actionTile(
                        icon: Icons.receipt_long_outlined,
                        tone: BadgeTone.brand,
                        title: 'Transaction history',
                        subtitle: 'See where your delts went',
                        onTap: () => context.push('/wallet/history'),
                      ),
                      const SizedBox(height: AppSpacing.xl),
                      const SectionHeader(title: 'What delts are for'),
                      _card(
                        Column(
                          children: [
                            _useRow(BadgeTone.live, Icons.interests_rounded, 'Call about your interests', '10 delts'),
                            _useRow(BadgeTone.live, Icons.flight_takeoff, 'Travel Mode (7 days)', '20 delts'),
                            _useRow(BadgeTone.live, Icons.shuffle_rounded, 'Surprise call after your free ones', '3 delts'),
                            _useRow(BadgeTone.brand, Icons.star_rounded, 'Super Like', '3 delts'),
                            _useRow(BadgeTone.brand, Icons.auto_awesome_rounded, 'Extras in Discover', 'From 2 delts'),
                            _useRow(BadgeTone.live, Icons.bolt_rounded, 'Every call in Power Hour', 'Free'),
                            _useRow(BadgeTone.brand, Icons.chat_bubble_rounded, 'Messages', 'Free'),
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

  static String _allowanceHint(WalletBalance? wallet) {
    const cap = 'You can hold up to $_allowanceCap free ones. Delts you buy do not count.';
    final next = wallet?.nextAllowanceAt;
    return next == null ? cap : 'Next on ${DateFormat('EEEE, MMM d').format(next)}. $cap';
  }

  Widget _card(Widget child) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: AppShadows.edge,
        boxShadow: AppShadows.soft,
      ),
      child: child,
    );
  }

  Widget _actionTile({
    required IconData icon,
    required BadgeTone tone,
    required String title,
    required String subtitle,
    required VoidCallback onTap,
  }) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        child: Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadius.lg),
            border: AppShadows.edge,
            boxShadow: AppShadows.soft,
          ),
          child: Row(
            children: [
              IconBadge(icon: icon, tone: tone),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: AppTypography.h3),
                    const SizedBox(height: 2),
                    Text(
                      subtitle,
                      style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                    ),
                  ],
                ),
              ),
              Icon(Icons.chevron_right, color: AppColors.textMuted),
            ],
          ),
        ),
      ),
    );
  }

  Widget _useRow(BadgeTone tone, IconData icon, String label, String cost) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Row(
        children: [
          IconBadge(icon: icon, tone: tone, size: 36),
          const SizedBox(width: AppSpacing.md),
          Expanded(child: Text(label, style: AppTypography.body)),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            decoration: BoxDecoration(
              color: AppColors.deltGlow,
              borderRadius: BorderRadius.circular(AppRadius.full),
            ),
            child: Text(
              cost,
              style: AppTypography.label.copyWith(
                color: AppColors.deltDim,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
