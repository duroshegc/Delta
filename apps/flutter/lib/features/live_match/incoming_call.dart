import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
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
import '../matches_chat/matches_provider.dart';
import 'live_match_api.dart';
import 'ringtone.dart';

/// Listens for what matches send while the app is open: calls, which it shows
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

  /// While ringing, so it stops soon after the caller gives up.
  static const _lookWhileRinging = Duration(seconds: 3);

  WebSocketChannel? _socket;
  Timer? _timer;
  IncomingCall? _call;
  late final Ringtone _ringtone;

  /// Declined or answered here. The server may still list it for a moment.
  final _handled = <String>{};
  bool _listening = false;
  bool _answering = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _ringtone = ref.read(ringtoneProvider);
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
      final call = await ref.read(liveMatchApiProvider).incomingCall();
      if (!mounted || !_listening) return;
      _show(call);
      if (_socket == null) await _openSocket();
    } catch (_) {
      // Offline, most likely. Looked at again shortly.
    }
    if (!mounted || !_listening) return;
    _timer?.cancel();
    _timer = Timer(_call == null ? _lookEvery : _lookWhileRinging, _look);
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
          // Any news about a call from a match: ask what is ringing now.
          if ((data['session'] as Map?)?['mode'] == 'direct') _look();
        } on FormatException {
          // Not one of ours.
        }
      },
      onError: (_) => lost(),
      onDone: lost,
      cancelOnError: true,
    );
  }

  void _show(IncomingCall? call) {
    final path = ref.read(appRouterProvider).routerDelegate.currentConfiguration.uri.path;
    // Already talking to someone, or about to.
    final busy = path == '/call' || path.startsWith('/live/');
    final next = call == null || busy || _handled.contains(call.sessionId) ? null : call;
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
      final token = await ref.read(liveMatchApiProvider).createLiveKitToken(call.sessionId);
      if (!mounted) return;
      _close(call);
      ref.read(appRouterProvider).push(
            '/call',
            extra: DirectCall(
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

  void _decline(IncomingCall call) {
    _close(call);
    // If this fails the call just rings out on the other side.
    ref.read(liveMatchApiProvider).leave(call.sessionId).ignore();
  }

  void _close(IncomingCall call) {
    _ringtone.stop();
    _handled.add(call.sessionId);
    setState(() => _call = null);
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(authProvider.select((auth) => auth.status), (_, _) => _update());
    final call = _call;
    return Stack(
      fit: StackFit.expand,
      children: [
        ExcludeSemantics(excluding: call != null, child: widget.child),
        if (call != null)
          IncomingCallView(
            name: call.callerName,
            photoUrl: call.callerPhotoUrl,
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
    this.answering = false,
    this.error,
    required this.onAnswer,
    required this.onDecline,
  });

  final String name;
  final String? photoUrl;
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
                    error ?? (answering ? 'Connecting…' : 'is calling you'),
                    textAlign: TextAlign.center,
                    style: AppTypography.body.copyWith(
                      fontSize: 17,
                      color: const Color(0xCCFFFFFF),
                    ),
                  ),
                ),
                const Spacer(flex: 2),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                  children: [
                    _RoundButton(
                      icon: Icons.call_end,
                      label: 'Decline',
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
