import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/api/api_client.dart';
import '../../core/api/api_errors.dart';
import '../../core/providers.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';
import '../../navigation/app_router.dart';
import '../../shared/widgets/primary_button.dart';
import '../../shared/widgets/select_chip.dart';
import '../auth/auth_provider.dart';
import 'live_match_api.dart';
import 'ongoing_call.dart';
import 'widgets/top_alert.dart';

/// An invitation to a call, or a call both agreed on. It never starts by
/// itself: at that time, too, both have to say hello.
class CallPlan {
  const CallPlan({
    required this.id,
    required this.person,
    required this.agreed,
    this.at,
    this.yourTurn = false,
    this.yours = false,
    this.conversationId,
  });

  final String id;
  final LivePerson person;
  final bool agreed;

  /// In local time. Null while nobody suggested one.
  final DateTime? at;

  /// They wait for your answer.
  final bool yourTurn;

  /// You invited them.
  final bool yours;

  /// Set for a match, who can be called from the chat.
  final String? conversationId;

  /// Kept in step with PLAN_EARLY_MS and PLAN_LATE_MS on the server.
  static const early = Duration(minutes: 5);
  static const late = Duration(minutes: 30);

  bool canStart(DateTime now) =>
      agreed && at != null && !now.isBefore(at!.subtract(early)) && now.isBefore(at!.add(late));

  factory CallPlan.fromJson(Map<String, dynamic> json) => CallPlan(
        id: '${json['id']}',
        person: LivePerson.fromJson(json['person'] as Map<String, dynamic>),
        agreed: json['status'] == 'agreed',
        at: DateTime.tryParse('${json['at']}')?.toLocal(),
        yourTurn: json['yourTurn'] == true,
        yours: json['yours'] == true,
        conversationId: json['conversationId'] as String?,
      );
}

/// "Today at 7:30 PM", in the phone's own time.
String describeCallTime(DateTime at, {DateTime? now}) {
  final today = now ?? DateTime.now();
  final days = DateTime.utc(at.year, at.month, at.day)
      .difference(DateTime.utc(today.year, today.month, today.day))
      .inDays;
  final day = switch (days) {
    0 => 'Today',
    1 => 'Tomorrow',
    _ => DateFormat.MMMEd().format(at),
  };
  return '$day at ${DateFormat.jm().format(at)}';
}

class CallPlansApi {
  CallPlansApi(this._client);

  final ApiClient _client;
  static const _path = '/live-match/plans';

  Future<List<CallPlan>> list() async {
    final res = await _client.dio.get<Map<String, dynamic>>(_path);
    return [for (final plan in res.data!['plans'] as List) CallPlan.fromJson(plan as Map<String, dynamic>)];
  }

  /// People who could suit you. They need not be here now.
  Future<List<LivePerson>> people() async {
    final res = await _client.dio.get<Map<String, dynamic>>('$_path/people');
    return [for (final person in res.data!['people'] as List) LivePerson.fromJson(person as Map<String, dynamic>)];
  }

  /// Without a time, they choose one.
  Future<void> invite(String userId, DateTime? at) =>
      _client.dio.post<dynamic>(_path, data: {'userId': userId, if (at != null) 'at': _utc(at)});

  Future<void> suggest(String id, DateTime at) =>
      _client.dio.post<dynamic>('$_path/$id/time', data: {'at': _utc(at)});

  /// Says yes to the time you saw. Refused if they changed it meanwhile.
  Future<void> accept(String id, DateTime at) =>
      _client.dio.post<dynamic>('$_path/$id/accept', data: {'at': _utc(at)});

  /// Says no, takes an invitation back, or calls off a call.
  Future<void> end(String id) => _client.dio.post<dynamic>('$_path/$id/end');

  static String _utc(DateTime at) => at.toUtc().toIso8601String();
}

final callPlansApiProvider = Provider<CallPlansApi>((ref) => CallPlansApi(ref.watch(apiClientProvider)));

/// Invitations and planned calls. Looked up again whenever the server says so.
final callPlansProvider = FutureProvider<List<CallPlan>>(
  (ref) async {
    final signedIn = ref.watch(authProvider.select((auth) =>
        auth.status == AuthStatus.authenticated ? auth.user?.id ?? '' : null)) != null;
    return signedIn ? ref.watch(callPlansApiProvider).list() : const [];
  },
  retry: (_, _) => null,
);

final peopleToInviteProvider = FutureProvider.autoDispose<List<LivePerson>>(
  (ref) => ref.watch(callPlansApiProvider).people(),
  retry: (_, _) => null,
);

/// What someone chose in [pickCallTime].
typedef CallTime = ({DateTime? at});

/// Asks for a time, today or in the next two weeks. Null when they go back.
Future<CallTime?> pickCallTime(
  BuildContext context, {
  required String title,
  required String action,
  DateTime? initial,
  bool canLeaveOpen = false,
}) {
  return showModalBottomSheet<CallTime>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    useRootNavigator: true,
    backgroundColor: AppColors.sheet,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.xl)),
    ),
    builder: (_) => _TimeSheet(title: title, action: action, initial: initial, canLeaveOpen: canLeaveOpen),
  );
}

/// Invites someone, and says what became of it.
Future<void> inviteToCall(BuildContext context, WidgetRef ref, String userId, String name) async {
  final time = await pickCallTime(
    context,
    title: 'When would you like to talk to $name?',
    action: 'Send invitation',
    canLeaveOpen: true,
  );
  if (time == null || !context.mounted) return;
  await changeCallPlan(context, ref, (api) => api.invite(userId, time.at),
      done: 'Invitation sent. We let you know when $name answers.');
}

/// Runs a change, and looks everything up again whether or not it worked.
Future<void> changeCallPlan(
  BuildContext context,
  WidgetRef ref,
  Future<void> Function(CallPlansApi api) change, {
  required String done,
}) async {
  final messenger = ScaffoldMessenger.of(context);
  // The widget may be gone by the time the server answers.
  final container = ProviderScope.containerOf(context, listen: false);
  String message;
  try {
    await change(ref.read(callPlansApiProvider));
    HapticFeedback.lightImpact();
    message = done;
  } catch (err) {
    message = getApiErrorMessage(err, 'That did not work. Try again.');
  }
  container
    ..invalidate(callPlansProvider)
    ..invalidate(peopleToInviteProvider);
  if (messenger.mounted) messenger.showSnackBar(SnackBar(content: Text(message)));
}

class _TimeSheet extends StatefulWidget {
  const _TimeSheet({required this.title, required this.action, this.initial, required this.canLeaveOpen});

  final String title;
  final String action;
  final DateTime? initial;
  final bool canLeaveOpen;

  @override
  State<_TimeSheet> createState() => _TimeSheetState();
}

class _TimeSheetState extends State<_TimeSheet> {
  static const _soonest = Duration(minutes: 15);
  static const _days = 14;
  late DateTime _at;

  @override
  void initState() {
    super.initState();
    final now = DateTime.now();
    final initial = widget.initial;
    // The next full hour that leaves time to answer.
    final next = now.add(const Duration(hours: 1));
    _at = initial != null && initial.isAfter(now.add(_soonest))
        ? initial
        : DateTime(next.year, next.month, next.day, next.hour + (next.minute > 0 ? 1 : 0));
  }

  Future<void> _pickTime() async {
    final time = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(_at));
    if (time != null && mounted) {
      setState(() => _at = DateTime(_at.year, _at.month, _at.day, time.hour, time.minute));
    }
  }

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    final tooSoon = _at.isBefore(now.add(_soonest));
    return SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(
        AppSpacing.xl, AppSpacing.xl, AppSpacing.xl, AppSpacing.xl + MediaQuery.paddingOf(context).bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(widget.title, style: AppTypography.h2),
          const SizedBox(height: AppSpacing.lg),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                for (var i = 0; i < _days; i++)
                  if (DateTime(now.year, now.month, now.day + i) case final day)
                    Padding(
                      padding: const EdgeInsets.only(right: AppSpacing.sm),
                      child: SelectChip(
                        label: switch (i) {
                          0 => 'Today',
                          1 => 'Tomorrow',
                          _ => DateFormat.MMMEd().format(day),
                        },
                        selected: DateUtils.isSameDay(day, _at),
                        onTap: () => setState(
                            () => _at = DateTime(day.year, day.month, day.day, _at.hour, _at.minute)),
                      ),
                    ),
              ],
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          OutlinedButton.icon(
            onPressed: _pickTime,
            icon: const Icon(Icons.schedule_rounded),
            label: Text(DateFormat.jm().format(_at), style: AppTypography.h3),
          ),
          const SizedBox(height: AppSpacing.sm),
          Text(
            tooSoon
                ? 'Choose a time at least 15 minutes from now.'
                : 'This is your local time. They see it in theirs.',
            style: AppTypography.caption.copyWith(color: tooSoon ? AppColors.danger : null),
          ),
          const SizedBox(height: AppSpacing.lg),
          PrimaryButton(
            title: widget.action,
            tone: ButtonTone.live,
            onPressed: tooSoon ? null : () => Navigator.pop(context, (at: _at)),
          ),
          if (widget.canLeaveOpen) ...[
            const SizedBox(height: AppSpacing.sm),
            TextButton(
              onPressed: () => Navigator.pop(context, (at: null)),
              child: const Text('Let them choose the time'),
            ),
          ],
        ],
      ),
    );
  }
}

/// On the Talk now screen: what is planned, and the way to invite someone.
class CallsForLaterCard extends ConsumerWidget {
  const CallsForLaterCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final plans = ref.watch(callPlansProvider).value ?? const <CallPlan>[];
    final answers = plans.where((plan) => plan.yourTurn).length;
    final next = plans.where((plan) => plan.agreed).firstOrNull;
    final text = answers > 0
        ? answers == 1
            ? '${plans.firstWhere((plan) => plan.yourTurn).person.name} waits for your answer'
            : '$answers people wait for your answer'
        : next != null
            ? 'With ${next.person.name}, ${describeCallTime(next.at!)}'
            : 'Invite someone who is not here right now.';
    return Material(
      color: AppColors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.lg),
        side: BorderSide(color: answers > 0 || next != null ? AppColors.liveDim : AppColors.surface3),
      ),
      clipBehavior: Clip.antiAlias,
      child: ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: 4),
        leading: Icon(Icons.event_outlined, color: AppColors.liveDim, size: 28),
        title: Text('Calls for later', style: AppTypography.h3),
        subtitle: Text(text, style: AppTypography.body.copyWith(color: AppColors.textSecondary)),
        trailing: const Icon(Icons.chevron_right_rounded),
        onTap: () => context.push('/live/plans'),
      ),
    );
  }
}

enum CallPlanNews { invited, soon, now }

/// What there is to say about a plan at [now].
CallPlanNews? callPlanNews(CallPlan plan, DateTime now) {
  if (plan.yourTurn) return CallPlanNews.invited;
  if (!plan.agreed || plan.at == null) return null;
  final wait = plan.at!.difference(now);
  if (wait <= Duration.zero) return wait > -CallPlan.late ? CallPlanNews.now : null;
  return wait <= const Duration(minutes: 10) ? CallPlanNews.soon : null;
}

/// Mentions invitations and planned calls at the top of the screen while the
/// app is open. Push notifications do the same when it is closed.
class CallPlanAlertLayer extends ConsumerStatefulWidget {
  const CallPlanAlertLayer({super.key, required this.child});

  final Widget child;

  @override
  ConsumerState<CallPlanAlertLayer> createState() => _CallPlanAlertLayerState();
}

class _CallPlanAlertLayerState extends ConsumerState<CallPlanAlertLayer> {
  static const _showFor = Duration(seconds: 10);

  final _shown = <(String, DateTime?, CallPlanNews)>{};
  late final AppLifecycleListener _lifecycle;
  Timer? _timer;
  Timer? _hide;
  (CallPlan, CallPlanNews)? _alert;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(onResume: () => ref.invalidate(callPlansProvider));
    _timer = Timer.periodic(const Duration(seconds: 15), (_) => _check());
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _timer?.cancel();
    _hide?.cancel();
    super.dispose();
  }

  void _check() {
    if (!mounted || _alert != null) return;
    final life = WidgetsBinding.instance.lifecycleState;
    if (life != null && life != AppLifecycleState.resumed) return;
    final path = ref.read(appRouterProvider).routerDelegate.currentConfiguration.uri.path;
    final now = DateTime.now();
    for (final plan in ref.read(callPlansProvider).value ?? const <CallPlan>[]) {
      final news = callPlanNews(plan, now);
      if (news == null) continue;
      final key = (plan.id, plan.at, news);
      // That screen shows it already.
      if (path == '/live/plans') {
        _shown.add(key);
        continue;
      }
      // Not over a call: it comes up afterwards.
      if (ref.read(ongoingCallProvider) != null || path.startsWith('/live/')) return;
      if (!const ['/discover', '/matches', '/live', '/wallet', '/profile'].any(path.startsWith)) return;
      if (!_shown.add(key)) continue;
      HapticFeedback.lightImpact();
      setState(() => _alert = (plan, news));
      _hide?.cancel();
      _hide = Timer(_showFor, _close);
      return;
    }
  }

  void _close() {
    _hide?.cancel();
    if (mounted && _alert != null) setState(() => _alert = null);
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(callPlansProvider, (_, _) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _check());
    });
    final alert = _alert;
    return Stack(
      fit: StackFit.expand,
      children: [
        widget.child,
        if (alert != null)
          Positioned(
            top: 0,
            left: 0,
            right: 0,
            child: TopAlert(
              icon: Icons.event_available_rounded,
              title: switch (alert) {
                (final plan, CallPlanNews.invited) when plan.yours => '${plan.person.name} suggests a time',
                (final plan, CallPlanNews.invited) => '${plan.person.name} invites you to a call',
                (final plan, CallPlanNews.soon) => 'Your call with ${plan.person.name} is soon',
                (final plan, CallPlanNews.now) => "It's time for your call with ${plan.person.name}",
              },
              message: switch (alert.$2) {
                CallPlanNews.invited => 'Tap to answer.',
                CallPlanNews.soon => describeCallTime(alert.$1.at!),
                CallPlanNews.now => 'Tap to say hello.',
              },
              onOpen: () {
                _close();
                ref.read(appRouterProvider).go('/live/plans');
              },
              onClose: _close,
            ),
          ),
      ],
    );
  }
}
