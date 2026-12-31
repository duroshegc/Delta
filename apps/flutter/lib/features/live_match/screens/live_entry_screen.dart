import 'package:flutter/foundation.dart' show listEquals;
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../shared/languages.dart';
import '../../profile/shared_interests.dart';
import '../../../core/location.dart';
import '../../../core/theme/app_colors.dart';
import '../../profile/profile_models.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/interest_picker.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../../../shared/widgets/select_chip.dart';
import '../../profile/widgets/interest_editor.dart';
import '../../profile/profile_provider.dart';
import '../../wallet/wallet_provider.dart';
import '../call_allowance.dart';
import '../call_permissions.dart';
import '../live_match_api.dart';
import '../ongoing_call.dart';
import '../surprise_calls.dart';

class LiveEntryScreen extends ConsumerStatefulWidget {
  const LiveEntryScreen({super.key});

  @override
  ConsumerState<LiveEntryScreen> createState() => _LiveEntryScreenState();
}

class _LiveEntryScreenState extends ConsumerState<LiveEntryScreen> {
  /// Null until the user changes it: start from the interests on their profile.
  List<String>? _picked;
  bool _random = true;
  bool _starting = false;
  bool _worldwide = false;
  bool _locating = false;
  late final AppLifecycleListener _lifecycle;

  Future<void> _updateLocation() async {
    if (_locating) return;
    setState(() => _locating = true);
    try {
      await ref.read(profileProvider.notifier).shareLocation(requireCountry: true);
      if (!mounted) return;
      if (ref.read(profileProvider).profile?.country == null) {
        throw const LocationException(LocationProblem.unavailable);
      }
      setState(() => _worldwide = false);
    } catch (error) {
      if (!mounted) return;
      final message = error is LocationException && error.problem == LocationProblem.blocked
          ? 'Allow location access in Settings to use live matching.'
          : 'Could not identify your country. Across borders only needs your position.';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (ref.read(profileProvider).profile == null) ref.read(profileProvider.notifier).load();
      ref.read(walletProvider.notifier).load();
    });
    // A phone that slept through the start of Power Hour catches up.
    _lifecycle = AppLifecycleListener(onResume: () => ref.invalidate(callAllowanceProvider));
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  Future<void> _search(LiveSearch search) async {
    if (_starting || busyWithCall(context, ref)) return;
    setState(() => _starting = true);
    await askForCallPermissions();
    if (!mounted) return;
    setState(() => _starting = false);
    await context.push('/live/searching', extra: search);
    if (mounted) ref.invalidate(callAllowanceProvider);
  }

  @override
  Widget build(BuildContext context) {
    final profile = ref.watch(profileProvider).profile;
    final country = profile?.country;
    final worldwide = country == null || _worldwide;
    final intent = intentLabels[profile?.intent];
    final wallet = ref.watch(walletProvider).balance;
    final balance = wallet?.balance;
    ref.listen(profileProvider.select((s) => s.profile?.interests), (before, after) {
      if (!listEquals(before, after) && _picked != null) setState(() => _picked = null);
    });
    final topics = profile?.interests ?? const <String>[];
    final picked = topics.where((topic) => _picked?.contains(topic) ?? true).toList();
    final hidden = profile == null || !profile.visible || intent == null;
    final allowance = ref.watch(callAllowanceProvider).value;
    final hour = allowance?.powerHour;
    final randomCost = allowance?.cost(random: true) ?? 0;
    final interestCost = allowance?.cost(random: false) ?? interestCallCost;
    final cost = _random ? randomCost : interestCost;
    final short = cost > 0 && balance != null && balance < cost;
    final (label, onPressed) = hidden
        ? ('Finish my profile first', () => context.go('/profile'))
        : short
            ? ('Top up delts', () => context.push('/live/packages'))
            : _random
                ? (
                    cost == 0 ? 'Meet someone' : 'Meet someone, $cost delts',
                    () => _search(LiveSearch.random(worldwide: worldwide, agreedCost: cost)),
                  )
                : (
                    'Find a match',
                    () => _search(
                          LiveSearch.interests(picked, worldwide: worldwide, agreedCost: cost),
                        ),
                  );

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
                    if (hour != null) ...[
                      _PowerHourBanner(hour),
                      const SizedBox(height: AppSpacing.lg),
                    ],
                    _ModeCard(
                      icon: Icons.shuffle_rounded,
                      title: 'Surprise me',
                      price: _price(randomCost),
                      message: 'Meet an adult anywhere in the world. No filters or location needed.'
                          '${_callsLeft(allowance)}',
                      selected: _random,
                      onTap: () => setState(() => _random = true),
                    ),
                    const SizedBox(height: AppSpacing.md),
                    _ModeCard(
                      icon: Icons.interests_rounded,
                      title: 'Shared interests',
                      price: _price(interestCost),
                      message: interestCost == 0
                          ? 'Filter by age, gender, distance and shared interests. No delts needed right now.'
                          : balance != null && balance < interestCost
                              ? 'You need ${interestCost - balance} more delts. You get up to 10 free each week.'
                              : 'Filter by age, gender, distance and shared interests. Refunded if the call never starts.'
                                  '${balance == null ? '' : ' You have $balance delts (${wallet!.callsLeft} ${wallet.callsLeft == 1 ? 'call' : 'calls'}).'}',
                      selected: !_random,
                      onTap: () => setState(() => _random = false),
                    ),
                    if (!hidden) ...[
                      const SizedBox(height: AppSpacing.lg),
                      const SurpriseCallsCard(),
                    ],
                    if (profile != null)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        leading: const Icon(Icons.translate_rounded),
                        title: Text(profile.languages.isEmpty
                            ? 'Which languages do you speak?'
                            : 'You speak ${joinNaturally([for (final code in profile.languages) languageName(code)])}'),
                        subtitle: Text(profile.languages.isEmpty
                            ? 'Add them to meet people you can talk to.'
                            : 'We look for someone you can talk to first.'),
                        trailing: const Icon(Icons.edit_outlined),
                        onTap: () => editProfileLanguages(context, profile.languages),
                      ),
                    const SizedBox(height: AppSpacing.xl),
                    if (!_random) ...[
                    Text('Where to meet', style: AppTypography.h2),
                    const SizedBox(height: AppSpacing.sm),
                    Wrap(spacing: AppSpacing.sm, runSpacing: AppSpacing.sm, children: [
                      if (country != null)
                        SelectChip(
                          label: 'My country ($country)',
                          icon: Icons.place_outlined,
                          selected: !worldwide,
                          onTap: () => setState(() => _worldwide = false),
                        ),
                      SelectChip(
                        label: 'Across borders',
                        icon: Icons.public,
                        selected: worldwide,
                        onTap: () => setState(() => _worldwide = true),
                      ),
                    ]),
                    const SizedBox(height: AppSpacing.sm),
                    Text(
                      'Each search updates your approximate profile location from this device. '
                      "${worldwide ? 'Country borders are ignored.' : 'Matches stay in your current country.'} "
                      'Both distance limits apply.',
                      style: AppTypography.caption,
                    ),
                    TextButton.icon(
                      icon: const Icon(Icons.my_location, size: 18),
                      onPressed: _locating || profile == null ? null : _updateLocation,
                      label: Text(_locating ? 'Updating location...' : 'Update profile location'),
                    ),
                    if (intent != null && profile != null)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: const Text('Looking for'),
                        subtitle: Text([
                          intent,
                          for (final gender in profile.interestedIn) genderPluralLabels[gender] ?? gender,
                          'Ages ${profile.ageMin} to ${profile.ageMax}',
                          'Within ${profile.distanceKm} km',
                        ].join(' · ')),
                        trailing: const Icon(Icons.edit_outlined),
                        onTap: () => context.push('/profile/edit'),
                      ),
                    const SizedBox(height: AppSpacing.md),
                      Text('From your profile', style: AppTypography.h2),
                      const SizedBox(height: AppSpacing.sm),
                      const Text('Choose which interests to use for this call.'),
                      const SizedBox(height: AppSpacing.md),
                      Wrap(spacing: AppSpacing.sm, runSpacing: AppSpacing.sm, children: [
                        for (final topic in topics)
                          SelectChip(label: topic, icon: interestIcon(topic),
                            selected: picked.contains(topic),
                            onTap: () => setState(() {
                              _picked = picked.contains(topic)
                                  ? picked.where((item) => item != topic).toList()
                                  : [...picked, topic];
                            })),
                      ]),
                      TextButton(
                        onPressed: profile == null ? null : () => editProfileInterests(context, topics),
                        child: const Text('Edit profile interests'),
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
            if (short && !hidden && !_random && randomCost == 0)
              TextButton(
                onPressed: () => setState(() => _random = true),
                child: const Text('Switch to free surprise calls'),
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
                disabled: _locating || (!hidden && !_random && !short && picked.isEmpty),
                onPressed: onPressed,
              ),
            ),
          ],
        ),
      ),
    );
  }

  static String _price(int cost) => cost == 0 ? 'Free' : '$cost delts';

  static String _callsLeft(CallAllowance? allowance) {
    if (allowance == null || allowance.free) return '';
    final CallAllowance(:left, :limit, :resetsAt) = allowance;
    return left > 0
        ? ' $left of $limit free calls left today.'
        : ' You used your $limit free calls. More at ${DateFormat.jm().format(resetsAt)}.';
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

class _PowerHourBanner extends StatelessWidget {
  const _PowerHourBanner(this.hour);

  final PowerHour hour;

  @override
  Widget build(BuildContext context) {
    final active = hour.active;
    final ink = active ? AppColors.ink : null;
    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        gradient: active ? const LinearGradient(colors: AppGradients.delt) : null,
        color: active ? null : AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: active ? null : Border.all(color: AppColors.surface3),
      ),
      child: Row(
        children: [
          Icon(Icons.bolt_rounded, color: ink ?? AppColors.deltDim, size: 30),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  active ? 'Power Hour is on' : 'Power Hour is ${hour.day} at ${hour.from}',
                  style: AppTypography.h3.copyWith(color: ink),
                ),
                Text(
                  active
                      ? 'Every call is free until ${hour.until}. No delts needed.'
                      : 'Every call is free until ${hour.until}, filters included.',
                  style: AppTypography.body.copyWith(color: ink ?? AppColors.textSecondary),
                ),
              ],
            ),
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
