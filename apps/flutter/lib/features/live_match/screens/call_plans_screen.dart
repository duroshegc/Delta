import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/avatar.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../../profile/shared_interests.dart';
import '../call_permissions.dart';
import '../call_plans.dart';
import '../live_match_api.dart';
import '../ongoing_call.dart';
import '../widgets/person_card.dart';

/// Invitations to calls, calls both agreed on, and people to invite.
class CallPlansScreen extends ConsumerStatefulWidget {
  const CallPlansScreen({super.key});

  @override
  ConsumerState<CallPlansScreen> createState() => _CallPlansScreenState();
}

class _CallPlansScreenState extends ConsumerState<CallPlansScreen> {
  Timer? _clock;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (mounted) ref.invalidate(callPlansProvider);
    });
    // So that a call can be started once it is time.
    _clock = Timer.periodic(const Duration(seconds: 15), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _clock?.cancel();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() work) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await work();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _accept(CallPlan plan) => _run(() => changeCallPlan(
        context, ref, (api) => api.accept(plan.id, plan.at!),
        done: "It's a plan. We'll remind you both."));

  Future<void> _suggest(CallPlan plan) => _run(() async {
        final time = await pickCallTime(
          context,
          title: 'Which time suits you?',
          action: 'Suggest this time',
          initial: plan.at,
        );
        final at = time?.at;
        if (at == null || !mounted) return;
        await changeCallPlan(context, ref, (api) => api.suggest(plan.id, at),
            done: 'We let you know when ${plan.person.name} answers.');
      });

  Future<void> _end(CallPlan plan) => _run(() async {
        if (plan.agreed) {
          final sure = await showDialog<bool>(
            context: context,
            builder: (context) => AlertDialog(
              title: Text('Call off your call with ${plan.person.name}?'),
              content: const Text('We will let them know.'),
              actions: [
                TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Keep it')),
                TextButton(onPressed: () => Navigator.pop(context, true), child: const Text('Call it off')),
              ],
            ),
          );
          if (sure != true || !mounted) return;
        }
        await changeCallPlan(context, ref, (api) => api.end(plan.id),
            done: plan.agreed
                ? 'The call is off.'
                : plan.yours
                    ? 'Invitation taken back.'
                    : 'Done. We do not tell them that you said no.');
      });

  Future<void> _start(CallPlan plan) => _run(() async {
        if (busyWithCall(context, ref)) return;
        await askForCallPermissions();
        if (!mounted) return;
        final chat = plan.conversationId;
        if (chat == null) {
          await context.push('/live/hello?planned=true', extra: (person: plan.person, cost: 0));
          if (mounted) ref.invalidate(callPlansProvider);
          return;
        }
        try {
          final call = await ref.read(liveMatchApiProvider).callMatch(
                conversationId: chat,
                partnerId: plan.person.userId,
                partnerName: plan.person.name,
              );
          if (mounted) ref.read(ongoingCallProvider.notifier).start(call);
        } catch (err) {
          if (!mounted) return;
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text(getApiErrorMessage(err, 'Could not call ${plan.person.name}'))),
          );
        }
      });

  @override
  Widget build(BuildContext context) {
    final plans = ref.watch(callPlansProvider);
    final people = ref.watch(peopleToInviteProvider);
    final all = plans.value ?? const <CallPlan>[];
    final sections = [
      ('Waiting for your answer', all.where((plan) => plan.yourTurn)),
      ('Planned', all.where((plan) => plan.agreed)),
      ('Waiting for their answer', all.where((plan) => !plan.yourTurn && !plan.agreed)),
    ];
    return Scaffold(
      extendBodyBehindAppBar: true,
      appBar: AppBar(title: const Text('Calls for later')),
      body: ScreenBackdrop(
        tone: BackdropTone.live,
        child: RefreshIndicator(
          onRefresh: () => Future.wait([
            ref.refresh(callPlansProvider.future),
            ref.refresh(peopleToInviteProvider.future),
          ]).then((_) {}, onError: (_) {}),
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(AppSpacing.xl, 0, AppSpacing.xl, AppSpacing.xxl),
            children: [
              Text(
                'Agree on a time with someone who is not here right now. We remind you both, and the '
                'call starts only when you have both said hello. These calls are free.',
                style: AppTypography.body.copyWith(color: AppColors.textSecondary),
              ),
              if (plans.hasError) ...[
                const SizedBox(height: AppSpacing.lg),
                Text(getApiErrorMessage(plans.error!, 'Could not load your calls. Pull down to try again.'),
                    style: AppTypography.body),
              ],
              for (final (title, items) in sections)
                if (items.isNotEmpty) ...[
                  const SizedBox(height: AppSpacing.xl),
                  Text(title, style: AppTypography.h2),
                  const SizedBox(height: AppSpacing.md),
                  for (final plan in items)
                    Padding(
                      padding: const EdgeInsets.only(bottom: AppSpacing.md),
                      child: _PlanCard(
                        plan: plan,
                        onOpen: () => _run(() => openPersonProfile(context, ref, plan.person)),
                        onAccept: _busy ? null : () => _accept(plan),
                        onSuggest: _busy ? null : () => _suggest(plan),
                        onEnd: _busy ? null : () => _end(plan),
                        onStart: _busy ? null : () => _start(plan),
                      ),
                    ),
                ],
              const SizedBox(height: AppSpacing.xl),
              Text('Invite someone', style: AppTypography.h2),
              const SizedBox(height: 4),
              Text(
                'They see your name, photos and age, and can say no. If they do, the invitation just disappears.',
                style: AppTypography.caption,
              ),
              const SizedBox(height: AppSpacing.md),
              ...switch (people) {
                AsyncValue(:final error?) => [
                    Text(getApiErrorMessage(error, 'Could not load people. Pull down to try again.'),
                        style: AppTypography.body),
                  ],
                AsyncValue(value: null) => [const Center(child: CircularProgressIndicator())],
                AsyncValue(value: final found?) when found.isEmpty => [
                    Text('Nobody new right now. Look again later.', style: AppTypography.body),
                  ],
                AsyncValue(value: final found?) => [
                    for (final person in found)
                      Padding(
                        padding: const EdgeInsets.only(bottom: AppSpacing.md),
                        child: PersonCard(
                          person: person,
                          shared: sharedInterests(ref, person.interests),
                          action: 'Invite to a call',
                          icon: Icons.event_outlined,
                          onOpen: () => _run(() => openPersonProfile(context, ref, person)),
                          onAction: _busy
                              ? null
                              : () => _run(() => inviteToCall(context, ref, person.userId, person.name)),
                        ),
                      ),
                  ],
              },
            ],
          ),
        ),
      ),
    );
  }
}

class _PlanCard extends StatelessWidget {
  const _PlanCard({
    required this.plan,
    required this.onOpen,
    required this.onAccept,
    required this.onSuggest,
    required this.onEnd,
    required this.onStart,
  });

  final CallPlan plan;
  final VoidCallback onOpen;
  final VoidCallback? onAccept;
  final VoidCallback? onSuggest;
  final VoidCallback? onEnd;
  final VoidCallback? onStart;

  @override
  Widget build(BuildContext context) {
    final CallPlan(:person, :at, :agreed, :yourTurn, :yours) = plan;
    final canStart = plan.canStart(DateTime.now());
    final text = switch (at) {
      null when yourTurn => 'would like to talk to you. Choose a time.',
      null => 'can choose a time.',
      _ when canStart => "It's time for your call.",
      final at => describeCallTime(at),
    };
    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: Border.all(color: yourTurn || canStart ? AppColors.liveDim : AppColors.surface3),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          InkWell(
            onTap: onOpen,
            child: Row(
              children: [
                DeltaAvatar(name: person.name, uri: person.photos.firstOrNull, size: 56),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(person.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppTypography.h3),
                      Text(text, style: AppTypography.body.copyWith(color: AppColors.textSecondary)),
                    ],
                  ),
                ),
                const Icon(Icons.chevron_right_rounded),
              ],
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          Wrap(
            spacing: AppSpacing.sm,
            runSpacing: 4,
            children: [
              if (canStart)
                _main(plan.conversationId == null ? 'Say hello' : 'Call ${person.name}', onStart)
              else if (yourTurn && at != null)
                _main('Yes, that suits me', onAccept)
              else if (yourTurn)
                _main('Choose a time', onSuggest),
              if (at != null)
                OutlinedButton(onPressed: onSuggest, child: Text(agreed ? 'Change the time' : 'Another time')),
              TextButton(
                onPressed: onEnd,
                child: Text(agreed
                    ? 'Call it off'
                    : yours
                        ? 'Take it back'
                        : 'No, thanks'),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _main(String label, VoidCallback? onPressed) => FilledButton(
        onPressed: onPressed,
        style: FilledButton.styleFrom(backgroundColor: AppColors.live, foregroundColor: AppColors.white),
        child: Text(label),
      );
}
