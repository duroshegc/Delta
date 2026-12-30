import 'package:material_ui/material_ui.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../profile_models.dart';

/// Leads to the verified badge, and says what is limited without it.
class VerificationCard extends StatelessWidget {
  const VerificationCard({super.key, required this.status});

  final Verification status;

  @override
  Widget build(BuildContext context) {
    final (title, text) = switch (status) {
      Verification.pending => (
          "We're checking your video",
          'The badge appears here once someone on our team has looked at it.',
        ),
      Verification.rejected => (
          "We couldn't verify you",
          'Your video did not clearly match your photos. Try again in good light.',
        ),
      _ => (
          'Show that you are you',
          'Until you are verified you have 5 likes and 20 messages a day. Live is open to you.',
        ),
    };
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: AppSpacing.xl),
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: AppShadows.edge,
        boxShadow: AppShadows.soft,
      ),
      child: Row(
        children: [
          Icon(
            status == Verification.pending ? Icons.hourglass_top : Icons.verified_outlined,
            color: AppColors.primaryAccent,
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: AppTypography.bodyMedium),
                Text(text, style: AppTypography.caption),
              ],
            ),
          ),
          if (status != Verification.pending) ...[
            const SizedBox(width: AppSpacing.md),
            FilledButton(
              onPressed: () => context.push('/profile/verify'),
              child: const Text('Verify'),
            ),
          ],
        ],
      ),
    );
  }
}
