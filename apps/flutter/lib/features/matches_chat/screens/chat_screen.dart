import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/utils/formatters.dart';
import '../../../shared/widgets/avatar.dart';
import '../../../shared/widgets/select_chip.dart';
import '../../discovery/discovery_provider.dart';
import '../../discovery/widgets/member_profile_sheet.dart';
import '../../live_match/live_match_api.dart';
import '../../live_match/call_plans.dart';
import '../../live_match/ongoing_call.dart';
import '../../profile/shared_interests.dart';
import '../matches_provider.dart';
import '../voice.dart';
import '../widgets/chat_composer.dart';
import '../widgets/message_bubble.dart';

const _iceBreakers = [
  "What's the best thing you've eaten this month?",
  "What does your ideal Sunday look like?",
  "What's something you could talk about for hours?",
];

class ChatScreen extends ConsumerStatefulWidget {
  const ChatScreen({super.key, required this.matchId});

  final String matchId;

  @override
  ConsumerState<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends ConsumerState<ChatScreen> {
  final _draftCtrl = TextEditingController();
  final _scrollCtrl = ScrollController();
  ChatMessage? _replyTo;

  /// The suggestion that is being sent, until they start over.
  String? _starterId;
  bool _loaded = false;
  bool _calling = false;
  Timer? _refreshTimer;
  late final MatchesNotifier _matches;

  @override
  void initState() {
    super.initState();
    _matches = ref.read(matchesProvider.notifier);
    _draftCtrl.addListener(() {
      if (_draftCtrl.text.isEmpty && _starterId != null) setState(() => _starterId = null);
    });
    Future.microtask(() {
      if (!mounted) return;
      if (ref.read(matchesProvider).headerFor(widget.matchId) == null) {
        ref.read(matchesProvider.notifier).load();
      }
      _refresh();
    });
    _matches.openChat(widget.matchId);
    // Messages are pushed; see IncomingCallLayer. This finds the ones that were
    // missed, well inside the limit of 100 requests per 15 minutes.
    _refreshTimer = Timer.periodic(const Duration(seconds: 30), (_) => _refresh());
  }

  @override
  void dispose() {
    _refreshTimer?.cancel();
    // Not now: providers may not change while widgets are being removed.
    final matches = _matches;
    final matchId = widget.matchId;
    Future.microtask(() => matches.closeChat(matchId));
    _draftCtrl.dispose();
    _scrollCtrl.dispose();
    super.dispose();
  }

  Future<void> _refresh() async {
    try {
      await ref.read(matchesProvider.notifier).loadMessages(widget.matchId);
    } catch (_) {
      // Keep showing what we have; the next refresh retries.
    } finally {
      if (mounted && !_loaded) setState(() => _loaded = true);
    }
  }

  /// Near the oldest message on screen: get the ones before it.
  bool _scrolled(ScrollNotification notification) {
    if (notification.metrics.extentAfter < 600) {
      // Tried again at the next scroll.
      _matches.loadOlder(widget.matchId).ignore();
    }
    return false;
  }

  void _sent() {
    setState(() => _replyTo = null);
    if (_scrollCtrl.hasClients) _scrollCtrl.jumpTo(0);
  }

  Future<void> _options(ChatMessage message) async {
    final mine = message.reactions[ref.read(matchesApiProvider).userId];
    final chosen = await showMessageOptions(context, message, myReaction: mine);
    if (!mounted) return;
    switch (chosen) {
      case final String emoji:
        await _react(message, emoji == mine ? null : emoji);
      case MessageAction.reply:
        setState(() => _replyTo = message);
      case MessageAction.copy:
        await Clipboard.setData(ClipboardData(text: message.text));
      case MessageAction.unsend:
        await _unsend(message);
    }
  }

  Future<void> _react(ChatMessage message, String? emoji) async {
    HapticFeedback.lightImpact();
    try {
      await _matches.react(message, emoji);
    } catch (err) {
      if (mounted) _showError(err, 'Could not react');
    }
  }

  Future<void> _unsend(ChatMessage message) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Unsend message?'),
        content: const Text('It disappears for both of you. They may have seen it already.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text('Unsend', style: TextStyle(color: AppColors.danger)),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await _matches.unsend(message);
      if (mounted && _replyTo?.id == message.id) setState(() => _replyTo = null);
    } catch (err) {
      if (mounted) _showError(err, 'Could not unsend the message');
    }
  }

  void _showError(Object err, String fallback) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(getApiErrorMessage(err, fallback))),
    );
  }

  Future<void> _call(MatchSummary them) async {
    if (_calling) return;
    final ongoing = ref.read(ongoingCallProvider);
    if (ongoing?.call.conversationId == widget.matchId) {
      return ref.read(ongoingCallProvider.notifier).open();
    }
    if (busyWithCall(context, ref)) return;
    HapticFeedback.lightImpact();
    FocusScope.of(context).unfocus();
    ref.read(voicePlayerProvider.notifier).stop();
    setState(() => _calling = true);
    try {
      final call = await ref.read(liveMatchApiProvider).callMatch(
            conversationId: widget.matchId,
            partnerId: them.userId,
            partnerName: them.displayName,
          );
      if (mounted) ref.read(ongoingCallProvider.notifier).start(call);
    } catch (err) {
      if (mounted) _showError(err, 'Could not call ${them.displayName}');
    } finally {
      if (mounted) setState(() => _calling = false);
    }
  }

  Future<void> _openProfile(String userId) async {
    try {
      final member = await ref.read(discoveryApiProvider).fetchMember(userId);
      if (mounted) await showMemberProfile(context, member);
    } catch (err) {
      if (mounted) _showError(err, 'Could not open this profile');
    }
  }

  Future<void> _feedback() async {
    final choice = await showDialog<String>(
      context: context,
      builder: (context) => SimpleDialog(
        title: const Text('Did you enjoy this connection?'),
        children: [
          const Padding(
            padding: EdgeInsets.fromLTRB(24, 0, 24, 12),
            child: Text('Your answer helps improve recommendations. It stays private and you can change it anytime in this chat.'),
          ),
          for (final option in {'yes': 'Yes', 'no': 'No', 'clear': 'Clear my answer'}.entries)
            SimpleDialogOption(
              onPressed: () => Navigator.pop(context, option.key),
              child: Text(option.value),
            ),
        ],
      ),
    );
    if (!mounted || choice == null) return;
    try {
      await ref.read(matchesApiProvider).rateConnection(
        widget.matchId, choice == 'clear' ? null : choice == 'yes',
      );
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text(choice == 'clear' ? 'Feedback cleared' : 'Thanks for your feedback'),
        ));
      }
    } catch (err) {
      if (mounted) _showError(err, 'Could not update feedback');
    }
  }

  Future<void> _confirmUnmatch() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Unmatch?'),
        content: const Text('This removes the conversation from your matches.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text('Unmatch', style: TextStyle(color: AppColors.danger)),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(matchesProvider.notifier).unmatch(widget.matchId);
      if (mounted) context.pop();
    } catch (err) {
      if (!mounted) return;
      _showError(err, 'Could not unmatch');
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(matchesProvider);
    final header = state.headerFor(widget.matchId);
    // Newest first: the list is reversed so it opens on, and stays at, the end.
    final messages = List<ChatMessage>.from(state.messagesByMatch[widget.matchId] ?? const [])
      ..sort((a, b) => b.sentAt.compareTo(a.sentAt));
    final name = header?.displayName ?? 'Chat';
    final typing = state.typing.contains(widget.matchId);

    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: InkWell(
          onTap: header == null ? null : () => _openProfile(header.userId),
          borderRadius: BorderRadius.circular(AppRadius.md),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4),
            child: Row(
              children: [
                DeltaAvatar(name: name, uri: header?.photoUrl, size: 40),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(name, overflow: TextOverflow.ellipsis, style: AppTypography.h3),
                      Text(
                        typing ? 'Writing…' : 'View profile',
                        style: AppTypography.caption.copyWith(
                          color: typing ? AppColors.primaryAccent : AppColors.textSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
        actions: [
          IconButton(
            tooltip: 'Video call',
            onPressed: header == null || _calling ? null : () => _call(header),
            icon: const Icon(Icons.videocam_outlined, size: 27),
          ),
          PopupMenuButton<String>(
            tooltip: 'More',
            onSelected: (value) {
              if (value == 'plan' && header != null) inviteToCall(context, ref, header.userId, header.displayName);
              if (value == 'feedback') _feedback();
              if (value == 'unmatch') _confirmUnmatch();
              if (value == 'report' && header != null) {
                context.push('/matches/report/${header.userId}?matchId=${widget.matchId}');
              }
            },
            itemBuilder: (_) => [
              const PopupMenuItem(value: 'plan', child: Text('Plan a call')),
              const PopupMenuItem(value: 'feedback', child: Text('Private match feedback')),
              const PopupMenuItem(value: 'unmatch', child: Text('Unmatch')),
              PopupMenuItem(
                value: 'report',
                child: Text('Report or block', style: TextStyle(color: AppColors.danger)),
              ),
            ],
          ),
        ],
      ),
      body: Column(
        children: [
          Expanded(
            child: messages.isEmpty
                ? _loaded
                    ? _starters(name, header)
                    : Center(child: CircularProgressIndicator(color: AppColors.primary))
                : NotificationListener<ScrollNotification>(
                    onNotification: _scrolled,
                    child: ListView.builder(
                      controller: _scrollCtrl,
                      reverse: true,
                      padding: const EdgeInsets.all(AppSpacing.base),
                      itemCount: messages.length,
                      itemBuilder: (_, index) => _message(
                        messages[index],
                        index + 1 < messages.length ? messages[index + 1] : null,
                        name: name,
                        newest: index == 0,
                      ),
                    ),
                  ),
          ),
          ChatComposer(
            matchId: widget.matchId,
            draft: _draftCtrl,
            theirName: name,
            replyTo: _replyTo,
            starterId: _starterId,
            onCancelReply: () => setState(() => _replyTo = null),
            onSent: _sent,
          ),
        ],
      ),
    );
  }

  /// Openers about what these two people have in common, then general ones.
  List<String> _iceBreakersFor(MatchSummary? header) {
    final them = header == null ? null : ref.watch(memberProvider(header.userId)).value;
    if (them == null) return _iceBreakers;
    final shared = sharedInterests(ref, them.interests).firstOrNull?.toLowerCase();
    final prompt = them.prompts.firstOrNull;
    return [
      if (shared != null) "I'm into $shared too! What got you started?",
      if (prompt != null) 'I have to ask: “${prompt.answer}” What\'s the story there?',
      ..._iceBreakers,
    ].take(3).toList();
  }

  Widget _starters(String name, MatchSummary? header) {
    final fromServer = ref.watch(chatStartersProvider(widget.matchId));
    // Its own only once the server cannot say, so that they do not change on screen.
    final starters = switch (fromServer) {
      AsyncLoading() => const <ChatStarter>[],
      AsyncValue(value: final List<ChatStarter> known) when known.isNotEmpty => known,
      _ => [for (final text in _iceBreakersFor(header)) (id: null, text: text)],
    };
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          children: [
            DeltaAvatar(name: name, uri: header?.photoUrl, size: 120, ring: true),
            const SizedBox(height: AppSpacing.lg),
            Text('You matched with $name', textAlign: TextAlign.center, style: AppTypography.h1),
            const SizedBox(height: AppSpacing.sm),
            Text(
              'Break the ice with one of these, or write your own.',
              textAlign: TextAlign.center,
              style: AppTypography.body.copyWith(color: AppColors.textSecondary),
            ),
            const SizedBox(height: AppSpacing.lg),
            for (final starter in starters)
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                child: SelectChip(
                  label: starter.text,
                  selected: false,
                  onTap: () {
                    _draftCtrl.text = starter.text;
                    setState(() => _starterId = starter.id);
                  },
                ),
              ),
          ],
        ),
      ),
    );
  }

  /// [older] is the message right above this one, if any.
  Widget _message(
    ChatMessage msg,
    ChatMessage? older, {
    required String name,
    required bool newest,
  }) {
    final sentAt = DateTime.tryParse(msg.sentAt)?.toLocal();
    final olderAt = older == null ? null : DateTime.tryParse(older.sentAt)?.toLocal();
    final showTime = sentAt != null &&
        (olderAt == null || sentAt.difference(olderAt) > const Duration(minutes: 30));
    final startsGroup = showTime || older?.isMine != msg.isMine;
    if (msg.call != null) {
      return Column(
        children: [
          if (showTime) _time(sentAt),
          CallTrace(msg),
        ],
      );
    }
    return Column(
      key: ValueKey(msg.id),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (showTime) Center(child: _time(sentAt)),
        MessageBubble(
          msg,
          theirName: name,
          startsGroup: startsGroup,
          onOptions: msg.deleted ? null : () => _options(msg),
          // Waiting for a second tap would slow down opening photos and playing voices.
          onLike: msg.deleted || msg.isMine || msg.media.isNotEmpty
              ? null
              : () => _react(
                    msg,
                    msg.reactions[ref.read(matchesApiProvider).userId] == chatReactions.first
                        ? null
                        : chatReactions.first,
                  ),
        ),
        if (newest && msg.isMine && !msg.deleted)
          Padding(
            padding: const EdgeInsets.only(top: 3, right: 2),
            child: Text(
              msg.read ? 'Read' : 'Sent',
              textAlign: TextAlign.end,
              style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
            ),
          ),
      ],
    );
  }

  Widget _time(DateTime at) => Padding(
        padding: const EdgeInsets.symmetric(vertical: AppSpacing.base),
        child: Text(formatMessageTime(at), style: AppTypography.caption),
      );

}

/// A call, shown between the messages.
class CallTrace extends StatelessWidget {
  const CallTrace(this.message, {super.key});

  final ChatMessage message;

  @override
  Widget build(BuildContext context) {
    final mine = message.isMine;
    final missed = message.call == CallOutcome.missed;
    final label = switch (message.call) {
      CallOutcome.ringing => mine ? 'Calling…' : 'Calling you…',
      CallOutcome.active => 'Video call in progress',
      CallOutcome.missed => mine ? 'Video call, no answer' : 'Missed video call',
      _ => 'Video call, ${formatCallLength(message.callDuration ?? Duration.zero)}',
    };
    final color = missed && !mine ? AppColors.danger : AppColors.textSecondary;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        spacing: AppSpacing.sm,
        children: [
          Icon(
            missed ? Icons.missed_video_call_outlined : Icons.videocam_outlined,
            size: 20,
            color: color,
          ),
          Flexible(child: Text(label, style: AppTypography.label.copyWith(color: color))),
        ],
      ),
    );
  }
}
