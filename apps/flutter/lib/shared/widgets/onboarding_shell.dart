import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';
import 'primary_button.dart';
import 'screen_backdrop.dart';

class OnboardingShell extends StatelessWidget {
  const OnboardingShell({
    super.key,
    required this.step,
    required this.total,
    required this.eyebrow,
    required this.title,
    required this.subtitle,
    required this.ctaTitle,
    required this.onCta,
    required this.child,
    this.ctaIcon,
    this.ctaLoading = false,
    this.ctaDisabled = false,
  });

  final int step;
  final int total;
  final String eyebrow;
  final String title;
  final String subtitle;
  final String ctaTitle;
  final VoidCallback onCta;
  final Widget child;
  final IconData? ctaIcon;
  final bool ctaLoading;
  final bool ctaDisabled;

  @override
  Widget build(BuildContext context) {
    return ScreenBackdrop(
      child: Padding(
        padding: const EdgeInsets.symmetric(
          horizontal: AppSpacing.xl,
          vertical: AppSpacing.lg,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: List.generate(total, (index) {
                final active = index < step;
                return Expanded(
                  child: Container(
                    height: 4,
                    margin: EdgeInsets.only(right: index == total - 1 ? 0 : 8),
                    decoration: BoxDecoration(
                      color: active ? AppColors.primary : AppColors.surface3,
                      borderRadius: BorderRadius.circular(AppRadius.full),
                    ),
                  ),
                );
              }),
            ),
            const SizedBox(height: AppSpacing.xl),
            Text(
              eyebrow,
              style: AppTypography.label.copyWith(
                color: AppColors.primaryAccent,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: AppSpacing.sm),
            Text(title, style: AppTypography.display),
            const SizedBox(height: AppSpacing.sm),
            Text(
              subtitle,
              style: AppTypography.body.copyWith(color: AppColors.textSecondary),
            ),
            const SizedBox(height: AppSpacing.xl),
            Expanded(child: child),
            const SizedBox(height: AppSpacing.base),
            PrimaryButton(
              title: ctaTitle,
              iconLeft: ctaIcon,
              onPressed: onCta,
              loading: ctaLoading,
              disabled: ctaDisabled,
            ),
          ],
        ),
      ),
    );
  }
}
