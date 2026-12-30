import 'dart:ui';

import 'package:flutter/foundation.dart';
import 'package:flutter/painting.dart';

/// Clear glass bends light rather than frosting it: what is behind stays
/// recognisable, its colours get stronger, and its brightness is squeezed
/// towards that of the theme so that text on top can always be read.
class LiquidLens {
  const LiquidLens._();

  static const _saturation = 1.7;

  /// How much of the sheet colour is mixed into the glass.
  static const tint = 0.35;

  static ImageFilter filter({required bool dark}) => ImageFilter.compose(
        outer: ColorFilter.matrix(matrix(dark: dark)),
        inner: ImageFilter.blur(sigmaX: 9, sigmaY: 9),
      );

  @visibleForTesting
  static List<double> matrix({required bool dark}) {
    final (range, darkest) = dark ? (0.28, 0.0) : (0.35, 0.65);
    List<double> row(int channel) => [
          for (final (i, weight) in const [0.2126, 0.7152, 0.0722].indexed)
            range * (weight * (1 - _saturation) + (i == channel ? _saturation : 0)),
          0,
          darkest * 255,
        ];
    return [...row(0), ...row(1), ...row(2), 0, 0, 0, 1, 0];
  }
}

/// The rim of a piece of clear glass, lit from the top left. The light leaves
/// again at the opposite corner.
class LiquidEdge extends BoxBorder {
  const LiquidEdge({required this.dark, this.width = 1.2});

  final bool dark;
  final double width;

  @override
  BorderSide get top => BorderSide.none;

  @override
  BorderSide get bottom => BorderSide.none;

  @override
  bool get isUniform => true;

  @override
  EdgeInsetsGeometry get dimensions => EdgeInsets.all(width);

  @override
  LiquidEdge scale(double t) => LiquidEdge(dark: dark, width: width * t);

  @override
  void paint(
    Canvas canvas,
    Rect rect, {
    TextDirection? textDirection,
    BoxShape shape = BoxShape.rectangle,
    BorderRadius? borderRadius,
  }) {
    if (rect.isEmpty) return;
    Color light(double strength) =>
        Color.fromRGBO(255, 255, 255, dark ? strength * 0.6 : strength);
    final paint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = width
      ..shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        stops: const [0, 0.35, 0.65, 1],
        colors: [light(1), light(0.3), light(0.2), light(0.8)],
      ).createShader(rect);
    final line = rect.deflate(width / 2);
    if (shape == BoxShape.circle) {
      canvas.drawCircle(line.center, line.shortestSide / 2, paint);
    } else {
      canvas.drawRRect((borderRadius ?? BorderRadius.zero).toRRect(line), paint);
    }
  }

  @override
  bool operator ==(Object other) =>
      other is LiquidEdge && other.dark == dark && other.width == width;

  @override
  int get hashCode => Object.hash(dark, width);
}
