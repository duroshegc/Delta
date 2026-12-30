import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../profile/profile_models.dart';
import '../../profile/profile_provider.dart';
import '../../wallet/wallet_provider.dart';
import '../discovery_provider.dart';

Future<void> openExtras(BuildContext context) async {
  final next = await showModalBottomSheet<String>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    builder: (_) => const ExtrasSheet(),
  );
  if (next != null && context.mounted) context.push(next);
}

/// Asks before a Super Like, because it costs delts.
Future<bool> confirmSuperLike(BuildContext context, WidgetRef ref, String name) async {
  final wallet = ref.read(walletProvider.notifier);
  if (ref.read(walletProvider).balance == null) await wallet.load();
  if (!context.mounted) return false;
  final balance = ref.read(walletProvider).balance?.balance;
  final short = balance != null && balance < superLikeCost;
  final yes = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text('Super Like $name?'),
      content: Text(
        'It costs $superLikeCost delts and one of your likes for today.'
        '${balance == null ? '' : ' You have $balance delts.'}',
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
        FilledButton(
          onPressed: () => Navigator.pop(context, true),
          child: Text(short ? 'Top up delts' : 'Send for $superLikeCost delts'),
        ),
      ],
    ),
  );
  if (yes != true) return false;
  if (!short) return true;
  if (context.mounted) context.push('/wallet/packages');
  return false;
}

/// What delts can do in Discover.
class ExtrasSheet extends ConsumerStatefulWidget {
  const ExtrasSheet({super.key});

  @override
  ConsumerState<ExtrasSheet> createState() => _ExtrasSheetState();
}

class _ExtrasSheetState extends ConsumerState<ExtrasSheet> {
  Perk? _busy;
  String? _error;

  /// Kept until it works, so that trying again after a lost answer is not
  /// charged twice.
  final _requests = <Perk, String>{};

  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (mounted) ref.read(walletProvider.notifier).load();
    });
  }

  Future<void> _buy(Perk perk, int cost) async {
    if (_busy != null) return;
    setState(() {
      _busy = perk;
      _error = null;
    });
    final request = _requests[perk] ??= '${perk.name}-${DateTime.now().microsecondsSinceEpoch}';
    try {
      await ref.read(discoveryProvider.notifier).buy(perk, request, cost: cost);
      _requests.remove(perk);
      if (!mounted) return;
      ref.read(walletProvider.notifier).load();
      if (perk == Perk.likes || perk == Perk.undo) return Navigator.pop(context);
      await ref.read(profileProvider.notifier).load();
      if (mounted && perk == Perk.reveal) _show(const DeckFilter(likedYou: true));
    } catch (err) {
      if (mounted) setState(() => _error = getApiErrorMessage(err, 'That did not work. Try again.'));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  void _show(DeckFilter filter) {
    ref.read(discoveryProvider.notifier).show(filter);
    Navigator.pop(context);
  }

  @override
  Widget build(BuildContext context) {
    final profile = ref.watch(profileProvider).profile;
    final balance = ref.watch(walletProvider).balance?.balance;
    final filter = ref.watch(discoveryProvider.select((s) => s.filter));
    final filtering = _until(profile?.filtersUntil);
    final revealed = _until(profile?.revealUntil);
    final boosted = _until(profile?.boostUntil);
    // The server sells these two only to verified members.
    final hasPlan = profile?.hasPlan ?? false;
    final verifyFirst =
        profile == null || profile.verified ? null : const Text('Once verified');

    return SafeArea(
      top: false,
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(AppSpacing.xl, 0, AppSpacing.xl, AppSpacing.xl),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('Extras', style: AppTypography.h1),
            Text(
              '${balance == null ? '' : 'You have $balance delts. '}Extras never renew by themselves.',
              style: AppTypography.body,
            ),
            const SizedBox(height: AppSpacing.md),
            if (!hasPlan)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.workspace_premium_rounded),
                title: Text('Delta Plus and Pro', style: AppTypography.h3),
                subtitle: const Text('Undo, Likes You, filters and more likes, every day'),
                trailing: OutlinedButton(
                  onPressed: () => Navigator.pop(context, '/wallet/plans'),
                  child: const Text('See plans'),
                ),
              ),
            if (_error case final error?)
              Text(error, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            _tile(
              Icons.favorite_rounded,
              '10 more likes',
              'For today',
              Perk.likes,
              balance,
              open: verifyFirst,
            ),
            _tile(Icons.undo_rounded, 'Undo', 'Bring back the last person you passed on', Perk.undo, balance,
                free: hasPlan),
            _tile(
              Icons.visibility_rounded,
              'See who liked you',
              hasPlan ? 'Part of your plan' : revealed ?? 'For 24 hours',
              Perk.reveal,
              balance,
              open: revealed == null && !hasPlan
                  ? null
                  : TextButton(
                      onPressed: () => _show(DeckFilter(likedYou: !filter.likedYou)),
                      child: Text(filter.likedYou ? 'Show everyone' : 'Show them'),
                    ),
            ),
            _tile(
              Icons.rocket_launch_rounded,
              'Profile boost',
              boosted ??
                  (profile?.freeBoost ?? false
                      ? 'Your free one of this week, for 30 minutes'
                      : 'Be seen by more people for 30 minutes'),
              Perk.boost,
              balance,
              open: boosted == null ? verifyFirst : const Text('On'),
              free: profile?.freeBoost ?? false,
            ),
            _tile(
              Icons.tune_rounded,
              'Advanced filters',
              hasPlan ? 'Part of your plan' : filtering ?? 'Verified people and what they look for, for 7 days',
              Perk.filters,
              balance,
              open: filtering == null && !hasPlan ? null : const Text('On'),
            ),
            if (filtering != null || hasPlan) ...[
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Verified people only'),
                value: filter.verifiedOnly,
                onChanged: (on) => ref
                    .read(discoveryProvider.notifier)
                    .show(DeckFilter(verifiedOnly: on, intent: filter.intent)),
              ),
              Wrap(
                spacing: AppSpacing.sm,
                children: [
                  for (final MapEntry(:key, :value) in intentLabels.entries)
                    ChoiceChip(
                      label: Text(value),
                      selected: filter.intent == key,
                      onSelected: (on) => ref.read(discoveryProvider.notifier).show(
                            DeckFilter(verifiedOnly: filter.verifiedOnly, intent: on ? key : null),
                          ),
                    ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }

  /// "Until 9:41 PM", or null when it is not running.
  static String? _until(DateTime? time) {
    if (time == null || !time.isAfter(DateTime.now())) return null;
    final soon = time.difference(DateTime.now()) < const Duration(hours: 12);
    return 'Until ${(soon ? DateFormat.jm() : DateFormat.MMMd().add_jm()).format(time)}';
  }

  Widget _tile(
    IconData icon,
    String title,
    String subtitle,
    Perk perk,
    int? balance, {
    Widget? open,
    bool free = false,
  }) {
    final cost = free ? 0 : perk.cost;
    final short = !free && balance != null && balance < cost;
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: Icon(icon),
      title: Text(title, style: AppTypography.h3),
      subtitle: Text(subtitle),
      trailing: open ??
          FilledButton(
            onPressed: _busy != null
                ? null
                : short
                    ? () => Navigator.pop(context, '/wallet/packages')
                    : () => _buy(perk, cost),
            child: Text(_busy == perk
                ? '...'
                : short
                    ? 'Top up'
                    : free
                        ? 'Free'
                        : '$cost delts'),
          ),
    );
  }
}
