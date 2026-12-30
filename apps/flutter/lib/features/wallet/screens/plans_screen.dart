import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../core/site_pages.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../profile/profile_provider.dart';
import '../plan_price.dart';
import '../store.dart';
import '../wallet_provider.dart';

/// Delta Plus and Pro: what is in them, what they cost, and the running one.
class PlansScreen extends ConsumerStatefulWidget {
  const PlansScreen({super.key});

  @override
  ConsumerState<PlansScreen> createState() => _PlansScreenState();
}

class _PlansScreenState extends ConsumerState<PlansScreen> {
  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
  }

  Future<void> _load() async {
    if (!mounted) return;
    ref.read(walletProvider.notifier).load().ignore();
    try {
      final plans = await ref.read(plansProvider.future);
      if (mounted) await ref.read(storeProvider.notifier).openPlans(plans);
    } catch (_) {
      // Shown below, with a way to try again
    }
  }

  @override
  Widget build(BuildContext context) {
    final offered = ref.watch(plansProvider);
    final plans = offered.value ?? const <Plan>[];
    final store = ref.watch(storeProvider);
    final mine = ref.watch(walletProvider).balance?.plan;
    final profile = ref.watch(profileProvider).profile;
    final iPhone = Theme.of(context).platform == TargetPlatform.iOS;
    final here = mine == null || mine.platform == (iPhone ? 'ios' : 'android');
    final loading = offered.isLoading || store.loading;
    ref.listen(storeProvider.select((state) => state.message), (_, message) {
      if (message == null) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
    });

    return Scaffold(
      appBar: AppBar(),
      body: ListView(
        padding: const EdgeInsets.all(AppSpacing.xl),
        children: [
          Text('Delta Plus and Pro', style: AppTypography.h1),
          const SizedBox(height: AppSpacing.sm),
          Text(
            'More of Delta, every month. Messages, Power Hour and your free surprise calls stay free for everyone.',
            style: AppTypography.body.copyWith(color: AppColors.textSecondary),
          ),
          if (mine != null) ...[
            const SizedBox(height: AppSpacing.lg),
            _Running(plan: mine, here: here),
          ],
          if (profile != null && !profile.verified) ...[
            const SizedBox(height: AppSpacing.lg),
            Text(
              'More likes and Boost start once you are verified. The rest works at once.',
              style: AppTypography.body,
            ),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(
                onPressed: () => context.push('/profile/verify'),
                child: const Text('Verify my profile'),
              ),
            ),
          ],
          for (final (index, plan) in plans.indexed) ...[
            const SizedBox(height: AppSpacing.lg),
            _PlanCard(
              plan: plan,
              price: store.plans[plan.storeId],
              loading: loading,
              buying: store.buying == plan.storeId,
              running: mine?.tier == plan.tier,
              onChoose: store.buying != null || !here
                  ? null
                  : (price) => ref.read(storeProvider.notifier).subscribe(
                        price,
                        better: index > plans.indexWhere((other) => other.tier == mine?.tier),
                      ),
            ),
          ],
          const SizedBox(height: AppSpacing.lg),
          if (!loading && plans.any((plan) => !store.plans.containsKey(plan.storeId)) ||
              offered.hasError) ...[
            Text(
              'Plans are not available on this phone right now.',
              textAlign: TextAlign.center,
              style: AppTypography.caption,
            ),
            TextButton(
              onPressed: () {
                ref.invalidate(plansProvider);
                _load();
              },
              child: const Text('Try again'),
            ),
          ],
          TextButton(
            onPressed:
                store.buying != null ? null : () => ref.read(storeProvider.notifier).restore(),
            child: const Text('Restore my plan'),
          ),
          Text(
            'A plan renews every month at the full price until you cancel. You pay through '
            '${iPhone ? 'your Apple account' : 'Google Play'} and can cancel there at any time, at least '
            '24 hours before it renews. It then runs until the end of the month you paid for.',
            textAlign: TextAlign.center,
            style: AppTypography.caption,
          ),
          Wrap(
            alignment: WrapAlignment.center,
            children: [
              TextButton(
                onPressed: () => openSitePage(context, 'Terms of service', 'terms'),
                child: const Text('Terms'),
              ),
              TextButton(
                onPressed: () => openSitePage(context, 'Privacy policy', 'privacy'),
                child: const Text('Privacy'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// The plan someone has, and where to cancel it.
class _Running extends StatelessWidget {
  const _Running({required this.plan, required this.here});

  final MemberPlan plan;
  final bool here;

  Future<void> _manage(BuildContext context) async {
    final page = plan.platform == 'ios'
        ? 'https://apps.apple.com/account/subscriptions'
        : 'https://play.google.com/store/account/subscriptions?package=app.crosswirex.delta';
    var opened = false;
    try {
      opened = await launchUrl(Uri.parse(page), mode: LaunchMode.externalApplication);
    } catch (_) {
      // Shown below
    }
    if (!opened && context.mounted) await showInfo(context, 'Change or cancel', page);
  }

  @override
  Widget build(BuildContext context) {
    final day = DateFormat.yMMMd().format(plan.expiresAt);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('You have ${plan.name}', style: AppTypography.h3),
        Text(plan.renews ? 'It renews on $day.' : 'It ends on $day and will not renew.'),
        if (!here)
          Text(
            'You bought it on ${plan.platform == 'ios' ? 'an iPhone' : 'an Android phone'}, so change it there.',
          ),
        TextButton(onPressed: () => _manage(context), child: const Text('Change or cancel')),
      ],
    );
  }
}

class _PlanCard extends StatelessWidget {
  const _PlanCard({
    required this.plan,
    required this.price,
    required this.loading,
    required this.buying,
    required this.running,
    required this.onChoose,
  });

  final Plan plan;
  final PlanPrice? price;
  final bool loading;
  final bool buying;
  final bool running;
  final void Function(PlanPrice price)? onChoose;

  @override
  Widget build(BuildContext context) {
    final price = this.price;
    final pro = plan.tier == 'pro';
    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: Border.all(
          color: pro ? AppColors.primary : AppColors.surface3,
          width: pro ? 2 : 1,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(plan.name, style: AppTypography.h2),
          Text(
            price == null ? (loading ? '…' : 'Unavailable') : '${price.monthly} a month',
            style: AppTypography.h3,
          ),
          if (!running && price?.firstMonth != null)
            Text(
              'First month ${price!.firstMonth}, then ${price.monthly} a month until you cancel',
              style: AppTypography.bodyMedium.copyWith(color: AppColors.success),
            )
          else if (!running && (price?.cheaperStart ?? false))
            Text(
              'Your first month costs less. Apple shows the price before you pay.',
              style: AppTypography.bodyMedium.copyWith(color: AppColors.success),
            ),
          const SizedBox(height: AppSpacing.md),
          for (final line in [
            '${plan.likesTimes} times the likes, every day',
            'See everyone who liked you',
            'Undo as often as you like',
            'Advanced filters',
            if (plan.monthlyDelts > 0) '${plan.monthlyDelts} delts every month',
            if (plan.weeklyBoost) 'A free Boost every week',
            if (plan.travel) 'Travel Mode, in any city',
          ])
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.sm),
              child: Row(
                children: [
                  Icon(Icons.check_rounded, size: 20, color: AppColors.success),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(child: Text(line, style: AppTypography.body)),
                ],
              ),
            ),
          const SizedBox(height: AppSpacing.sm),
          PrimaryButton(
            title: running ? 'Your plan' : 'Get ${plan.name}',
            loading: buying,
            onPressed:
                running || price == null || onChoose == null ? null : () => onChoose!(price),
          ),
        ],
      ),
    );
  }
}
