import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/avatar.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../../discovery/discovery_provider.dart';
import '../live_match_api.dart';

class LivePartnerPreviewScreen extends ConsumerStatefulWidget {
  const LivePartnerPreviewScreen({
    super.key,
    required this.sessionId,
    required this.roomName,
    this.interest,
    this.partnerId,
    required this.search,
  });

  final String sessionId;
  final String roomName;
  final String? interest;
  final String? partnerId;
  final LiveSearch search;

  @override
  ConsumerState<LivePartnerPreviewScreen> createState() =>
      _LivePartnerPreviewScreenState();
}

class _LivePartnerPreviewScreenState extends ConsumerState<LivePartnerPreviewScreen> {
  // The server gives both people JOIN_TIMEOUT_SECONDS (45) to be in the call.
  int _secondsLeft = 20;
  bool _joining = false;
  bool _joined = false;
  late final LiveMatchApi _api = ref.read(liveMatchApiProvider);
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    HapticFeedback.mediumImpact();
    _api; // Read now: ref can't be used in dispose.
    _timer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) return;
      if (_secondsLeft <= 1) {
        timer.cancel();
        context.go('/live');
      } else {
        setState(() => _secondsLeft -= 1);
      }
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    // Skipped, went back or ran out of time: let the other person go too.
    if (!_joined) _api.leave(widget.sessionId).ignore();
    super.dispose();
  }

  Future<void> _join() async {
    _timer?.cancel();
    setState(() => _joining = true);
    try {
      final token = await _api.createLiveKitToken(widget.sessionId);
      if (token.url.isEmpty || token.url == 'development') {
        if (!mounted) return;
        await showDialog<void>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: const Text('Calls are not available'),
            content: const Text(
              'Video calls are not set up on this server yet. You have not been charged.',
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK')),
            ],
          ),
        );
        return;
      }
      if (!mounted) return;
      _joined = true;
      context.pushReplacement(
        '/live/room',
        extra: {
          'sessionId': widget.sessionId,
          'roomName': widget.roomName,
          'token': token.token,
          'serverUrl': token.url,
          'partnerId': widget.partnerId,
          'search': widget.search,
        },
      );
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not join live room'))),
      );
    } finally {
      if (mounted) setState(() => _joining = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final id = widget.partnerId;
    final member = id == null ? null : ref.watch(memberProvider(id)).value;
    // A random call is a surprise: no picking people by their photo.
    final partner = widget.search.isRandom ? null : member;
    return Scaffold(
      extendBodyBehindAppBar: true,
      appBar: AppBar(),
      body: ScreenBackdrop(
        tone: BackdropTone.live,
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.xl),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Column(
                children: [
                  const SizedBox(height: AppSpacing.xl),
                  Container(
                    width: 180,
                    height: 180,
                    padding: const EdgeInsets.all(5),
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      shape: BoxShape.circle,
                      border: Border.all(color: AppColors.live, width: 4),
                    ),
                    alignment: Alignment.center,
                    child: partner == null
                        ? Icon(Icons.videocam_rounded, size: 72, color: AppColors.liveDim)
                        : DeltaAvatar(
                            name: partner.displayName,
                            uri: partner.photos.firstOrNull?.url,
                            size: 162,
                          ),
                  ),
                  const SizedBox(height: AppSpacing.lg),
                  Text(
                    partner == null ? 'We found someone' : 'Meet ${partner.displayName}, ${partner.age}',
                    textAlign: TextAlign.center,
                    style: AppTypography.display,
                  ),
                  const SizedBox(height: AppSpacing.sm),
                  Text(
                    widget.search.isRandom
                        ? [
                            if (member != null) '${member.age} years old',
                            if (member?.place case final place? when place.isNotEmpty) place,
                            'You will see each other when you both join.',
                          ].join('\n')
                        : widget.interest == null
                            ? 'They are waiting to meet you.'
                            : 'You both like ${widget.interest}.',
                    textAlign: TextAlign.center,
                    style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                  ),
                ],
              ),
              Column(
                children: [
                  Text('Join within', style: AppTypography.label),
                  Text(
                    '$_secondsLeft',
                    style: AppTypography.display.copyWith(
                      color: AppColors.liveDim,
                      fontSize: 56,
                    ),
                  ),
                ],
              ),
              Row(
                children: [
                  OutlinedButton(
                    onPressed: () => context.go('/live'),
                    style: OutlinedButton.styleFrom(
                      padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
                      side: BorderSide(color: AppColors.surface3),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(AppRadius.full),
                      ),
                    ),
                    child: Text('Skip', style: AppTypography.bodyMedium),
                  ),
                  const SizedBox(width: AppSpacing.md),
                  Expanded(
                    child: PrimaryButton(
                      title: 'Join now',
                      tone: ButtonTone.live,
                      loading: _joining,
                      onPressed: _join,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
