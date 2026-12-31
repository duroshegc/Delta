import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';

class DeltaLogo extends StatelessWidget {
  const DeltaLogo({
    super.key,
    this.size = 32,
    this.showWordmark = true,
  });

  final double size;
  final bool showWordmark;

  @override
  Widget build(BuildContext context) {
    final mark = Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          colors: AppGradients.brand,
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
        ),
        borderRadius: BorderRadius.circular(size * 0.3),
      ),
      alignment: Alignment.center,
      child: CustomPaint(
        size: Size.square(size * 0.56),
        painter: _DeltaTrianglePainter(),
      ),
    );

    if (!showWordmark) return mark;

    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        mark,
        SizedBox(width: size * 0.3),
        Text(
          'Delta',
          style: AppTypography.brand.copyWith(
            fontSize: size * 0.8,
            letterSpacing: -0.8,
          ),
        ),
      ],
    );
  }
}

/// The middle of the line that draws the mark, in a square of [size]. The line
/// itself is [deltaMarkStroke] of that wide, with round corners.
Path deltaMarkPath(double size) => Path()
  ..moveTo(size * 0.5, size * 0.08)
  ..lineTo(size * 0.92, size * 0.88)
  ..lineTo(size * 0.08, size * 0.88)
  ..close();

const deltaMarkStroke = 0.16;

class _DeltaTrianglePainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = AppColors.white
      ..style = PaintingStyle.stroke
      ..strokeWidth = size.width * deltaMarkStroke
      ..strokeJoin = StrokeJoin.round;

    canvas.drawPath(deltaMarkPath(size.width), paint);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
