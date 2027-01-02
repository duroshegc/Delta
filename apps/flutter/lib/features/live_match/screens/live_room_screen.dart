import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:livekit_client/livekit_client.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/telemetry.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/avatar.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../../discovery/discovery_provider.dart';
import '../../discovery/screens/match_screen.dart';
import '../../discovery/widgets/member_profile_sheet.dart';
import '../../matches_chat/matches_provider.dart';
import '../../safety/safety_api.dart';
import '../../wallet/wallet_provider.dart';
import '../call_allowance.dart';
import '../call_pip.dart';
import '../call_stage.dart';
import '../camera_check.dart';
import '../live_match_api.dart';
import '../ongoing_call.dart';

class LiveRoomScreen extends ConsumerStatefulWidget {
  const LiveRoomScreen({
    super.key,
    required this.sessionId,
    required this.token,
    required this.serverUrl,
    this.partnerId,
    this.direct,
  });

  final String sessionId;
  final String token;
  final String serverUrl;
  final String? partnerId;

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
  bool _frontCamera = true;

  /// Yourself on the whole screen and the other person in the corner.
  bool _swapped = false;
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

  /// The call in a small window over other apps.
  late final CallPip _pip;
  bool _small = false;

  /// While they read about the camera check.
  bool _asking = false;
  bool _cameraPaused = false;
  (bool, String?, String)? _pipTold;

  /// Looks for nudity on your own camera, once it is on.
  late final _cameraCheck = CameraCheck(
    capture: _ownPicture,
    model: ref.read(cameraModelProvider),
    send: (look) => _api.sendCameraCheck(widget.sessionId, look.score, look.picture),
  );

  @override
  void initState() {
    super.initState();
    _api = ref.read(liveMatchApiProvider);
    _pip = ref.read(callPipProvider)
      ..onChanged = _onPip
      // Like hanging up: nobody is looking at the call any more.
      ..onClosed = () {
        if (mounted && !_ended && !_leaving) _end();
      };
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
    _pip
      ..onChanged = null
      ..onClosed = null
      ..allow(false);
    _cameraCheck.stop();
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
      if (mounted) {
        ref.read(telemetryProvider).event('call_started', {'with_match': '${widget.direct != null}'});
      }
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
    final micOn = await _tryEnable(() => room.localParticipant?.setMicrophoneEnabled(true));
    if (!mounted) {
      await room.disconnect();
      return;
    }
    setState(() => _micEnabled = micOn);
    // They hear each other while the question about the camera is open.
    if (!await _mayShow() || _room != room) return;
    final cameraOn = await _tryEnable(() => room.localParticipant?.setCameraEnabled(true));
    if (!mounted) {
      await room.disconnect();
      return;
    }
    setState(() => _cameraEnabled = cameraOn);
    _cameraCheck.start();
  }

  /// Whether your camera may go on. Asks the first time.
  Future<bool> _mayShow() async {
    if (_asking) return false;
    _asking = true;
    final agreed = await askForCamera(context, ref);
    _asking = false;
    return agreed && mounted && !_ended && !_leaving;
  }

  /// Null while your camera is off.
  Future<Uint8List?> _ownPicture() async {
    final me = _room?.localParticipant;
    final track = me == null || _ended || _leaving ? null : _track(me);
    return track == null ? null : capturePicture(track.mediaStreamTrack.id!, 'local');
  }

  Future<void> _onPip(bool on, bool camera) async {
    if (!mounted) return;
    if (CallPip.showsOurScreen) {
      // An open menu or profile would fill the small window.
      final here = ModalRoute.of(context);
      if (on && here != null && !here.isCurrent) {
        Navigator.of(context).popUntil((route) => route == here);
      }
      setState(() => _small = on);
      if (widget.direct != null) ref.read(ongoingCallProvider.notifier).overApps(on);
    }
    // Rather no picture for them than one that is stuck.
    if (on && !camera && _cameraEnabled) {
      _cameraPaused = true;
      await _tryEnable(() => _room?.localParticipant?.setCameraEnabled(false));
    } else if (!on && _cameraPaused) {
      _cameraPaused = false;
      final works = await _tryEnable(() => _room?.localParticipant?.setCameraEnabled(true));
      if (mounted && !works) setState(() => _cameraEnabled = false);
    }
  }

  /// Tells the phone what the small window would show if they left now.
  void _tellPip() {
    final live = !_connecting && !_leaving && !_ended && _error == null;
    final partner = live ? _room?.remoteParticipants.values.firstOrNull : null;
    final track = partner == null ? null : _track(partner);
    final name = _name ?? 'Your call';
    final now = (
      live,
      track?.mediaStreamTrack.id,
      partner == null ? 'Waiting for ${_name ?? 'them'}…' : '$name\nCamera is off',
    );
    if (now == _pipTold) return;
    _pipTold = now;
    _pip.allow(now.$1, trackId: now.$2, label: now.$3);
  }

  /// Back leaves the call open: with a match in a corner of the app, and otherwise
  /// in the small window over other apps where there is one.
  Future<void> _back() async {
    if (_ended || _error != null) return _close();
    if (widget.direct != null) return _shrink();
    if (!await _pip.open() && mounted) await _end();
  }

  void _shrink() {
    HapticFeedback.selectionClick();
    ref.read(ongoingCallProvider.notifier).shrink();
  }

  /// In a corner of the app, or on the way back from there.
  bool get _inCorner {
    final view = ref.read(ongoingCallProvider)?.view;
    return widget.direct != null && view != null && view != CallView.full;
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
    if (next && !await _mayShow()) return;
    _cameraCheck.start();
    setState(() => _cameraEnabled = next);
    try {
      await _room?.localParticipant?.setCameraEnabled(next);
    } catch (_) {
      if (mounted) setState(() => _cameraEnabled = !next);
    }
  }

  Future<void> _flipCamera() async {
    final track = _room?.localParticipant?.videoTrackPublications.firstOrNull?.track;
    if (track is! LocalVideoTrack) return;
    final front = !_frontCamera;
    try {
      await track.setCameraPosition(front ? CameraPosition.front : CameraPosition.back);
      if (mounted) setState(() => _frontCamera = front);
    } catch (_) {
      _say('Could not switch the camera');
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
    if (_asking) Navigator.of(context).popUntil((route) => route is! PopupRoute);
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
    // From the corner it only disappears: they are in the middle of something else.
    if (_inCorner) {
      if (!gaveUp) _say('Your call with ${call.partnerName} has ended');
    } else {
      context.go('/matches/chat/${call.conversationId}');
    }
    ref.read(ongoingCallProvider.notifier).close();
  }

  /// Leaves this screen for where the call came from.
  void _close() => widget.direct != null ? _backToChat() : context.go('/live');

  /// Hangs up for both people.
  Future<void> _hangUp() async {
    // The server also hears it from LiveKit, but a new call has to wait for it.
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
    ref.read(telemetryProvider).event('match', {'from': 'call'});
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

  Future<void> _report() async {
    setState(() => _leaving = true);
    await _hangUp();
    if (!mounted) return;
    final call = widget.direct;
    if (call != null) {
      context.go('/matches/report/${call.partnerId}?matchId=${call.conversationId}');
      return ref.read(ongoingCallProvider.notifier).close();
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
      if (widget.direct != null) ref.read(ongoingCallProvider.notifier).close();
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
    if (widget.direct != null) ref.watch(ongoingCallProvider);
    _tellPip();
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _back();
      },
      child: _ended ? _afterCall() : _call(),
    );
  }

  Widget _call() {
    final partner = _room?.remoteParticipants.values.firstOrNull;
    final me = _room?.localParticipant;
    final live = !_connecting && !_leaving && _error == null;
    // Nobody to put in the corner until they are here.
    final swapped = _swapped && live && partner != null && me != null;
    final theirs = live && partner != null ? _video(partner) : null;
    final mine = live && me != null ? _video(me) : null;
    final video = swapped ? mine : theirs;

    final theirsOff =
        _CallMessage(title: _name == null ? 'Their camera is off' : "$_name's camera is off");
    final Widget scene;
    if (_connecting) {
      scene = const _CallMessage(title: 'Connecting…', busy: true);
    } else if (_leaving) {
      scene = const _CallMessage(title: 'Leaving the call…', busy: true);
    } else if (_error != null) {
      scene = _CallMessage(title: 'Call unavailable', message: _error);
    } else if (partner == null) {
      scene = _CallMessage(
        title: _met
            ? 'Waiting for ${_name ?? 'them'} to come back…'
            : widget.direct != null
                ? (widget.direct!.incoming ? 'Connecting to $_name…' : 'Calling $_name…')
                : 'Waiting for them to join…',
        busy: true,
      );
    } else if (swapped) {
      scene = video ?? const _CallMessage(title: 'Your camera is off');
    } else {
      scene = video ?? theirsOff;
    }

    // A small window shows only them.
    final bare = _small || _inCorner;
    final small = theirs ??
        FittedBox(child: SizedBox(width: 300, child: swapped ? theirsOff : scene));

    return Scaffold(
      backgroundColor: AppColors.ink,
      body: AnnotatedRegion<SystemUiOverlayStyle>(
        value: SystemUiOverlayStyle.light,
        child: CallStage(
          video: bare ? small : scene,
          bare: bare,
          onShrink: widget.direct != null && live ? _shrink : null,
          canHide: video != null,
          person: live && _met && widget.partnerId != null
              ? CallPerson(
                  name: _name ?? 'Your call',
                  card: _partner,
                  onOpen: _partner == null ? null : () => showMemberProfile(context, _partner!),
                  menu: _partnerMenu(),
                )
              : null,
          inset: live && me != null
              ? CallInset(
                  video: swapped ? theirs : mine,
                  muted: !swapped && !_micEnabled,
                  offLabel: swapped ? 'Their camera is off' : 'Your camera is off',
                  swapLabel: swapped ? 'Show ${_name ?? 'them'} full screen' : 'Show yourself full screen',
                  onSwap: partner == null || (!swapped && mine == null)
                      ? null
                      : () {
                          HapticFeedback.selectionClick();
                          setState(() => _swapped = !_swapped);
                        },
                )
              : null,
          notice: live && _met && widget.direct == null ? _addButton() : null,
          controls: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (live && _cameraEnabled)
                Padding(
                  padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                  child: Text(
                    'Your camera is checked for nudity',
                    style: AppTypography.caption.copyWith(color: AppColors.white),
                  ),
                ),
              CallControls([
            if (_error != null)
              CallControl(icon: Icons.close_rounded, label: 'Close', onTap: _close)
            else ...[
              CallControl(
                icon: _micEnabled ? Icons.mic_rounded : Icons.mic_off_rounded,
                label: _micEnabled ? 'Mute' : 'Unmute',
                off: !_micEnabled,
                onTap: live ? _toggleMic : null,
              ),
              CallControl(
                icon: _cameraEnabled ? Icons.videocam_rounded : Icons.videocam_off_rounded,
                label: _cameraEnabled ? 'Camera' : 'Camera off',
                off: !_cameraEnabled,
                onTap: live ? _toggleCamera : null,
              ),
              CallControl(
                icon: Icons.cameraswitch_rounded,
                label: 'Flip',
                onTap: live && _cameraEnabled ? _flipCamera : null,
              ),
              CallControl(
                icon: Icons.call_end_rounded,
                label: 'End',
                danger: true,
                onTap: _end,
              ),
            ],
              ]),
            ],
          ),
        ),
      ),
    );
  }

  Widget _partnerMenu() {
    return PopupMenuButton<VoidCallback>(
      tooltip: 'Report or block',
      onSelected: (action) => action(),
      icon: const Icon(Icons.more_vert_rounded, color: AppColors.white),
      itemBuilder: (_) => [
        PopupMenuItem(value: _report, child: const Text('Report and end call')),
        PopupMenuItem(value: _block, child: const Text('Block')),
      ],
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
        backgroundColor: AppColors.primary,
        foregroundColor: AppColors.white,
        disabledBackgroundColor: AppColors.primary.withValues(alpha: 0.6),
        disabledForegroundColor: AppColors.white,
        minimumSize: const Size(0, 50),
        padding: const EdgeInsets.symmetric(horizontal: 22),
      ),
      icon: const Icon(Icons.favorite_rounded, size: 20),
      label: Text('Add $name', overflow: TextOverflow.ellipsis),
    );
  }

  Widget _afterCall() {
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
                        title: "See who's here",
                        tone: ButtonTone.live,
                        onPressed: () => context.go('/live'),
                      ),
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

  /// Null while their camera is off.
  VideoTrack? _track(Participant participant) => participant.videoTrackPublications
      .where((p) => p.track is VideoTrack && !p.muted)
      .firstOrNull
      ?.track as VideoTrack?;

  Widget? _video(Participant participant) {
    final track = _track(participant);
    return track == null
        ? null
        // The renderer takes taps on your own camera, to focus it. Here they
        // swap the pictures or hide the controls.
        : IgnorePointer(
            child: VideoTrackRenderer(
              track,
              // The same picture wherever it moves to: starting it again would
              // show black for a moment.
              key: GlobalObjectKey(track),
              fit: VideoViewFit.cover,
            ),
          );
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
