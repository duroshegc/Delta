import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../profile_models.dart';
import '../profile_provider.dart';
import '../verification_camera.dart';

/// Four of these stay under the 15 seconds the server takes.
const _stepTime = Duration(seconds: 3);

enum _Stage { intro, opening, ready, filming, sending, sent }

/// A short video of the member doing what the app asks. What that is only
/// shows once the camera is filming, so it cannot be prepared.
class VerificationScreen extends ConsumerStatefulWidget {
  const VerificationScreen({super.key});

  @override
  ConsumerState<VerificationScreen> createState() => _VerificationScreenState();
}

class _VerificationScreenState extends ConsumerState<VerificationScreen> {
  late final AppLifecycleListener _lifecycle;
  var _stage = _Stage.intro;
  VerificationCamera? _camera;
  List<String> _steps = const [];
  int _step = 0;
  Object? _problem;

  /// Goes up whenever the attempt is dropped, so late answers are ignored.
  int _attempt = 0;

  bool get _filmed => _stage == _Stage.ready || _stage == _Stage.filming;

  @override
  void initState() {
    super.initState();
    // Phones stop the camera of an app that is not on the screen.
    _lifecycle = AppLifecycleListener(
      onPause: () {
        if (_filmed) {
          _drop(_stage == _Stage.filming ? 'Stay in the app while it films. Try once more.' : null);
        }
      },
    );
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _attempt++;
    unawaited(_closeCamera());
    super.dispose();
  }

  Future<void> _closeCamera() async {
    final camera = _camera;
    _camera = null;
    try {
      await camera?.close();
    } catch (_) {
      // Nothing more to do with it.
    }
  }

  void _drop([Object? problem]) {
    _attempt++;
    unawaited(_closeCamera());
    setState(() {
      _stage = _Stage.intro;
      _problem = problem;
    });
  }

  Future<void> _open() async {
    final attempt = ++_attempt;
    final camera = ref.read(verificationCameraProvider)();
    setState(() {
      _stage = _Stage.opening;
      _problem = null;
    });
    try {
      await camera.open();
      if (!mounted || attempt != _attempt) return await camera.close();
      setState(() {
        _camera = camera;
        _stage = _Stage.ready;
      });
    } catch (err) {
      unawaited(camera.close().catchError((_) {}));
      if (mounted && attempt == _attempt) _drop(err);
    }
  }

  Future<void> _film() async {
    final attempt = _attempt;
    final camera = _camera!;
    final profile = ref.read(profileProvider.notifier);
    bool dropped() => !mounted || attempt != _attempt;
    setState(() {
      _stage = _Stage.filming;
      _steps = const [];
      _step = 0;
    });
    try {
      final task = await profile.startVerification();
      if (dropped()) return;
      await camera.start();
      if (dropped()) return;
      setState(() => _steps = task.steps);
      for (var i = 0; i < task.steps.length; i++) {
        setState(() => _step = i);
        unawaited(HapticFeedback.mediumImpact());
        await Future<void>.delayed(_stepTime);
        if (dropped()) return;
      }
      final film = await camera.stop();
      if (dropped()) return;
      setState(() => _stage = _Stage.sending);
      unawaited(_closeCamera());
      await profile.sendVerification(
        film,
        challengeId: task.id,
        seconds: _stepTime.inSeconds * task.steps.length,
      );
      if (dropped()) return;
      setState(() => _stage = _Stage.sent);
    } catch (err) {
      if (!dropped()) _drop(err);
    }
  }

  @override
  Widget build(BuildContext context) {
    final profile = ref.watch(profileProvider.select((state) => state.profile));
    final sent = _stage == _Stage.sent || profile?.verification == Verification.pending;
    return Scaffold(
      appBar: AppBar(title: const Text('Verify your profile')),
      body: ScreenBackdrop(
        child: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.xl),
            child: _filmed
                ? _filming()
                : _stage == _Stage.sending
                    ? _message(
                        icon: Icons.cloud_upload_outlined,
                        title: 'Sending your video',
                        text: 'Keep the app open for a moment.',
                        button: const PrimaryButton(title: 'Sending', onPressed: null, loading: true),
                      )
                    : profile?.verified ?? false
                        ? _message(
                            icon: Icons.verified_rounded,
                            title: "You're verified",
                            text: 'Your profile has the verified badge.',
                            button: PrimaryButton(title: 'Done', onPressed: _leave),
                          )
                        : sent
                            ? _message(
                                icon: Icons.hourglass_top_rounded,
                                title: "We're checking your video",
                                text: "We'll let you know once someone on our team has looked at "
                                    'it. You can go live in the meantime.',
                                button: PrimaryButton(title: 'Done', onPressed: _leave),
                              )
                            : _intro(hasPhoto: profile?.photos.isNotEmpty ?? true),
          ),
        ),
      ),
    );
  }

  void _leave() => context.canPop() ? context.pop() : context.go('/profile');

  Widget _message({
    required IconData icon,
    required String title,
    required String text,
    required Widget button,
    List<Widget> more = const [],
  }) {
    return Column(
      children: [
        Expanded(
          child: Center(
            child: SingleChildScrollView(
              child: Column(
                children: [
                  Icon(icon, size: 56, color: AppColors.primaryAccent),
                  const SizedBox(height: AppSpacing.lg),
                  Text(title, style: AppTypography.h1, textAlign: TextAlign.center),
                  const SizedBox(height: AppSpacing.sm),
                  Text(text, style: AppTypography.body, textAlign: TextAlign.center),
                  ...more,
                ],
              ),
            ),
          ),
        ),
        const SizedBox(height: AppSpacing.lg),
        button,
      ],
    );
  }

  Widget _intro({required bool hasPhoto}) {
    final problem = _problem;
    return _message(
      icon: Icons.verified_user_outlined,
      title: 'Show that you are you',
      text: 'It keeps fake profiles off Delta, and takes 12 seconds.',
      button: hasPhoto
          ? PrimaryButton(
              title: 'Open camera',
              loading: _stage == _Stage.opening,
              onPressed: _open,
            )
          : PrimaryButton(
              title: 'Add a photo first',
              onPressed: () => context.push('/profile/edit'),
            ),
      more: [
        const SizedBox(height: AppSpacing.xl),
        _Point(
          Icons.videocam_outlined,
          'We film you, without sound, while you do four small things we ask for, like '
          'looking up. The video is sent when you finish.'
          // The camera package opens a muted microphone there.
          '${Theme.of(context).platform == TargetPlatform.android ? ' Your phone may show the microphone as on, but it is muted.' : ''}',
        ),
        const _Point(
          Icons.people_outline_rounded,
          'Someone on our team compares it with your photos. Other members never see it.',
        ),
        const _Point(Icons.delete_outline_rounded, 'We delete the video once we have decided.'),
        if (problem != null) ...[
          const SizedBox(height: AppSpacing.md),
          Semantics(
            liveRegion: true,
            child: Text(
              getApiErrorMessage(problem, 'Could not send your video'),
              textAlign: TextAlign.center,
              style: AppTypography.bodyMedium.copyWith(color: AppColors.danger),
            ),
          ),
          if (problem is CameraRefusedException)
            const TextButton(
              onPressed: Geolocator.openAppSettings,
              child: Text('Open Settings'),
            ),
        ],
      ],
    );
  }

  Widget _filming() {
    final filming = _stage == _Stage.filming;
    final started = filming && _steps.isNotEmpty;
    return Column(
      children: [
        Semantics(
          liveRegion: true,
          child: SizedBox(
            height: 88,
            child: Center(
              child: Text(
                started
                    ? _steps[_step]
                    : filming
                        ? 'Get ready'
                        : 'Fit your whole face in the frame, in good light',
                textAlign: TextAlign.center,
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
                style: AppTypography.h1,
              ),
            ),
          ),
        ),
        const SizedBox(height: AppSpacing.md),
        Expanded(
          child: ClipRRect(
            borderRadius: BorderRadius.circular(AppRadius.xl),
            child: ColoredBox(
              color: AppColors.ink,
              child: SizedBox.expand(child: _camera?.preview()),
            ),
          ),
        ),
        const SizedBox(height: AppSpacing.lg),
        if (filming)
          SizedBox(
            height: 54,
            child: Semantics(
              label: started ? 'Step ${_step + 1} of ${_steps.length}' : 'Starting',
              child: Row(
                children: [
                  for (var i = 0; i < (started ? _steps.length : 4); i++)
                    Expanded(
                      child: Container(
                        height: 6,
                        margin: const EdgeInsets.symmetric(horizontal: 3),
                        decoration: BoxDecoration(
                          color: AppColors.primary
                              .withValues(alpha: started && i <= _step ? 1 : 0.2),
                          borderRadius: BorderRadius.circular(AppRadius.full),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          )
        else
          PrimaryButton(title: 'Start filming', onPressed: _film),
      ],
    );
  }
}

class _Point extends StatelessWidget {
  const _Point(this.icon, this.text);

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 22, color: AppColors.primaryAccent),
          const SizedBox(width: AppSpacing.md),
          Expanded(child: Text(text, style: AppTypography.body)),
        ],
      ),
    );
  }
}
