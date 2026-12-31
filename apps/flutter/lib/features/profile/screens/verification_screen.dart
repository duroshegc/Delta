import 'dart:async';
import 'dart:math';

import 'package:material_ui/material_ui.dart';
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
import '../../live_match/ongoing_call.dart';
import '../move_reader.dart';
import '../profile_models.dart';
import '../profile_provider.dart';
import '../verification_camera.dart';
import '../widgets/move_guide.dart';

/// Seconds to read a step, and then to do it where the phone cannot see moves.
const _readTime = 2;
const _doTime = 3;

/// Where it can, a step ends once it saw the move. If it does not, it gives a
/// tip and then goes on anyway: a person decides, so nobody gets stuck here.
/// Four of these must stay under the 45 seconds that the server takes.
const _tipAfter = Duration(seconds: 4);
const _goOnAfter = Duration(seconds: 8);
const _tick = Duration(milliseconds: 100);
const _showSeen = Duration(milliseconds: 900);

enum _Stage { intro, opening, ready, filming, sending, sent }

/// A short video of the member doing what the app asks. They can practice in
/// front of the camera first, but the steps and their order only show once it
/// films, so the video itself cannot be prepared.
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

  /// Whether to do the step now, or only read it, and for how many seconds.
  bool _now = false;
  int _left = 0;

  /// Whether the phone looks for the move, has seen it, or needs a clearer one.
  bool _looking = false;
  bool _seen = false;
  bool _tip = false;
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
    if (busyWithCall(context, ref)) return;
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
      final checker = MoveChecker();
      var reads = false;
      var seen = false;
      await camera.start(
        onReading: (reading) {
          reads = true;
          if (dropped() || _steps.isEmpty) return;
          if (_now) {
            seen = seen || checker.sees(_steps[_step], reading);
          } else {
            checker.rest(reading);
          }
        },
      );
      if (dropped()) return;
      var filmed = Duration.zero;
      Future<bool> wait(Duration time) async {
        await Future<void>.delayed(time);
        filmed += time;
        return !dropped();
      }

      setState(() => _steps = task.steps);
      for (var i = 0; i < task.steps.length; i++) {
        unawaited(HapticFeedback.selectionClick());
        for (var left = _readTime; left > 0; left--) {
          setState(() {
            _step = i;
            _now = _looking = _seen = _tip = false;
            _left = left;
          });
          if (!await wait(const Duration(seconds: 1))) return;
        }
        unawaited(HapticFeedback.heavyImpact());
        if (reads && readStep(task.steps[i]).$1 != Move.none) {
          seen = false;
          setState(() => _now = _looking = true);
          for (var done = Duration.zero; !seen && done < _goOnAfter; done += _tick) {
            if (done == _tipAfter) setState(() => _tip = true);
            if (!await wait(_tick)) return;
          }
          if (seen) {
            unawaited(HapticFeedback.mediumImpact());
            setState(() => _seen = true);
            if (!await wait(_showSeen)) return;
          }
        } else {
          for (var left = _doTime; left > 0; left--) {
            setState(() {
              _now = true;
              _left = left;
            });
            if (!await wait(const Duration(seconds: 1))) return;
          }
        }
      }
      final film = await camera.stop();
      if (dropped()) return;
      setState(() => _stage = _Stage.sending);
      unawaited(_closeCamera());
      await profile.sendVerification(
        film,
        challengeId: task.id,
        seconds: (filmed.inMilliseconds / 1000).ceil(),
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
                // Steps must fit next to the picture: nobody can scroll while filming.
                ? MediaQuery.withClampedTextScaling(
                    maxScaleFactor: 1.4,
                    child: Builder(builder: (context) => _filming(context)),
                  )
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
      text: 'It keeps fake profiles off Delta, and takes less than a minute.',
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
        const _Point(
          Icons.videocam_outlined,
          'You do four small things, like looking up or holding up fingers. You can practice '
          'first, and we show each one before you do it.',
        ),
        _Point(
          Icons.volume_off_outlined,
          'The video has no sound, and is sent when you finish.'
          // The camera package opens a muted microphone there.
          '${Theme.of(context).platform == TargetPlatform.android ? ' Your phone may show the microphone as on, but it is muted.' : ''}',
        ),
        if (MoveReader.works)
          const _Point(
            Icons.center_focus_strong_outlined,
            'Your phone looks for each move so it knows when to go on. This stays on your phone, '
            'keeps nothing and does not recognize who you are.',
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

  Widget _filming(BuildContext context) {
    final filming = _stage == _Stage.filming;
    final started = filming && _steps.isNotEmpty;
    return Column(
      children: [
        SizedBox(
          // The same for every step, so the picture does not jump.
          height: min(
            MediaQuery.textScalerOf(context).scale(132),
            MediaQuery.sizeOf(context).height * 0.35,
          ),
          child: Center(
            child: SingleChildScrollView(
              child: started
                ? _Instruction(
                    text: _steps[_step],
                    state: switch ((_now, _looking)) {
                      (false, _) => 'Get ready: $_left',
                      (true, false) => 'Now, hold it: $_left',
                      (true, true) => _seen
                          ? 'Got it'
                          : _tip
                              ? 'A little more, facing the light'
                              : 'Now, hold it',
                    },
                    now: _now,
                    seen: _seen,
                  )
                : Semantics(
                    liveRegion: true,
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          filming ? 'Starting' : 'Practice first',
                          textAlign: TextAlign.center,
                          style: AppTypography.h1,
                        ),
                        const SizedBox(height: AppSpacing.xs),
                        Text(
                          filming
                              ? 'Keep your whole face in the frame.'
                              : 'Not filming yet. Fit your face in the outline and copy the moves in the corner.',
                          textAlign: TextAlign.center,
                          maxLines: 4,
                          overflow: TextOverflow.ellipsis,
                          style: AppTypography.body,
                        ),
                      ],
                    ),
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
              child: Stack(
                fit: StackFit.expand,
                children: [
                  _camera?.preview() ?? const SizedBox.shrink(),
                  if (started || !filming)
                    MoveGuide(
                      step: started ? _steps[_step] : null,
                      now: _now && started,
                      seen: _seen,
                      holdFor: _looking ? null : const Duration(seconds: _doTime),
                    ),
                ],
              ),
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

/// What to do, and whether to do it already.
class _Instruction extends StatelessWidget {
  const _Instruction({
    required this.text,
    required this.state,
    required this.now,
    required this.seen,
  });

  final String text;
  final String state;
  final bool now;
  final bool seen;

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.base, vertical: AppSpacing.xs),
          decoration: BoxDecoration(
            color: now ? AppColors.primary : AppColors.surface2,
            borderRadius: BorderRadius.circular(AppRadius.full),
          ),
          child: ExcludeSemantics(
            child: Text(
              state,
              style: AppTypography.bodyMedium
                  .copyWith(color: now ? AppColors.white : AppColors.textPrimary),
            ),
          ),
        ),
        const SizedBox(height: AppSpacing.sm),
        Semantics(
          liveRegion: true,
          label: '${seen ? 'Got it' : now ? 'Now' : 'Get ready'}: $text',
          excludeSemantics: true,
          child: Text(
            text,
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
            textAlign: TextAlign.center,
            style: AppTypography.h1,
          ),
        ),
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
