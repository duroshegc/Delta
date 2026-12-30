import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/liquid_glass.dart';

/// A piece of glass that floats above whatever scrolls behind it. Only for the
/// two glass looks.
class GlassPane extends StatelessWidget {
  const GlassPane({super.key, required this.borderRadius, required this.child});

  final BorderRadius borderRadius;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    // Denser than a card: anything can scroll past behind it.
    final density = MediaQuery.highContrastOf(context)
        ? 1.0
        : AppColors.isLiquid
            ? LiquidLens.tint
            : 0.72;
    final pane = ClipRRect(
      borderRadius: borderRadius,
      child: BackdropFilter(
        filter: AppColors.isLiquid
            ? LiquidLens.filter(dark: AppColors.isDark)
            : AppShadows.blur,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: AppColors.sheet.withValues(alpha: density),
            borderRadius: borderRadius,
            border: AppShadows.edge,
          ),
          child: child,
        ),
      ),
    );
    if (!AppColors.isLiquid) return pane;
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: borderRadius,
        // Only around the pane, or it would darken the glass itself.
        boxShadow: const [
          BoxShadow(
            color: Color(0x33241019),
            blurRadius: 24,
            offset: Offset(0, 6),
            blurStyle: BlurStyle.outer,
          ),
        ],
      ),
      child: pane,
    );
  }
}
