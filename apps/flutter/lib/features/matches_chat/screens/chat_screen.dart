import 'dart:async';

import 'package:flutter/material.dart';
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
import '../../profile/shared_interests.dart';
import '../matches_provider.dart';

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
  bool _sending = false;
  bool _loaded = false;
  bool _calling = false;
  Timer? _refreshTimer;
  late final MatchesNotifier _matches;

  @override
  void initState() {
    super.initState();
    _matches = ref.read(matchesProvider.notifier);
    _draftCtrl.addListener(() => setState(() {}));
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
    if (_sending) return;
    try {
      await ref.read(matchesProvider.notifier).loadMessages(widget.matchId);
    } catch (_) {
      // Keep showing what we have; the next refresh retries.
    } finally {
      if (mounted && !_loaded) setState(() => _loaded = true);
    }
  }

  Future<void> _send() async {
    final text = _draftCtrl.text.trim();
    if (text.isEmpty || _sending) return;
    HapticFeedback.lightImpact();
    _draftCtrl.clear();
    setState(() => _sending = true);
    try {
      await ref.read(matchesProvider.notifier).sendMessage(widget.matchId, text);
      if (_scrollCtrl.hasClients) _scrollCtrl.jumpTo(0);
    } catch (err) {
      if (!mounted) return;
      // Give the text back so nobody has to type it again.
      if (_draftCtrl.text.isEmpty) _draftCtrl.text = text;
      _showError(err, 'Could not send message');
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  void _showError(Object err, String fallback) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(getApiErrorMessage(err, fallback))),
    );
  }

  Future<void> _call(MatchSummary them) async {
    if (_calling) return;
    HapticFeedback.lightImpact();
    FocusScope.of(context).unfocus();
    setState(() => _calling = true);
    try {
      final call = await ref.read(liveMatchApiProvider).callMatch(
            conversationId: widget.matchId,
            partnerId: them.userId,
            partnerName: them.displayName,
          );
      if (mounted) context.push('/call', extra: call);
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
                        'View profile',
                        style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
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
              if (value == 'unmatch') _confirmUnmatch();
              if (value == 'report' && header != null) {
                context.push('/matches/report/${header.userId}?matchId=${widget.matchId}');
              }
            },
            itemBuilder: (_) => [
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
                : ListView.builder(
                    controller: _scrollCtrl,
                    reverse: true,
                    padding: const EdgeInsets.all(AppSpacing.base),
                    itemCount: messages.length,
                    itemBuilder: (_, index) => _message(
                      messages[index],
                      index + 1 < messages.length ? messages[index + 1] : null,
                    ),
                  ),
          ),
          _composer(),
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
            for (final starter in _iceBreakersFor(header))
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                child: SelectChip(
                  label: starter,
                  selected: false,
                  onTap: () => setState(() => _draftCtrl.text = starter),
                ),
              ),
          ],
        ),
      ),
    );
  }

  /// [older] is the message right above this one, if any.
  Widget _message(ChatMessage msg, ChatMessage? older) {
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
    const round = Radius.circular(AppRadius.lg);
    const flat = Radius.circular(AppRadius.xs);

    return Column(
      children: [
        if (showTime) _time(sentAt),
        Align(
          alignment: msg.isMine ? Alignment.centerRight : Alignment.centerLeft,
          child: Container(
            margin: EdgeInsets.only(top: startsGroup ? AppSpacing.sm : 3),
            padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 10),
            constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.78),
            decoration: BoxDecoration(
              color: msg.isMine ? AppColors.primary : AppColors.surface,
              borderRadius: BorderRadius.only(
                topLeft: round,
                topRight: round,
                bottomLeft: msg.isMine ? round : flat,
                bottomRight: msg.isMine ? flat : round,
              ),
              boxShadow: msg.isMine ? null : AppShadows.soft,
            ),
            child: Text(
              msg.text,
              style: AppTypography.body.copyWith(
                height: 1.4,
                color: msg.isMine ? AppColors.white : AppColors.textPrimary,
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _time(DateTime at) => Padding(
        padding: const EdgeInsets.symmetric(vertical: AppSpacing.base),
        child: Text(formatMessageTime(at), style: AppTypography.caption),
      );

  Widget _composer() {
    final canSend = _draftCtrl.text.trim().isNotEmpty && !_sending;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border(top: BorderSide(color: AppColors.surface3)),
      ),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(
            AppSpacing.base,
            AppSpacing.sm,
            AppSpacing.sm,
            AppSpacing.sm,
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: TextField(
                  controller: _draftCtrl,
                  minLines: 1,
                  maxLines: 5,
                  textCapitalization: TextCapitalization.sentences,
                  style: AppTypography.body,
                  decoration: InputDecoration(
                    hintText: 'Write a message',
                    hintStyle: AppTypography.body.copyWith(color: AppColors.textMuted),
                    filled: true,
                    fillColor: AppColors.surface2,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(AppRadius.xl),
                      borderSide: BorderSide.none,
                    ),
                  ),
                ),
              ),
              const SizedBox(width: AppSpacing.xs),
              IconButton.filled(
                tooltip: 'Send',
                onPressed: canSend ? _send : null,
                style: IconButton.styleFrom(
                  fixedSize: const Size.square(48),
                  backgroundColor: AppColors.primary,
                  foregroundColor: AppColors.white,
                ),
                icon: const Icon(Icons.arrow_upward_rounded),
              ),
            ],
          ),
        ),
      ),
    );
  }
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
