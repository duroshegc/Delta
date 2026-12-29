import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:livekit_client/livekit_client.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/avatar.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../../discovery/discovery_provider.dart';
import '../../discovery/screens/match_screen.dart';
import '../../matches_chat/matches_provider.dart';
import '../../safety/safety_api.dart';
import '../../wallet/wallet_provider.dart';
import '../call_allowance.dart';
import '../live_match_api.dart';

class LiveRoomScreen extends ConsumerStatefulWidget {
  const LiveRoomScreen({
    super.key,
    required this.sessionId,
    required this.token,
    required this.serverUrl,
    this.partnerId,
    this.search = const LiveSearch.random(),
    this.direct,
  });

  final String sessionId;
  final String token;
  final String serverUrl;
  final String? partnerId;

  /// What led here, so the next call can be of the same kind.
  final LiveSearch search;

  /// Set when this is a call to a match, made from their chat. There is nobody
  /// to add or skip then, and it ends back in the chat.
  final DirectCall? direct;

  @override
  ConsumerState<LiveRoomScreen> createState() => _LiveRoomScreenState();
}

enum _Choice { add, skip }

class _LiveRoomScreenState extends ConsumerState<LiveRoomScreen> {
  Room? _room;
  EventsListener<RoomEvent>? _listener;
  bool _connecting = true;
  bool _cameraEnabled = false;
  bool _micEnabled = false;
  String? _error;
  bool _ended = false;

  /// Whether the other person was ever in the call.
  bool _met = false;
  _Choice? _choice;
  bool _deciding = false;

  /// Hanging up to go somewhere else, so the after-call screen is not needed.
  bool _leaving = false;
  bool _matched = false;
  bool _celebrated = false;

  /// Whether they were a match before this call.
  bool _knewEachOther = false;
  Timer? _connectionPoll;

  /// Gives up when nobody answers. The server does too, a little earlier.
  Timer? _ringing;
  late final LiveMatchApi _api;

  @override
  void initState() {
    super.initState();
    _api = ref.read(liveMatchApiProvider);
    if (widget.direct != null) {
      _knewEachOther = true;
      _ringing = Timer(const Duration(seconds: 50), () {
        if (mounted && !_met) _end(gaveUp: true);
      });
    }
    _connect();
  }

  @override
  void dispose() {
    _ringing?.cancel();
    _connectionPoll?.cancel();
    _listener?.dispose();
    _room?.disconnect();
    _room?.dispose();
    super.dispose();
  }

  Future<void> _connect({bool retry = true}) async {
    final room = Room();
    _room = room;
    _listener = room.createListener()
      ..on<RoomDisconnectedEvent>((_) {
        if (mounted && !_connecting && !_leaving) _showEnded();
      })
      ..on<RoomEvent>((_) {
        if (!mounted) return;
        setState(() {});
        _noticePartner(room);
      });
    try {
      await room.connect(widget.serverUrl, widget.token);
    } catch (_) {
      // LiveKit keeps trying on its own. Stop it, or the camera and microphone
      // could go live behind the error message.
      _listener?.dispose();
      _listener = null;
      _room = null;
      await room.disconnect().catchError((_) {});
      await room.dispose();
      if (!mounted) return;
      if (retry) return _connect(retry: false);
      setState(() {
        _error = 'Check your connection and try again.';
        _connecting = false;
      });
      return;
    }
    if (!mounted) {
      await room.disconnect();
      return;
    }
    setState(() {
      _connecting = false;
    });
    _noticePartner(room);
    // A denied permission should not end the call; the user can still see and
    // hear their partner and turn the device on later.
    final cameraOn = await _tryEnable(() => room.localParticipant?.setCameraEnabled(true));
    final micOn = await _tryEnable(() => room.localParticipant?.setMicrophoneEnabled(true));
    if (!mounted) {
      await room.disconnect();
      return;
    }
    setState(() {
      _cameraEnabled = cameraOn;
      _micEnabled = micOn;
    });
  }

  Future<bool> _tryEnable(Future<Object?>? Function() enable) async {
    try {
      await enable();
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<void> _toggleMic() async {
    final next = !_micEnabled;
    setState(() => _micEnabled = next);
    try {
      await _room?.localParticipant?.setMicrophoneEnabled(next);
    } catch (_) {
      if (mounted) setState(() => _micEnabled = !next);
    }
  }

  Future<void> _toggleCamera() async {
    final next = !_cameraEnabled;
    setState(() => _cameraEnabled = next);
    try {
      await _room?.localParticipant?.setCameraEnabled(next);
    } catch (_) {
      if (mounted) setState(() => _cameraEnabled = !next);
    }
  }

  Future<void> _noticePartner(Room room) async {
    if (_met || room.remoteParticipants.isEmpty) return;
    setState(() => _met = true);
    if (widget.direct != null) return;
    try {
      final connection = await _api.connection(widget.sessionId);
      if (mounted && _choice == null && connection.matched) {
        setState(() => _knewEachOther = true);
      }
    } catch (_) {
      // They can still add each other, which changes nothing.
    }
  }

  void _showEnded() {
    if (widget.direct != null) return _backToChat(gaveUp: !_met);
    // Nobody came, so there is nothing to decide.
    if (!_met) return context.go('/live');
    ref.read(walletProvider.notifier).load();
    ref.invalidate(callAllowanceProvider);
    setState(() => _ended = true);
    if (_matched) _celebrate();
  }

  /// [gaveUp]: the other person never came, rather than you hanging up first.
  void _backToChat({bool gaveUp = false}) {
    final call = widget.direct!;
    if (gaveUp) {
      _say(call.incoming
          ? '${call.partnerName} already hung up'
          : '${call.partnerName} did not answer');
    }
    // Could not connect, so stop it ringing on the other side.
    if (_error != null) _api.leave(call.sessionId).ignore();
    final chat = ref.read(matchesProvider.notifier);
    chat.loadMessages(call.conversationId).ignore();
    chat.load();
    context.go('/matches/chat/${call.conversationId}');
  }

  /// Leaves this screen for where the call came from.
  void _close() => widget.direct != null ? _backToChat() : context.go('/live');

  /// Hangs up for both people.
  Future<void> _hangUp() async {
    // The server also hears it from LiveKit, but a new search has to wait for it.
    final told = _api.leave(widget.sessionId).then((_) {}, onError: (_) {});
    // Slow while the camera is still starting. dispose() finishes the job.
    final disconnected = (_room?.disconnect() ?? Future.value())
        .timeout(const Duration(seconds: 2))
        .catchError((_) {});
    await (told, disconnected).wait;
  }

  Future<void> _end({bool gaveUp = false}) async {
    if (widget.direct != null) {
      if (_leaving) return;
      setState(() => _leaving = true);
      // The chat shows how the call went, so the server has to know first.
      await _hangUp();
      if (mounted) _backToChat(gaveUp: gaveUp);
      return;
    }
    final hangUp = _hangUp();
    if (!_ended) _showEnded();
    await hangUp;
  }

  Future<bool> _decide(_Choice choice) async {
    if (_deciding) return false;
    setState(() => _deciding = true);
    try {
      final result = await _api.decide(widget.sessionId, add: choice == _Choice.add);
      if (!mounted) return false;
      HapticFeedback.mediumImpact();
      setState(() => _choice = choice);
      if (choice == _Choice.add) {
        _update(result);
        if (!_matched) {
          _connectionPoll ??= Timer.periodic(const Duration(seconds: 4), (_) => _check());
        }
      }
      return true;
    } catch (err) {
      _say(getApiErrorMessage(err, 'Could not save your choice'));
      return false;
    } finally {
      if (mounted) setState(() => _deciding = false);
    }
  }

  Future<void> _check() async {
    try {
      _update(await _api.connection(widget.sessionId));
    } catch (_) {
      // Asked again shortly.
    }
  }

  void _update(LiveConnection connection) {
    if (!mounted || _matched || !connection.matched) return;
    _connectionPoll?.cancel();
    HapticFeedback.heavyImpact();
    setState(() => _matched = true);
    // Not over the video: let them finish talking first.
    if (_ended) _celebrate();
  }

  Future<void> _celebrate() async {
    if (_celebrated) return;
    _celebrated = true;
    final id = widget.partnerId;
    try {
      final partner = await ref.read(memberProvider(id!).future);
      if (!mounted) return;
      final wrote = await celebrateMatch(context, ref, partner);
      if (!wrote && mounted) context.go('/live');
    } catch (_) {
      if (mounted) context.go('/matches');
    }
  }

  /// Passes on this person. Free calls go straight to the next one; others cost
  /// delts, so those ask first.
  Future<void> _skip() async {
    final keep = _choice == _Choice.add || _knewEachOther || !_met;
    if (!keep && !await _decide(_Choice.skip)) return;
    if (!mounted) return;
    if (widget.search.agreedCost == 0) {
      await _searchAgain(widget.search);
    } else {
      await _end();
    }
  }

  Future<void> _searchAgain(LiveSearch search) async {
    setState(() => _deciding = _leaving = true);
    await _hangUp();
    if (mounted) context.pushReplacement('/live/searching', extra: search);
  }

  Future<void> _report() async {
    setState(() => _leaving = true);
    await _hangUp();
    if (!mounted) return;
    final call = widget.direct;
    if (call != null) {
      return context.go('/matches/report/${call.partnerId}?matchId=${call.conversationId}');
    }
    context.pushReplacement('/live/report/${widget.partnerId}?sessionId=${widget.sessionId}');
  }

  Future<void> _block() async {
    final name = _name ?? 'this person';
    final sure = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Block $name?'),
        content: Text(
          'You will never be connected again, and they will not be told.'
          '${_ended ? '' : ' This also ends the call.'}',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text('Block', style: TextStyle(color: AppColors.danger)),
          ),
        ],
      ),
    );
    if (sure != true || !mounted) return;
    try {
      await ref.read(safetyApiProvider).blockUser(widget.partnerId!);
      if (mounted) setState(() => _leaving = true);
      await _hangUp();
      if (!mounted) return;
      _say('You blocked $name.');
      if (widget.direct != null) ref.read(matchesProvider.notifier).load();
      context.go(widget.direct != null ? '/matches' : '/live');
    } catch (err) {
      _say(getApiErrorMessage(err, 'Could not block $name'));
    }
  }

  void _say(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
  }

  String? get _name => _partner?.displayName ?? widget.direct?.partnerName;

  DiscoveryCard? get _partner {
    final id = widget.partnerId;
    return id == null ? null : ref.read(memberProvider(id)).value;
  }

  @override
  Widget build(BuildContext context) {
    final id = widget.partnerId;
    if (id != null) ref.watch(memberProvider(id));
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        _ended || _error != null ? _close() : _end();
      },
      child: _ended ? _afterCall() : _call(),
    );
  }

  Widget _call() {
    final partner = _room?.remoteParticipants.values.firstOrNull;
    final me = _room?.localParticipant;
    final live = !_connecting && _error == null;

    return Scaffold(
      backgroundColor: AppColors.ink,
      body: AnnotatedRegion<SystemUiOverlayStyle>(
        value: SystemUiOverlayStyle.light,
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (_connecting)
              const _CallMessage(title: 'Connecting…', busy: true)
            else if (_leaving)
              const _CallMessage(title: 'Leaving the call…', busy: true)
            else if (_error != null)
              _CallMessage(title: 'Call unavailable', message: _error)
            else if (partner == null)
              _CallMessage(
                title: _met
                    ? 'Waiting for ${_name ?? 'them'} to come back…'
                    : widget.direct != null
                        ? (widget.direct!.incoming ? 'Connecting to $_name…' : 'Calling $_name…')
                        : 'Waiting for them to join…',
                busy: true,
              )
            else
              _video(partner) ??
                  _CallMessage(
                    title: _name == null ? 'Their camera is off' : "$_name's camera is off",
                  ),
            SafeArea(
              child: Padding(
                padding: const EdgeInsets.all(AppSpacing.lg),
                child: Column(
                  children: [
                    if (live)
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(
                            child: Align(
                              alignment: Alignment.topLeft,
                              child: _met && widget.partnerId != null ? _partnerMenu() : null,
                            ),
                          ),
                          if (me != null)
                            ClipRRect(
                              borderRadius: BorderRadius.circular(AppRadius.lg),
                              child: SizedBox(
                                width: 108,
                                height: 156,
                                child: ColoredBox(
                                  color: const Color(0xFF3A2430),
                                  child: _video(me) ??
                                      const Icon(
                                        Icons.videocam_off_outlined,
                                        color: AppColors.white,
                                      ),
                                ),
                              ),
                            ),
                        ],
                      ),
                    const Spacer(),
                    if (live && _met && widget.direct == null) ...[
                      _addButton(),
                      const SizedBox(height: AppSpacing.lg),
                    ],
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      spacing: AppSpacing.md,
                      children: [
                        if (_error != null)
                          _ControlButton(
                            icon: Icons.close,
                            label: 'Close',
                            active: false,
                            onTap: _close,
                          )
                        else ...[
                          _ControlButton(
                            icon: _micEnabled ? Icons.mic_none : Icons.mic_off_outlined,
                            label: _micEnabled ? 'Mute' : 'Unmute',
                            active: _micEnabled,
                            onTap: _toggleMic,
                          ),
                          _ControlButton(
                            icon: _cameraEnabled
                                ? Icons.videocam_outlined
                                : Icons.videocam_off_outlined,
                            label: _cameraEnabled ? 'Camera off' : 'Camera on',
                            active: _cameraEnabled,
                            onTap: _toggleCamera,
                          ),
                          _ControlButton(
                            icon: Icons.call_end,
                            label: 'End call',
                            danger: true,
                            onTap: _end,
                          ),
                          if (live && widget.direct == null)
                            _ControlButton(
                              icon: Icons.skip_next_rounded,
                              label: 'Skip this person',
                              onTap: _deciding ? null : _skip,
                            ),
                        ],
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _partnerMenu() {
    return PopupMenuButton<VoidCallback>(
      tooltip: 'Report or block',
      onSelected: (action) => action(),
      itemBuilder: (_) => [
        PopupMenuItem(value: _report, child: const Text('Report and end call')),
        PopupMenuItem(value: _block, child: const Text('Block')),
      ],
      child: _Glass(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Flexible(
                child: Text(
                  _name ?? 'Your call',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTypography.h3.copyWith(color: AppColors.white),
                ),
              ),
              const SizedBox(width: 6),
              const Icon(Icons.more_horiz, color: AppColors.white, size: 22),
            ],
          ),
        ),
      ),
    );
  }

  Widget _addButton() {
    final name = _name ?? 'them';
    if (_knewEachOther || _matched || _choice == _Choice.add) {
      return _Glass(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
          child: Text(
            _knewEachOther
                ? '$name is one of your matches'
                : _matched
                    ? 'You added each other. Find $name in Matches.'
                    : 'You added $name',
            textAlign: TextAlign.center,
            style: AppTypography.bodyMedium.copyWith(color: AppColors.white),
          ),
        ),
      );
    }
    return FilledButton.icon(
      onPressed: _deciding ? null : () => _decide(_Choice.add),
      style: FilledButton.styleFrom(
        backgroundColor: AppColors.white,
        foregroundColor: AppColors.roseInk,
        disabledBackgroundColor: const Color(0xB3FFFFFF),
        disabledForegroundColor: AppColors.roseInk,
        minimumSize: const Size(0, 50),
        padding: const EdgeInsets.symmetric(horizontal: 22),
      ),
      icon: const Icon(Icons.favorite_rounded, size: 20),
      label: Text('Add $name', overflow: TextOverflow.ellipsis),
    );
  }

  Widget _afterCall() {
    final search = widget.search;
    final cost = ref.watch(callAllowanceProvider).value?.cost(random: search.isRandom) ??
        (search.isRandom ? search.agreedCost : interestCallCost);
    final balance = ref.watch(walletProvider).balance?.balance;
    final short = balance != null && balance < cost;
    final partner = _partner;
    final name = _name ?? 'them';
    final (title, message) = switch (_choice) {
      null when _knewEachOther => ('Your call has ended', '$name is one of your matches.'),
      null => (
          'Want to talk to $name again?',
          'You can message each other if you both say yes. If only one of you does, '
              'the other never finds out.',
        ),
      _Choice.add when _matched => ('You added each other', 'Find $name in your matches.'),
      _Choice.add => (
          'You added $name',
          'If they add you too, they will show up in your matches.',
        ),
      _Choice.skip => ('Skipped', 'You and $name will not be put in touch.'),
    };
    return Scaffold(
      body: ScreenBackdrop(
        tone: BackdropTone.live,
        child: CustomScrollView(
          slivers: [
            SliverFillRemaining(
              hasScrollBody: false,
              child: Padding(
                padding: const EdgeInsets.all(AppSpacing.xl),
                child: Column(
                  children: [
                    const Spacer(),
                    DeltaAvatar(
                      name: partner?.displayName ?? '?',
                      uri: partner?.photos.firstOrNull?.url,
                      size: 148,
                    ),
                    const SizedBox(height: AppSpacing.xl),
                    Text(title, textAlign: TextAlign.center, style: AppTypography.display),
                    const SizedBox(height: AppSpacing.md),
                    Text(
                      message,
                      textAlign: TextAlign.center,
                      style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                    ),
                    const Spacer(),
                    if (_choice == null && !_knewEachOther) ...[
                      PrimaryButton(
                        title: 'Add $name',
                        iconLeft: Icons.favorite_rounded,
                        loading: _deciding,
                        onPressed: () => _decide(_Choice.add),
                      ),
                      const SizedBox(height: AppSpacing.md),
                      _quietButton('Skip', () => _decide(_Choice.skip)),
                    ] else ...[
                      PrimaryButton(
                        title: short
                            ? 'Top up for another call'
                            : cost == 0
                                ? 'Meet someone else'
                                : 'Meet someone else, $cost delts',
                        tone: ButtonTone.live,
                        loading: _deciding,
                        onPressed: short ? () => context.push('/live/packages') : () => _searchAgain(search.at(cost)),
                      ),
                      const SizedBox(height: AppSpacing.md),
                      _quietButton('Done', () => context.go('/live')),
                    ],
                    if (widget.partnerId != null) ...[
                      const SizedBox(height: AppSpacing.md),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          _safetyButton('Report', _report),
                          _safetyButton('Block', _block),
                        ],
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _quietButton(String label, VoidCallback onTap) {
    return OutlinedButton(
      onPressed: _deciding ? null : onTap,
      style: OutlinedButton.styleFrom(
        minimumSize: const Size.fromHeight(54),
        side: BorderSide(color: AppColors.surface3),
        foregroundColor: AppColors.textPrimary,
        textStyle: AppTypography.bodyMedium,
      ),
      child: Text(label),
    );
  }

  Widget _safetyButton(String label, VoidCallback onTap) {
    return TextButton(
      onPressed: onTap,
      style: TextButton.styleFrom(
        foregroundColor: AppColors.textSecondary,
        textStyle: AppTypography.bodyMedium,
      ),
      child: Text(label),
    );
  }

  /// Their video, or null while their camera is off.
  Widget? _video(Participant participant) {
    final track = participant.videoTrackPublications
        .where((p) => p.track is VideoTrack && !p.muted)
        .firstOrNull
        ?.track as VideoTrack?;
    return track == null ? null : VideoTrackRenderer(track, fit: VideoViewFit.cover);
  }
}

class _CallMessage extends StatelessWidget {
  const _CallMessage({required this.title, this.message, this.busy = false});

  final String title;
  final String? message;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (busy) ...[
              const CircularProgressIndicator(color: AppColors.white),
              const SizedBox(height: AppSpacing.lg),
            ],
            Text(
              title,
              textAlign: TextAlign.center,
              style: AppTypography.h2.copyWith(color: AppColors.white),
            ),
            if (message != null) ...[
              const SizedBox(height: AppSpacing.sm),
              Text(
                message!,
                textAlign: TextAlign.center,
                style: AppTypography.body.copyWith(color: const Color(0xCCFFFFFF)),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _ControlButton extends StatelessWidget {
  const _ControlButton({
    required this.icon,
    required this.label,
    required this.onTap,
    this.active = true,
    this.danger = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onTap;
  final bool active;
  final bool danger;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: label,
      onPressed: onTap,
      style: IconButton.styleFrom(
        fixedSize: const Size.square(64),
        backgroundColor: danger
            ? AppColors.dangerFill
            : active
                ? const Color(0xB34A3843)
                : AppColors.white,
        disabledBackgroundColor: const Color(0x804A3843),
        disabledForegroundColor: const Color(0x99FFFFFF),
        foregroundColor: danger || active ? AppColors.white : AppColors.ink,
      ),
      icon: Icon(icon, size: 28),
    );
  }
}

/// A small see-through panel over the video.
class _Glass extends StatelessWidget {
  const _Glass({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(AppRadius.full);
    return ClipRRect(
      borderRadius: radius,
      child: BackdropFilter(
        filter: AppShadows.blur,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: const Color(0x99241019),
            borderRadius: radius,
            border: Border.all(color: const Color(0x33FFFFFF)),
          ),
          child: child,
        ),
      ),
    );
  }
}
