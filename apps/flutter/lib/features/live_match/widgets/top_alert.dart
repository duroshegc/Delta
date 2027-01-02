import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';

/// A note at the top of the screen. It sits above the navigator, so nothing in
/// it may need an Overlay (tooltips).
class TopAlert extends StatelessWidget {
  const TopAlert({
    super.key,
    required this.icon,
    required this.title,
    required this.message,
    required this.onOpen,
    required this.onClose,
  });

  final IconData icon;
  final String title;
  final String message;
  final VoidCallback onOpen;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      bottom: false,
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Semantics(
          liveRegion: true,
          child: Material(
            color: AppColors.delt,
            elevation: 6,
            borderRadius: BorderRadius.circular(AppRadius.lg),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: onOpen,
              child: Padding(
                padding: const EdgeInsets.only(left: AppSpacing.lg, top: 6, bottom: 6),
                child: Row(
                  children: [
                    Icon(icon, color: AppColors.ink, size: 28),
                    const SizedBox(width: AppSpacing.md),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(title, style: AppTypography.h3.copyWith(color: AppColors.ink)),
                          Text(message, style: AppTypography.body.copyWith(color: AppColors.ink)),
                        ],
                      ),
                    ),
                    IconButton(
                      onPressed: onClose,
                      icon: const Icon(
                        Icons.close_rounded,
                        color: AppColors.ink,
                        semanticLabel: 'Dismiss',
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
