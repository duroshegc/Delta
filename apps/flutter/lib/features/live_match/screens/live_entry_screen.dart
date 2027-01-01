import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/languages.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../../../shared/widgets/select_chip.dart';
import '../../profile/profile_provider.dart';
import '../../profile/shared_interests.dart';
import '../../profile/widgets/interest_editor.dart';
import '../../wallet/wallet_provider.dart';
import '../call_allowance.dart';
import '../call_permissions.dart';
import '../call_plans.dart';
import '../live_match_api.dart';
import '../ongoing_call.dart';
import '../ready_to_talk.dart';
import '../widgets/person_card.dart';

/// Who is ready to talk right now. A call starts only when both say hello.
class LiveEntryScreen extends ConsumerStatefulWidget {
  const LiveEntryScreen({super.key});

  @override
  ConsumerState<LiveEntryScreen> createState() => _LiveEntryScreenState();
}

class _LiveEntryScreenState extends ConsumerState<LiveEntryScreen> {
  bool _onlyShared = false;
  bool _busy = false;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (!mounted) return;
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

  Future<void> _sayHello(LivePerson person, int cost) async {
    if (_busy || busyWithCall(context, ref)) return;
    HapticFeedback.mediumImpact();
    setState(() => _busy = true);
    await askForCallPermissions();
    if (!mounted) return;
    setState(() => _busy = false);
    await context.push('/live/hello', extra: (person: person, cost: cost));
    if (!mounted) return;
    ref
      ..invalidate(callAllowanceProvider)
      ..invalidate(peopleHereProvider);
  }

  Future<void> _openProfile(LivePerson person) async {
    if (_busy) return;
    setState(() => _busy = true);
    await openPersonProfile(context, ref, person);
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final profile = ref.watch(profileProvider).profile;
    final balance = ref.watch(walletProvider).balance?.balance;
    final allowance = ref.watch(callAllowanceProvider).value;
    final hour = allowance?.powerHour;
    final cost = allowance?.cost ?? 0;
    final short = cost > 0 && balance != null && balance < cost;
    final unfinished = profile != null && !profile.visible;
    final ready = ref.watch(readyToTalkProvider) != null;
    final here = ref.watch(peopleHereProvider);
    final people = [
      for (final person in here.value ?? const <LivePerson>[])
        if (sharedInterests(ref, person.interests) case final shared
            when !_onlyShared || shared.isNotEmpty)
          (person, shared),
    ];

    return Scaffold(
      extendBodyBehindAppBar: true,
      appBar: AppBar(
        titleSpacing: AppSpacing.xl,
        title: Text('Talk now', style: AppTypography.h1),
      ),
      body: ScreenBackdrop(
        tone: BackdropTone.live,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(AppSpacing.xl, 0, AppSpacing.xl, AppSpacing.xxl),
          children: [
            Text(
              'See who is ready to talk right now and choose who you say hello to. '
              'A video call starts only when you have both said hello.',
              style: AppTypography.body.copyWith(color: AppColors.textSecondary),
            ),
            const SizedBox(height: AppSpacing.lg),
            if (hour != null) ...[
              _PowerHourBanner(hour),
              const SizedBox(height: AppSpacing.lg),
            ],
            if (unfinished)
              PrimaryButton(
                title: 'Finish my profile first',
                tone: ButtonTone.live,
                onPressed: () => context.go('/profile'),
              )
            else
              const ReadyCard(),
            if (!unfinished) ...[
              const SizedBox(height: AppSpacing.md),
              const CallsForLaterCard(),
            ],
            if (ready && !unfinished) ...[
              const SizedBox(height: AppSpacing.xl),
              Row(
                children: [
                  Expanded(child: Text('Ready now', style: AppTypography.h2)),
                  for (final (label, only) in const [('Everyone', false), ('Shared interests', true)])
                    Padding(
                      padding: const EdgeInsets.only(left: AppSpacing.sm),
                      child: SelectChip(
                        label: label,
                        selected: _onlyShared == only,
                        onTap: () => setState(() => _onlyShared = only),
                      ),
                    ),
                ],
              ),
              const SizedBox(height: AppSpacing.sm),
              Text(_price(allowance, balance), style: AppTypography.caption),
              const SizedBox(height: AppSpacing.md),
              if (people.isEmpty)
                _Empty(
                  loading: here.isLoading && !here.hasValue,
                  onlyShared: _onlyShared && (here.value?.isNotEmpty ?? false),
                )
              else
                for (final (person, shared) in people)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.md),
                    child: PersonCard(
                      person: person,
                      shared: shared,
                      action: short
                          ? 'Top up delts'
                          : cost == 0
                              ? 'Say hello'
                              : 'Say hello, $cost delts',
                      onOpen: () => _openProfile(person),
                      onAction: _busy
                          ? null
                          : short
                              ? () => context.push('/live/packages')
                              : () => _sayHello(person, cost),
                    ),
                  ),
            ],
            const SizedBox(height: AppSpacing.lg),
            if (profile != null)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.translate_rounded),
                title: Text(profile.languages.isEmpty
                    ? 'Which languages do you speak?'
                    : 'You speak ${joinNaturally([for (final code in profile.languages) languageName(code)])}'),
                subtitle: const Text('You see people you can talk to.'),
                trailing: const Icon(Icons.edit_outlined),
                onTap: () => editProfileLanguages(context, profile.languages),
              ),
            const SizedBox(height: AppSpacing.lg),
            Text('Good to know', style: AppTypography.h2),
            const SizedBox(height: AppSpacing.md),
            _tip(Icons.favorite_outline_rounded, 'If you both add each other after the call, you can keep talking.'),
            _tip(Icons.videocam_off_outlined, 'You can turn your camera or microphone off, and hang up at any time.'),
            _tip(Icons.flag_outlined, 'You can report or block someone during a call and after it.'),
          ],
        ),
      ),
    );
  }

  static String _price(CallAllowance? allowance, int? balance) {
    if (allowance == null) return 'Answering a hello is always free.';
    if (allowance.free) return 'Every call is free right now.';
    final CallAllowance(:left, :limit, :price, :resetsAt) = allowance;
    return left > 0
        ? '$left of $limit free calls left today. Answering a hello is always free.'
        : 'You used your $limit free calls. More at ${DateFormat.jm().format(resetsAt)}. Until then a call you '
            'start costs $price delts, refunded if it never begins.'
            '${balance == null ? '' : ' You have $balance delts.'}';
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

class _Empty extends StatelessWidget {
  const _Empty({required this.loading, required this.onlyShared});

  final bool loading;
  final bool onlyShared;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(AppSpacing.xl),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: Border.all(color: AppColors.surface3),
      ),
      child: Column(
        children: [
          Text(
            loading
                ? 'Looking for people…'
                : onlyShared
                    ? 'Nobody here shares your interests'
                    : 'Nobody is ready right now',
            textAlign: TextAlign.center,
            style: AppTypography.h3,
          ),
          const SizedBox(height: 4),
          Text(
            onlyShared
                ? 'Choose Everyone to see who else is ready.'
                : 'Keep Delta open. People show up here as soon as they are ready, and they can see you too.',
            textAlign: TextAlign.center,
            style: AppTypography.body.copyWith(color: AppColors.textSecondary),
          ),
          if (!loading && !onlyShared) ...[
            const SizedBox(height: AppSpacing.md),
            OutlinedButton(
              onPressed: () => context.push('/live/plans'),
              child: const Text('Invite someone for later'),
            ),
          ],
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
                      : 'Every call is free until ${hour.until}.',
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
