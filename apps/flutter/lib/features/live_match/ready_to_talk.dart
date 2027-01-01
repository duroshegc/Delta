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

/// Until when this member is ready to talk, or null. The server decides, and
/// switches it off when they don't react to a hello.
class ReadyToTalk extends Notifier<DateTime?> {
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

final readyToTalkProvider = NotifierProvider<ReadyToTalk, DateTime?>(ReadyToTalk.new);

/// Others who are ready to talk right now. Looked at again every few seconds
/// while a screen shows it.
class PeopleHere extends AsyncNotifier<List<LivePerson>> {
  static const _every = Duration(seconds: 5);

  @override
  Future<List<LivePerson>> build() async {
    if (!ref.watch(readyToTalkProvider.select((until) => until != null))) return const [];
    Timer? timer;
    void stop() {
      timer?.cancel();
      timer = null;
    }

    void start() => timer ??= Timer.periodic(_every, (_) => _look());
    ref
      ..onCancel(stop)
      ..onResume(start)
      ..onDispose(stop);
    start();
    return await ref.read(liveMatchApiProvider).people() ?? const [];
  }

  Future<void> _look() async {
    // The server takes every look as a sign that they are there.
    final life = WidgetsBinding.instance.lifecycleState;
    if (life != null && life != AppLifecycleState.resumed) return;
    try {
      final people = await ref.read(liveMatchApiProvider).people();
      if (ref.mounted && people != null) state = AsyncData(people);
    } catch (_) {
      // Looked at again shortly.
    }
  }
}

final peopleHereProvider = AsyncNotifierProvider.autoDispose<PeopleHere, List<LivePerson>>(
  PeopleHere.new,
  retry: (_, _) => null,
);

/// Where someone says that they are ready to talk, and for how long.
class ReadyCard extends ConsumerStatefulWidget {
  const ReadyCard({super.key});

  @override
  ConsumerState<ReadyCard> createState() => _ReadyCardState();
}

class _ReadyCardState extends ConsumerState<ReadyCard> {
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
      await ref.read(readyToTalkProvider.notifier).openFor(minutes);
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
    final until = ref.watch(readyToTalkProvider);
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
            until == null ? Icons.waving_hand_outlined : Icons.waving_hand_rounded,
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
                      ? 'Ready to talk?'
                      : 'Ready until ${DateFormat.jm().format(until)}',
                  style: AppTypography.h3,
                ),
                const SizedBox(height: 2),
                Text(
                  until == null
                      ? "See who else is ready right now. They see your name, photos and age, and you see theirs."
                      : 'Others can say hello while Delta is open. If you miss one, this turns off.',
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
