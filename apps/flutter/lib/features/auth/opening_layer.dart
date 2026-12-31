import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../shared/widgets/delta_logo.dart';
import 'auth_provider.dart';

/// The opening animation, over the app while it starts.
///
/// The phone shows a still picture until Flutter draws. This starts as the same
/// picture, beats until the app knows who is signed in, and then opens the mark
/// like a window onto the first screen.
class OpeningLayer extends ConsumerStatefulWidget {
  const OpeningLayer({super.key, required this.child});

  final Widget child;

  @override
  ConsumerState<OpeningLayer> createState() => _OpeningLayerState();
}

class _OpeningLayerState extends ConsumerState<OpeningLayer> with TickerProviderStateMixin {
  late final _beat = AnimationController(vsync: this, duration: const Duration(milliseconds: 1200));
  late final _intro = AnimationController(vsync: this, duration: const Duration(milliseconds: 900));
  late final _exit = AnimationController(vsync: this, duration: const Duration(milliseconds: 550));
  bool _still = false;
  bool _started = false;
  bool _done = false;

  @override
  void initState() {
    super.initState();
    _intro.addStatusListener((_) => _openWhenReady());
    _exit.addStatusListener((status) {
      if (!status.isCompleted) return;
      _beat.stop();
      setState(() => _done = true);
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    _still = MediaQuery.disableAnimationsOf(context);
    if (_still) {
      _intro.value = 1;
    } else {
      _beat.repeat();
      _intro.forward();
    }
  }

  @override
  void dispose() {
    _beat.dispose();
    _intro.dispose();
    _exit.dispose();
    super.dispose();
  }

  void _openWhenReady() {
    if (!_intro.isCompleted || _exit.isAnimating || _done) return;
    if (ref.read(authProvider).status == AuthStatus.unknown) return;
    _exit.forward();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(authProvider.select((auth) => auth.status), (_, _) => _openWhenReady());
    return Stack(
      fit: StackFit.expand,
      children: [
        widget.child,
        if (!_done)
          AnnotatedRegion<SystemUiOverlayStyle>(
            value: SystemUiOverlayStyle.light,
            child: BlockSemantics(
              child: Semantics(
                label: 'Delta is opening',
                child: AbsorbPointer(
                  child: RepaintBoundary(
                    child: CustomPaint(
                      painter: OpeningPainter(
                        beat: _beat,
                        intro: _intro,
                        exit: _exit,
                        still: _still,
                        wordmark: AppTypography.brand.copyWith(fontSize: 34, letterSpacing: -0.8),
                      ),
                      child: const SizedBox.expand(),
                    ),
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

@visibleForTesting
class OpeningPainter extends CustomPainter {
  OpeningPainter({
    required this.beat,
    required this.intro,
    required this.exit,
    required this.still,
    required this.wordmark,
  }) : super(repaint: Listenable.merge([beat, intro, exit]));

  final Animation<double> beat;
  final Animation<double> intro;
  final Animation<double> exit;

  /// For people who turned animations off: the still picture, which fades out.
  final bool still;
  final TextStyle wordmark;

  // Where assets/splash-icon.png has the mark when the phone shows it, 256 wide.
  static const _markSize = 78.5;
  static const _markCenterY = -1.5;

  // The point of the mark that is equally far from its sides, and how far.
  static const _middle = Offset(0.5, 0.626);
  static const _reach = 0.254;

  static double _part(double t, double from, double to, [Curve curve = Curves.linear]) =>
      curve.transform(((t - from) / (to - from)).clamp(0.0, 1.0));

  @override
  void paint(Canvas canvas, Size size) {
    final screen = Offset.zero & size;
    final open = still ? 0.0 : exit.value;
    final fade = still ? 1 - exit.value : 1.0;

    final markBox = Rect.fromCenter(
      center: screen.center.translate(0, _markCenterY),
      width: _markSize,
      height: _markSize,
    );
    final middle = markBox.topLeft + _middle * _markSize;

    // Two quick beats, like a heart, and then rest.
    final pulse = still
        ? 0.0
        : math.sin(math.pi * _part(beat.value, 0.08, 0.28)) +
            0.6 * math.sin(math.pi * _part(beat.value, 0.28, 0.48));

    // Far enough for the opening to clear the corner furthest away.
    final furthest = [screen.topLeft, screen.topRight, screen.bottomLeft, screen.bottomRight]
        .map((corner) => (corner - middle).distance)
        .reduce(math.max);
    final widest = furthest / (_reach * _markSize) * 1.25;
    final zoom = math.pow(widest, _part(open, 0.15, 1, Curves.easeInCubic)).toDouble();
    final scale = zoom * (1 + 0.09 * pulse * (1 - open));

    Path mark(double scale) => deltaMarkPath(_markSize).transform(
          (Matrix4.translationValues(middle.dx, middle.dy, 0)
                ..scaleByDouble(scale, scale, 1, 1)
                ..translateByDouble(-_middle.dx * _markSize, -_middle.dy * _markSize, 0, 1))
              .storage,
        );

    // Flat like the phone's picture at first, then lit like the logo.
    final background = Paint()
      ..shader = LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: [
          AppGradients.brand.first,
          Color.lerp(AppGradients.brand.first, AppGradients.brand.last, still ? 0 : intro.value)!,
        ],
      ).createShader(screen)
      ..color = Colors.white.withValues(alpha: fade);

    final outline = mark(scale);
    if (open == 0) {
      canvas.drawRect(screen, background);
    } else {
      canvas.drawPath(
        Path()
          ..fillType = PathFillType.evenOdd
          ..addRect(screen)
          ..addPath(outline, Offset.zero),
        background,
      );
      final glass = 1 - _part(open, 0, 0.35);
      if (glass > 0) {
        canvas.drawPath(outline, background..color = Colors.white.withValues(alpha: glass));
      }
    }

    if (!still) {
      for (final start in const [0.12, 0.32]) {
        final t = _part(beat.value, start, start + 0.66, Curves.easeOutCubic);
        final strength = 0.38 * (1 - t) * (1 - _part(open, 0, 0.25));
        if (t == 0 || strength <= 0) continue;
        canvas.drawPath(
          mark(1 + 2.6 * t),
          Paint()
            ..color = Colors.white.withValues(alpha: strength)
            ..style = PaintingStyle.stroke
            ..strokeWidth = _markSize * deltaMarkStroke * (1 - 0.8 * t)
            ..strokeJoin = StrokeJoin.round,
        );
      }
    }

    // The line grows slower than the opening, or it would flash the screen white.
    canvas.drawPath(
      outline,
      Paint()
        ..color = Colors.white.withValues(alpha: fade * (1 - _part(open, 0.7, 1)))
        ..style = PaintingStyle.stroke
        ..strokeWidth = _markSize * deltaMarkStroke * math.pow(scale, 0.35)
        ..strokeJoin = StrokeJoin.round,
    );

    if (still) return;
    final shown = _part(intro.value, 0.3, 0.75, Curves.easeOutCubic);
    final strength = shown * (1 - _part(open, 0, 0.25));
    if (strength <= 0) return;
    final text = TextPainter(
      text: TextSpan(
        text: 'Delta',
        style: wordmark.copyWith(color: Colors.white.withValues(alpha: strength)),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    text.paint(
      canvas,
      Offset(screen.center.dx - text.width / 2, markBox.bottom + 28 + 14 * (1 - shown)),
    );
    text.dispose();
  }

  @override
  bool shouldRepaint(OpeningPainter old) => old.still != still || old.wordmark != wordmark;
}
