import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';

class DeltaAvatar extends StatelessWidget {
  const DeltaAvatar({
    super.key,
    required this.name,
    this.uri,
    this.size = 56,
    this.ring = false,
  });

  final String name;
  final String? uri;
  final double size;
  final bool ring;

  @override
  Widget build(BuildContext context) {
    final gradient = AppGradients.pickProfileGradient(name);
    final initial = name.trim().isEmpty ? '?' : name.trim()[0].toUpperCase();

    Widget circle = ClipOval(
      child: uri != null && uri!.isNotEmpty
          ? Image.network(
              uri!,
              width: size,
              height: size,
              fit: BoxFit.cover,
              gaplessPlayback: true,
              frameBuilder: (_, child, frame, wasSynchronous) =>
                  frame == null && !wasSynchronous ? _fallback(gradient, initial) : child,
              errorBuilder: (_, _, _) => _fallback(gradient, initial),
            )
          : _fallback(gradient, initial),
    );

    if (!ring) return circle;

    return Container(
      padding: const EdgeInsets.all(2.5),
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: AppColors.primary,
      ),
      child: Container(
        padding: const EdgeInsets.all(2),
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: AppColors.sheet,
        ),
        child: circle,
      ),
    );
  }

  Widget _fallback(List<Color> gradient, String initial) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: gradient,
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
      ),
      alignment: Alignment.center,
      child: Text(
        initial,
        style: AppTypography.h2.copyWith(
          color: AppColors.white,
          fontSize: size * 0.38,
          fontWeight: FontWeight.w800,
        ),
      ),
    );
  }
}
