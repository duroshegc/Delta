import 'dart:async';
import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/avatar.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../live_match_api.dart';

/// Says hello to someone and waits for them to say it back.
class LiveHelloScreen extends ConsumerStatefulWidget {
  const LiveHelloScreen({super.key, required this.person, required this.agreedCost, this.planned = false});

  final LivePerson person;

  /// The delts the member was shown.
  final int agreedCost;

  /// You two agreed on this call earlier. It is free.
  final bool planned;

  @override
  ConsumerState<LiveHelloScreen> createState() => _LiveHelloScreenState();
}

class _LiveHelloScreenState extends ConsumerState<LiveHelloScreen>
    with SingleTickerProviderStateMixin {
  late final AnimationController _pulse;
  late final LiveMatchApi _api;
  Timer? _tick;
  Timer? _poll;
  WebSocketChannel? _socket;
  String? _ticketId;
  DateTime? _until;
  bool _done = false;

  String get _name => widget.person.name;

  @override
  void initState() {
    super.initState();
    _api = ref.read(liveMatchApiProvider);
    _pulse = AnimationController(vsync: this, duration: const Duration(milliseconds: 1200))
      ..repeat();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
    _sayHello();
  }

  @override
  void dispose() {
    // Leaving by any route (including system back) takes the hello back, and
    // with it the delts the server holds.
    if (!_done && _ticketId != null) _api.cancel(_ticketId!).ignore();
    _pulse.dispose();
    _tick?.cancel();
    _poll?.cancel();
    _socket?.sink.close();
    super.dispose();
  }

  Future<void> _sayHello() async {
    try {
      final result = await _api.hello(widget.person.userId, agreedCost: widget.agreedCost);
      if (!mounted) {
        final session = result.session;
        (session == null ? _api.cancel(result.ticket.id) : _api.leave(session.sessionId)).ignore();
        return;
      }
      setState(() {
        _ticketId = result.ticket.id;
        _until = DateTime.tryParse(result.ticket.expiresAt)?.toLocal();
      });
      _handle(result);
      if (_done) return;
      _poll = Timer.periodic(const Duration(seconds: 2), (_) async {
        try {
          final next = await _api.status(result.ticket.id);
          if (mounted) _handle(next);
        } catch (_) {
          // Asked again shortly.
        }
      });
      _listen(result.ticket.id).ignore();
    } catch (err) {
      _giveUp(getApiErrorMessage(err, 'Could not say hello. Try again.'));
    }
  }

  void _handle(LiveMatchResult result) {
    if (result.session case final session?) {
      _start(session);
    } else if (result.ticket.status != 'searching') {
      _giveUp(widget.planned
          ? "$_name isn't here yet. Try again in a few minutes."
          : "$_name didn't answer. Say hello to someone else.");
    }
  }

  /// They said hello back.
  Future<void> _start(LiveSession session) async {
    if (_done || !mounted) return;
    _done = true;
    _poll?.cancel();
    HapticFeedback.mediumImpact();
    try {
      final token = await _api.join(session.sessionId);
      if (!mounted) return _api.leave(session.sessionId).ignore();
      context.pushReplacement('/live/room', extra: {
        'sessionId': session.sessionId,
        'token': token.token,
        'serverUrl': token.url,
        'partnerId': widget.person.userId,
      });
    } catch (err) {
      _done = false;
      _ticketId = null;
      _giveUp(getApiErrorMessage(err, 'Could not start the call. You have not been charged.'));
    }
  }

  void _giveUp(String message) {
    if (_done || !mounted) return;
    _done = true;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
    context.pop();
  }

  /// Faster than asking, where it gets through.
  Future<void> _listen(String ticketId) async {
    final uri = await _api.eventUri(ticketId: ticketId);
    if (!mounted || _done) return;
    final socket = _socket = WebSocketChannel.connect(uri);
    socket.ready.ignore();
    socket.stream.listen((event) {
      try {
        final data = jsonDecode('$event');
        if (data case {'session': final Map<String, dynamic> session}) {
          _start(LiveSession.fromJson(session));
        }
      } on FormatException {
        // Not one of ours.
      }
    }, onError: (_) {});
  }

  @override
  Widget build(BuildContext context) {
    final left = _until?.difference(DateTime.now()).inSeconds ?? 0;
    return Scaffold(
      extendBodyBehindAppBar: true,
      appBar: AppBar(),
      body: ScreenBackdrop(
        tone: BackdropTone.live,
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(AppSpacing.xl),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox.square(
                  dimension: 260,
                  child: AnimatedBuilder(
                    animation: _pulse,
                    child: DeltaAvatar(name: _name, uri: widget.person.photos.firstOrNull, size: 148),
                    builder: (_, child) => Stack(
                      alignment: Alignment.center,
                      children: [
                        for (final delay in const [0.0, 0.5])
                          if ((_pulse.value + delay) % 1.0 case final t)
                            Container(
                              width: 148 + t * 110,
                              height: 148 + t * 110,
                              decoration: BoxDecoration(
                                color: AppColors.live.withValues(alpha: (1 - t) * 0.35),
                                shape: BoxShape.circle,
                              ),
                            ),
                        child!,
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: AppSpacing.xl),
                Text(
                  _done ? 'Starting your call' : 'You said hello to $_name',
                  style: AppTypography.h1,
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: AppSpacing.sm),
                Text(
                  _done ? 'You both said hello.' : 'The call starts when they say hello back.',
                  textAlign: TextAlign.center,
                  style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                ),
                const SizedBox(height: AppSpacing.lg),
                Text(
                  !_done && left > 0 ? '$left' : '',
                  semanticsLabel: !_done && left > 0 ? '$left seconds left' : '',
                  style: AppTypography.display.copyWith(color: AppColors.liveDim),
                ),
                const SizedBox(height: AppSpacing.xxl),
                OutlinedButton(
                  // dispose() takes the hello back.
                  onPressed: _done ? null : () => context.pop(),
                  style: OutlinedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 14),
                    side: BorderSide(color: AppColors.surface3),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(AppRadius.full),
                    ),
                  ),
                  child: Text('Cancel', style: AppTypography.bodyMedium),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
