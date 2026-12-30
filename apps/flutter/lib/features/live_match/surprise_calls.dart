import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/api_errors.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';
import '../../shared/widgets/select_chip.dart';
import '../auth/auth_provider.dart';
import 'call_permissions.dart';
import 'live_match_api.dart';

/// Until when this member is open to surprise calls, or null. The server
/// decides, and switches it off when a call goes unanswered.
class SurpriseCalls extends Notifier<DateTime?> {
  Timer? _end;

  /// Goes up with every change made here, so that an answer the server gave
  /// before the change is not mistaken for news.
  int changes = 0;

  @override
  DateTime? build() {
    ref.watch(authProvider.select((auth) => auth.user?.id));
    ref.onDispose(() => _end?.cancel());
    return null;
  }

  Future<void> openFor(int minutes) async {
    changes++;
    final until = await ref.read(liveMatchApiProvider).setAvailability(minutes);
    if (!ref.mounted) return;
    changes++;
    _set(until);
  }

  void sync(DateTime? until, {required int since}) {
    if (since == changes) _set(until);
  }

  void _set(DateTime? until) {
    _end?.cancel();
    final left = until?.difference(DateTime.now());
    if (left == null || left <= Duration.zero) {
      state = null;
      return;
    }
    state = until;
    _end = Timer(left, () => state = null);
  }
}

final surpriseCallsProvider = NotifierProvider<SurpriseCalls, DateTime?>(SurpriseCalls.new);

/// Where someone says that they can be rung, and for how long.
class SurpriseCallsCard extends ConsumerStatefulWidget {
  const SurpriseCallsCard({super.key});

  @override
  ConsumerState<SurpriseCallsCard> createState() => _SurpriseCallsCardState();
}

class _SurpriseCallsCardState extends ConsumerState<SurpriseCallsCard> {
  static const _periods = {30: '30 minutes', 60: '1 hour', 120: '2 hours'};
  bool _saving = false;

  Future<void> _openFor(int minutes) async {
    if (_saving) return;
    HapticFeedback.selectionClick();
    setState(() => _saving = true);
    try {
      // Now, so that the prompts don't cover the call.
      if (minutes > 0) await askForCallPermissions();
      if (!mounted) return;
      await ref.read(surpriseCallsProvider.notifier).openFor(minutes);
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not save that. Try again.'))),
      );
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final until = ref.watch(surpriseCallsProvider);
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: Border.all(color: until == null ? AppColors.surface3 : AppColors.liveDim),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            until == null ? Icons.notifications_none_rounded : Icons.notifications_active_rounded,
            color: AppColors.liveDim,
            size: 28,
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  until == null
                      ? 'Open to surprise calls?'
                      : 'Open to calls until ${DateFormat.jm().format(until)}',
                  style: AppTypography.h3,
                ),
                const SizedBox(height: 2),
                Text(
                  until == null
                      ? 'Let someone who wants to meet ring you. Only while Delta is open, and free to answer.'
                      : 'We only ring while Delta is open. If you miss a call, this turns off.',
                  style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                ),
                const SizedBox(height: AppSpacing.md),
                if (until == null)
                  Wrap(
                    spacing: AppSpacing.sm,
                    runSpacing: AppSpacing.sm,
                    children: [
                      for (final MapEntry(key: minutes, value: label) in _periods.entries)
                        SelectChip(label: label, selected: false, onTap: () => _openFor(minutes)),
                    ],
                  )
                else
                  OutlinedButton(
                    onPressed: _saving ? null : () => _openFor(0),
                    child: const Text('Stop'),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
