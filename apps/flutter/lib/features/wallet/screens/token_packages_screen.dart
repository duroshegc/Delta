import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../store.dart';
import '../wallet_provider.dart';

class TokenPackagesScreen extends ConsumerStatefulWidget {
  const TokenPackagesScreen({super.key, this.fromLive = false});

  final bool fromLive;

  @override
  ConsumerState<TokenPackagesScreen> createState() => _TokenPackagesScreenState();
}

class _TokenPackagesScreenState extends ConsumerState<TokenPackagesScreen> {
  @override
  void initState() {
    super.initState();
    Future.microtask(_loadPrices);
  }

  Future<void> _loadPrices() async {
    if (!mounted) return;
    if (ref.read(walletProvider).packages.isEmpty) {
      await ref.read(walletProvider.notifier).load();
    }
    if (mounted) await ref.read(storeProvider.notifier).open(ref.read(walletProvider).packages);
  }

  @override
  Widget build(BuildContext context) {
    final wallet = ref.watch(walletProvider);
    final packages = wallet.packages;
    final store = ref.watch(storeProvider);
    final loading = wallet.loading || store.loading;
    final lowest = store.lowestPricePerDelt(packages);
    ref.listen(storeProvider.select((state) => state.message), (_, message) {
      if (message == null) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
    });

    return Scaffold(
      appBar: AppBar(),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Buy delts', style: AppTypography.h1),
            const SizedBox(height: AppSpacing.sm),
            Text(
              'Once your free calls of the day are used up, a call you start costs $callCost delts. Answering, every call in Power Hour, and messages are free.',
              style: AppTypography.body.copyWith(color: AppColors.textSecondary),
            ),
            if (wallet.balance case final balance?) ...[
              const SizedBox(height: AppSpacing.md),
              Text('Balance: ${balance.balance} delts', style: AppTypography.h3),
              if (widget.fromLive && balance.callsLeft > 0)
                FilledButton(
                  onPressed: () => context.pop(),
                  child: const Text('Back to my call options'),
                ),
            ],
            const SizedBox(height: AppSpacing.xl),
            ...packages.map(
              (pkg) {
                final product = store.products[pkg.storeId];
                final bestValue = lowest == pkg.storeId;
                return Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.md),
                child: InkWell(
                  onTap: product == null || store.buying != null
                      ? null
                      : () => ref.read(storeProvider.notifier).buy(product),
                  borderRadius: BorderRadius.circular(AppRadius.lg),
                  child: Container(
                    padding: const EdgeInsets.all(AppSpacing.lg),
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      borderRadius: BorderRadius.circular(AppRadius.lg),
                      border: Border.all(
                        color: bestValue ? AppColors.primary : AppColors.surface3,
                        width: bestValue ? 2 : 1,
                      ),
                    ),
                    child: Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              RichText(
                                text: TextSpan(
                                  style: AppTypography.h2,
                                  children: [
                                    TextSpan(text: '${pkg.delts + pkg.bonusDelts} '),
                                    TextSpan(
                                      text: 'delts',
                                      style: AppTypography.h3.copyWith(
                                        color: AppColors.textSecondary,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              Text(
                                '${pkg.callsIncluded} shared-interest calls',
                                style: AppTypography.caption,
                              ),
                              if (pkg.bonusDelts > 0)
                                Text(
                                  'Includes ${pkg.bonusDelts} bonus',
                                  style: AppTypography.label.copyWith(color: AppColors.success),
                                ),
                            ],
                          ),
                        ),
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.end,
                          children: [
                            if (bestValue)
                              Container(
                                margin: const EdgeInsets.only(bottom: 4),
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                                decoration: BoxDecoration(
                                  color: AppColors.primary,
                                  borderRadius: BorderRadius.circular(AppRadius.full),
                                ),
                                child: Text(
                                  'Lowest per delt',
                                  style: AppTypography.caption.copyWith(
                                    color: AppColors.white,
                                  ),
                                ),
                              ),
                            if (store.buying == pkg.storeId)
                              SizedBox.square(
                                dimension: 24,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2.5,
                                  color: AppColors.primary,
                                ),
                              )
                            else
                              Text(
                                // The store knows the price in the local currency.
                                product?.price ?? (loading ? '…' : 'Unavailable'),
                                style: AppTypography.h3.copyWith(
                                  color: product == null ? AppColors.textSecondary : null,
                                ),
                              ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              );
              },
            ),
            if (!loading && store.buying == null &&
                (packages.isEmpty || packages.any((p) => !store.products.containsKey(p.storeId))))
              Center(child: TextButton(onPressed: _loadPrices, child: const Text('Retry prices'))),
            const SizedBox(height: AppSpacing.lg),
            Center(
              child: Text(
                store.products.isNotEmpty
                    ? 'You pay through your phone\'s app store.'
                    : loading
                        ? 'Loading prices…'
                        : 'Buying delts is not available on this phone right now.',
                textAlign: TextAlign.center,
                style: AppTypography.caption,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
