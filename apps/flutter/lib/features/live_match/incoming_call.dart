import 'dart:async';
import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import '../../core/api/api_errors.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';
import '../../navigation/app_router.dart';
import '../../shared/widgets/avatar.dart';
import '../auth/auth_provider.dart';
import '../discovery/discovery_provider.dart';
import '../matches_chat/matches_provider.dart';
import '../profile/shared_interests.dart';
import 'call_ring.dart';
import 'call_stage.dart';
import 'live_match_api.dart';
import 'ongoing_call.dart';
import 'ringtone.dart';
import 'surprise_calls.dart';

/// Listens for what others send while the app is open: calls, which it shows
/// over whatever screen is up, and messages, which it hands to the chats.
class IncomingCallLayer extends ConsumerStatefulWidget {
  const IncomingCallLayer({super.key, required this.child});

  final Widget child;

  @override
  ConsumerState<IncomingCallLayer> createState() => _IncomingCallLayerState();
}

class _IncomingCallLayerState extends ConsumerState<IncomingCallLayer>
    with WidgetsBindingObserver {
  /// Calls normally arrive over the socket. This finds the ones it missed.
  static const _lookEvery = Duration(seconds: 15);

  /// While open to surprise calls. The server takes 12 seconds of silence for
  /// a closed app, and stops ringing it.
  static const _lookWhileOpen = Duration(seconds: 5);

  /// While ringing, so it stops soon after the caller gives up.
  static const _lookWhileRinging = Duration(seconds: 3);

  WebSocketChannel? _socket;
  Timer? _timer;
  IncomingCall? _call;
  late final Ringtone _ringtone;

  /// Declined or answered here. The server may still list it for a moment.
  final _handled = <String>{};

  /// The phone itself rings for these, so Delta stays quiet.
  final _ringOutside = <String>{};

  /// Answered on the phone's own call screen, and to be connected here.
  String? _answered;
  bool _listening = false;
  bool _answering = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _ringtone = ref.read(ringtoneProvider);
    ref.read(callRingProvider).start(
      onAnswered: (sessionId) {
        _ringOutside.remove(sessionId);
        _answered = sessionId;
        if (_listening) _look();
      },
      onRinging: (sessionId, ringing) {
        ringing ? _ringOutside.add(sessionId) : _ringOutside.remove(sessionId);
        if (ringing && _call?.sessionId == sessionId && !_answering) _show(null);
      },
    );
    _update();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _stop();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => _update();

  void _update() {
    final life = WidgetsBinding.instance.lifecycleState;
    final open = life == null ||
        life == AppLifecycleState.resumed ||
        life == AppLifecycleState.inactive;
    final wanted = open && ref.read(authProvider).status == AuthStatus.authenticated;
    if (wanted == _listening) return;
    if (!wanted) {
      _stop();
      if (mounted) setState(() => _call = null);
      return;
    }
    _listening = true;
    _look();
  }

  void _stop() {
    _ringtone.stop();
    _listening = false;
    _timer?.cancel();
    _socket?.sink.close();
    _socket = null;
  }

  Future<void> _look() async {
    _timer?.cancel();
    try {
      // First, because it also renews an expired session for the socket.
      final surprises = ref.read(surpriseCallsProvider.notifier);
      final since = surprises.changes;
      final life = WidgetsBinding.instance.lifecycleState;
      final (:call, :openUntil) = await ref.read(liveMatchApiProvider).checkIn(
            ready: !_busy && (life == null || life == AppLifecycleState.resumed),
          );
      if (!mounted || !_listening) return;
      surprises.sync(openUntil, since: since);
      _show(call);
      if (_socket == null) await _openSocket();
    } catch (_) {
      // Offline, most likely. Looked at again shortly.
    }
    if (!mounted || !_listening) return;
    _timer?.cancel();
    _timer = Timer(
      _call != null
          ? _lookWhileRinging
          : ref.read(surpriseCallsProvider) != null
              ? _lookWhileOpen
              : _lookEvery,
      _look,
    );
  }

  Future<void> _openSocket() async {
    final uri = await ref.read(liveMatchApiProvider).eventUri();
    if (!mounted || !_listening || _socket != null) return;
    final socket = _socket = WebSocketChannel.connect(uri);
    void lost() {
      if (identical(_socket, socket)) _socket = null;
    }

    // Reported here as well as on the stream; the stream is enough.
    socket.ready.ignore();
    socket.stream.listen(
      (event) {
        try {
          final data = jsonDecode('$event');
          if (data is! Map) return;
          if (data['message'] case final Map<String, dynamic> message) {
            ref.read(matchesProvider.notifier).receive(message);
          }
          if (data['updated'] case final Map<String, dynamic> message) {
            ref.read(matchesProvider.notifier).update(message);
          }
          if (data case {'type': final String type, 'chat': final Map<String, dynamic> chat}) {
            ref.read(matchesProvider.notifier).chatEvent(type, chat);
          }
          // A new match, or one from while nothing was listening.
          if (data['type'] case 'match' || 'connected') {
            ref.read(matchesProvider.notifier).load();
          }
          // Any news about a call: ask what is ringing now.
          if (data['type'] == 'surprise_call' ||
              (data['session'] as Map?)?['mode'] == 'direct') {
            _look();
          }
        } on FormatException {
          // Not one of ours.
        }
      },
      onError: (_) => lost(),
      onDone: lost,
      cancelOnError: true,
    );
  }

  /// Already talking to someone, or about to.
  bool get _busy {
    final path = ref.read(appRouterProvider).routerDelegate.currentConfiguration.uri.path;
    return ref.read(ongoingCallProvider) != null || path.startsWith('/live/');
  }

  void _show(IncomingCall? call) {
    // Once answered it no longer rings, but it is still being connected.
    if (_answering) return;
    final next = call == null ||
            _busy ||
            _handled.contains(call.sessionId) ||
            _ringOutside.contains(call.sessionId)
        ? null
        : call;
    final answered = next != null && next.sessionId == _answered;
    _answered = null;
    if (answered) {
      _ringtone.stop();
      setState(() {
        _call = next;
        _error = null;
      });
      FocusManager.instance.primaryFocus?.unfocus();
      _answer(next);
      return;
    }
    if (next?.sessionId == _call?.sessionId) {
      if (next != null) HapticFeedback.vibrate();
      return;
    }
    setState(() {
      _call = next;
      _error = null;
      _answering = false;
    });
    if (next == null) {
      _ringtone.stop();
    } else {
      _ringtone.start();
      FocusManager.instance.primaryFocus?.unfocus();
      HapticFeedback.vibrate();
    }
  }

  Future<void> _answer(IncomingCall call) async {
    setState(() => _answering = true);
    try {
      // First, so that it is not heard in the call.
      await _ringtone.stop();
      if (call.surprise) return await _answerSurprise(call);
      final token = await ref.read(liveMatchApiProvider).createLiveKitToken(call.sessionId);
      if (!mounted) return;
      _close(call);
      ref.read(ongoingCallProvider.notifier).start(
            DirectCall(
              sessionId: call.sessionId,
              conversationId: call.conversationId,
              partnerId: call.callerId,
              partnerName: call.callerName,
              token: token,
              incoming: true,
            ),
          );
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _answering = false;
        _error = getApiErrorMessage(err, 'Could not answer. Try again.');
      });
    }
  }

  Future<void> _answerSurprise(IncomingCall call) async {
    final api = ref.read(liveMatchApiProvider);
    final session = await api.answerSurprise(call.sessionId);
    final LiveKitTokenResult token;
    try {
      token = await api.createLiveKitToken(session.sessionId);
      if (token.url.isEmpty || token.url == 'development') {
        throw StateError('Video calls are not set up on this server');
      }
    } catch (_) {
      // Don't leave them waiting for a call nobody is in.
      api.leave(session.sessionId).ignore();
      rethrow;
    }
    if (!mounted) return api.leave(session.sessionId).ignore();
    final me = ref.read(authProvider).user?.id;
    _close(call);
    ref.read(appRouterProvider).go(
      '/live/room',
      extra: {
        'sessionId': session.sessionId,
        'token': token.token,
        'serverUrl': token.url,
        'partnerId': session.participants.where((id) => id != me).firstOrNull,
        'search': const LiveSearch.random(),
      },
    );
  }

  void _decline(IncomingCall call) {
    _close(call);
    if (call.surprise) {
      ref.read(liveMatchApiProvider).declineSurprise(call.sessionId).ignore();
      return;
    }
    // If this fails the call just rings out on the other side.
    ref.read(liveMatchApiProvider).leave(call.sessionId).ignore();
  }

  void _close(IncomingCall call) {
    _ringtone.stop();
    _handled.add(call.sessionId);
    if (!call.surprise) ref.read(callRingProvider).end(call.sessionId);
    setState(() {
      _call = null;
      _answering = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(authProvider.select((auth) => auth.status), (_, _) => _update());
    ref.listen(surpriseCallsProvider.select((until) => until != null), (_, open) {
      if (open && _listening) _look();
    });
    final call = _call;
    return Stack(
      fit: StackFit.expand,
      children: [
        ExcludeSemantics(excluding: call != null, child: widget.child),
        if (call != null)
          IncomingCallView(
            name: call.callerName,
            photoUrl: call.callerPhotoUrl,
            surprise: call.surprise,
            hint: call.hint,
            shared: sharedInterests(ref, call.hint?.interests ?? const []),
            answering: _answering,
            error: _error,
            onAnswer: () => _answer(call),
            onDecline: () => _decline(call),
          ),
      ],
    );
  }
}

/// The ringing screen. It sits above the navigator, so nothing in it may need
/// an Overlay (tooltips, menus).
class IncomingCallView extends StatelessWidget {
  const IncomingCallView({
    super.key,
    required this.name,
    this.photoUrl,
    this.surprise = false,
    this.hint,
    this.shared = const [],
    this.answering = false,
    this.error,
    required this.onAnswer,
    required this.onDecline,
  });

  final String name;
  final String? photoUrl;
  final bool surprise;
  final CallerHint? hint;

  /// Interests the caller has in common with you.
  final List<String> shared;
  final bool answering;
  final String? error;
  final VoidCallback onAnswer;
  final VoidCallback onDecline;

  @override
  Widget build(BuildContext context) {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Material(
        color: AppColors.ink,
        child: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.xl),
            child: Column(
              children: [
                const Spacer(),
                if (surprise)
                  CircleAvatar(
                    radius: 84,
                    backgroundColor: AppColors.live,
                    child: const Icon(Icons.shuffle_rounded, size: 72, color: AppColors.white),
                  )
                else
                  DeltaAvatar(name: name, uri: photoUrl, size: 168),
                const SizedBox(height: AppSpacing.xl),
                Text(
                  name,
                  textAlign: TextAlign.center,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: AppTypography.display.copyWith(color: AppColors.white),
                ),
                const SizedBox(height: AppSpacing.sm),
                Semantics(
                  liveRegion: true,
                  child: Text(
                    error ??
                        (answering
                            ? 'Connecting…'
                            : surprise
                                ? 'Someone wants to meet you. Free to answer.'
                                : 'is calling you'),
                    textAlign: TextAlign.center,
                    style: AppTypography.body.copyWith(
                      fontSize: 17,
                      color: const Color(0xCCFFFFFF),
                    ),
                  ),
                ),
                if (hint case final hint?) ...[
                  const SizedBox(height: AppSpacing.xl),
                  Text(
                    [
                      '${hint.age} years old',
                      if (describePlace(city: hint.city, country: hint.country) case final place
                          when place.isNotEmpty)
                        place,
                      if (hint.verified) 'Verified',
                    ].join(' · '),
                    textAlign: TextAlign.center,
                    style: AppTypography.h3.copyWith(color: AppColors.white),
                  ),
                  const SizedBox(height: AppSpacing.md),
                  CallFacts(
                    shared: shared,
                    interests: hint.interests,
                    languages: hint.languages,
                    intent: hint.intent,
                    alignment: WrapAlignment.center,
                  ),
                ],
                const Spacer(flex: 2),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                  children: [
                    _RoundButton(
                      icon: Icons.call_end,
                      label: surprise ? 'Not now' : 'Decline',
                      color: AppColors.dangerFill,
                      onTap: onDecline,
                    ),
                    _RoundButton(
                      icon: Icons.videocam_rounded,
                      label: 'Answer',
                      color: AppColors.live,
                      onTap: answering ? null : onAnswer,
                    ),
                  ],
                ),
                const SizedBox(height: AppSpacing.xl),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _RoundButton extends StatelessWidget {
  const _RoundButton({
    required this.icon,
    required this.label,
    required this.color,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final Color color;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: label,
      excludeSemantics: true,
      onTap: onTap,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Material(
            color: color,
            shape: const CircleBorder(),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: onTap,
              child: SizedBox.square(
                dimension: 76,
                child: Icon(icon, size: 34, color: AppColors.white),
              ),
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          Text(label, style: AppTypography.bodyMedium.copyWith(color: AppColors.white)),
        ],
      ),
    );
  }
}
