import 'dart:async';
import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/location.dart';
import '../../profile/profile_provider.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/utils/formatters.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../../auth/auth_provider.dart';
import '../live_match_api.dart';

class LiveSearchingScreen extends ConsumerStatefulWidget {
  const LiveSearchingScreen({super.key, required this.search});

  final LiveSearch search;

  @override
  ConsumerState<LiveSearchingScreen> createState() => _LiveSearchingScreenState();
}

class _LiveSearchingScreenState extends ConsumerState<LiveSearchingScreen>
    with SingleTickerProviderStateMixin {
  late final AnimationController _pulse;
  Timer? _tickTimer;
  Timer? _pollTimer;
  WebSocketChannel? _ws;
  int _elapsed = 0;
  String? _ticketId;
  bool _completed = false;
  late final LiveMatchApi _api;

  @override
  void initState() {
    super.initState();
    _api = ref.read(liveMatchApiProvider);
    _pulse = AnimationController(vsync: this, duration: const Duration(milliseconds: 1200))
      ..repeat();
    _tickTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() => _elapsed += 1);
    });
    _startSearch();
  }

  @override
  void dispose() {
    // Leaving by any route (including system back) must release the ticket,
    // because the backend holds the user's delts while it is searching.
    if (!_completed && _ticketId != null) _release(_ticketId!);
    _pulse.dispose();
    _tickTimer?.cancel();
    _pollTimer?.cancel();
    _ws?.sink.close();
    super.dispose();
  }

  void _release(String ticketId) {
    _api.cancel(ticketId).catchError((_) {});
  }

  void _handleResult(LiveMatchResult result) {
    if (result.session != null) {
      _handleMatch(result.session!);
    } else if (result.ticket.status == 'expired' || result.ticket.status == 'cancelled') {
      _handleNoMatch();
    }
  }

  void _handleNoMatch() {
    if (_completed || !mounted) return;
    _completed = true;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('No one is available right now. Please try again soon.')),
    );
    context.pop();
  }

  void _handleMatch(LiveSession session) {
    if (_completed || !mounted) return;
    _completed = true;
    _pollTimer?.cancel();
    _ws?.sink.close();
    final me = ref.read(authProvider).user?.id;
    context.pushReplacement(
      '/live/preview',
      extra: {
        'sessionId': session.sessionId,
        'roomName': session.roomName,
        'interest': session.interest,
        'search': widget.search,
        'partnerId': session.participants.where((id) => id != me).firstOrNull,
      },
    );
  }

  Future<void> _connectWs(String ticketId) async {
    try {
      final uri = await _api.eventUri(ticketId: ticketId);
      if (!mounted || _completed) return;
      final channel = WebSocketChannel.connect(uri);
      _ws = channel;
      channel.stream.listen((event) {
        if (event is! String) return;
        try {
          final decoded = jsonDecode(event);
          if (decoded is Map<String, dynamic> && decoded['session'] is Map<String, dynamic>) {
            _handleMatch(LiveSession.fromJson(decoded['session'] as Map<String, dynamic>));
          }
        } catch (_) {}
      }, onError: (_) {});
    } catch (_) {
      // Polling fallback handles environments where WebSockets aren't reachable.
    }
  }

  Future<void> _startSearch() async {
    try {
      // All paths, including skips and repeat calls, come through here.
      if (!widget.search.isRandom) {
        await ref.read(profileProvider.notifier).shareLocation(requireCountry: !widget.search.worldwide);
      }
      if (!mounted) return;
      final result = await _api.search(widget.search);
      if (!mounted) {
        if (result.session == null) _release(result.ticket.id);
        return;
      }
      setState(() => _ticketId = result.ticket.id);
      if (result.session != null) {
        _handleMatch(result.session!);
        return;
      }
      _connectWs(result.ticket.id);
      _pollTimer = Timer.periodic(const Duration(seconds: 4), (_) async {
        if (_completed || _ticketId == null) return;
        try {
          _handleResult(await _api.status(_ticketId!));
        } catch (_) {}
      });
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(err is LocationException
            ? err.problem.message
            : getApiErrorMessage(err, 'Could not start live match'))),
      );
      context.pop();
    }
  }

  // dispose() releases the ticket.
  void _cancel() => context.pop();

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      extendBodyBehindAppBar: true,
      appBar: AppBar(),
      body: ScreenBackdrop(
        tone: BackdropTone.live,
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.xl),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox(
                  width: 200,
                  height: 200,
                  child: AnimatedBuilder(
                    animation: _pulse,
                    builder: (_, _) {
                      return Stack(
                        alignment: Alignment.center,
                        children: [
                          for (final delay in [0.0, 0.2, 0.4])
                            Transform.scale(
                              scale: 1 + (((_pulse.value + delay) % 1.0) * 1.3),
                              child: Opacity(
                                opacity: (1 - ((_pulse.value + delay) % 1.0)) * 0.35,
                                child: Container(
                                  width: 80,
                                  height: 80,
                                  decoration: BoxDecoration(
                                    color: AppColors.live,
                                    shape: BoxShape.circle,
                                  ),
                                ),
                              ),
                            ),
                          Container(
                            width: 80,
                            height: 80,
                            decoration: BoxDecoration(
                              color: AppColors.live,
                              shape: BoxShape.circle,
                            ),
                            alignment: Alignment.center,
                            child: const Icon(
                              Icons.videocam_rounded,
                              color: AppColors.white,
                              size: 34,
                            ),
                          ),
                        ],
                      );
                    },
                  ),
                ),
                const SizedBox(height: AppSpacing.xl),
                Text(
                  _ticketId == null && !widget.search.isRandom ? 'Updating your location' : 'Finding someone for you',
                  style: AppTypography.h1,
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: AppSpacing.sm),
                Text(
                  widget.search.isRandom
                      ? 'Looking worldwide for someone to meet.'
                      : 'Looking for someone into ${widget.search.interests.take(3).join(', ')}.',
                  textAlign: TextAlign.center,
                  style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                ),
                const SizedBox(height: AppSpacing.lg),
                Text(
                  formatElapsed(_elapsed),
                  style: AppTypography.display.copyWith(color: AppColors.liveDim),
                ),
                const SizedBox(height: AppSpacing.xxl),
                OutlinedButton(
                  onPressed: _cancel,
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
