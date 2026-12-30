import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/utils/formatters.dart';
import '../wallet_provider.dart';

class TransactionHistoryScreen extends ConsumerStatefulWidget {
  const TransactionHistoryScreen({super.key});

  @override
  ConsumerState<TransactionHistoryScreen> createState() => _TransactionHistoryScreenState();
}

class _TransactionHistoryScreenState extends ConsumerState<TransactionHistoryScreen> {
  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (ref.read(walletProvider).transactions.isEmpty) {
        ref.read(walletProvider.notifier).load();
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(walletProvider);
    final txs = state.transactions;

    return Scaffold(
      appBar: AppBar(title: const Text('History')),
      body: state.loading && txs.isEmpty
          ? Center(child: CircularProgressIndicator(color: AppColors.primary))
          : txs.isEmpty
              ? Center(
                  child: Text(
                    'No transactions yet',
                    style: AppTypography.h3.copyWith(color: AppColors.textSecondary),
                  ),
                )
              : ListView.separated(
                  padding: const EdgeInsets.symmetric(vertical: AppSpacing.md),
                  itemCount: txs.length,
                  separatorBuilder: (_, _) => const Divider(indent: AppSpacing.xl),
                  itemBuilder: (context, index) {
                    final tx = txs[index];
                    final positive = tx.delts > 0;
                    return Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: AppSpacing.xl,
                        vertical: AppSpacing.md,
                      ),
                      child: Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(tx.title, style: AppTypography.h3),
                                Text(
                                  formatRelative(tx.occurredAt),
                                  style: AppTypography.caption,
                                ),
                              ],
                            ),
                          ),
                          Text(
                            '${positive ? '+' : ''}${tx.delts}',
                            style: AppTypography.h2.copyWith(
                              color: positive ? AppColors.success : AppColors.textPrimary,
                            ),
                          ),
                        ],
                      ),
                    );
                  },
                ),
    );
  }
}
