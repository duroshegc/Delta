import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/utils/formatters.dart';
import '../wallet_provider.dart';

class TokenPackagesScreen extends ConsumerStatefulWidget {
  const TokenPackagesScreen({super.key});

  @override
  ConsumerState<TokenPackagesScreen> createState() => _TokenPackagesScreenState();
}

class _TokenPackagesScreenState extends ConsumerState<TokenPackagesScreen> {
  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (ref.read(walletProvider).packages.isEmpty) {
        ref.read(walletProvider.notifier).load();
      }
    });
  }

  void _confirm(TokenPackage pkg) {
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Purchases are not available yet'),
        content: Text(
          'Soon you will be able to buy ${pkg.delts + pkg.bonusDelts} delts for '
          '${formatUsdCents(pkg.priceUsdCents)} here. You have not been charged.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK')),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final packages = ref.watch(walletProvider).packages;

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
              'Each live video call costs 10 delts. Likes and messages are free.',
              style: AppTypography.body.copyWith(color: AppColors.textSecondary),
            ),
            const SizedBox(height: AppSpacing.xl),
            ...packages.map(
              (pkg) => Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.md),
                child: InkWell(
                  onTap: () => _confirm(pkg),
                  borderRadius: BorderRadius.circular(AppRadius.lg),
                  child: Container(
                    padding: const EdgeInsets.all(AppSpacing.lg),
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      borderRadius: BorderRadius.circular(AppRadius.lg),
                      border: Border.all(
                        color: pkg.popular ? AppColors.primary : AppColors.surface3,
                        width: pkg.popular ? 2 : 1,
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
                                    TextSpan(text: '${pkg.delts} '),
                                    TextSpan(
                                      text: 'delts',
                                      style: AppTypography.h3.copyWith(
                                        color: AppColors.textSecondary,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              if (pkg.bonusDelts > 0)
                                Text(
                                  '+ ${pkg.bonusDelts} bonus',
                                  style: AppTypography.label.copyWith(color: AppColors.success),
                                ),
                            ],
                          ),
                        ),
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.end,
                          children: [
                            if (pkg.popular)
                              Container(
                                margin: const EdgeInsets.only(bottom: 4),
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                                decoration: BoxDecoration(
                                  color: AppColors.primary,
                                  borderRadius: BorderRadius.circular(AppRadius.full),
                                ),
                                child: Text(
                                  'Popular',
                                  style: AppTypography.caption.copyWith(
                                    color: AppColors.white,
                                  ),
                                ),
                              ),
                            Text(formatUsdCents(pkg.priceUsdCents), style: AppTypography.h3),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            const SizedBox(height: AppSpacing.lg),
            Center(
              child: Text(
                'Buying delts is coming soon.',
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
