import 'dart:math';

import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../move_reader.dart';

/// Dark enough for a white check mark, on any picture.
const _seenColor = Color(0xFF1E7A4C);

/// What to practice, before the real steps are known.
const _examples = [
  'Turn your head to the left',
  'Look up',
  'Smile',
  'Touch your nose',
  'Hold up 3 fingers',
];

/// Lies over the camera picture: where the face goes, and a drawn person who
/// does each step first. Only on the screen, never in the video.
class MoveGuide extends StatelessWidget {
  const MoveGuide({super.key, this.step, this.now = false, this.seen = false, this.holdFor});

  /// Null while practicing: then it goes through some examples.
  final String? step;

  /// The member should do it now: for [holdFor], or until the phone has [seen]
  /// it where that is null.
  final bool now;
  final bool seen;
  final Duration? holdFor;

  @override
  Widget build(BuildContext context) {
    final still = MediaQuery.disableAnimationsOf(context);
    final quick = still ? Duration.zero : const Duration(milliseconds: 320);
    final step = this.step;
    // Shown large to explain the step, then out of the way of their own face.
    final explaining = step != null && !now && readStep(step).$1 != Move.none;
    return IgnorePointer(
      child: ExcludeSemantics(
        child: LayoutBuilder(
          builder: (context, box) {
            final small = min(box.maxWidth * 0.32, box.maxHeight * 0.36);
            final large = min(box.maxWidth * 0.86, box.maxHeight * 0.86);
            return Stack(
              children: [
                Positioned.fill(
                  child: AnimatedOpacity(
                    opacity: explaining ? 1 : 0,
                    duration: quick,
                    child: ColoredBox(color: AppColors.ink.withValues(alpha: 0.72)),
                  ),
                ),
                if (!explaining)
                  Positioned.fill(
                    child: TweenAnimationBuilder<double>(
                      key: ValueKey((step, now, seen)),
                      tween: Tween(begin: 0, end: seen || (now && holdFor != null) ? 1 : 0),
                      duration: still || (now && !seen && holdFor == null)
                          ? Duration.zero
                          : seen
                              ? quick
                              : holdFor ?? Duration.zero,
                      builder: (context, held, _) =>
                          CustomPaint(painter: _FaceRing(held, seen: seen)),
                    ),
                  ),
                if (step == null || readStep(step).$1 != Move.none)
                  AnimatedAlign(
                    alignment: explaining ? Alignment.center : const Alignment(0.94, -0.96),
                    duration: quick,
                    curve: Curves.easeOutCubic,
                    child: AnimatedContainer(
                      width: explaining ? large : small,
                      height: explaining ? large : small,
                      duration: quick,
                      curve: Curves.easeOutCubic,
                      decoration: BoxDecoration(
                        color: AppColors.ink.withValues(alpha: explaining ? 0 : 0.72),
                        borderRadius: BorderRadius.circular(AppRadius.lg),
                      ),
                      child: _Demo(
                        key: ValueKey(step),
                        steps: step == null ? _examples : [step],
                        hold: now,
                        still: still,
                      ),
                    ),
                  ),
                if (seen)
                  Center(
                    child: Container(
                      padding: const EdgeInsets.all(AppSpacing.md),
                      decoration: const BoxDecoration(color: _seenColor, shape: BoxShape.circle),
                      child: const Icon(Icons.check_rounded, size: 48, color: AppColors.white),
                    ),
                  ),
                if (step == null)
                  Positioned(
                    left: AppSpacing.md,
                    top: AppSpacing.md,
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: AppSpacing.md,
                        vertical: AppSpacing.xs,
                      ),
                      decoration: BoxDecoration(
                        color: AppColors.ink.withValues(alpha: 0.72),
                        borderRadius: BorderRadius.circular(AppRadius.full),
                      ),
                      child: Text(
                        'Practice',
                        style: AppTypography.label.copyWith(color: AppColors.white),
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}

/// Does the steps one after another, or holds the last one.
class _Demo extends StatefulWidget {
  const _Demo({super.key, required this.steps, required this.hold, required this.still});

  final List<String> steps;
  final bool hold;
  final bool still;

  @override
  State<_Demo> createState() => _DemoState();
}

class _DemoState extends State<_Demo> with SingleTickerProviderStateMixin {
  late final AnimationController _time;
  int _index = 0;

  @override
  void initState() {
    super.initState();
    _time = AnimationController(vsync: this, duration: const Duration(milliseconds: 2000))
      ..addStatusListener((status) {
        if (status != AnimationStatus.completed || widget.hold) return;
        setState(() => _index = (_index + 1) % widget.steps.length);
        _time.forward(from: 0);
      });
    _play();
  }

  @override
  void didUpdateWidget(_Demo old) {
    super.didUpdateWidget(old);
    if (old.hold != widget.hold || old.still != widget.still) _play();
  }

  void _play() {
    if (widget.still || widget.hold) {
      _time.value = 0.5;
    } else {
      _time.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _time.dispose();
    super.dispose();
  }

  /// Into the pose, stay there, and back.
  static double _pose(double time) {
    if (time < 0.15) return 0;
    if (time < 0.4) return Curves.easeInOutCubic.transform(((time - 0.15) / 0.25).clamp(0, 1));
    if (time < 0.85) return 1;
    return 1 - Curves.easeInOutCubic.transform(((time - 0.85) / 0.15).clamp(0, 1));
  }

  @override
  Widget build(BuildContext context) {
    final (move, fingers) = readStep(widget.steps[_index]);
    return AnimatedBuilder(
      animation: _time,
      builder: (context, _) => CustomPaint(
        size: Size.infinite,
        painter: _Person(move: move, fingers: fingers, pose: _pose(_time.value)),
      ),
    );
  }
}

/// Where the face goes. The ring fills up while a step is held.
class _FaceRing extends CustomPainter {
  const _FaceRing(this.held, {this.seen = false});

  final double held;
  final bool seen;

  @override
  void paint(Canvas canvas, Size size) {
    final height = min(size.height * 0.62, size.width * 0.74);
    final oval = Rect.fromCenter(
      center: Offset(size.width / 2, size.height * 0.54),
      width: height * 0.76,
      height: height,
    );
    final line = Paint()
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeWidth = 4
      ..color = AppColors.white.withValues(alpha: 0.7);
    canvas.drawOval(oval, line);
    if (held > 0) {
      canvas.drawArc(
        oval,
        -pi / 2,
        2 * pi * held,
        false,
        line
          ..strokeWidth = 8
          ..color = seen ? _seenColor : AppColors.primary,
      );
    }
  }

  @override
  bool shouldRepaint(_FaceRing old) => old.held != held || old.seen != seen;
}

/// A face, and a hand where the step needs one, on a square of 100 by 100.
/// Left is left on the screen, as in the mirror the camera picture is.
class _Person extends CustomPainter {
  const _Person({required this.move, required this.fingers, required this.pose});

  final Move move;
  final int fingers;

  /// 0 looks straight ahead, 1 does the step.
  final double pose;

  static const _skin = Color(0xFFFFFFFF);
  static const _ink = Color(0xFF241019);
  static const _accent = Color(0xFFFF7C99);

  Paint _stroke(Color color, double width) => Paint()
    ..style = PaintingStyle.stroke
    ..strokeCap = StrokeCap.round
    ..strokeJoin = StrokeJoin.round
    ..strokeWidth = width
    ..color = color;

  double _to(double from, double to) => from + (to - from) * pose;

  @override
  void paint(Canvas canvas, Size size) {
    final side = size.shortestSide;
    canvas
      ..save()
      ..translate((size.width - side) / 2, (size.height - side) / 2)
      ..scale(side / 100);

    // Room for the hand next to the face.
    final center = Offset(move == Move.fingers ? 40 : 50, 48);
    final turn = switch (move) { Move.left => -pose, Move.right => pose, _ => 0.0 };
    final up = move == Move.up ? pose : 0.0;
    _face(canvas, center, turn, up);
    _arrow(canvas, center);
    _hands(canvas, center);
    canvas.restore();
  }

  void _face(Canvas canvas, Offset center, double turn, double up) {
    final head = Rect.fromCenter(center: center, width: 46 - 3 * turn.abs(), height: 58 - 3 * up);
    // Neck and shoulders stay where they are, so the turn is easy to see.
    canvas.drawPath(
      Path()
        ..moveTo(center.dx - 32, 98)
        ..quadraticBezierTo(center.dx - 30, 84, center.dx - 9, 81)
        ..lineTo(center.dx - 9, 70)
        ..lineTo(center.dx + 9, 70)
        ..lineTo(center.dx + 9, 81)
        ..quadraticBezierTo(center.dx + 30, 84, center.dx + 32, 98)
        ..close(),
      Paint()..color = _skin.withValues(alpha: 0.55),
    );
    canvas.drawOval(head, Paint()..color = _skin);

    canvas
      ..save()
      ..clipPath(Path()..addOval(head));
    final face = center + Offset(turn * 13, -up * 13);
    final squeeze = 1 - 0.25 * turn.abs();
    final eye = Paint()..color = _ink;
    for (final side in [-1, 1]) {
      final at = face + Offset(side * 9.5 * squeeze, -5);
      if (move == Move.smile && pose > 0.5) {
        canvas.drawArc(
          Rect.fromCenter(center: at, width: 7, height: 6), pi, pi, false, _stroke(_ink, 2));
      } else {
        canvas.drawOval(Rect.fromCenter(center: at, width: 4.4, height: 5.6), eye);
      }
    }
    canvas.drawPath(
      Path()
        ..moveTo(face.dx + turn * 2, face.dy - 1)
        ..quadraticBezierTo(
            face.dx + (turn == 0 ? 3 : turn * 7), face.dy + 6, face.dx + turn, face.dy + 6.5),
      _stroke(_ink, 1.8),
    );
    _mouth(canvas, face + const Offset(0, 14), squeeze);
    canvas.restore();
  }

  void _mouth(Canvas canvas, Offset at, double squeeze) {
    if (move == Move.mouth && pose > 0) {
      canvas.drawOval(
        Rect.fromCenter(center: at + Offset(0, 4 * pose), width: _to(12, 13), height: _to(2, 17)),
        Paint()..color = _ink,
      );
    } else if (move == Move.smile && pose > 0) {
      final wide = _to(6, 12);
      final grin = Path()
        ..moveTo(at.dx - wide, at.dy - 2 * pose)
        ..quadraticBezierTo(at.dx, at.dy + 1, at.dx + wide, at.dy - 2 * pose)
        ..quadraticBezierTo(at.dx, at.dy + _to(2, 19), at.dx - wide, at.dy - 2 * pose)
        ..close();
      canvas
        ..drawPath(grin, Paint()..color = _skin)
        ..drawPath(grin, _stroke(_ink, 2));
    } else {
      canvas.drawArc(
        Rect.fromCenter(center: at - const Offset(0, 2), width: 13 * squeeze, height: 6),
        0.2, pi - 0.4, false, _stroke(_ink, 2));
    }
  }

  void _arrow(Canvas canvas, Offset center) {
    final direction = switch (move) {
      Move.left => const Offset(-1, 0),
      Move.right => const Offset(1, 0),
      Move.up => const Offset(0, -1),
      _ => null,
    };
    if (direction == null) return;
    final across = Offset(-direction.dy, direction.dx);
    final start = center + Offset(direction.dx * 29, direction.dy * 34);
    final tip = start + direction * _to(5, 11);
    canvas.drawPath(
      Path()
        ..moveTo(start.dx, start.dy)
        ..lineTo(tip.dx, tip.dy)
        ..moveTo((tip - direction * 5 + across * 5).dx, (tip - direction * 5 + across * 5).dy)
        ..lineTo(tip.dx, tip.dy)
        ..lineTo((tip - direction * 5 - across * 5).dx, (tip - direction * 5 - across * 5).dy),
      _stroke(_accent, 3.4),
    );
  }

  void _hands(Canvas canvas, Offset center) {
    switch (move) {
      case Move.fingers:
        _hand(canvas, Offset(82, _to(112, 58)), 0, _open(fingers));
      case Move.nose:
        // The tip of the first finger lands on the nose.
        final tip = Offset.lerp(const Offset(92, 104), center + const Offset(1, 5), pose)!;
        const angle = -0.6;
        const reach = Offset(-5.2, -26);
        final turned = Offset(
          reach.dx * cos(angle) - reach.dy * sin(angle),
          reach.dx * sin(angle) + reach.dy * cos(angle),
        );
        _hand(canvas, tip - turned, angle, _open(1));
      case Move.coverEye:
        _hand(
          canvas,
          Offset.lerp(const Offset(96, 112), center + const Offset(13, 5), pose)!,
          -0.25,
          _open(4),
        );
      case Move.chin:
        _hand(
          canvas,
          Offset.lerp(const Offset(84, 116), center + const Offset(3, 31), pose)!,
          -1.35,
          _open(4),
        );
      case _:
        break;
    }
  }

  /// First finger, middle, ring, little, thumb.
  static List<bool> _open(int count) => [for (var i = 0; i < 5; i++) i < count];

  /// [palm] is the middle of the palm, the fingers point up from it.
  void _hand(Canvas canvas, Offset palm, double angle, List<bool> open) {
    canvas
      ..save()
      ..translate(palm.dx, palm.dy)
      ..rotate(angle);
    final shape = RRect.fromRectAndRadius(
      Rect.fromCenter(center: Offset.zero, width: 17, height: 17),
      const Radius.circular(6),
    );
    const bases = [Offset(-5.2, -6), Offset(-1.7, -7), Offset(1.8, -7), Offset(5.3, -6)];
    const lengths = [18.0, 20.0, 18.0, 14.0];
    final lines = Path();
    for (var i = 0; i < 4; i++) {
      // Fanned out a little, so they can be counted.
      final lean = open.where((finger) => finger).length > 1 ? (i - 1.5) * 0.17 : 0.0;
      final length = open[i] ? lengths[i] : 2.0;
      final end = bases[i] + Offset(sin(lean) * length, -cos(lean) * length);
      lines
        ..moveTo(bases[i].dx, bases[i].dy)
        ..lineTo(end.dx, end.dy);
    }
    final thumb = open[4] ? const Offset(-17, -9) : const Offset(-7, 1);
    lines
      ..moveTo(-6, 4)
      ..lineTo(thumb.dx, thumb.dy);
    // The dark edge keeps it apart from the face.
    canvas
      ..drawPath(lines, _stroke(_ink, 7.4))
      ..drawRRect(shape.inflate(1.6), Paint()..color = _ink)
      ..drawPath(lines, _stroke(_accent, 4.4))
      ..drawRRect(shape, Paint()..color = _accent)
      ..restore();
  }

  @override
  bool shouldRepaint(_Person old) =>
      old.pose != pose || old.move != move || old.fingers != fingers;
}
