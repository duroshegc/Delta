import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';

/// A small read-only label, for interests and other profile facts.
class InfoChip extends StatelessWidget {
  const InfoChip(this.label, {super.key, this.icon, this.onPhoto = false, this.highlight = false});

  final String label;
  final IconData? icon;

  /// Styled to stay readable on top of a photo.
  final bool onPhoto;
  final bool highlight;

  @override
  Widget build(BuildContext context) {
    final color = onPhoto
        ? (highlight ? AppColors.roseInk : AppColors.white)
        : highlight
            ? AppColors.primaryDim
            : AppColors.textPrimary;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
      decoration: BoxDecoration(
        color: onPhoto
            ? Color(highlight ? 0xFFFCE5EB : 0x38FFFFFF)
            : highlight
                ? AppColors.primaryGlow
                : AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.full),
        border: Border.all(
          color: onPhoto
              ? const Color(0x4DFFFFFF)
              : highlight
                  ? Colors.transparent
                  : AppColors.surface3,
        ),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon, size: 15, color: color),
            const SizedBox(width: 5),
          ],
          Flexible(child: Text(
            label,
            style: AppTypography.label.copyWith(color: color, fontWeight: FontWeight.w600),
          )),
        ],
      ),
    );
  }
}
