import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';

enum ButtonTone { brand, live }

class PrimaryButton extends StatelessWidget {
  const PrimaryButton({
    super.key,
    required this.title,
    required this.onPressed,
    this.tone = ButtonTone.brand,
    this.iconLeft,
    this.loading = false,
    this.disabled = false,
  });

  final String title;
  final VoidCallback? onPressed;
  final ButtonTone tone;
  final IconData? iconLeft;
  final bool loading;
  final bool disabled;

  @override
  Widget build(BuildContext context) {
    final isDisabled = disabled || loading || onPressed == null;
    final (background, foreground) = switch (tone) {
      ButtonTone.brand => (AppColors.primary, AppColors.white),
      ButtonTone.live => (AppColors.live, AppColors.white),
    };

    return Opacity(
      opacity: isDisabled ? 0.45 : 1,
      child: DecoratedBox(
        position: DecorationPosition.foreground,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(AppRadius.full),
          border: AppShadows.rim,
        ),
        child: Material(
          color: background,
          borderRadius: BorderRadius.circular(AppRadius.full),
          child: InkWell(
            onTap: isDisabled ? null : onPressed,
            borderRadius: BorderRadius.circular(AppRadius.full),
            child: SizedBox(
              height: 54,
              width: double.infinity,
              child: Center(
                child: loading
                    ? SizedBox(
                        width: 22,
                        height: 22,
                        child: CircularProgressIndicator(
                          strokeWidth: 2.4,
                          valueColor: AlwaysStoppedAnimation(foreground),
                        ),
                      )
                    : Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (iconLeft != null) ...[
                            Icon(iconLeft, size: 20, color: foreground),
                            const SizedBox(width: AppSpacing.sm),
                          ],
                          Text(
                            title,
                            style: AppTypography.bodyMedium.copyWith(
                              color: foreground,
                              fontWeight: FontWeight.w700,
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
